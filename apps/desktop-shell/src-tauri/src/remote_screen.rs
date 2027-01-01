use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::Notify;

use crate::local_codex::{
    handle_codex_cancel, handle_codex_read_session, post_codex_sync, spawn_codex_run, LocalCodexManager,
};
use crate::{capture_screen_bytes, query_frontmost_window_os, ActiveWindowInfo, TRUSTED_ORIGIN};

const DEFAULT_PRIVACY_APPS: &[&str] = &[
    "1Password",
    "Bitwarden",
    "KeePassXC",
    "Keychain Access",
    "钥匙串访问",
    "Passwords",
    "密码",
    "WeChat",
    "微信",
    "QQ",
    "DingTalk",
    "钉钉",
    "Lark",
    "飞书",
    "WeCom",
    "企业微信",
    "Alipay",
    "支付宝",
];

const DEFAULT_PRIVACY_KEYWORDS: &[&str] = &[
    "密码",
    "password",
    "付款",
    "支付",
    "转账",
    "网银",
    "银行",
    "验证码",
    "私密",
    "无痕",
    "incognito",
    "inprivate",
    "private browsing",
    ".env",
    "secret",
    "token",
    "keychain",
];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyBlacklist {
    pub enabled: bool,
    pub apps: Vec<String>,
    pub title_keywords: Vec<String>,
}

