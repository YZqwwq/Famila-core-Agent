mod desktop_control;
mod local_codex;
mod remote_screen;
mod ui_automation;
mod video_stream;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use local_codex::{LocalCodexManager, LocalCodexStatus};
use remote_screen::{spawn_remote_screen_worker, RemoteScreenManager, RemoteScreenStatus};
use serde::Serialize;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
#[cfg(target_os = "macos")]
use tauri::menu::{Menu, PredefinedMenuItem};
use tauri::menu::{MenuBuilder, MenuItem, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::UpdaterExt;

pub(crate) const TRUSTED_ORIGIN: &str = "https://famila.taliaterritory.com";
const MAX_TEXT_BYTES: usize = 64 * 1024;
const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
const MAX_FILES_PER_PICK: usize = 4;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveWindowInfo {
    pub app_name: String,
    pub window_title: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopInfo {
    pub platform: String,
    pub version: String,
    pub always_on_top: bool,
    pub last_active_window: ActiveWindowInfo,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub available: bool,
    pub current_version: String,
    pub version: String,
    pub notes: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureResult {
    pub cancelled: bool,
    pub mime: String,
    pub base64: String,
    pub bytes: usize,
    pub active_window: ActiveWindowInfo,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFilePayload {
    pub kind: String, // "text" | "image" | "error"
    pub name: String,
    pub mime: String,
    pub text: String,
    pub base64: String,
    pub bytes: usize,
    pub truncated: bool,
    pub error: String,
}

struct TrayMenuHandles {
    pet_toggle: MenuItem<tauri::Wry>,
    remote_screen: MenuItem<tauri::Wry>,
    remote_control: MenuItem<tauri::Wry>,
    codex_toggle: MenuItem<tauri::Wry>,
    codex_mode: MenuItem<tauri::Wry>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetStatus {
    pub enabled: bool,
    pub visible: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickState {
    pub pinned: bool,
    pub visible: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetScreenBounds {
    pub work_x: f64,
    pub work_y: f64,
    pub work_width: f64,
    pub work_height: f64,
    pub win_x: f64,
    pub win_y: f64,
    pub win_width: f64,
    pub win_height: f64,
}

struct DesktopState {
    quitting: AtomicBool,
    always_on_top: AtomicBool,
    pet_enabled: AtomicBool,
    pet_fullscreen_hidden: AtomicBool,
    pet_drawer_open: AtomicBool,
    pet_pending_open_input: AtomicBool,
    quick_pinned: AtomicBool,
    quick_capturing: AtomicBool,
    quick_shown_ms: std::sync::atomic::AtomicU64,
    last_external_window: Mutex<ActiveWindowInfo>,
    tray_handles: Mutex<Option<TrayMenuHandles>>,
}

impl Default for DesktopState {
    fn default() -> Self {
        Self {
            quitting: AtomicBool::new(false),
            always_on_top: AtomicBool::new(false),
            pet_enabled: AtomicBool::new(false),
            pet_fullscreen_hidden: AtomicBool::new(false),
            pet_drawer_open: AtomicBool::new(false),
            pet_pending_open_input: AtomicBool::new(false),
            quick_pinned: AtomicBool::new(false),
            quick_capturing: AtomicBool::new(false),
            quick_shown_ms: std::sync::atomic::AtomicU64::new(0),
            last_external_window: Mutex::new(ActiveWindowInfo::default()),
            tray_handles: Mutex::new(None),
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn sync_tray_labels(app: &AppHandle) {
    let state = app.state::<Arc<DesktopState>>();
    let remote = app.state::<Arc<RemoteScreenManager>>();
    let codex = app.state::<Arc<LocalCodexManager>>();
    if let Ok(guard) = state.tray_handles.lock() {
        if let Some(ref h) = *guard {
            let _ = h.pet_toggle.set_text(if state.pet_enabled.load(Ordering::Relaxed) {
                "✓ 像素桌宠：已开启"
            } else {
                "○ 像素桌宠：已关闭"
            });
            let _ = h.remote_screen.set_text(if remote.is_enabled() {
                "✓ 允许看屏幕：已开启"
            } else {
                "○ 允许看屏幕：已关闭"
            });
            let _ = h.remote_control.set_text(if remote.is_control_enabled() {
                "✓ 允许操作电脑：已开启 (Ctrl+Alt+Shift+Esc 急停)"
            } else {
                "○ 允许操作电脑：已关闭"
            });
            let _ = h.codex_toggle.set_text(if codex.is_enabled() {
                "✓ 本地编程助手 (Codex)：已开启"
            } else {
                "○ 本地编程助手 (Codex)：已关闭"
            });
            let _ = h.codex_mode.set_text(if codex.is_write_allowed() {
                "✎ 权限：允许修改文件"
            } else {
                "👁 权限：仅查看分析（安全）"
            });
        }
    };
}

fn assert_trusted_window(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|e| e.to_string())?;
    let s = url.as_str();
    if s.starts_with(TRUSTED_ORIGIN) {
        Ok(())
    } else {
        Err("Untrusted origin".to_string())
    }
}

fn is_self_app(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower == "famila" || lower == "famila-desktop" || lower == "famila desktop"
}

#[cfg(target_os = "macos")]
pub(crate) fn query_frontmost_window_os() -> Option<ActiveWindowInfo> {
    let script = r#"
        tell application "System Events"
            set frontApp to first application process whose frontmost is true
            set appName to name of frontApp
            set winTitle to ""
            try
                set winTitle to name of front window of frontApp
            end try
            return appName & "|||" & winTitle
        end tell
    "#;
    let output = std::process::Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(script)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let mut parts = raw.splitn(2, "|||");
    let app_name = parts.next().unwrap_or("").trim().to_string();
    let window_title = parts.next().unwrap_or("").trim().to_string();
    if app_name.is_empty() {
        return None;
    }
    Some(ActiveWindowInfo {
        app_name,
        window_title,
    })
}

#[cfg(target_os = "windows")]
pub(crate) fn query_frontmost_window_os() -> Option<ActiveWindowInfo> {
    use std::ffi::c_void;

    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> *mut c_void;
        fn GetWindowTextW(hwnd: *mut c_void, lp_string: *mut u16, n_max_count: i32) -> i32;
        fn GetWindowThreadProcessId(hwnd: *mut c_void, lpdw_process_id: *mut u32) -> u32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> *mut c_void;
        fn QueryFullProcessImageNameW(
            h_process: *mut c_void,
            dw_flags: u32,
            lp_exe_name: *mut u16,
            lpdw_size: *mut u32,
        ) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }
        let mut title_buf = [0u16; 512];
        let title_len = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
        let window_title = if title_len > 0 {
            String::from_utf16_lossy(&title_buf[..title_len as usize]).trim().to_string()
        } else {
            String::new()
        };

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let mut app_name = String::new();
        if pid != 0 {
            let hproc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if !hproc.is_null() {
                let mut path_buf = [0u16; 512];
                let mut size = path_buf.len() as u32;
                if QueryFullProcessImageNameW(hproc, 0, path_buf.as_mut_ptr(), &mut size) != 0 && size > 0 {
                    let full = String::from_utf16_lossy(&path_buf[..size as usize]);
                    if let Some(stem) = Path::new(&full).file_stem().and_then(|s| s.to_str()) {
                        app_name = stem.trim().to_string();
                    }
                }
                CloseHandle(hproc);
            }
        }
        if app_name.is_empty() && window_title.is_empty() {
            return None;
        }
        Some(ActiveWindowInfo {
            app_name: if app_name.is_empty() { "Desktop".to_string() } else { app_name },
            window_title,
        })
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub(crate) fn query_frontmost_window_os() -> Option<ActiveWindowInfo> {
    None
}

fn temp_capture_path() -> PathBuf {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    std::env::temp_dir().join(format!("famila-shot-{}-{}.jpg", std::process::id(), ts))
}

#[cfg(target_os = "macos")]
pub(crate) fn capture_screen_bytes(interactive: bool) -> Result<Option<(Vec<u8>, &'static str)>, String> {
    let path = temp_capture_path();
    let mut cmd = std::process::Command::new("/usr/sbin/screencapture");
    if interactive {
        cmd.arg("-i");
    }
    cmd.arg("-t").arg("jpg").arg("-x").arg(&path);
    let status = cmd
        .status()
        .map_err(|e| format!("无法调用系统截屏：{e}"))?;
    if !path.exists() {
        // User pressed Esc in interactive mode, or screen recording permission was denied.
        return Ok(None);
    }
    // Downscale Retina screenshots to max 1600px JPEG (~150-250KB) for fast IPC & upload.
    let _ = std::process::Command::new("/usr/bin/sips")
        .args(["-Z", "1600", "-s", "format", "jpeg", "-s", "formatOptions", "82"])
        .arg(&path)
        .output();
    let bytes = fs::read(&path).map_err(|e| format!("读取截屏失败：{e}"))?;
    let _ = fs::remove_file(&path);
    if !status.success() || bytes.is_empty() {
        return Ok(None);
    }
    Ok(Some((bytes, "image/jpeg")))
}

#[cfg(target_os = "windows")]
pub(crate) fn capture_screen_bytes(_interactive: bool) -> Result<Option<(Vec<u8>, &'static str)>, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let path = temp_capture_path();
    let escaped = path.to_string_lossy().replace('\'', "''");
    let ps = format!(
        r#"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$raw = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$g = [System.Drawing.Graphics]::FromImage($raw)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$g.Dispose()
$maxDim = [Math]::Max($raw.Width, $raw.Height)
if ($maxDim -gt 1600) {{
  $scale = 1600.0 / $maxDim
  $nw = [Math]::Max(1, [int][Math]::Round($raw.Width * $scale))
  $nh = [Math]::Max(1, [int][Math]::Round($raw.Height * $scale))
  $out = New-Object System.Drawing.Bitmap $nw, $nh
  $g2 = [System.Drawing.Graphics]::FromImage($out)
  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g2.DrawImage($raw, 0, 0, $nw, $nh)
  $g2.Dispose()
  $raw.Dispose()
}} else {{
  $out = $raw
}}
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object {{ $_.MimeType -eq 'image/jpeg' }} | Select-Object -First 1
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]82)
$out.Save('{escaped}', $codec, $ep)
$out.Dispose()
"#
    );
    let status = std::process::Command::new("powershell.exe")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &ps])
        .status()
        .map_err(|e| format!("无法调用系统截屏：{e}"))?;
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(&path).map_err(|e| format!("读取截屏失败：{e}"))?;
    let _ = fs::remove_file(&path);
    if !status.success() || bytes.is_empty() {
        return Ok(None);
    }
    Ok(Some((bytes, "image/jpeg")))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub(crate) fn capture_screen_bytes(_interactive: bool) -> Result<Option<(Vec<u8>, &'static str)>, String> {
    Err("当前系统暂不支持内置截屏".to_string())
}

fn show_and_focus_main(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        let focused = win.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = win.hide();
        } else {
            show_and_focus_main(app);
        }
    }
}

fn detect_image_mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

fn read_single_local_file(path: &Path) -> LocalFilePayload {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("unnamed")
        .to_string();

    let meta = match fs::metadata(path) {
        Ok(m) if m.is_file() => m,
        _ => {
            return LocalFilePayload {
                kind: "error".into(),
                name,
                mime: String::new(),
                text: String::new(),
                base64: String::new(),
                bytes: 0,
                truncated: false,
                error: "仅支持读取普通文件".into(),
            }
        }
    };
    let total_bytes = meta.len() as usize;

    if let Some(mime) = detect_image_mime(path) {
        if total_bytes > MAX_IMAGE_BYTES {
            return LocalFilePayload {
                kind: "error".into(),
                name,
                mime: mime.into(),
                text: String::new(),
                base64: String::new(),
                bytes: total_bytes,
                truncated: false,
                error: "图片体积超过 10 MB 上限".into(),
            };
        }
        return match fs::read(path) {
            Ok(data) => LocalFilePayload {
                kind: "image".into(),
                name,
                mime: mime.into(),
                text: String::new(),
                base64: BASE64.encode(&data),
                bytes: data.len(),
                truncated: false,
                error: String::new(),
            },
            Err(e) => LocalFilePayload {
                kind: "error".into(),
                name,
                mime: mime.into(),
                text: String::new(),
                base64: String::new(),
                bytes: 0,
                truncated: false,
                error: format!("读取图片失败：{e}"),
            },
        };
    }

    // Read up to MAX_TEXT_BYTES + 1 to detect truncation without loading giant files into RAM.
    let mut buf = Vec::with_capacity(total_bytes.min(MAX_TEXT_BYTES + 1));
    match File::open(path).and_then(|f| f.take((MAX_TEXT_BYTES + 1) as u64).read_to_end(&mut buf)) {
        Ok(_) => {
            let check_len = buf.len().min(2048);
            if buf[..check_len].contains(&0) {
                return LocalFilePayload {
                    kind: "error".into(),
                    name,
                    mime: "application/octet-stream".into(),
                    text: String::new(),
                    base64: String::new(),
                    bytes: total_bytes,
                    truncated: false,
                    error: "暂不支持直接读取二进制文件，请选文本/代码/文档或图片".into(),
                };
            }
            let truncated = buf.len() > MAX_TEXT_BYTES || total_bytes > MAX_TEXT_BYTES;
            if buf.len() > MAX_TEXT_BYTES {
                buf.truncate(MAX_TEXT_BYTES);
            }
            let text = String::from_utf8_lossy(&buf).into_owned();
            LocalFilePayload {
                kind: "text".into(),
                name,
                mime: "text/plain".into(),
                text,
                base64: String::new(),
                bytes: total_bytes,
                truncated,
                error: String::new(),
            }
        }
        Err(e) => LocalFilePayload {
            kind: "error".into(),
            name,
            mime: String::new(),
            text: String::new(),
            base64: String::new(),
            bytes: 0,
            truncated: false,
            error: format!("读取文件失败：{e}"),
        },
    }
}

fn reload_webview_from_origin(window: &WebviewWindow) -> Result<(), String> {
    let current = window.url().ok().map(|u| u.to_string()).unwrap_or_default();
    if !current.starts_with(TRUSTED_ORIGIN) {
        let target: tauri::Url = TRUSTED_ORIGIN
            .parse()
            .map_err(|e| format!("无法解析远端地址：{e}"))?;
        return window
            .navigate(target)
            .map_err(|e| format!("跳转远端页面失败：{e}"));
    }
    #[cfg(target_os = "macos")]
    {
        window
            .with_webview(|platform_wv| unsafe {
                let ptr = platform_wv.inner() as *const objc2_web_kit::WKWebView;
                if let Some(wv) = ptr.as_ref() {
                    let _ = wv.reloadFromOrigin();
                }
            })
            .map_err(|e| format!("刷新页面失败：{e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        window
            .reload()
            .map_err(|e| format!("刷新页面失败：{e}"))
    }
}

fn reload_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = reload_webview_from_origin(&win);
    }
}

pub(crate) fn trigger_update_check_silent(app: &AppHandle, show_native_notice: bool) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Ok(info) = check_update_inner(&handle).await {
            if info.available {
                let ver = info.version.clone();
                let notes = info.notes.clone();
                let _ = handle.emit("famila-update-available", info);
                if show_native_notice {
                    let body = if notes.trim().is_empty() {
                        format!("新版本 v{ver} 已发布，点击 Famila 左下角即可一键升级。")
                    } else {
                        format!("v{ver}：{notes}（点击 Famila 左下角一键升级）")
                    };
                    let _ = handle
                        .notification()
                        .builder()
                        .title(format!("发现 Famila 新版本 v{ver}"))
                        .body(body)
                        .show();
                }
            }
        }
    });
}

fn trigger_update_check(app: &AppHandle) {
    show_and_focus_main(app);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        match check_update_inner(&handle).await {
            Ok(info) if info.available => {
                let _ = handle.emit("famila-update-available", info);
            }
            Ok(info) => {
                let _ = handle.emit(
                    "famila-update-status",
                    format!("当前已是最新桌面版 v{}", info.current_version),
                );
            }
            Err(err) => {
                let _ = handle.emit("famila-update-status", err);
            }
        }
    });
}

