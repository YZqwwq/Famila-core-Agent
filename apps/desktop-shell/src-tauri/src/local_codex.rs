use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::oneshot;

use crate::remote_screen::PollCommand;
use crate::TRUSTED_ORIGIN;

const MAX_WORKSPACES: usize = 24;
const MAX_JOB_DURATION_SECS: u64 = 1200;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexWorkspace {
    pub alias: String,
    pub path: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredLocalCodexConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub write_allowed: bool,
    #[serde(default)]
    pub codex_path: String,
    #[serde(default)]
    pub workspaces: Vec<CodexWorkspace>,
}

impl Default for StoredLocalCodexConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            write_allowed: false,
            codex_path: String::new(),
            workspaces: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCodexStatus {
    pub enabled: bool,
    pub write_allowed: bool,
    pub mode: String,
    pub codex_available: bool,
    pub codex_path: String,
    pub workspaces: Vec<CodexWorkspace>,
    pub running_job_id: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSyncItem {
    pub alias: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSyncItem {
    pub id: String,
    pub title: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSyncPayload {
    pub codex_available: bool,
    pub local_codex_enabled: bool,
    pub local_codex_mode: String,
    pub workspaces: Vec<WorkspaceSyncItem>,
    pub sessions: Vec<SessionSyncItem>,
    pub running_job_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CodexEventPayload {
    job_id: String,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    progress: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    result_summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    codex_session_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CodexSessionResultPayload {
    request_id: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transcript: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

struct ActiveJobControl {
    job_id: String,
    cancel_tx: Option<oneshot::Sender<()>>,
}

pub struct LocalCodexManager {
    config_path: Mutex<Option<PathBuf>>,
    config: Mutex<StoredLocalCodexConfig>,
    active_job: Mutex<Option<ActiveJobControl>>,
    sync_dirty: AtomicBool,
}

fn user_home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn codex_home_dir() -> Option<PathBuf> {
    if let Some(custom) = std::env::var_os("CODEX_HOME") {
        let p = PathBuf::from(custom);
        if p.exists() {
            return Some(p);
        }
    }
    user_home_dir().map(|h| h.join(".codex"))
}

fn find_in_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub fn detect_codex_binary(configured_path: &str) -> Option<PathBuf> {
    let trimmed = configured_path.trim();
    if !trimmed.is_empty() {
        let p = PathBuf::from(trimmed);
        if p.is_file() {
            return Some(p);
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(found) = find_in_path(&["codex.exe", "codex.cmd", "codex.bat"]) {
            return Some(found);
        }
        if let Some(codex_dir) = codex_home_dir() {
            for rel in [
                ".sandbox-bin\\codex.exe",
                "plugins\\.plugin-appserver\\codex.exe",
            ] {
                let c = codex_dir.join(rel);
                if c.is_file() {
                    return Some(c);
                }
            }
        }
        if let Some(appdata) = std::env::var_os("APPDATA") {
            let npm_cmd = PathBuf::from(appdata).join("npm").join("codex.cmd");
            if npm_cmd.is_file() {
                return Some(npm_cmd);
            }
        }
        None
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Some(found) = find_in_path(&["codex"]) {
            return Some(found);
        }
        for fixed in ["/opt/homebrew/bin/codex", "/usr/local/bin/codex"] {
            let p = PathBuf::from(fixed);
            if p.is_file() {
                return Some(p);
            }
        }
        if let Some(home) = user_home_dir() {
            for rel in [".local/bin/codex", ".codex/.sandbox-bin/codex"] {
                let c = home.join(rel);
                if c.is_file() {
                    return Some(c);
                }
            }
        }
        None
    }
}

fn write_config_secure(path: &PathBuf, cfg: &StoredLocalCodexConfig) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(cfg) {
        let _ = fs::write(path, json);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
    }
}

fn clean_display_path(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{stripped}");
        }
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return stripped.to_string();
        }
    }
    s
}

fn sanitize_alias(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.trim().chars() {
        if ch.is_alphanumeric() || ch == '-' || ch == '_' || ch == '.' || ('\u{4e00}'..='\u{9fa5}').contains(&ch) {
            out.push(ch);
        } else if ch.is_whitespace() {
            out.push('-');
        }
        if out.chars().count() >= 36 {
            break;
        }
    }
    let clean = out.trim_matches(|c| c == '-' || c == '.').to_string();
    if clean.is_empty() {
        "project".to_string()
    } else {
        clean
    }
}

fn is_valid_session_id(id: &str) -> bool {
    let len = id.len();
    (6..=80).contains(&len) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn redact_secrets(input: &str) -> String {
    let mut out_lines = Vec::new();
    for line in input.lines() {
        let lower = line.to_ascii_lowercase();
        let has_env_secret = (lower.contains("api_key=")
            || lower.contains("secret=")
            || lower.contains("password=")
            || lower.contains("token=")
            || lower.contains("private_key"))
            && line.contains('=');
        if has_env_secret {
            if let Some(idx) = line.find('=') {
                out_lines.push(format!("{}=[redacted]", &line[..idx]));
                continue;
            }
        }
        let mut scrubbed = String::with_capacity(line.len());
        let mut first = true;
        for tok in line.split_whitespace() {
            if !first {
                scrubbed.push(' ');
            }
            first = false;
            let t_low = tok.to_ascii_lowercase();
            let looks_secret = (tok.starts_with("sk-") && tok.len() >= 18)
                || (tok.starts_with("AIza") && tok.len() >= 20)
                || (tok.starts_with("AQ.") && tok.len() >= 20)
                || (tok.starts_with("famdev_") && tok.len() >= 24)
                || (tok.starts_with("ghp_") && tok.len() >= 20)
                || (tok.starts_with("gho_") && tok.len() >= 20)
                || (t_low.starts_with("bearer") && tok.len() >= 24);
            if looks_secret {
                scrubbed.push_str("[redacted]");
            } else {
                scrubbed.push_str(tok);
            }
        }
        out_lines.push(scrubbed);
    }
    out_lines.join("\n")
}

fn clip_chars(s: &str, max_chars: usize) -> String {
    s.trim().chars().take(max_chars).collect()
}

fn read_recent_sessions(limit: usize) -> Vec<SessionSyncItem> {
    let Some(codex_dir) = codex_home_dir() else {
        return Vec::new();
    };
    let index_path = codex_dir.join("session_index.jsonl");
    let Ok(raw) = fs::read_to_string(index_path) else {
        return Vec::new();
    };
    let mut entries: Vec<SessionSyncItem> = Vec::new();
    for line in raw.lines().rev() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
            let id = v
                .get("id")
                .or_else(|| v.get("session_id"))
                .or_else(|| v.get("thread_id"))
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .trim();
            if !is_valid_session_id(id) || entries.iter().any(|e| e.id == id) {
                continue;
            }
            let title = v
                .get("thread_name")
                .or_else(|| v.get("title"))
                .or_else(|| v.get("name"))
                .and_then(|x| x.as_str())
                .unwrap_or(id);
            let updated_at = v
                .get("updated_at")
                .or_else(|| v.get("updatedAt"))
                .or_else(|| v.get("timestamp"))
                .and_then(|x| x.as_str())
                .unwrap_or("");
            entries.push(SessionSyncItem {
                id: id.to_string(),
                title: clip_chars(&redact_secrets(title), 100),
                updated_at: clip_chars(updated_at, 40),
            });
            if entries.len() >= limit {
                break;
            }
        }
    }
    entries
}

fn find_session_file(dir: &Path, session_id: &str, depth: usize, visited: &mut usize) -> Option<PathBuf> {
    if depth > 5 || *visited > 600 {
        return None;
    }
    let Ok(rd) = fs::read_dir(dir) else {
        return None;
    };
    let mut subdirs = Vec::new();
    for entry in rd.flatten() {
        *visited += 1;
        if *visited > 600 {
            return None;
        }
        let path = entry.path();
        if path.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.ends_with(".jsonl") && name.contains(session_id) {
                    return Some(path);
                }
            }
        } else if path.is_dir() {
            subdirs.push(path);
        }
    }
    subdirs.sort();
    subdirs.reverse();
    for sub in subdirs {
        if let Some(found) = find_session_file(&sub, session_id, depth + 1, visited) {
            return Some(found);
        }
    }
    None
}

