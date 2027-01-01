use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::{oneshot, Notify};

use crate::desktop_control::{
    capture_monitor_fast_jpeg, capture_screen_fast_jpeg, execute_control_actions, DesktopControlAction,
};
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
    #[serde(default)]
    pub allow_remote_control: bool,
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
    pub allow_remote_control: bool,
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
    #[serde(default)]
    pub actions: Vec<DesktopControlAction>,
    #[serde(default)]
    pub capture_after: bool,
    #[serde(default)]
    pub fps: u32,
    #[serde(default)]
    pub max_dim: u32,
    #[serde(default)]
    pub quality: u8,
    #[serde(default)]
    pub codec: String,
    #[serde(default)]
    pub bitrate_kbps: u32,
    #[serde(default)]
    pub monitor_index: usize,
    #[serde(default)]
    pub include_ui_tree: bool,
    #[serde(default)]
    pub inspect_only: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PollResponse {
    #[serde(default)]
    device_name: String,
    #[serde(default)]
    allow_remote_view: Option<bool>,
    #[serde(default)]
    allow_remote_control: Option<bool>,
    #[serde(default)]
    allow_local_codex: Option<bool>,
    #[serde(default)]
    privacy: Option<PrivacyBlacklist>,
    #[serde(default)]
    command: Option<PollCommand>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ControlResultSubmission {
    request_id: String,
    ok: bool,
    status: String,
    executed: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    mime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    monitors: Option<Vec<crate::desktop_control::MonitorInfo>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    open_windows: Option<Vec<crate::ui_automation::WindowEntry>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ui_elements: Option<Vec<crate::ui_automation::UiElementInfo>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    clipboard_text: Option<String>,
    active_app: String,
    active_window_title: String,
    message: String,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    monitors: Option<Vec<crate::desktop_control::MonitorInfo>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    open_windows: Option<Vec<crate::ui_automation::WindowEntry>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ui_elements: Option<Vec<crate::ui_automation::UiElementInfo>>,
    active_app: String,
    active_window_title: String,
    message: String,
}

struct ActiveLiveStream {
    session_id: String,
    stop_tx: Option<oneshot::Sender<()>>,
}

pub struct RemoteScreenManager {
    config_path: Mutex<Option<PathBuf>>,
    config: Mutex<StoredRemoteConfig>,
    privacy: Mutex<PrivacyBlacklist>,
    wake: Notify,
    live_stream: Mutex<Option<ActiveLiveStream>>,
    live_frame_kick: Notify,
    last_control_notify_epoch: AtomicU64,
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
        allow_remote_control: false,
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

pub(crate) fn matches_blacklist(app_name: &str, title: &str, privacy: &PrivacyBlacklist) -> Option<String> {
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
            live_stream: Mutex::new(None),
            live_frame_kick: Notify::new(),
            last_control_notify_epoch: AtomicU64::new(0),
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
            allow_remote_control: cfg.allow_remote_control,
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
            if !enabled {
                guard.allow_remote_control = false;
            }
            guard.clone()
        };
        if !enabled {
            self.stop_live_stream(None);
        }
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

    pub fn set_control_enabled(&self, enabled: bool) -> RemoteScreenStatus {
        let updated = {
            let mut guard = self.config.lock().unwrap();
            guard.allow_remote_control = enabled;
            if enabled {
                guard.allow_remote_view = true;
            }
            guard.clone()
        };
        self.persist(&updated);
        self.wake.notify_one();
        self.status()
    }

    pub fn is_control_enabled(&self) -> bool {
        self.config
            .lock()
            .map(|g| g.allow_remote_view && g.allow_remote_control)
            .unwrap_or(false)
    }

    pub fn stop_live_stream(&self, expected_session_id: Option<&str>) {
        if let Ok(mut guard) = self.live_stream.lock() {
            let should_stop = match (guard.as_ref(), expected_session_id) {
                (Some(cur), Some(exp)) => cur.session_id == exp || exp.is_empty(),
                (Some(_), None) => true,
                (None, _) => false,
            };
            if should_stop {
                if let Some(mut cur) = guard.take() {
                    if let Some(tx) = cur.stop_tx.take() {
                        let _ = tx.send(());
                    }
                }
            }
        }
    }

    pub fn has_active_live_stream(&self) -> bool {
        self.live_stream
            .lock()
            .map(|g| g.is_some())
            .unwrap_or(false)
    }

    pub fn kick_live_frame(&self) {
        self.live_frame_kick.notify_one();
    }

    pub fn should_notify_control(&self, min_interval_secs: u64) -> bool {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let prev = self.last_control_notify_epoch.load(Ordering::Relaxed);
        if now.saturating_sub(prev) >= min_interval_secs {
            self.last_control_notify_epoch.store(now, Ordering::Relaxed);
            true
        } else {
            false
        }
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

    pub(crate) fn current_privacy(&self) -> PrivacyBlacklist {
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
                    ("control", if cfg.allow_remote_view && cfg.allow_remote_control { "1" } else { "0" }),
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
                                "desktop_control" => {
                                    let app_c = app.clone();
                                    let client_c = client.clone();
                                    let mgr_c = Arc::clone(&manager);
                                    let tok_c = cfg.device_token.clone();
                                    let srv_ctrl = body.allow_remote_control.unwrap_or(false);
                                    tauri::async_runtime::spawn(async move {
                                        handle_desktop_control_command(
                                            &app_c,
                                            &client_c,
                                            &mgr_c,
                                            &tok_c,
                                            cmd,
                                            srv_ctrl,
                                        )
                                        .await;
                                    });
                                }
                                "live_start" => {
                                    spawn_live_stream_worker(
                                        app.clone(),
                                        client.clone(),
                                        Arc::clone(&manager),
                                        cfg.device_token.clone(),
                                        cmd,
                                        body.allow_remote_view.unwrap_or(true),
                                    );
                                }
                                "live_stop" => {
                                    manager.stop_live_stream(Some(&cmd.session_id));
                                }
                                "check_update" => {
                                    crate::trigger_update_check_silent(&app, true);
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
            monitors: None,
            open_windows: None,
            ui_elements: None,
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
                monitors: None,
                open_windows: None,
                ui_elements: None,
                active_app: "隐私保护中".into(),
                active_window_title: String::new(),
                message: format!("本地隐私保护已拦截：{block_reason}，未拍摄屏幕。"),
            }
        } else {
            let mon_idx = cmd.monitor_index;
            let want_ui = cmd.include_ui_tree || cmd.inspect_only || manager.is_control_enabled();
            let inspect_only = cmd.inspect_only;
            let (monitors, open_windows, ui_elements, shot) = tokio::task::spawn_blocking(move || {
                let mons = crate::desktop_control::enumerate_monitors();
                let wins = crate::ui_automation::list_open_windows();
                let ui = if want_ui {
                    crate::ui_automation::scan_foreground_ui_elements(mon_idx, 80)
                } else {
                    Vec::new()
                };
                let img = if inspect_only {
                    None
                } else {
                    match capture_monitor_fast_jpeg(mon_idx, 1600, 82) {
                        Ok((bytes, _, _, _)) => Some((bytes, "image/jpeg")),
                        Err(_) => capture_screen_bytes(false).ok().flatten(),
                    }
                };
                (mons, wins, ui, img)
            })
            .await
            .unwrap_or_else(|_| (Vec::new(), Vec::new(), Vec::new(), None));

            if inspect_only {
                CaptureSubmission {
                    request_id: cmd.request_id,
                    ok: true,
                    status: "ok".into(),
                    mime: None,
                    base64: None,
                    monitors: if monitors.is_empty() { None } else { Some(monitors) },
                    open_windows: if open_windows.is_empty() { None } else { Some(open_windows) },
                    ui_elements: if ui_elements.is_empty() { None } else { Some(ui_elements) },
                    active_app: front.app_name.chars().take(80).collect(),
                    active_window_title: front.window_title.chars().take(120).collect(),
                    message: "已扫描桌面窗口与前台 UI 控件树".into(),
                }
            } else {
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
                            monitors: if monitors.is_empty() { None } else { Some(monitors) },
                            open_windows: if open_windows.is_empty() { None } else { Some(open_windows) },
                            ui_elements: if ui_elements.is_empty() { None } else { Some(ui_elements) },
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
                        monitors: if monitors.is_empty() { None } else { Some(monitors) },
                        open_windows: if open_windows.is_empty() { None } else { Some(open_windows) },
                        ui_elements: None,
                        active_app: front.app_name.chars().take(80).collect(),
                        active_window_title: String::new(),
                        message: "未能截取屏幕（可能屏幕已锁屏，或尚未在系统设置里授予 Famila 屏幕录制权限）。".into(),
                    },
                }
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

async fn handle_desktop_control_command(
    app: &AppHandle,
    client: &reqwest::Client,
    manager: &Arc<RemoteScreenManager>,
    token: &str,
    cmd: PollCommand,
    server_allowed_control: bool,
) {
    let local_allowed = manager.is_control_enabled();
    let submission = if !local_allowed || !server_allowed_control {
        ControlResultSubmission {
            request_id: cmd.request_id,
            ok: false,
            status: "disabled_by_user".into(),
            executed: 0,
            mime: None,
            base64: None,
            monitors: None,
            open_windows: None,
            ui_elements: None,
            clipboard_text: None,
            active_app: String::new(),
            active_window_title: String::new(),
            message: "该设备未开启「远端桌面操控」权限（可在托盘开启）。".into(),
        }
    } else if cmd.actions.is_empty() {
        ControlResultSubmission {
            request_id: cmd.request_id,
            ok: false,
            status: "invalid".into(),
            executed: 0,
            mime: None,
            base64: None,
            monitors: None,
            open_windows: None,
            ui_elements: None,
            clipboard_text: None,
            active_app: String::new(),
            active_window_title: String::new(),
            message: "缺少可执行的键鼠动作。".into(),
        }
    } else {
        let front: ActiveWindowInfo = tokio::task::spawn_blocking(query_frontmost_window_os)
            .await
            .ok()
            .flatten()
            .unwrap_or_default();
        let privacy = manager.current_privacy();
        if let Some(block_reason) = matches_blacklist(&front.app_name, &front.window_title, &privacy) {
            ControlResultSubmission {
                request_id: cmd.request_id,
                ok: false,
                status: "blocked_blacklist".into(),
                executed: 0,
                mime: None,
                base64: None,
                monitors: None,
                open_windows: None,
                ui_elements: None,
                clipboard_text: None,
                active_app: "隐私保护中".into(),
                active_window_title: String::new(),
                message: format!("本地隐私保护已拦截：{block_reason}，已拒绝注入键鼠操作。"),
            }
        } else {
            if !manager.has_active_live_stream() && manager.should_notify_control(15) {
                let reason_text = if cmd.reason.trim().is_empty() {
                    "正在执行远端桌面操作".to_string()
                } else {
                    cmd.reason.trim().chars().take(60).collect()
                };
                let _ = app
                    .notification()
                    .builder()
                    .title("Famila 正在操作桌面")
                    .body(format!("{reason_text}（按 Ctrl+Alt+Shift+Esc 可紧急停止）"))
                    .show();
            }

            let actions = cmd.actions;
            let mon_idx = cmd.monitor_index;
            let exec_res = tokio::task::spawn_blocking(move || execute_control_actions(&actions, mon_idx)).await;
            manager.kick_live_frame();

            match exec_res {
                Ok(Ok(exec_out)) => {
                    let mut post_mime: Option<String> = None;
                    let mut post_base64: Option<String> = None;
                    let mut post_monitors: Option<Vec<crate::desktop_control::MonitorInfo>> = None;
                    let mut post_windows: Option<Vec<crate::ui_automation::WindowEntry>> = None;
                    let mut post_ui: Option<Vec<crate::ui_automation::UiElementInfo>> = None;
                    let mut post_app = front.app_name.chars().take(80).collect::<String>();
                    let mut post_title = front.window_title.chars().take(120).collect::<String>();
                    let mut extra_note = if exec_out.notes.is_empty() {
                        String::new()
                    } else {
                        format!("（{}）", exec_out.notes.join("；"))
                    };

                    if cmd.capture_after || cmd.include_ui_tree {
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        let after_front = tokio::task::spawn_blocking(query_frontmost_window_os)
                            .await
                            .ok()
                            .flatten()
                            .unwrap_or_default();
                        let privacy_after = manager.current_privacy();
                        if matches_blacklist(&after_front.app_name, &after_front.window_title, &privacy_after).is_some()
                        {
                            post_app = "隐私保护中".into();
                            post_title = String::new();
                            extra_note.push_str("（操作后前台切入了隐私保护窗口，已省略回传截图）");
                        } else {
                            post_app = after_front.app_name.chars().take(80).collect();
                            post_title = after_front.window_title.chars().take(120).collect();
                            let cap_after = cmd.capture_after;
                            let want_ui = cmd.include_ui_tree || cap_after;
                            if let Ok((mons, wins, ui, img)) = tokio::task::spawn_blocking(move || {
                                let mons = crate::desktop_control::enumerate_monitors();
                                let wins = crate::ui_automation::list_open_windows();
                                let ui = if want_ui {
                                    crate::ui_automation::scan_foreground_ui_elements(mon_idx, 80)
                                } else {
                                    Vec::new()
                                };
                                let img = if cap_after {
                                    capture_monitor_fast_jpeg(mon_idx, 1440, 78).ok().map(|(b, _, _, _)| b)
                                } else {
                                    None
                                };
                                (mons, wins, ui, img)
                            })
                            .await
                            {
                                if !mons.is_empty() {
                                    post_monitors = Some(mons);
                                }
                                if !wins.is_empty() {
                                    post_windows = Some(wins);
                                }
                                if !ui.is_empty() {
                                    post_ui = Some(ui);
                                }
                                if let Some(bytes) = img {
                                    post_mime = Some("image/jpeg".into());
                                    post_base64 = Some(BASE64.encode(&bytes));
                                }
                            }
                        }
                    }

                    ControlResultSubmission {
                        request_id: cmd.request_id,
                        ok: true,
                        status: "ok".into(),
                        executed: exec_out.executed,
                        mime: post_mime,
                        base64: post_base64,
                        monitors: post_monitors,
                        open_windows: post_windows,
                        ui_elements: post_ui,
                        clipboard_text: exec_out.clipboard_text,
                        active_app: post_app,
                        active_window_title: post_title,
                        message: format!("已执行 {} 步桌面操作{extra_note}", exec_out.executed),
                    }
                }
                Ok(Err(err)) => ControlResultSubmission {
                    request_id: cmd.request_id,
                    ok: false,
                    status: "error".into(),
                    executed: 0,
                    mime: None,
                    base64: None,
                    monitors: None,
                    open_windows: None,
                    ui_elements: None,
                    clipboard_text: None,
                    active_app: front.app_name.chars().take(80).collect(),
                    active_window_title: String::new(),
                    message: err,
                },
                Err(_) => ControlResultSubmission {
                    request_id: cmd.request_id,
                    ok: false,
                    status: "error".into(),
                    executed: 0,
                    mime: None,
                    base64: None,
                    monitors: None,
                    open_windows: None,
                    ui_elements: None,
                    clipboard_text: None,
                    active_app: front.app_name.chars().take(80).collect(),
                    active_window_title: String::new(),
                    message: "桌面操控任务异常中断。".into(),
                },
            }
        }
    };

    let url = format!("{TRUSTED_ORIGIN}/api/devices/control-result");
    let _ = client
        .post(&url)
        .header("Authorization", format!("Bearer {token}"))
        .json(&submission)
        .send()
        .await;
}

fn spawn_live_stream_worker(
    app: AppHandle,
    client: reqwest::Client,
    manager: Arc<RemoteScreenManager>,
    token: String,
    cmd: PollCommand,
    server_allowed_view: bool,
) {
    if !server_allowed_view || !manager.is_enabled() || cmd.session_id.trim().is_empty() {
        return;
    }
    let session_id = cmd.session_id.trim().to_string();
    let wants_h264 = cmd.codec.eq_ignore_ascii_case("h264") && cfg!(target_os = "windows");
    let fps = if cmd.fps == 0 { if wants_h264 { 25 } else { 6 } } else { cmd.fps.clamp(1, 30) };
    let max_dim = if cmd.max_dim == 0 { 1920 } else { cmd.max_dim.clamp(640, 2560) };
    let quality = if cmd.quality == 0 { 66 } else { cmd.quality.clamp(45, 85) };
    let bitrate_kbps = if cmd.bitrate_kbps == 0 { if max_dim >= 1900 { 3200 } else if max_dim >= 1200 { 2200 } else { 1600 } } else { cmd.bitrate_kbps.clamp(500, 8000) };
    let monitor_index = cmd.monitor_index.min(7);
    let frame_interval = Duration::from_millis((1000 / fps.min(12) as u64).max(80));

    let (stop_tx, mut stop_rx) = oneshot::channel::<()>();
    {
        if let Ok(mut guard) = manager.live_stream.lock() {
            if let Some(mut old) = guard.take() {
                if let Some(tx) = old.stop_tx.take() {
                    let _ = tx.send(());
                }
            }
            *guard = Some(ActiveLiveStream {
                session_id: session_id.clone(),
                stop_tx: Some(stop_tx),
            });
        }
    }

    let _ = app
        .notification()
        .builder()
        .title("已开启 Famila 实时画面")
        .body("远端设备页面正在查看当前屏幕（按 Ctrl+Alt+Shift+Esc 可立即断开）")
        .show();

    tauri::async_runtime::spawn(async move {
        if wants_h264 {
            let (ws_stop_tx, ws_stop_rx) = oneshot::channel::<()>();
            let fwd = tauri::async_runtime::spawn(async move {
                let _ = stop_rx.await;
                let _ = ws_stop_tx.send(());
            });
            let ws_res = crate::video_stream::run_h264_ws_session(
                Arc::clone(&manager),
                token.clone(),
                session_id.clone(),
                fps,
                max_dim,
                bitrate_kbps,
                monitor_index as u32,
                ws_stop_rx,
            )
            .await;
            fwd.abort();
            if ws_res.is_ok() {
                if let Ok(mut guard) = manager.live_stream.lock() {
                    if guard.as_ref().map(|s| s.session_id.as_str()) == Some(session_id.as_str()) {
                        *guard = None;
                    }
                }
                return;
            }
            // If direct WS handshake failed, fall back cleanly to MJPEG loop with a fresh dummy stop_rx
            let (_tx, fallback_rx) = oneshot::channel::<()>();
            stop_rx = fallback_rx;
        }

        let started_at = Instant::now();
        let max_duration = Duration::from_secs(600);
        let mut last_hash: u64 = 0;
        let mut last_sent = Instant::now() - Duration::from_secs(10);
        let mut consecutive_errors: u32 = 0;
        let frame_url = format!("{TRUSTED_ORIGIN}/api/devices/live-frame");

        loop {
            if started_at.elapsed() >= max_duration || !manager.is_enabled() {
                break;
            }
            if stop_rx.try_recv().is_ok() {
                break;
            }

            let front: ActiveWindowInfo = tokio::task::spawn_blocking(query_frontmost_window_os)
                .await
                .ok()
                .flatten()
                .unwrap_or_default();
            let privacy = manager.current_privacy();
            let blocked = matches_blacklist(&front.app_name, &front.window_title, &privacy).is_some();

            let resp = if blocked {
                last_hash = 0;
                last_sent = Instant::now();
                client
                    .post(&frame_url)
                    .header("Authorization", format!("Bearer {token}"))
                    .header("Content-Type", "application/octet-stream")
                    .query(&[
                        ("sessionId", session_id.as_str()),
                        ("blocked", "1"),
                        ("app", "隐私保护中"),
                    ])
                    .body(Vec::<u8>::new())
                    .timeout(Duration::from_secs(6))
                    .send()
                    .await
            } else {
                let cap = tokio::task::spawn_blocking(move || capture_screen_fast_jpeg(max_dim, quality)).await;
                match cap {
                    Ok(Ok((bytes, w, h, hash))) => {
                        let unchanged = hash == last_hash && last_sent.elapsed() < Duration::from_millis(2200);
                        if unchanged {
                            tokio::select! {
                                _ = &mut stop_rx => break,
                                _ = manager.live_frame_kick.notified() => continue,
                                _ = tokio::time::sleep(frame_interval) => continue,
                            }
                        }
                        last_hash = hash;
                        last_sent = Instant::now();
                        let w_str = w.to_string();
                        let h_str = h.to_string();
                        let app_clean: String = front.app_name.chars().take(60).collect();
                        let title_clean: String = front.window_title.chars().take(80).collect();
                        client
                            .post(&frame_url)
                            .header("Authorization", format!("Bearer {token}"))
                            .header("Content-Type", "image/jpeg")
                            .query(&[
                                ("sessionId", session_id.as_str()),
                                ("w", w_str.as_str()),
                                ("h", h_str.as_str()),
                                ("app", app_clean.as_str()),
                                ("title", title_clean.as_str()),
                            ])
                            .body(bytes)
                            .timeout(Duration::from_secs(8))
                            .send()
                            .await
                    }
                    _ => {
                        tokio::select! {
                            _ = &mut stop_rx => break,
                            _ = tokio::time::sleep(Duration::from_millis(500)) => continue,
                        }
                    }
                }
            };

            match resp {
                Ok(r) => {
                    let code = r.status().as_u16();
                    if code == 401 || code == 404 || code == 410 {
                        break;
                    }
                    if r.status().is_success() {
                        consecutive_errors = 0;
                    } else {
                        consecutive_errors += 1;
                    }
                }
                Err(_) => {
                    consecutive_errors += 1;
                }
            }

            if consecutive_errors >= 8 {
                break;
            }

            tokio::select! {
                _ = &mut stop_rx => break,
                _ = manager.live_frame_kick.notified() => {}
                _ = tokio::time::sleep(frame_interval) => {}
            }
        }

        if let Ok(mut guard) = manager.live_stream.lock() {
            if guard.as_ref().map(|s| s.session_id.as_str()) == Some(session_id.as_str()) {
                *guard = None;
            }
        }
    });
}