#[tauri::command]
fn get_remote_screen_status(
    window: WebviewWindow,
    remote: State<'_, Arc<RemoteScreenManager>>,
) -> Result<RemoteScreenStatus, String> {
    assert_trusted_window(&window)?;
    Ok(remote.status())
}

#[tauri::command]
fn configure_remote_screen(
    window: WebviewWindow,
    remote: State<'_, Arc<RemoteScreenManager>>,
    device_id: String,
    device_token: String,
    device_name: Option<String>,
) -> Result<RemoteScreenStatus, String> {
    assert_trusted_window(&window)?;
    Ok(remote.configure(device_id, device_token, device_name))
}

#[tauri::command]
fn set_remote_screen_enabled(
    window: WebviewWindow,
    app: AppHandle,
    remote: State<'_, Arc<RemoteScreenManager>>,
    enabled: bool,
) -> Result<RemoteScreenStatus, String> {
    assert_trusted_window(&window)?;
    let status = remote.set_enabled(enabled);
    sync_tray_labels(&app);
    let _ = app.emit("famila-remote-screen-changed", status.clone());
    Ok(status)
}

#[tauri::command]
fn set_remote_control_enabled(
    window: WebviewWindow,
    app: AppHandle,
    remote: State<'_, Arc<RemoteScreenManager>>,
    enabled: bool,
) -> Result<RemoteScreenStatus, String> {
    assert_trusted_window(&window)?;
    let status = remote.set_control_enabled(enabled);
    sync_tray_labels(&app);
    let _ = app.emit("famila-remote-control-changed", status.clone());
    Ok(status)
}