fn read_session_transcript(session_id: &str, max_messages: usize) -> Result<(String, String), String> {
    if !is_valid_session_id(session_id) {
        return Err("无效的会话编号".to_string());
    }
    let codex_dir = codex_home_dir().ok_or_else(|| "未找到本机 .codex 目录".to_string())?;
    let sessions_dir = codex_dir.join("sessions");
    let mut visited = 0;
    let file_path = find_session_file(&sessions_dir, session_id, 0, &mut visited)
        .ok_or_else(|| format!("未在本机 .codex/sessions 中找到会话 {session_id}"))?;
    let raw = fs::read_to_string(&file_path).map_err(|e| format!("读取会话文件失败：{e}"))?;

    let mut title = session_id.to_string();
    let mut lines_out: Vec<String> = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        let top_type = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
        if top_type == "session_meta" {
            if let Some(cwd) = v.get("payload").and_then(|p| p.get("cwd")).and_then(|x| x.as_str()) {
                if let Some(name) = Path::new(cwd).file_name().and_then(|n| n.to_str()) {
                    title = format!("{name} ({})", &session_id[..session_id.len().min(8)]);
                }
            }
        } else if top_type == "response_item" {
            if let Some(payload) = v.get("payload") {
                let ptype = payload.get("type").and_then(|x| x.as_str()).unwrap_or("");
                if ptype == "message" {
                    let role = payload.get("role").and_then(|x| x.as_str()).unwrap_or("");
                    if role == "user" || role == "assistant" {
                        let mut text_buf = String::new();
                        if let Some(arr) = payload.get("content").and_then(|c| c.as_array()) {
                            for item in arr {
                                if let Some(t) = item.get("text").and_then(|x| x.as_str()) {
                                    if !text_buf.is_empty() {
                                        text_buf.push('\n');
                                    }
                                    text_buf.push_str(t);
                                }
                            }
                        }
                        let clean = clip_chars(&redact_secrets(&text_buf), 600);
                        if !clean.is_empty() {
                            let label = if role == "user" { "用户" } else { "Codex" };
                            lines_out.push(format!("[{label}] {clean}"));
                        }
                    }
                }
            }
        } else if top_type == "event_msg" {
            if let Some(payload) = v.get("payload") {
                let ptype = payload.get("type").and_then(|x| x.as_str()).unwrap_or("");
                if ptype == "user_message" || ptype == "agent_message" {
                    if let Some(msg) = payload.get("message").and_then(|x| x.as_str()) {
                        let clean = clip_chars(&redact_secrets(msg), 600);
                        if !clean.is_empty() {
                            let label = if ptype == "user_message" { "用户" } else { "Codex" };
                            lines_out.push(format!("[{label}] {clean}"));
                        }
                    }
                }
            }
        }
    }
    let keep = max_messages.clamp(2, 30);
    let start = lines_out.len().saturating_sub(keep);
    let transcript = clip_chars(&lines_out[start..].join("\n\n"), 7500);
    if transcript.is_empty() {
        return Err("该会话中暂无可读的文本对话记录。".to_string());
    }
    Ok((title, transcript))
}