impl Default for PrivacyBlacklist {
    fn default() -> Self {
        Self {
            enabled: true,
            apps: DEFAULT_PRIVACY_APPS.iter().map(|s| s.to_string()).collect(),
            title_keywords: DEFAULT_PRIVACY_KEYWORDS.iter().map(|s| s.to_string()).collect(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredRemoteConfig {
    pub device_key: String,
    pub device_id: String,
    pub device_token: String,
    pub device_name: String,
    pub allow_remote_view: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteScreenStatus {
    pub paired: bool,
    pub device_key: String,
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub version: String,
    pub allow_remote_view: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PollCommand {
    pub command: String,
    pub request_id: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub job_id: String,
    #[serde(default)]
    pub workspace_alias: String,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub max_messages: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PollResponse {
    #[serde(default)]
    device_name: String,
    #[serde(default)]
    allow_remote_view: Option<bool>,
    #[serde(default)]
    allow_local_codex: Option<bool>,
    #[serde(default)]
    privacy: Option<PrivacyBlacklist>,
    #[serde(default)]
    command: Option<PollCommand>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CaptureSubmission {
    request_id: String,
    ok: bool,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    mime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base64: Option<String>,
    active_app: String,
    active_window_title: String,
    message: String,
}

pub struct RemoteScreenManager {
    config_path: Mutex<Option<PathBuf>>,
    config: Mutex<StoredRemoteConfig>,
    privacy: Mutex<PrivacyBlacklist>,
    wake: Notify,
}

fn host_label() -> String {
    let raw = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .or_else(|| {
            #[cfg(target_os = "macos")]
            {
                std::process::Command::new("/usr/sbin/scutil")
                    .args(["--get", "ComputerName"])
                    .output()
                    .ok()
                    .and_then(|o| {
                        if o.status.success() {
                            Some(String::from_utf8_lossy(&o.stdout).trim().to_string())
                        } else {
                            None
                        }
                    })
            }
            #[cfg(not(target_os = "macos"))]
            {
                None
            }
        })
        .unwrap_or_default();
    let trimmed = raw.trim();
    if !trimmed.is_empty() {
        trimmed.chars().take(28).collect()
    } else if cfg!(target_os = "macos") {
        "我的 Mac".to_string()
    } else if cfg!(target_os = "windows") {
        "我的 Windows".to_string()
    } else {
        "我的桌面设备".to_string()
    }
}

fn generate_device_key() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let mixed = nanos ^ (pid << 48) ^ 0x5f37_59df_u128;
    let prefix = std::env::consts::OS;
    format!("{prefix}-{:016x}", mixed as u64)
}

fn default_stored_config() -> StoredRemoteConfig {
    let host = host_label();
    let device_name = if cfg!(target_os = "macos") && !host.to_ascii_lowercase().contains("mac") {
        format!("Mac ({host})")
    } else if cfg!(target_os = "windows") && !host.to_ascii_lowercase().contains("win") {
        format!("Windows ({host})")
    } else {
        host
    };
    StoredRemoteConfig {
        device_key: generate_device_key(),
        device_id: String::new(),
        device_token: String::new(),
        device_name,
        allow_remote_view: true,
    }
}

fn write_config_secure(path: &PathBuf, cfg: &StoredRemoteConfig) {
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

fn matches_blacklist(app_name: &str, title: &str, privacy: &PrivacyBlacklist) -> Option<String> {
    if !privacy.enabled {
        return None;
    }
    let app_lower = app_name.trim().to_ascii_lowercase();
    let title_lower = title.trim().to_ascii_lowercase();
    if !app_lower.is_empty() {
        for rule in &privacy.apps {
            let r = rule.trim().to_ascii_lowercase();
            if !r.is_empty() && app_lower.contains(&r) {
                return Some(format!("应用「{rule}」在隐私保护名单内"));
            }
        }
    }
    if !title_lower.is_empty() {
        for kw in &privacy.title_keywords {
            let k = kw.trim().to_ascii_lowercase();
            if !k.is_empty() && title_lower.contains(&k) {
                return Some(format!("窗口标题命中隐私关键词「{kw}」"));
            }
        }
    }
    None
}

impl RemoteScreenManager {
    pub fn new() -> Self {
        Self {
            config_path: Mutex::new(None),
            config: Mutex::new(default_stored_config()),
            privacy: Mutex::new(PrivacyBlacklist::default()),
            wake: Notify::new(),
        }
    }

    pub fn init_from_app(&self, app: &AppHandle) {
        let path = app
            .path()
            .app_data_dir()
            .ok()
            .map(|d| d.join("remote-screen.json"));
        if let Some(p) = path {
            if let Ok(raw) = fs::read_to_string(&p) {
                if let Ok(mut parsed) = serde_json::from_str::<StoredRemoteConfig>(&raw) {
                    if parsed.device_key.trim().len() < 6 {
                        parsed.device_key = generate_device_key();
                    }
                    if parsed.device_name.trim().is_empty() {
                        parsed.device_name = default_stored_config().device_name;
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
    }

    fn persist(&self, cfg: &StoredRemoteConfig) {
        if let Ok(guard) = self.config_path.lock() {
            if let Some(ref p) = *guard {
                write_config_secure(p, cfg);
            }
        }
    }

    pub fn status(&self) -> RemoteScreenStatus {
        let cfg = self
            .config
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| default_stored_config());
        RemoteScreenStatus {
            paired: !cfg.device_token.is_empty(),
            device_key: cfg.device_key,
            device_id: cfg.device_id,
            device_name: cfg.device_name,
            platform: std::env::consts::OS.to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            allow_remote_view: cfg.allow_remote_view,
        }
    }

    pub fn configure(&self, device_id: String, device_token: String, device_name: Option<String>) -> RemoteScreenStatus {
        let updated = {
            let mut guard = self.config.lock().unwrap();
            guard.device_id = device_id.trim().to_string();
            guard.device_token = device_token.trim().to_string();
            if let Some(name) = device_name {
                let clean = name.trim();
                if !clean.is_empty() {
                    guard.device_name = clean.chars().take(40).collect();
                }
            }
            guard.clone()
        };
        self.persist(&updated);
        self.wake.notify_one();
        self.status()
    }

    pub fn clear_token(&self) {
        let updated = {
            let mut guard = self.config.lock().unwrap();
            guard.device_token.clear();
            guard.clone()
        };
        self.persist(&updated);
    }

    pub fn set_enabled(&self, enabled: bool) -> RemoteScreenStatus {
        let updated = {
            let mut guard = self.config.lock().unwrap();
            guard.allow_remote_view = enabled;
            guard.clone()
        };
        self.persist(&updated);
        self.wake.notify_one();
        self.status()
    }

    pub fn is_enabled(&self) -> bool {
        self.config
            .lock()
            .map(|g| g.allow_remote_view)
            .unwrap_or(true)
    }

    pub fn wake_worker(&self) {
        self.wake.notify_one();
    }

    fn update_from_poll(&self, resp: &PollResponse) {
        if let Some(ref p) = resp.privacy {
            if let Ok(mut guard) = self.privacy.lock() {
                *guard = p.clone();
            }
        }
        if !resp.device_name.trim().is_empty() {
            let mut changed = None;
            if let Ok(mut guard) = self.config.lock() {
                if guard.device_name != resp.device_name.trim() {
                    guard.device_name = resp.device_name.trim().chars().take(40).collect();
                    changed = Some(guard.clone());
                }
            }
            if let Some(cfg) = changed {
                self.persist(&cfg);
            }
        }
    }

    fn current_privacy(&self) -> PrivacyBlacklist {
        self.privacy
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }
}

fn append_worker_log(app: &AppHandle, msg: &str) {
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = fs::create_dir_all(&dir);
        let log_path = dir.join("remote-worker.log");
        if let Ok(meta) = fs::metadata(&log_path) {
            if meta.len() > 256 * 1024 {
                let _ = fs::write(&log_path, "");
            }
        }
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&log_path) {
            use std::io::Write;
            let _ = writeln!(f, "[{ts}] {msg}");
        }
    }
}

pub fn spawn_remote_screen_worker(
    app: AppHandle,
    manager: Arc<RemoteScreenManager>,
    codex: Arc<LocalCodexManager>,
) {
    tauri::async_runtime::spawn(async move {
        let client = match reqwest::Client::builder()
            .timeout(Duration::from_secs(38))
            .build()
        {
            Ok(c) => c,
            Err(err) => {
                append_worker_log(&app, &format!("reqwest client build failed: {err}"));
                return;
            }
        };
        append_worker_log(&app, &format!("remote worker started v{}", env!("CARGO_PKG_VERSION")));

        let mut backoff_secs: u64 = 2;
        let mut poll_cycles: u64 = 0;

        loop {
            let cfg = match manager.config.lock() {
                Ok(g) => g.clone(),
                Err(_) => break,
            };

            if cfg.device_token.is_empty() {
                let _ = tokio::time::timeout(Duration::from_secs(15), manager.wake.notified()).await;
                continue;
            }

            if poll_cycles % 4 == 0 || codex.take_sync_dirty() {
                post_codex_sync(&client, &cfg.device_token, &codex).await;
            }
            poll_cycles = poll_cycles.wrapping_add(1);

            // Query current frontmost window (blocking OS call offloaded to spawn_blocking).
            let front = tokio::task::spawn_blocking(query_frontmost_window_os)
                .await
                .ok()
                .flatten()
                .unwrap_or_default();

            let privacy = manager.current_privacy();
            let blocked_preview = matches_blacklist(&front.app_name, &front.window_title, &privacy).is_some();
            let reported_app = if blocked_preview {
                "隐私保护中".to_string()
            } else {
                front.app_name.chars().take(80).collect()
            };
            let reported_title = if blocked_preview {
                String::new()
            } else {
                front.window_title.chars().take(100).collect()
            };

            let poll_url = format!("{TRUSTED_ORIGIN}/api/devices/poll");
            let resp_res = client
                .get(&poll_url)
                .header("Authorization", format!("Bearer {}", cfg.device_token))
                .query(&[
                    ("allow", if cfg.allow_remote_view { "1" } else { "0" }),
                    ("app", reported_app.as_str()),
                    ("title", reported_title.as_str()),
                    ("version", env!("CARGO_PKG_VERSION")),
                    ("waitMs", "22000"),
                ])
                .send()
                .await;

            match resp_res {
                Ok(resp) if resp.status().as_u16() == 401 => {
                    // Device was revoked from Dashboard: clear token and stop polling until re-paired.
                    manager.clear_token();
                    let _ = app.emit("famila-remote-screen-revoked", ());
                    backoff_secs = 2;
                    continue;
                }
                Ok(resp) if resp.status().is_success() => {
                    backoff_secs = 2;
                    if let Ok(body) = resp.json::<PollResponse>().await {
                        manager.update_from_poll(&body);
                        if let Some(cmd) = body.command {
                            match cmd.command.as_str() {
                                "capture_screen" => {
                                    handle_capture_command(
                                        &app,
                                        &client,
                                        &manager,
                                        &cfg.device_token,
                                        cmd,
                                        body.allow_remote_view.unwrap_or(true),
                                    )
                                    .await;
                                }
                                "codex_run" => {
                                    spawn_codex_run(
                                        app.clone(),
                                        client.clone(),
                                        Arc::clone(&codex),
                                        cfg.device_token.clone(),
                                        cmd,
                                        body.allow_local_codex.unwrap_or(true),
                                    );
                                }
                                "codex_cancel" => {
                                    handle_codex_cancel(&app, &client, &codex, &cfg.device_token, cmd).await;
                                }
                                "codex_read_session" => {
                                    handle_codex_read_session(
                                        &client,
                                        &codex,
                                        &cfg.device_token,
                                        cmd,
                                        body.allow_local_codex.unwrap_or(true),
                                    )
                                    .await;
                                }
                                _ => {}
                            }
                        }
                    }
                }
                Ok(resp) => {
                    append_worker_log(&app, &format!("poll non-2xx HTTP {}", resp.status().as_u16()));
                    let woke = tokio::time::timeout(Duration::from_secs(backoff_secs), manager.wake.notified())
                        .await
                        .is_ok();
                    if woke {
                        backoff_secs = 2;
                    } else {
                        backoff_secs = (backoff_secs * 2).min(30);
                    }
                }
                Err(err) => {
                    append_worker_log(&app, &format!("poll error: {err}"));
                    let woke = tokio::time::timeout(Duration::from_secs(backoff_secs), manager.wake.notified())
                        .await
                        .is_ok();
                    if woke {
                        backoff_secs = 2;
                    } else {
                        backoff_secs = (backoff_secs * 2).min(30);
                    }
                }
            }
        }
    });
}

async fn handle_capture_command(
    app: &AppHandle,
    client: &reqwest::Client,
    manager: &RemoteScreenManager,
    token: &str,
    cmd: PollCommand,
    server_allowed: bool,
) {
    let local_allowed = manager.is_enabled();
    let submission = if !local_allowed || !server_allowed {
        CaptureSubmission {
            request_id: cmd.request_id,
            ok: false,
            status: "disabled_by_user".into(),
            mime: None,
            base64: None,
            active_app: String::new(),
            active_window_title: String::new(),
            message: "该设备已暂停远端看屏，未执行截屏。".into(),
        }
    } else {
        let front: ActiveWindowInfo = tokio::task::spawn_blocking(query_frontmost_window_os)
            .await
            .ok()
            .flatten()
            .unwrap_or_default();
        let privacy = manager.current_privacy();
        if let Some(block_reason) = matches_blacklist(&front.app_name, &front.window_title, &privacy) {
            CaptureSubmission {
                request_id: cmd.request_id,
                ok: false,
                status: "blocked_blacklist".into(),
                mime: None,
                base64: None,
                active_app: "隐私保护中".into(),
                active_window_title: String::new(),
                message: format!("本地隐私保护已拦截：{block_reason}，未拍摄屏幕。"),
            }
        } else {
            let shot = tokio::task::spawn_blocking(|| capture_screen_bytes(false))
                .await
                .ok()
                .and_then(|r| r.ok())
                .flatten();

            match shot {
                Some((bytes, mime)) => {
                    let reason_text = if cmd.reason.trim().is_empty() {
                        "远端只读查看当前屏幕".to_string()
                    } else {
                        cmd.reason.trim().chars().take(60).collect()
                    };
                    let app_note = if front.app_name.trim().is_empty() {
                        String::new()
                    } else {
                        format!("（{}）", front.app_name.trim())
                    };
                    let _ = app
                        .notification()
                        .builder()
                        .title("Famila 刚查看了你的屏幕")
                        .body(format!("{reason_text}{app_note} · 仅本轮只读查看"))
                        .show();

                    CaptureSubmission {
                        request_id: cmd.request_id,
                        ok: true,
                        status: "ok".into(),
                        mime: Some(mime.to_string()),
                        base64: Some(BASE64.encode(&bytes)),
                        active_app: front.app_name.chars().take(80).collect(),
                        active_window_title: front.window_title.chars().take(120).collect(),
                        message: "已回传屏幕画面".into(),
                    }
                }
                None => CaptureSubmission {
                    request_id: cmd.request_id,
                    ok: false,
                    status: "permission_denied".into(),
                    mime: None,
                    base64: None,
                    active_app: front.app_name.chars().take(80).collect(),
                    active_window_title: String::new(),
                    message: "未能截取屏幕（可能屏幕已锁屏，或尚未在系统设置里授予 Famila 屏幕录制权限）。".into(),
                },
            }
        }
    };

    let result_url = format!("{TRUSTED_ORIGIN}/api/devices/result");
    let _ = client
        .post(&result_url)
        .header("Authorization", format!("Bearer {token}"))
        .json(&submission)
        .send()
        .await;
}