#[tauri::command]
fn get_local_codex_status(
    window: WebviewWindow,
    codex: State<'_, Arc<LocalCodexManager>>,
) -> Result<LocalCodexStatus, String> {
    assert_trusted_window(&window)?;
    Ok(codex.status())
}

#[tauri::command]
fn set_local_codex_enabled(
    window: WebviewWindow,
    app: AppHandle,
    codex: State<'_, Arc<LocalCodexManager>>,
    remote: State<'_, Arc<RemoteScreenManager>>,
    enabled: bool,
) -> Result<LocalCodexStatus, String> {
    assert_trusted_window(&window)?;
    let status = codex.set_enabled(enabled);
    remote.wake_worker();
    sync_tray_labels(&app);
    let _ = app.emit("famila-local-codex-changed", status.clone());
    Ok(status)
}

#[tauri::command]
fn set_local_codex_write_allowed(
    window: WebviewWindow,
    app: AppHandle,
    codex: State<'_, Arc<LocalCodexManager>>,
    remote: State<'_, Arc<RemoteScreenManager>>,
    allowed: bool,
) -> Result<LocalCodexStatus, String> {
    assert_trusted_window(&window)?;
    let status = codex.set_write_allowed(allowed);
    remote.wake_worker();
    sync_tray_labels(&app);
    let _ = app.emit("famila-local-codex-changed", status.clone());
    Ok(status)
}

#[tauri::command]
async fn pick_local_codex_workspace(
    window: WebviewWindow,
    app: AppHandle,
    codex: State<'_, Arc<LocalCodexManager>>,
    remote: State<'_, Arc<RemoteScreenManager>>,
) -> Result<LocalCodexStatus, String> {
    assert_trusted_window(&window)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("选择允许 Famila 本地编程助手操作的工作文件夹")
        .pick_folder(move |folder| {
            let _ = tx.send(folder);
        });
    let picked = rx.await.map_err(|_| "目录选择已取消".to_string())?;
    let Some(fp) = picked else {
        return Ok(codex.status());
    };
    let path = fp.into_path().map_err(|e| format!("无法读取目录路径：{e}"))?;
    let (_alias, status) = codex.add_workspace_path(&path)?;
    remote.wake_worker();
    sync_tray_labels(&app);
    let _ = app.emit("famila-local-codex-changed", status.clone());
    Ok(status)
}

#[tauri::command]
fn remove_local_codex_workspace(
    window: WebviewWindow,
    app: AppHandle,
    codex: State<'_, Arc<LocalCodexManager>>,
    remote: State<'_, Arc<RemoteScreenManager>>,
    alias: String,
) -> Result<LocalCodexStatus, String> {
    assert_trusted_window(&window)?;
    let status = codex.remove_workspace(&alias);
    remote.wake_worker();
    sync_tray_labels(&app);
    let _ = app.emit("famila-local-codex-changed", status.clone());
    Ok(status)
}

#[tauri::command]
fn cancel_local_codex_job(
    window: WebviewWindow,
    app: AppHandle,
    codex: State<'_, Arc<LocalCodexManager>>,
    remote: State<'_, Arc<RemoteScreenManager>>,
) -> Result<LocalCodexStatus, String> {
    assert_trusted_window(&window)?;
    let _ = codex.cancel_active_job(None);
    remote.wake_worker();
    let status = codex.status();
    let _ = app.emit("famila-local-codex-changed", status.clone());
    Ok(status)
}