impl LocalCodexManager {
    pub fn new() -> Self {
        Self {
            config_path: Mutex::new(None),
            config: Mutex::new(StoredLocalCodexConfig::default()),
            active_job: Mutex::new(None),
            sync_dirty: AtomicBool::new(true),
        }
    }

    pub fn init_from_app(&self, app: &AppHandle) {
        let path = app
            .path()
            .app_data_dir()
            .ok()
            .map(|d| d.join("local-codex.json"));
        if let Some(p) = path {
            if let Ok(raw) = fs::read_to_string(&p) {
                if let Ok(mut parsed) = serde_json::from_str::<StoredLocalCodexConfig>(&raw) {
                    let mut normalized = false;
                    for w in &mut parsed.workspaces {
                        let cleaned = clean_display_path(Path::new(&w.path));
                        if cleaned != w.path {
                            w.path = cleaned;
                            normalized = true;
                        }
                    }
                    if normalized {
                        write_config_secure(&p, &parsed);
                    }
                    if let Ok(mut guard) = self.config.lock() {
                        *guard = parsed;
                    }
                }
            } else if let Ok(guard) = self.config.lock() {
                write_config_secure(&p, &guard);
            }
            if let Ok(mut pguard) = self.config_path.lock() {
                *pguard = Some(p);
            }
        }
        self.sync_dirty.store(true, Ordering::Relaxed);
    }

    fn persist(&self, cfg: &StoredLocalCodexConfig) {
        if let Ok(guard) = self.config_path.lock() {
            if let Some(ref p) = *guard {
                write_config_secure(p, cfg);
            }
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.config.lock().map(|g| g.enabled).unwrap_or(false)
    }

    pub fn is_write_allowed(&self) -> bool {
        self.config.lock().map(|g| g.write_allowed).unwrap_or(false)
    }

    pub fn mark_sync_dirty(&self) {
        self.sync_dirty.store(true, Ordering::Relaxed);
    }

    pub fn take_sync_dirty(&self) -> bool {
        self.sync_dirty.swap(false, Ordering::Relaxed)
    }

    pub fn status(&self) -> LocalCodexStatus {
        let cfg = self
            .config
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let detected = detect_codex_binary(&cfg.codex_path);
        let running_job_id = self
            .active_job
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|a| a.job_id.clone()))
            .unwrap_or_default();
        LocalCodexStatus {
            enabled: cfg.enabled,
            write_allowed: cfg.write_allowed,
            mode: if cfg.write_allowed {
                "workspace-write".to_string()
            } else {
                "read-only".to_string()
            },
            codex_available: detected.is_some(),
            codex_path: detected
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default(),
            workspaces: cfg.workspaces,
            running_job_id,
        }
    }

    pub fn set_enabled(&self, enabled: bool) -> LocalCodexStatus {
        let updated = {
            let mut guard = self.config.lock().unwrap();
            guard.enabled = enabled;
            guard.clone()
        };
        self.persist(&updated);
        self.mark_sync_dirty();
        self.status()
    }

    pub fn set_write_allowed(&self, allowed: bool) -> LocalCodexStatus {
        let updated = {
            let mut guard = self.config.lock().unwrap();
            guard.write_allowed = allowed;
            guard.clone()
        };
        self.persist(&updated);
        self.mark_sync_dirty();
        self.status()
    }

    pub fn add_workspace_path(&self, dir: &Path) -> Result<(String, LocalCodexStatus), String> {
        if !dir.is_dir() {
            return Err("所选路径不是有效文件夹".to_string());
        }
        let canonical = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
        let path_str = clean_display_path(&canonical);
        let base_name = canonical
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("project");
        let base_alias = sanitize_alias(base_name);

        let (alias, updated) = {
            let mut guard = self.config.lock().unwrap();
            if let Some(existing) = guard
                .workspaces
                .iter()
                .find(|w| w.path.eq_ignore_ascii_case(&path_str))
            {
                let a = existing.alias.clone();
                if !guard.enabled {
                    guard.enabled = true;
                }
                (a, guard.clone())
            } else {
                if guard.workspaces.len() >= MAX_WORKSPACES {
                    return Err(format!("最多登记 {MAX_WORKSPACES} 个白名单项目目录"));
                }
                let mut candidate = base_alias.clone();
                let mut idx = 2usize;
                while guard
                    .workspaces
                    .iter()
                    .any(|w| w.alias.eq_ignore_ascii_case(&candidate))
                {
                    candidate = format!("{base_alias}-{idx}");
                    idx += 1;
                }
                guard.workspaces.push(CodexWorkspace {
                    alias: candidate.clone(),
                    path: path_str,
                });
                if !guard.enabled {
                    guard.enabled = true;
                }
                (candidate, guard.clone())
            }
        };
        self.persist(&updated);
        self.mark_sync_dirty();
        Ok((alias, self.status()))
    }

    pub fn remove_workspace(&self, alias: &str) -> LocalCodexStatus {
        let target = alias.trim();
        let updated = {
            let mut guard = self.config.lock().unwrap();
            guard
                .workspaces
                .retain(|w| !w.alias.eq_ignore_ascii_case(target));
            guard.clone()
        };
        self.persist(&updated);
        self.mark_sync_dirty();
        self.status()
    }

    pub fn clear_workspaces(&self) -> LocalCodexStatus {
        let updated = {
            let mut guard = self.config.lock().unwrap();
            guard.workspaces.clear();
            guard.clone()
        };
        self.persist(&updated);
        self.mark_sync_dirty();
        self.status()
    }

    pub fn cancel_active_job(&self, expected_job_id: Option<&str>) -> Option<String> {
        let mut guard = self.active_job.lock().ok()?;
        let matches = match (guard.as_ref(), expected_job_id) {
            (Some(a), Some(exp)) => a.job_id == exp,
            (Some(_), None) => true,
            (None, _) => false,
        };
        if !matches {
            return None;
        }
        if let Some(mut active) = guard.take() {
            if let Some(tx) = active.cancel_tx.take() {
                let _ = tx.send(());
            }
            self.mark_sync_dirty();
            return Some(active.job_id);
        }
        None
    }

    pub fn build_sync_payload(&self) -> CodexSyncPayload {
        let cfg = self
            .config
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let detected = detect_codex_binary(&cfg.codex_path);
        let running_job_id = self
            .active_job
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|a| a.job_id.clone()))
            .unwrap_or_default();
        let workspaces = cfg
            .workspaces
            .iter()
            .filter(|w| Path::new(&w.path).is_dir())
            .map(|w| {
                let name = Path::new(&w.path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(&w.alias)
                    .to_string();
                WorkspaceSyncItem {
                    alias: w.alias.clone(),
                    name,
                }
            })
            .collect();
        let sessions = if cfg.enabled {
            read_recent_sessions(12)
        } else {
            Vec::new()
        };
        CodexSyncPayload {
            codex_available: detected.is_some(),
            local_codex_enabled: cfg.enabled,
            local_codex_mode: if cfg.write_allowed {
                "workspace-write".to_string()
            } else {
                "read-only".to_string()
            },
            workspaces,
            sessions,
            running_job_id,
        }
    }
}