#[cfg(target_os = "windows")]
fn is_foreground_fullscreen() -> bool {
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }

    const MONITOR_DEFAULTTONEAREST: u32 = 2;

    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> *mut c_void;
        fn GetWindowRect(hwnd: *mut c_void, lp_rect: *mut Rect) -> i32;
        fn GetClassNameW(hwnd: *mut c_void, lp_class_name: *mut u16, n_max_count: i32) -> i32;
        fn MonitorFromWindow(hwnd: *mut c_void, dw_flags: u32) -> *mut c_void;
        fn GetMonitorInfoW(hmonitor: *mut c_void, lpmi: *mut MonitorInfo) -> i32;
    }

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return false;
        }
        let mut cls_buf = [0u16; 128];
        let cls_len = GetClassNameW(hwnd, cls_buf.as_mut_ptr(), cls_buf.len() as i32);
        if cls_len > 0 {
            let cls = String::from_utf16_lossy(&cls_buf[..cls_len as usize]);
            if matches!(cls.as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd") {
                return false;
            }
        }
        if let Some(info) = query_frontmost_window_os() {
            if is_self_app(&info.app_name) {
                return false;
            }
        }
        let mut wrect = Rect::default();
        if GetWindowRect(hwnd, &mut wrect) == 0 {
            return false;
        }
        let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if hmon.is_null() {
            return false;
        }
        let mut mi = MonitorInfo {
            cb_size: std::mem::size_of::<MonitorInfo>() as u32,
            rc_monitor: Rect::default(),
            rc_work: Rect::default(),
            dw_flags: 0,
        };
        if GetMonitorInfoW(hmon, &mut mi) == 0 {
            return false;
        }
        let mr = mi.rc_monitor;
        (wrect.right - wrect.left) >= (mr.right - mr.left)
            && (wrect.bottom - wrect.top) >= (mr.bottom - mr.top)
            && wrect.left <= mr.left
            && wrect.top <= mr.top
    }
}

#[cfg(not(target_os = "windows"))]
fn is_foreground_fullscreen() -> bool {
    false
}

#[cfg(target_os = "windows")]
fn primary_work_area_logical(app: &AppHandle) -> (f64, f64, f64, f64) {
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }

    const MONITOR_DEFAULTTOPRIMARY: u32 = 1;

    #[link(name = "user32")]
    extern "system" {
        fn MonitorFromWindow(hwnd: *mut c_void, dw_flags: u32) -> *mut c_void;
        fn GetMonitorInfoW(hmonitor: *mut c_void, lpmi: *mut MonitorInfo) -> i32;
    }

    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor().max(0.5))
        .unwrap_or(1.0);
    unsafe {
        let hmon = MonitorFromWindow(std::ptr::null_mut(), MONITOR_DEFAULTTOPRIMARY);
        if !hmon.is_null() {
            let mut mi = MonitorInfo {
                cb_size: std::mem::size_of::<MonitorInfo>() as u32,
                rc_monitor: Rect::default(),
                rc_work: Rect::default(),
                dw_flags: 0,
            };
            if GetMonitorInfoW(hmon, &mut mi) != 0 {
                let w = mi.rc_work;
                let ww = (w.right - w.left).max(640) as f64 / scale;
                let wh = (w.bottom - w.top).max(400) as f64 / scale;
                return (w.left as f64 / scale, w.top as f64 / scale, ww, wh);
            }
        }
    }
    (0.0, 0.0, 1440.0, 860.0)
}

#[cfg(not(target_os = "windows"))]
fn primary_work_area_logical(app: &AppHandle) -> (f64, f64, f64, f64) {
    if let Ok(Some(mon)) = app.primary_monitor() {
        let scale = mon.scale_factor().max(0.5);
        let mw = mon.size().width as f64 / scale;
        let mh = (mon.size().height as f64 / scale - 48.0).max(400.0);
        let mx = mon.position().x as f64 / scale;
        let my = mon.position().y as f64 / scale;
        return (mx, my, mw, mh);
    }
    (0.0, 0.0, 1440.0, 860.0)
}

fn ensure_pet_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(win) = app.get_webview_window("pet") {
        return Ok(win);
    }
    let url = format!("{TRUSTED_ORIGIN}/pet")
        .parse()
        .map_err(|e| format!("Invalid pet URL: {e}"))?;
    let (wx, wy, ww, wh) = primary_work_area_logical(app);
    let pet_w = 184.0;
    let pet_h = 192.0;
    let px = (wx + ww - pet_w - 28.0).max(wx + 12.0);
    let py = (wy + wh - pet_h + 8.0).max(wy + 12.0);
    tauri::WebviewWindowBuilder::new(app, "pet", tauri::WebviewUrl::External(url))
        .title("Famila 桌宠")
        .inner_size(pet_w, pet_h)
        .position(px, py)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(true)
        .build()
        .map_err(|e| format!("无法创建桌宠窗口：{e}"))
}

fn ensure_quick_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(win) = app.get_webview_window("quick") {
        return Ok(win);
    }
    let url = format!("{TRUSTED_ORIGIN}/quick")
        .parse()
        .map_err(|e| format!("Invalid quick URL: {e}"))?;
    let (wx, wy, ww, wh) = primary_work_area_logical(app);
    let qw = 660.0;
    let qh = 136.0;
    let qx = wx + ((ww - qw) / 2.0).max(16.0);
    let qy = wy + (wh * 0.20).clamp(64.0, 220.0);
    tauri::WebviewWindowBuilder::new(app, "quick", tauri::WebviewUrl::External(url))
        .title("Famila 快捷输入")
        .inner_size(qw, qh)
        .position(qx, qy)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .build()
        .map_err(|e| format!("无法创建快捷输入窗口：{e}"))
}

fn show_quick_bar(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<Arc<DesktopState>>();
    let win = ensure_quick_window(app)?;
    let (wx, wy, ww, wh) = primary_work_area_logical(app);
    let qw = 660.0;
    let qx = wx + ((ww - qw) / 2.0).max(16.0);
    let qy = wy + (wh * 0.20).clamp(64.0, 220.0);
    let _ = win.set_position(tauri::LogicalPosition::new(qx, qy));
    let _ = win.set_always_on_top(true);
    state.quick_shown_ms.store(now_ms(), Ordering::Relaxed);
    let _ = win.show();
    let _ = win.set_focus();
    let _ = win.emit("famila-quick-focus", ());
    Ok(())
}

fn toggle_quick_bar(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("quick") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
            return;
        }
    }
    let _ = show_quick_bar(app);
}

#[tauri::command]
fn open_quick_bar(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    assert_trusted_window(&window)?;
    show_quick_bar(&app)
}