pub async fn post_codex_sync(
    client: &reqwest::Client,
    token: &str,
    codex: &Arc<LocalCodexManager>,
) {
    let codex_clone = Arc::clone(codex);
    let payload = match tokio::task::spawn_blocking(move || codex_clone.build_sync_payload()).await {
        Ok(p) => p,
        Err(_) => return,
    };
    let url = format!("{TRUSTED_ORIGIN}/api/devices/codex-sync");
    let _ = client
        .post(&url)
        .header("Authorization", format!("Bearer {token}"))
        .json(&payload)
        .send()
        .await;
}

async fn post_codex_event(
    client: &reqwest::Client,
    token: &str,
    payload: &CodexEventPayload,
) {
    let url = format!("{TRUSTED_ORIGIN}/api/devices/codex-event");
    let _ = client
        .post(&url)
        .header("Authorization", format!("Bearer {token}"))
        .json(payload)
        .send()
        .await;
}

pub async fn handle_codex_read_session(
    client: &reqwest::Client,
    codex: &Arc<LocalCodexManager>,
    token: &str,
    cmd: PollCommand,
    server_allowed: bool,
) {
    let payload = if !server_allowed || !codex.is_enabled() {
        CodexSessionResultPayload {
            request_id: cmd.request_id,
            ok: false,
            session_id: Some(cmd.session_id),
            title: None,
            transcript: None,
            message: Some("该设备未开启远端本地 Codex 访问。".to_string()),
        }
    } else {
        let sid = cmd.session_id.clone();
        let max_m = if cmd.max_messages == 0 { 12 } else { cmd.max_messages };
        let res = tokio::task::spawn_blocking(move || read_session_transcript(&sid, max_m)).await;
        match res {
            Ok(Ok((title, transcript))) => CodexSessionResultPayload {
                request_id: cmd.request_id,
                ok: true,
                session_id: Some(cmd.session_id),
                title: Some(title),
                transcript: Some(transcript),
                message: None,
            },
            Ok(Err(err)) => CodexSessionResultPayload {
                request_id: cmd.request_id,
                ok: false,
                session_id: Some(cmd.session_id),
                title: None,
                transcript: None,
                message: Some(err),
            },
            Err(_) => CodexSessionResultPayload {
                request_id: cmd.request_id,
                ok: false,
                session_id: Some(cmd.session_id),
                title: None,
                transcript: None,
                message: Some("读取会话任务异常中断。".to_string()),
            },
        }
    };
    let url = format!("{TRUSTED_ORIGIN}/api/devices/codex-session-result");
    let _ = client
        .post(&url)
        .header("Authorization", format!("Bearer {token}"))
        .json(&payload)
        .send()
        .await;
}

pub async fn handle_codex_cancel(
    app: &AppHandle,
    client: &reqwest::Client,
    codex: &Arc<LocalCodexManager>,
    token: &str,
    cmd: PollCommand,
) {
    let cancelled = codex.cancel_active_job(Some(&cmd.job_id));
    if cancelled.is_none() {
        post_codex_event(
            client,
            token,
            &CodexEventPayload {
                job_id: cmd.job_id,
                status: "cancelled".to_string(),
                progress: Some("本地进程已不在运行，已标记取消。".to_string()),
                result_summary: Some("任务已停止。".to_string()),
                codex_session_id: None,
            },
        )
        .await;
    } else {
        let _ = app
            .notification()
            .builder()
            .title("Famila 本地 Codex 已停止")
            .body("已终止正在运行的本地 Codex 任务。")
            .show();
    }
}

pub fn spawn_codex_run(
    app: AppHandle,
    client: reqwest::Client,
    codex: Arc<LocalCodexManager>,
    token: String,
    cmd: PollCommand,
    server_allowed: bool,
) {
    tauri::async_runtime::spawn(async move {
        let job_id = cmd.job_id.clone();
        let cfg = match codex.config.lock() {
            Ok(g) => g.clone(),
            Err(_) => return,
        };

        // Strict local gatekeeping before spawning anything.
        if !server_allowed || !cfg.enabled {
            post_codex_event(
                &client,
                &token,
                &CodexEventPayload {
                    job_id,
                    status: "failed".to_string(),
                    progress: None,
                    result_summary: Some("本机托盘已暂停远端本地 Codex，拒绝执行。".to_string()),
                    codex_session_id: None,
                },
            )
            .await;
            return;
        }

        let requested_write = cmd.mode.eq_ignore_ascii_case("workspace-write");
        if requested_write && !cfg.write_allowed {
            post_codex_event(
                &client,
                &token,
                &CodexEventPayload {
                    job_id,
                    status: "failed".to_string(),
                    progress: None,
                    result_summary: Some("本机托盘当前为「仅只读分析」模式，已拒绝改写代码请求。".to_string()),
                    codex_session_id: None,
                },
            )
            .await;
            return;
        }

        let Some(codex_bin) = detect_codex_binary(&cfg.codex_path) else {
            post_codex_event(
                &client,
                &token,
                &CodexEventPayload {
                    job_id,
                    status: "failed".to_string(),
                    progress: None,
                    result_summary: Some("本机未找到 codex 可执行程序。".to_string()),
                    codex_session_id: None,
                },
            )
            .await;
            return;
        };

        // Resolve whitelisted workspace directory (never trust arbitrary paths from network).
        let workspace_path: Option<PathBuf> = if !cmd.workspace_alias.trim().is_empty() {
            let found = cfg
                .workspaces
                .iter()
                .find(|w| w.alias.eq_ignore_ascii_case(cmd.workspace_alias.trim()));
            match found {
                Some(w) if Path::new(&w.path).is_dir() => Some(PathBuf::from(clean_display_path(Path::new(&w.path)))),
                _ => {
                    post_codex_event(
                        &client,
                        &token,
                        &CodexEventPayload {
                            job_id,
                            status: "failed".to_string(),
                            progress: None,
                            result_summary: Some(format!("项目「{}」不在本机白名单或目录不存在。", cmd.workspace_alias)),
                            codex_session_id: None,
                        },
                    )
                    .await;
                    return;
                }
            }
        } else if !cmd.session_id.trim().is_empty() {
            cfg.workspaces
                .first()
                .map(|w| PathBuf::from(clean_display_path(Path::new(&w.path))))
                .filter(|p| p.is_dir())
        } else {
            post_codex_event(
                &client,
                &token,
                &CodexEventPayload {
                    job_id,
                    status: "failed".to_string(),
                    progress: None,
                    result_summary: Some("缺少白名单项目别名。".to_string()),
                    codex_session_id: None,
                },
            )
            .await;
            return;
        };

        let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
        let already_busy = {
            let Ok(mut active_guard) = codex.active_job.lock() else {
                return;
            };
            if active_guard.is_some() {
                true
            } else {
                *active_guard = Some(ActiveJobControl {
                    job_id: job_id.clone(),
                    cancel_tx: Some(cancel_tx),
                });
                false
            }
        };
        if already_busy {
            post_codex_event(
                &client,
                &token,
                &CodexEventPayload {
                    job_id,
                    status: "failed".to_string(),
                    progress: None,
                    result_summary: Some("本机已有正在运行的本地 Codex 任务，请等待结束或先取消。".to_string()),
                    codex_session_id: None,
                },
            )
            .await;
            return;
        }
        let _ = app.emit("famila-local-codex-changed", codex.status());

        let effective_mode = if requested_write {
            "workspace-write"
        } else {
            "read-only"
        };
        let label = if !cmd.workspace_alias.trim().is_empty() {
            cmd.workspace_alias.trim().to_string()
        } else {
            "续跑会话".to_string()
        };
        let _ = app
            .notification()
            .builder()
            .title("Famila 已启动本地 Codex")
            .body(format!("{label} · {effective_mode}（可在托盘随时停止）"))
            .show();

        post_codex_event(
            &client,
            &token,
            &CodexEventPayload {
                job_id: job_id.clone(),
                status: "running".to_string(),
                progress: Some(format!("已启动本地 Codex（{label} · {effective_mode}）…")),
                result_summary: None,
                codex_session_id: None,
            },
        )
        .await;

        let mut command = tokio::process::Command::new(&codex_bin);
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        command.stdin(Stdio::piped());
        command.stdout(Stdio::piped());
        command.stderr(Stdio::piped());
        command.kill_on_drop(true);

        let resuming = !cmd.session_id.trim().is_empty();
        if resuming {
            if !is_valid_session_id(cmd.session_id.trim()) {
                clear_active_job(&codex, &job_id);
                post_codex_event(
                    &client,
                    &token,
                    &CodexEventPayload {
                        job_id,
                        status: "failed".to_string(),
                        progress: None,
                        result_summary: Some("无效的会话编号。".to_string()),
                        codex_session_id: None,
                    },
                )
                .await;
                return;
            }
            if let Some(ref ws) = workspace_path {
                command.current_dir(ws);
            }
            command
                .arg("exec")
                .arg("resume")
                .arg("--json")
                .arg("--skip-git-repo-check")
                .arg("-c")
                .arg(format!("sandbox_mode=\"{effective_mode}\""))
                .arg(cmd.session_id.trim())
                .arg("-");
        } else {
            let ws = workspace_path.as_ref().unwrap();
            command
                .arg("exec")
                .arg("--json")
                .arg("--skip-git-repo-check")
                .arg("-C")
                .arg(ws)
                .arg("-s")
                .arg(effective_mode)
                .arg("-");
        }

        let mut child = match command.spawn() {
            Ok(c) => c,
            Err(err) => {
                clear_active_job(&codex, &job_id);
                let _ = app.emit("famila-local-codex-changed", codex.status());
                post_codex_event(
                    &client,
                    &token,
                    &CodexEventPayload {
                        job_id,
                        status: "failed".to_string(),
                        progress: None,
                        result_summary: Some(format!("启动本地 Codex 进程失败：{err}")),
                        codex_session_id: None,
                    },
                )
                .await;
                return;
            }
        };

        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(cmd.prompt.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let stderr_task = tauri::async_runtime::spawn(async move {
            let mut buf = String::new();
            if let Some(err_stream) = stderr {
                let mut reader = BufReader::new(err_stream).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    if buf.len() < 4000 {
                        if !buf.is_empty() {
                            buf.push('\n');
                        }
                        buf.push_str(&line);
                    }
                }
            }
            buf
        });

        let mut detected_session_id: Option<String> = if resuming {
            Some(cmd.session_id.trim().to_string())
        } else {
            None
        };
        let mut last_agent_message = String::new();
        let mut last_progress = String::new();
        let mut last_push = Instant::now();
        let mut was_cancelled = false;
        let mut timed_out = false;

        let deadline = tokio::time::sleep(Duration::from_secs(MAX_JOB_DURATION_SECS));
        tokio::pin!(deadline);

        if let Some(out_stream) = stdout {
            let mut lines = BufReader::new(out_stream).lines();
            loop {
                tokio::select! {
                    _ = &mut cancel_rx => {
                        was_cancelled = true;
                        let _ = child.kill().await;
                        break;
                    }
                    _ = &mut deadline => {
                        timed_out = true;
                        let _ = child.kill().await;
                        break;
                    }
                    next_line = lines.next_line() => {
                        match next_line {
                            Ok(Some(line)) => {
                                parse_codex_json_line(
                                    &line,
                                    &mut detected_session_id,
                                    &mut last_agent_message,
                                    &mut last_progress,
                                );
                                if !last_progress.is_empty() && last_push.elapsed() >= Duration::from_secs(3) {
                                    last_push = Instant::now();
                                    let safe_prog = clip_chars(&redact_secrets(&last_progress), 320);
                                    post_codex_event(
                                        &client,
                                        &token,
                                        &CodexEventPayload {
                                            job_id: job_id.clone(),
                                            status: "running".to_string(),
                                            progress: Some(safe_prog),
                                            result_summary: None,
                                            codex_session_id: detected_session_id.clone(),
                                        },
                                    )
                                    .await;
                                }
                            }
                            Ok(None) => break,
                            Err(_) => break,
                        }
                    }
                }
            }
        }

        let exit_status = child.wait().await.ok();
        let stderr_text = stderr_task.await.unwrap_or_default();

        clear_active_job(&codex, &job_id);
        let _ = app.emit("famila-local-codex-changed", codex.status());

        let (final_status, final_summary) = if was_cancelled {
            ("cancelled", "任务已被用户或 Famila 中途停止。".to_string())
        } else if timed_out {
            ("failed", "本地 Codex 执行超时（超过 20 分钟），已自动终止。".to_string())
        } else if exit_status.map(|s| s.success()).unwrap_or(false) {
            let body = if !last_agent_message.trim().is_empty() {
                last_agent_message
            } else if !last_progress.trim().is_empty() {
                last_progress
            } else {
                "本地 Codex 已执行完毕。".to_string()
            };
            ("completed", clip_chars(&redact_secrets(&body), 7500))
        } else {
            let code_note = exit_status
                .and_then(|s| s.code())
                .map(|c| format!("退出码 {c}"))
                .unwrap_or_else(|| "异常退出".to_string());
            let detail = if !last_agent_message.trim().is_empty() {
                last_agent_message
            } else if !stderr_text.trim().is_empty() {
                stderr_text
            } else {
                "未返回错误详情".to_string()
            };
            (
                "failed",
                clip_chars(&redact_secrets(&format!("本地 Codex 执行失败（{code_note}）：{detail}")), 4000),
            )
        };

        post_codex_event(
            &client,
            &token,
            &CodexEventPayload {
                job_id,
                status: final_status.to_string(),
                progress: Some(if final_status == "completed" {
                    "执行完成".to_string()
                } else if final_status == "cancelled" {
                    "已停止".to_string()
                } else {
                    "执行失败".to_string()
                }),
                result_summary: Some(final_summary.clone()),
                codex_session_id: detected_session_id,
            },
        )
        .await;

        post_codex_sync(&client, &token, &codex).await;

        let notif_title = match final_status {
            "completed" => "Famila 本地 Codex 任务已完成",
            "cancelled" => "Famila 本地 Codex 任务已停止",
            _ => "Famila 本地 Codex 任务失败",
        };
        let _ = app
            .notification()
            .builder()
            .title(notif_title)
            .body(clip_chars(&final_summary, 120))
            .show();
    });
}