#[tauri::command]
fn hide_quick_bar(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    assert_trusted_window(&window)?;
    if let Some(win) = app.get_webview_window("quick") {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
fn set_quick_window_height(window: WebviewWindow, height: f64) -> Result<(), String> {
    assert_trusted_window(&window)?;
    if window.label() != "quick" {
        return Ok(());
    }
    let h = height.clamp(104.0, 480.0);
    let _ = window.set_size(tauri::LogicalSize::new(660.0, h));
    Ok(())
}

#[tauri::command]
fn set_quick_pinned(
    window: WebviewWindow,
    state: State<'_, Arc<DesktopState>>,
    pinned: bool,
) -> Result<bool, String> {
    assert_trusted_window(&window)?;
    state.quick_pinned.store(pinned, Ordering::Relaxed);
    Ok(pinned)
}

#[tauri::command]
fn set_quick_busy(
    window: WebviewWindow,
    state: State<'_, Arc<DesktopState>>,
    busy: bool,
) -> Result<(), String> {
    assert_trusted_window(&window)?;
    state.quick_capturing.store(busy, Ordering::Relaxed);
    if !busy {
        state.quick_shown_ms.store(now_ms(), Ordering::Relaxed);
    }
    Ok(())
}

fn quit_app_cleanly(app: &AppHandle) {
    let state = app.state::<Arc<DesktopState>>();
    if state.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    let remote = app.state::<Arc<RemoteScreenManager>>();
    let codex = app.state::<Arc<LocalCodexManager>>();
    remote.stop_live_stream(None);
    let _ = codex.cancel_active_job(None);
    let _ = app.global_shortcut().unregister_all();
    if let Some(tray) = app.remove_tray_by_id("main-tray") {
        let _ = tray.set_visible(false);
    }
    for (_, win) in app.webview_windows() {
        let _ = win.hide();
        let _ = win.close();
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        // Unwind out of Win32 TrackPopupMenu callback before requesting app exit.
        std::thread::sleep(Duration::from_millis(80));
        handle.exit(0);
        // Hard fallback: prevent WebView2 COM / blocking worker teardown from leaving a zombie process.
        std::thread::sleep(Duration::from_millis(550));
        std::process::exit(0);
    });
}

#[tauri::command]
fn get_quick_state(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, Arc<DesktopState>>,
) -> Result<QuickState, String> {
    assert_trusted_window(&window)?;
    let visible = app
        .get_webview_window("quick")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    Ok(QuickState {
        pinned: state.quick_pinned.load(Ordering::Relaxed),
        visible,
    })
}

#[tauri::command]
fn get_pet_screen_bounds(window: WebviewWindow, app: AppHandle) -> Result<PetScreenBounds, String> {
    assert_trusted_window(&window)?;
    let (wx, wy, ww, wh) = primary_work_area_logical(&app);
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let (win_x, win_y) = window
        .outer_position()
        .map(|p| (p.x as f64 / scale, p.y as f64 / scale))
        .unwrap_or((wx + ww - 212.0, wy + wh - 184.0));
    let (win_w, win_h) = window
        .outer_size()
        .map(|s| (s.width as f64 / scale, s.height as f64 / scale))
        .unwrap_or((184.0, 192.0));
    Ok(PetScreenBounds {
        work_x: wx,
        work_y: wy,
        work_width: ww,
        work_height: wh,
        win_x,
        win_y,
        win_width: win_w,
        win_height: win_h,
    })
}

#[tauri::command]
fn set_pet_position(window: WebviewWindow, x: f64, y: f64) -> Result<(), String> {
    assert_trusted_window(&window)?;
    if window.label() != "pet" {
        return Ok(());
    }
    let _ = window.set_position(tauri::LogicalPosition::new(x, y));
    Ok(())
}

fn apply_pet_mode(app: &AppHandle, enabled: bool) -> Result<PetStatus, String> {
    let state = app.state::<Arc<DesktopState>>();
    state.pet_enabled.store(enabled, Ordering::Relaxed);
    state.pet_fullscreen_hidden.store(false, Ordering::Relaxed);
    let visible = if enabled {
        let win = ensure_pet_window(app)?;
        let _ = win.set_always_on_top(true);
        let _ = win.show();
        true
    } else {
        state.pet_drawer_open.store(false, Ordering::Relaxed);
        state.pet_pending_open_input.store(false, Ordering::Relaxed);
        if let Some(win) = app.get_webview_window("pet") {
            let _ = win.hide();
        }
        false
    };
    sync_tray_labels(app);
    let status = PetStatus { enabled, visible };
    let _ = app.emit("famila-pet-changed", status.clone());
    Ok(status)
}

#[tauri::command]
fn consume_pet_pending_input(window: WebviewWindow, state: State<'_, Arc<DesktopState>>) -> Result<bool, String> {
    assert_trusted_window(&window)?;
    Ok(state.pet_pending_open_input.swap(false, Ordering::Relaxed))
}

#[tauri::command]
fn get_pet_status(window: WebviewWindow, app: AppHandle, state: State<'_, Arc<DesktopState>>) -> Result<PetStatus, String> {
    assert_trusted_window(&window)?;
    let enabled = state.pet_enabled.load(Ordering::Relaxed);
    let visible = app
        .get_webview_window("pet")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    Ok(PetStatus { enabled, visible })
}

#[tauri::command]
fn set_pet_mode(window: WebviewWindow, app: AppHandle, enabled: bool) -> Result<PetStatus, String> {
    assert_trusted_window(&window)?;
    apply_pet_mode(&app, enabled)
}

#[tauri::command]
fn toggle_pet_mode(window: WebviewWindow, app: AppHandle, state: State<'_, Arc<DesktopState>>) -> Result<PetStatus, String> {
    assert_trusted_window(&window)?;
    let next = !state.pet_enabled.load(Ordering::Relaxed);
    apply_pet_mode(&app, next)
}

#[tauri::command]
fn show_main_window(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    assert_trusted_window(&window)?;
    show_and_focus_main(&app);
    Ok(())
}

#[tauri::command]
fn start_pet_drag(window: WebviewWindow) -> Result<(), String> {
    assert_trusted_window(&window)?;
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_pet_window_size(
    window: WebviewWindow,
    state: State<'_, Arc<DesktopState>>,
    expanded: bool,
) -> Result<(), String> {
    assert_trusted_window(&window)?;
    if window.label() != "pet" {
        return Ok(());
    }
    state.pet_drawer_open.store(expanded, Ordering::Relaxed);
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let old_pos = window
        .outer_position()
        .map(|p| (p.x as f64 / scale, p.y as f64 / scale))
        .unwrap_or((100.0, 100.0));
    let old_size = window
        .outer_size()
        .map(|s| (s.width as f64 / scale, s.height as f64 / scale))
        .unwrap_or((240.0, 270.0));
    let (new_w, new_h) = if expanded { (340.0, 420.0) } else { (240.0, 270.0) };
    let new_x = (old_pos.0 + old_size.0 - new_w).max(8.0);
    let new_y = (old_pos.1 + old_size.1 - new_h).max(8.0);
    let _ = window.set_size(tauri::LogicalSize::new(new_w, new_h));
    let _ = window.set_position(tauri::LogicalPosition::new(new_x, new_y));
    if expanded {
        let _ = window.set_focus();
    }
    Ok(())
}

#[tauri::command]
fn reload_window(window: WebviewWindow, _hard: Option<bool>) -> Result<(), String> {
    assert_trusted_window(&window)?;
    reload_webview_from_origin(&window)
}

#[tauri::command]
fn get_desktop_info(window: WebviewWindow, state: State<'_, Arc<DesktopState>>) -> Result<DesktopInfo, String> {
    assert_trusted_window(&window)?;
    let last = state
        .last_external_window
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    Ok(DesktopInfo {
        platform: std::env::consts::OS.to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        always_on_top: state.always_on_top.load(Ordering::Relaxed),
        last_active_window: last,
    })
}

#[tauri::command]
fn set_always_on_top(
    window: WebviewWindow,
    state: State<'_, Arc<DesktopState>>,
    enabled: bool,
) -> Result<bool, String> {
    assert_trusted_window(&window)?;
    window.set_always_on_top(enabled).map_err(|e| e.to_string())?;
    state.always_on_top.store(enabled, Ordering::Relaxed);
    Ok(enabled)
}

#[tauri::command]
fn notify_message(window: WebviewWindow, app: AppHandle, title: String, body: String) -> Result<(), String> {
    assert_trusted_window(&window)?;
    let clean_title = if title.trim().is_empty() {
        "Famila".to_string()
    } else {
        title.trim().chars().take(48).collect()
    };
    let clean_body: String = body.trim().chars().take(180).collect();
    if clean_body.is_empty() {
        return Ok(());
    }
    app.notification()
        .builder()
        .title(&clean_title)
        .body(&clean_body)
        .show()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_active_window(window: WebviewWindow, state: State<'_, Arc<DesktopState>>) -> Result<ActiveWindowInfo, String> {
    assert_trusted_window(&window)?;
    if let Some(cur) = query_frontmost_window_os() {
        if !is_self_app(&cur.app_name) {
            if let Ok(mut guard) = state.last_external_window.lock() {
                *guard = cur.clone();
            }
            return Ok(cur);
        }
    }
    Ok(state
        .last_external_window
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default())
}

#[tauri::command]
async fn capture_screenshot(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, Arc<DesktopState>>,
    mode: String,
) -> Result<CaptureResult, String> {
    assert_trusted_window(&window)?;
    let interactive = mode != "full";
    let was_visible = window.is_visible().unwrap_or(true);
    let active_window = state
        .last_external_window
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();

    // Hide our own window briefly during full-screen or area capture so we capture the user's real workspace.
    let is_quick = window.label() == "quick";
    if is_quick {
        state.quick_capturing.store(true, Ordering::Relaxed);
    }
    if was_visible {
        let _ = window.hide();
        tokio::time::sleep(Duration::from_millis(180)).await;
    }

    let shot = tokio::task::spawn_blocking(move || capture_screen_bytes(interactive))
        .await
        .map_err(|e| e.to_string())??;

    if was_visible {
        if window.label() == "pet" || is_quick {
            if is_quick {
                state.quick_shown_ms.store(now_ms(), Ordering::Relaxed);
            }
            let _ = window.show();
            let _ = window.set_focus();
        } else {
            show_and_focus_main(&app);
        }
    }
    if is_quick {
        let state_clone = Arc::clone(state.inner());
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            state_clone.quick_capturing.store(false, Ordering::Relaxed);
        });
    }

    match shot {
        Some((bytes, mime)) => Ok(CaptureResult {
            cancelled: false,
            mime: mime.to_string(),
            base64: BASE64.encode(&bytes),
            bytes: bytes.len(),
            active_window,
        }),
        None => Ok(CaptureResult {
            cancelled: true,
            mime: String::new(),
            base64: String::new(),
            bytes: 0,
            active_window,
        }),
    }
}

async fn check_update_inner(app: &AppHandle) -> Result<UpdateCheckResult, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let updater = app.updater().map_err(|e| format!("更新模块初始化失败：{e}"))?;
    match updater.check().await.map_err(|e| format!("检查更新失败：{e}"))? {
        Some(update) => Ok(UpdateCheckResult {
            available: true,
            current_version: current,
            version: update.version.clone(),
            notes: update.body.clone().unwrap_or_default(),
        }),
        None => Ok(UpdateCheckResult {
            available: false,
            current_version: current,
            version: String::new(),
            notes: String::new(),
        }),
    }
}

#[tauri::command]
async fn check_desktop_update(window: WebviewWindow, app: AppHandle) -> Result<UpdateCheckResult, String> {
    assert_trusted_window(&window)?;
    check_update_inner(&app).await
}

#[tauri::command]
async fn install_desktop_update(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    assert_trusted_window(&window)?;
    let updater = app.updater().map_err(|e| format!("更新模块初始化失败：{e}"))?;
    let Some(update) = updater.check().await.map_err(|e| format!("检查更新失败：{e}"))? else {
        return Err("当前已是最新版本".to_string());
    };
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| format!("安装更新失败：{e}"))?;
    let state = app.state::<Arc<DesktopState>>();
    state.quitting.store(true, Ordering::SeqCst);
    let remote = app.state::<Arc<RemoteScreenManager>>();
    let codex = app.state::<Arc<LocalCodexManager>>();
    remote.stop_live_stream(None);
    let _ = codex.cancel_active_job(None);
    let _ = app.global_shortcut().unregister_all();
    if let Some(tray) = app.remove_tray_by_id("main-tray") {
        let _ = tray.set_visible(false);
    }
    app.restart();
}

#[tauri::command]
async fn pick_local_files(window: WebviewWindow, app: AppHandle) -> Result<Vec<LocalFilePayload>, String> {
    assert_trusted_window(&window)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("选择要发给 Famila 的本地文件或图片")
        .pick_files(move |files| {
            let _ = tx.send(files);
        });
    let picked = rx.await.map_err(|_| "文件选择已取消".to_string())?;
    let Some(paths) = picked else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for fp in paths.into_iter().take(MAX_FILES_PER_PICK) {
        if let Ok(path) = fp.into_path() {
            out.push(read_single_local_file(&path));
        }
    }
    Ok(out)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shared_state = Arc::new(DesktopState::default());
    let remote_manager = Arc::new(RemoteScreenManager::new());
    let codex_manager = Arc::new(LocalCodexManager::new());

    tauri::Builder::default()
        .manage(Arc::clone(&shared_state))
        .manage(Arc::clone(&remote_manager))
        .manage(Arc::clone(&codex_manager))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    let toggle_sc = Shortcut::new(Some(Modifiers::ALT), Code::Space);
                    let pet_input_sc = Shortcut::new(Some(Modifiers::ALT), Code::Backquote);
                    let shot_sc = Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::KeyS);
                    let shot_sc_ctrl = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyS);
                    let kill_sc = Shortcut::new(
                        Some(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SHIFT),
                        Code::Escape,
                    );
                    if shortcut == &toggle_sc {
                        toggle_main_window(app);
                    } else if shortcut == &pet_input_sc {
                        toggle_quick_bar(app);
                    } else if shortcut == &shot_sc || shortcut == &shot_sc_ctrl {
                        let _ = app.emit("famila-quick-screenshot", ());
                    } else if shortcut == &kill_sc {
                        let remote = app.state::<Arc<RemoteScreenManager>>();
                        let status = remote.set_control_enabled(false);
                        remote.stop_live_stream(None);
                        sync_tray_labels(app);
                        let _ = app.emit("famila-remote-control-changed", status);
                        let _ = app
                            .notification()
                            .builder()
                            .title("已紧急停止远端桌面操控")
                            .body("已关闭远端键鼠操控并断开实时画面。")
                            .show();
                    }
                })
                .build(),
        )
        .setup(move |app| {
            // Native macOS application menu: preserves system Edit shortcuts (Copy/Paste/Undo/SelectAll)
            // and adds View -> Reload (Cmd+R) / Hard Reload (Cmd+Shift+R) so pressing Cmd+R always
            // fetches fresh remote state from origin without wiping login cookies.
            #[cfg(target_os = "macos")]
            {
                let app_update = MenuItem::with_id(app, "app_update", "检查桌面端更新…", true, None::<&str>)?;
                let app_quit = MenuItem::with_id(app, "app_quit", "退出 Famila", true, Some("CmdOrCtrl+Q"))?;
                let app_submenu = SubmenuBuilder::new(app, "Famila")
                    .item(&PredefinedMenuItem::about(app, Some("关于 Famila"), None)?)
                    .separator()
                    .item(&app_update)
                    .separator()
                    .item(&PredefinedMenuItem::services(app, Some("服务"))?)
                    .separator()
                    .item(&PredefinedMenuItem::hide(app, Some("隐藏 Famila"))?)
                    .item(&PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?)
                    .item(&PredefinedMenuItem::show_all(app, Some("全部显示"))?)
                    .separator()
                    .item(&app_quit)
                    .build()?;

                let edit_submenu = SubmenuBuilder::new(app, "编辑")
                    .item(&PredefinedMenuItem::undo(app, Some("撤销"))?)
                    .item(&PredefinedMenuItem::redo(app, Some("重做"))?)
                    .separator()
                    .item(&PredefinedMenuItem::cut(app, Some("剪切"))?)
                    .item(&PredefinedMenuItem::copy(app, Some("拷贝"))?)
                    .item(&PredefinedMenuItem::paste(app, Some("粘贴"))?)
                    .item(&PredefinedMenuItem::select_all(app, Some("全选"))?)
                    .build()?;

                let view_reload = MenuItem::with_id(app, "app_reload", "重新加载远端页面", true, Some("CmdOrCtrl+R"))?;
                let view_hard_reload = MenuItem::with_id(app, "app_hard_reload", "强制刷新（忽略缓存）", true, Some("CmdOrCtrl+Shift+R"))?;
                let view_submenu = SubmenuBuilder::new(app, "视图")
                    .item(&view_reload)
                    .item(&view_hard_reload)
                    .separator()
                    .item(&PredefinedMenuItem::fullscreen(app, Some("进入全屏幕"))?)
                    .build()?;

                let window_submenu = SubmenuBuilder::new(app, "窗口")
                    .item(&PredefinedMenuItem::minimize(app, Some("最小化"))?)
                    .item(&PredefinedMenuItem::maximize(app, Some("缩放"))?)
                    .separator()
                    .item(&PredefinedMenuItem::close_window(app, Some("关闭窗口"))?)
                    .build()?;

                let app_menu = Menu::with_items(app, &[&app_submenu, &edit_submenu, &view_submenu, &window_submenu])?;
                app.set_menu(app_menu)?;
            }

            // Initialize remote screen & local Codex managers and start background poll daemon.
            remote_manager.init_from_app(app.handle());
            codex_manager.init_from_app(app.handle());
            spawn_remote_screen_worker(
                app.handle().clone(),
                Arc::clone(&remote_manager),
                Arc::clone(&codex_manager),
            );

            // System Tray / Menu Bar
            let remote_label = if remote_manager.is_enabled() {
                "✓ 允许看屏幕：已开启"
            } else {
                "○ 允许看屏幕：已关闭"
            };
            let remote_ctrl_label = if remote_manager.is_control_enabled() {
                "✓ 允许操作电脑：已开启 (Ctrl+Alt+Shift+Esc 急停)"
            } else {
                "○ 允许操作电脑：已关闭"
            };
            let codex_toggle_label = if codex_manager.is_enabled() {
                "✓ 本地编程助手 (Codex)：已开启"
            } else {
                "○ 本地编程助手 (Codex)：已关闭"
            };
            let codex_mode_label = if codex_manager.is_write_allowed() {
                "✎ 权限：允许修改文件"
            } else {
                "👁 权限：仅查看分析（安全）"
            };
            let show_item = MenuItem::with_id(app, "show", "显示 / 隐藏 Famila", true, None::<&str>)?;
            let quick_item = MenuItem::with_id(app, "quick_bar", "快捷输入条 (Alt+·)", true, None::<&str>)?;
            let pet_item = MenuItem::with_id(app, "pet_mode", "○ 像素桌宠：已关闭", true, None::<&str>)?;
            let reload_item = MenuItem::with_id(app, "reload", "刷新当前页面", true, None::<&str>)?;
            let remote_item = MenuItem::with_id(app, "remote_screen", remote_label, true, None::<&str>)?;
            let remote_ctrl_item = MenuItem::with_id(app, "remote_control", remote_ctrl_label, true, None::<&str>)?;

            let codex_toggle_item = MenuItem::with_id(app, "codex_toggle", codex_toggle_label, true, None::<&str>)?;
            let codex_mode_item = MenuItem::with_id(app, "codex_mode", codex_mode_label, true, None::<&str>)?;
            let codex_add_ws_item = MenuItem::with_id(app, "codex_add_ws", "＋ 选择工作文件夹…", true, None::<&str>)?;
            let codex_clear_ws_item = MenuItem::with_id(app, "codex_clear_ws", "✕ 清空工作文件夹", true, None::<&str>)?;
            let codex_cancel_item = MenuItem::with_id(app, "codex_cancel", "■ 停止当前任务", true, None::<&str>)?;
            let codex_submenu = SubmenuBuilder::new(app, "本地编程助手 (Codex)")
                .item(&codex_toggle_item)
                .item(&codex_mode_item)
                .separator()
                .item(&codex_add_ws_item)
                .item(&codex_clear_ws_item)
                .separator()
                .item(&codex_cancel_item)
                .build()?;

            if let Ok(mut guard) = shared_state.tray_handles.lock() {
                *guard = Some(TrayMenuHandles {
                    pet_toggle: pet_item.clone(),
                    remote_screen: remote_item.clone(),
                    remote_control: remote_ctrl_item.clone(),
                    codex_toggle: codex_toggle_item.clone(),
                    codex_mode: codex_mode_item.clone(),
                });
            }

            let shot_item = MenuItem::with_id(app, "shot", "一键截屏发给 Famila", true, None::<&str>)?;
            let pin_item = MenuItem::with_id(app, "pin", "切换窗口置顶", true, None::<&str>)?;
            let update_item = MenuItem::with_id(app, "update", "检查桌面端更新", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 Famila", true, None::<&str>)?;
            let menu = MenuBuilder::new(app)
                .item(&show_item)
                .item(&quick_item)
                .item(&pet_item)
                .item(&reload_item)
                .item(&remote_item)
                .item(&remote_ctrl_item)
                .item(&codex_submenu)
                .item(&shot_item)
                .item(&pin_item)
                .item(&update_item)
                .item(&quit_item)
                .build()?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .menu(&menu)
                .tooltip("Famila 桌面伴侣")
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "show" => toggle_main_window(app),
                    "quick_bar" => toggle_quick_bar(app),
                    "pet_mode" => {
                        let state = app.state::<Arc<DesktopState>>();
                        let next = !state.pet_enabled.load(Ordering::Relaxed);
                        let _ = apply_pet_mode(app, next);
                    }
                    "reload" => {
                        show_and_focus_main(app);
                        reload_main_window(app);
                    }
                    "remote_screen" => {
                        let remote = app.state::<Arc<RemoteScreenManager>>();
                        let next = !remote.is_enabled();
                        let status = remote.set_enabled(next);
                        sync_tray_labels(app);
                        let _ = app.emit("famila-remote-screen-changed", status);
                    }
                    "remote_control" => {
                        let remote = app.state::<Arc<RemoteScreenManager>>();
                        let next = !remote.is_control_enabled();
                        let status = remote.set_control_enabled(next);
                        sync_tray_labels(app);
                        let _ = app.emit("famila-remote-control-changed", status);
                    }
                    "codex_toggle" => {
                        let codex = app.state::<Arc<LocalCodexManager>>();
                        let remote = app.state::<Arc<RemoteScreenManager>>();
                        let next = !codex.is_enabled();
                        let status = codex.set_enabled(next);
                        remote.wake_worker();
                        sync_tray_labels(app);
                        let _ = app.emit("famila-local-codex-changed", status);
                    }
                    "codex_mode" => {
                        let codex = app.state::<Arc<LocalCodexManager>>();
                        let remote = app.state::<Arc<RemoteScreenManager>>();
                        let next = !codex.is_write_allowed();
                        let status = codex.set_write_allowed(next);
                        remote.wake_worker();
                        sync_tray_labels(app);
                        let _ = app.emit("famila-local-codex-changed", status);
                    }
                    "codex_add_ws" => {
                        let app_handle = app.clone();
                        app.dialog()
                            .file()
                            .set_title("选择允许 Famila 本地编程助手操作的工作文件夹")
                            .pick_folder(move |folder| {
                                let Some(fp) = folder else { return };
                                let Ok(path) = fp.into_path() else { return };
                                let codex = app_handle.state::<Arc<LocalCodexManager>>();
                                let remote = app_handle.state::<Arc<RemoteScreenManager>>();
                                match codex.add_workspace_path(&path) {
                                    Ok((alias, status)) => {
                                        remote.wake_worker();
                                        sync_tray_labels(&app_handle);
                                        let _ = app_handle.emit("famila-local-codex-changed", status);
                                        let _ = app_handle
                                            .notification()
                                            .builder()
                                            .title("已添加工作文件夹")
                                            .body(format!("文件夹「{alias}」已授权并同步给 Famila"))
                                            .show();
                                    }
                                    Err(err) => {
                                        let _ = app_handle
                                            .notification()
                                            .builder()
                                            .title("添加文件夹失败")
                                            .body(err)
                                            .show();
                                    }
                                }
                            });
                    }
                    "codex_clear_ws" => {
                        let codex = app.state::<Arc<LocalCodexManager>>();
                        let remote = app.state::<Arc<RemoteScreenManager>>();
                        let status = codex.clear_workspaces();
                        remote.wake_worker();
                        sync_tray_labels(app);
                        let _ = app.emit("famila-local-codex-changed", status);
                        let _ = app
                            .notification()
                            .builder()
                            .title("已清空工作文件夹")
                            .body("Famila 将无法在本机启动新的编程助手任务。")
                            .show();
                    }
                    "codex_cancel" => {
                        let codex = app.state::<Arc<LocalCodexManager>>();
                        let remote = app.state::<Arc<RemoteScreenManager>>();
                        let cancelled = codex.cancel_active_job(None);
                        remote.wake_worker();
                        let _ = app.emit("famila-local-codex-changed", codex.status());
                        let body = if cancelled.is_some() {
                            "已发送终止信号并停止当前本地 Codex 任务。"
                        } else {
                            "当前没有正在运行的本地 Codex 任务。"
                        };
                        let _ = app
                            .notification()
                            .builder()
                            .title("本地 Codex 停止控制")
                            .body(body)
                            .show();
                    }
                    "shot" => {
                        let _ = app.emit("famila-quick-screenshot", ());
                    }
                    "pin" => {
                        let state = app.state::<Arc<DesktopState>>();
                        let next = !state.always_on_top.load(Ordering::Relaxed);
                        if let Some(win) = app.get_webview_window("main") {
                            if win.set_always_on_top(next).is_ok() {
                                state.always_on_top.store(next, Ordering::Relaxed);
                                let _ = app.emit("famila-pin-changed", next);
                            }
                        }
                    }
                    "update" => trigger_update_check(app),
                    "quit" => quit_app_cleanly(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app)?;

            // Register global hotkeys cleanly (ignore if another app already claimed the hotkey).
            let _ = app
                .global_shortcut()
                .register(Shortcut::new(Some(Modifiers::ALT), Code::Space));
            let _ = app
                .global_shortcut()
                .register(Shortcut::new(Some(Modifiers::ALT), Code::Backquote));
            let _ = app.global_shortcut().register(Shortcut::new(
                Some(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SHIFT),
                Code::Escape,
            ));
            #[cfg(target_os = "macos")]
            let _ = app
                .global_shortcut()
                .register(Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::KeyS));
            #[cfg(not(target_os = "macos"))]
            let _ = app
                .global_shortcut()
                .register(Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyS));

            // Quietly check for a desktop update once on startup (no pop-up unless an update exists).
            let startup_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(5)).await;
                trigger_update_check_silent(&startup_handle, true);
            });

            // Auto-hide desktop pet during fullscreen games / videos and restore cleanly after exit.
            let pet_watch_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    let state = pet_watch_handle.state::<Arc<DesktopState>>();
                    if !state.pet_enabled.load(Ordering::Relaxed) {
                        continue;
                    }
                    let fullscreen = is_foreground_fullscreen();
                    let was_hidden = state.pet_fullscreen_hidden.load(Ordering::Relaxed);
                    let drawer_open = state.pet_drawer_open.load(Ordering::Relaxed);
                    if fullscreen && !was_hidden && !drawer_open {
                        if let Some(win) = pet_watch_handle.get_webview_window("pet") {
                            let _ = win.hide();
                            state.pet_fullscreen_hidden.store(true, Ordering::Relaxed);
                        }
                    } else if (!fullscreen || drawer_open) && was_hidden {
                        if let Some(win) = pet_watch_handle.get_webview_window("pet") {
                            let _ = win.show();
                            state.pet_fullscreen_hidden.store(false, Ordering::Relaxed);
                        }
                    }
                }
            });

            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "app_reload" | "app_hard_reload" => reload_main_window(app),
            "app_update" => trigger_update_check(app),
            "app_quit" => quit_app_cleanly(app),
            _ => {}
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                let state = window.state::<Arc<DesktopState>>();
                if !state.quitting.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                    if window.label() == "pet" {
                        state.pet_enabled.store(false, Ordering::Relaxed);
                        state.pet_drawer_open.store(false, Ordering::Relaxed);
                        state.pet_pending_open_input.store(false, Ordering::Relaxed);
                        sync_tray_labels(window.app_handle());
                        let _ = window.app_handle().emit("famila-pet-changed", PetStatus { enabled: false, visible: false });
                    }
                }
            }
            WindowEvent::Focused(false) => {
                let state = Arc::clone(window.state::<Arc<DesktopState>>().inner());
                if window.label() == "quick" {
                    let elapsed = now_ms().saturating_sub(state.quick_shown_ms.load(Ordering::Relaxed));
                    if elapsed > 240
                        && !state.quick_pinned.load(Ordering::Relaxed)
                        && !state.quick_capturing.load(Ordering::Relaxed)
                    {
                        let _ = window.hide();
                    }
                    return;
                }
                // Capture the external app the user just switched to (event-driven, zero polling overhead).
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(350));
                    if let Some(info) = query_frontmost_window_os() {
                        if !is_self_app(&info.app_name) {
                            if let Ok(mut guard) = state.last_external_window.lock() {
                                *guard = info;
                            }
                        }
                    }
                });
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            get_desktop_info,
            set_always_on_top,
            notify_message,
            get_active_window,
            capture_screenshot,
            pick_local_files,
            check_desktop_update,
            install_desktop_update,
            reload_window,
            get_remote_screen_status,
            configure_remote_screen,
            set_remote_screen_enabled,
            set_remote_control_enabled,
            get_local_codex_status,
            set_local_codex_enabled,
            set_local_codex_write_allowed,
            pick_local_codex_workspace,
            remove_local_codex_workspace,
            cancel_local_codex_job,
            get_pet_status,
            set_pet_mode,
            toggle_pet_mode,
            consume_pet_pending_input,
            open_quick_bar,
            hide_quick_bar,
            set_quick_window_height,
            set_quick_pinned,
            set_quick_busy,
            get_quick_state,
            get_pet_screen_bounds,
            set_pet_position,
            show_main_window,
            set_pet_window_size,
            start_pet_drag
        ])
        .run(tauri::generate_context!())
        .expect("error while running Famila desktop shell");
}