fn clear_active_job(codex: &Arc<LocalCodexManager>, job_id: &str) {
    if let Ok(mut guard) = codex.active_job.lock() {
        if guard.as_ref().map(|a| a.job_id.as_str()) == Some(job_id) {
            *guard = None;
        }
    }
    codex.mark_sync_dirty();
}

fn parse_codex_json_line(
    line: &str,
    session_id: &mut Option<String>,
    last_agent_message: &mut String,
    last_progress: &mut String,
) {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return;
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return;
    };
    if let Some(tid) = v
        .get("thread_id")
        .or_else(|| v.get("session_id"))
        .and_then(|x| x.as_str())
    {
        if is_valid_session_id(tid) {
            *session_id = Some(tid.to_string());
        }
    }
    let ev_type = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
    if ev_type == "item.completed" || ev_type == "item.updated" {
        if let Some(item) = v.get("item") {
            let item_type = item.get("type").and_then(|x| x.as_str()).unwrap_or("");
            if item_type == "agent_message" {
                if let Some(text) = item.get("text").and_then(|x| x.as_str()) {
                    if !text.trim().is_empty() {
                        *last_agent_message = text.trim().to_string();
                        *last_progress = clip_chars(text, 200);
                    }
                }
            } else if item_type == "command_execution" {
                if let Some(cmd_str) = item.get("command").and_then(|x| x.as_str()) {
                    *last_progress = format!("正在执行命令：{}", clip_chars(cmd_str, 120));
                }
            } else if item_type == "file_change" {
                *last_progress = "正在修改项目文件…".to_string();
            } else if item_type == "reasoning" {
                if let Some(text) = item.get("text").and_then(|x| x.as_str()) {
                    *last_progress = clip_chars(text, 160);
                }
            }
        }
    } else if ev_type == "error" || ev_type == "turn.failed" {
        if let Some(msg) = v
            .get("message")
            .or_else(|| v.get("error").and_then(|e| e.get("message")))
            .and_then(|x| x.as_str())
        {
            *last_progress = clip_chars(msg, 200);
        }
    }
}
