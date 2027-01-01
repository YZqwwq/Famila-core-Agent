use serde::{Deserialize, Serialize};
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiElementInfo {
    #[serde(rename = "ref")]
    pub ref_id: u32,
    pub role: String,
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty", default)]
    pub value: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub px: i32,
    pub py: i32,
    pub monitor_index: usize,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowEntry {
    pub hwnd: u64,
    pub title: String,
    pub app: String,
    pub minimized: bool,
    pub active: bool,
    pub monitor_index: usize,
}

static LAST_UI_CACHE: OnceLock<Mutex<Vec<UiElementInfo>>> = OnceLock::new();

fn ui_cache() -> &'static Mutex<Vec<UiElementInfo>> {
    LAST_UI_CACHE.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn lookup_cached_ui_ref(ref_id: u32) -> Option<UiElementInfo> {
    ui_cache()
        .lock()
        .ok()
        .and_then(|list| list.iter().find(|e| e.ref_id == ref_id).cloned())
}

#[cfg(target_os = "windows")]
fn find_monitor_for_point(
    monitors: &[crate::desktop_control::MonitorInfo],
    px: i32,
    py: i32,
) -> usize {
    for m in monitors {
        if px >= m.left && px < m.left + m.width && py >= m.top && py < m.top + m.height {
            return m.index;
        }
    }
    0
}

#[cfg(target_os = "windows")]
pub fn list_open_windows() -> Vec<WindowEntry> {
    use std::ffi::c_void;
    use std::ptr;

    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const GWL_EXSTYLE: i32 = -20;
    const WS_EX_TOOLWINDOW: i32 = 0x00000080;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(
            lpfn: extern "system" fn(isize, isize) -> i32,
            lparam: isize,
        ) -> i32;
        fn IsWindowVisible(hwnd: isize) -> i32;
        fn IsIconic(hwnd: isize) -> i32;
        fn GetForegroundWindow() -> isize;
        fn GetWindowTextW(hwnd: isize, lp_string: *mut u16, n_max_count: i32) -> i32;
        fn GetWindowLongW(hwnd: isize, n_index: i32) -> i32;
        fn GetWindowRect(hwnd: isize, lp_rect: *mut Rect) -> i32;
        fn GetWindowThreadProcessId(hwnd: isize, lpdw_process_id: *mut u32) -> u32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn QueryFullProcessImageNameW(
            hprocess: *mut c_void,
            flags: u32,
            exe_name: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn CloseHandle(h: *mut c_void) -> i32;
    }

    struct EnumCtx {
        fg: isize,
        monitors: Vec<crate::desktop_control::MonitorInfo>,
        out: Vec<WindowEntry>,
    }

    extern "system" fn enum_cb(hwnd: isize, lparam: isize) -> i32 {
        let ctx = unsafe { &mut *(lparam as *mut EnumCtx) };
        if ctx.out.len() >= 28 {
            return 0;
        }
        unsafe {
            if IsWindowVisible(hwnd) == 0 {
                return 1;
            }
            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
            if (ex & WS_EX_TOOLWINDOW) != 0 {
                return 1;
            }
            let mut tbuf = [0u16; 256];
            let tlen = GetWindowTextW(hwnd, tbuf.as_mut_ptr(), tbuf.len() as i32);
            if tlen <= 0 {
                return 1;
            }
            let title = String::from_utf16_lossy(&tbuf[..tlen as usize]).trim().to_string();
            if title.is_empty() || title == "Program Manager" {
                return 1;
            }

            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            let mut app = String::new();
            if pid != 0 {
                let hp = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if !hp.is_null() {
                    let mut pbuf = [0u16; 512];
                    let mut plen = pbuf.len() as u32;
                    if QueryFullProcessImageNameW(hp, 0, pbuf.as_mut_ptr(), &mut plen) != 0 && plen > 0 {
                        let full = String::from_utf16_lossy(&pbuf[..plen as usize]);
                        if let Some(stem) = std::path::Path::new(&full).file_stem().and_then(|s| s.to_str()) {
                            app = stem.to_string();
                        }
                    }
                    CloseHandle(hp);
                }
            }

            let mut rc = Rect::default();
            let mon_idx = if GetWindowRect(hwnd, &mut rc) != 0 {
                let cx = (rc.left + rc.right) / 2;
                let cy = (rc.top + rc.bottom) / 2;
                find_monitor_for_point(&ctx.monitors, cx, cy)
            } else {
                0
            };

            let _ = ptr::null::<u8>();
            ctx.out.push(WindowEntry {
                hwnd: hwnd as u64,
                title: title.chars().take(90).collect(),
                app: app.chars().take(48).collect(),
                minimized: IsIconic(hwnd) != 0,
                active: hwnd == ctx.fg,
                monitor_index: mon_idx,
            });
        }
        1
    }

    let mut ctx = EnumCtx {
        fg: unsafe { GetForegroundWindow() },
        monitors: crate::desktop_control::enumerate_monitors(),
        out: Vec::new(),
    };
    unsafe {
        EnumWindows(enum_cb, (&mut ctx as *mut EnumCtx) as isize);
    }
    ctx.out
}

#[cfg(not(target_os = "windows"))]
pub fn list_open_windows() -> Vec<WindowEntry> {
    Vec::new()
}

#[cfg(target_os = "windows")]
pub fn focus_window_by_query(query: &str, hwnd_opt: Option<u64>) -> Result<String, String> {
    const SW_RESTORE: i32 = 9;
    const SW_SHOW: i32 = 5;

    #[link(name = "user32")]
    extern "system" {
        fn ShowWindow(hwnd: isize, cmd_show: i32) -> i32;
        fn IsIconic(hwnd: isize) -> i32;
        fn BringWindowToTop(hwnd: isize) -> i32;
        fn SetForegroundWindow(hwnd: isize) -> i32;
        fn AllowSetForegroundWindow(pid: u32) -> i32;
    }

    let wins = list_open_windows();
    let q = query.trim().to_ascii_lowercase();
    let target = if let Some(h) = hwnd_opt {
        wins.into_iter().find(|w| w.hwnd == h)
    } else if !q.is_empty() {
        wins.iter()
            .find(|w| w.title.to_ascii_lowercase().contains(&q) || w.app.to_ascii_lowercase().contains(&q))
            .cloned()
    } else {
        None
    };

    let Some(win) = target else {
        return Err(format!("未找到匹配窗口「{}」", query.trim()));
    };

    let hwnd = win.hwnd as isize;
    unsafe {
        let _ = AllowSetForegroundWindow(0xFFFF_FFFF);
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        } else {
            ShowWindow(hwnd, SW_SHOW);
        }
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
    }
    Ok(format!("{} ({})", win.title, win.app))
}

#[cfg(not(target_os = "windows"))]
pub fn focus_window_by_query(_query: &str, _hwnd_opt: Option<u64>) -> Result<String, String> {
    Err("当前系统暂不支持窗口置顶切换".to_string())
}

#[cfg(target_os = "windows")]
pub fn open_shell_target(target: &str) -> Result<String, String> {
    use std::ptr;

    const SW_SHOWNORMAL: i32 = 1;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    let clean = target.trim();
    if clean.is_empty() {
        return Err("缺少要打开的应用或链接".to_string());
    }
    let op: Vec<u16> = "open\0".encode_utf16().collect();
    let file: Vec<u16> = clean.encode_utf16().chain(std::iter::once(0)).collect();
    let res = unsafe { ShellExecuteW(0, op.as_ptr(), file.as_ptr(), ptr::null(), ptr::null(), SW_SHOWNORMAL) };
    if res <= 32 {
        return Err(format!("启动失败（代码 {res}）：{clean}"));
    }
    Ok(clean.to_string())
}

#[cfg(not(target_os = "windows"))]
pub fn open_shell_target(_target: &str) -> Result<String, String> {
    Err("当前系统暂不支持快捷打开应用或链接".to_string())
}

#[cfg(target_os = "windows")]
pub fn read_clipboard_text() -> Result<String, String> {
    use std::ffi::c_void;

    const CF_UNICODETEXT: u32 = 13;

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(hwnd_new_owner: isize) -> i32;
        fn CloseClipboard() -> i32;
        fn GetClipboardData(u_format: u32) -> *mut c_void;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalLock(hmem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(hmem: *mut c_void) -> i32;
    }

    unsafe {
        if OpenClipboard(0) == 0 {
            return Err("剪贴板正被其他程序占用".to_string());
        }
        let hdata = GetClipboardData(CF_UNICODETEXT);
        if hdata.is_null() {
            CloseClipboard();
            return Ok(String::new());
        }
        let ptr = GlobalLock(hdata) as *const u16;
        if ptr.is_null() {
            CloseClipboard();
            return Ok(String::new());
        }
        let mut len = 0usize;
        while len < 16384 && *ptr.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        let text = String::from_utf16_lossy(slice);
        GlobalUnlock(hdata);
        CloseClipboard();
        Ok(text.chars().take(8000).collect())
    }
}

#[cfg(not(target_os = "windows"))]
pub fn read_clipboard_text() -> Result<String, String> {
    Err("当前系统暂不支持剪贴板读取".to_string())
}

#[cfg(target_os = "windows")]
pub fn write_clipboard_text(text: &str) -> Result<(), String> {
    use std::ffi::c_void;
    use std::ptr;

    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(hwnd_new_owner: isize) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(u_format: u32, hmem: *mut c_void) -> *mut c_void;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalAlloc(u_flags: u32, dw_bytes: usize) -> *mut c_void;
        fn GlobalLock(hmem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(hmem: *mut c_void) -> i32;
        fn GlobalFree(hmem: *mut c_void) -> *mut c_void;
    }

    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let byte_len = wide.len() * 2;
    unsafe {
        let mut opened = false;
        for _ in 0..4 {
            if OpenClipboard(0) != 0 {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(12));
        }
        if !opened {
            return Err("无法打开剪贴板".to_string());
        }
        EmptyClipboard();
        let hmem = GlobalAlloc(GMEM_MOVEABLE, byte_len);
        if hmem.is_null() {
            CloseClipboard();
            return Err("分配剪贴板内存失败".to_string());
        }
        let dst = GlobalLock(hmem) as *mut u16;
        if dst.is_null() {
            GlobalFree(hmem);
            CloseClipboard();
            return Err("锁定剪贴板内存失败".to_string());
        }
        ptr::copy_nonoverlapping(wide.as_ptr(), dst, wide.len());
        GlobalUnlock(hmem);
        if SetClipboardData(CF_UNICODETEXT, hmem).is_null() {
            GlobalFree(hmem);
            CloseClipboard();
            return Err("写入剪贴板失败".to_string());
        }
        CloseClipboard();
        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
pub fn write_clipboard_text(_text: &str) -> Result<(), String> {
    Err("当前系统暂不支持剪贴板写入".to_string())
}

#[cfg(target_os = "windows")]
fn control_type_label(id: i32) -> Option<&'static str> {
    match id {
        50000 => Some("Button"),
        50002 => Some("CheckBox"),
        50003 => Some("ComboBox"),
        50004 => Some("Edit"),
        50005 => Some("Hyperlink"),
        50007 => Some("ListItem"),
        50011 => Some("MenuItem"),
        50013 => Some("RadioButton"),
        50015 => Some("Slider"),
        50019 => Some("TabItem"),
        50020 => Some("Text"),
        50024 => Some("TreeItem"),
        50029 => Some("DataItem"),
        50030 => Some("Document"),
        50031 => Some("SplitButton"),
        _ => None,
    }
}

#[cfg(target_os = "windows")]
pub fn scan_foreground_ui_elements(monitor_index: usize, max_elements: usize) -> Vec<UiElementInfo> {
    use std::collections::VecDeque;
    use std::time::{Duration, Instant};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement,
    };

    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> isize;
    }

    let monitors = crate::desktop_control::enumerate_monitors();
    let target_mon = monitors
        .get(monitor_index)
        .or_else(|| monitors.first())
        .cloned();
    let Some(mon) = target_mon else {
        return Vec::new();
    };

    let fg = unsafe { GetForegroundWindow() };
    if fg == 0 {
        return Vec::new();
    }

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }

    let automation: IUIAutomation = match unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) } {
        Ok(a) => a,
        Err(_) => return Vec::new(),
    };

    let root: IUIAutomationElement = match unsafe { automation.ElementFromHandle(HWND(fg as *mut _)) } {
        Ok(el) => el,
        Err(_) => return Vec::new(),
    };

    let walker = match unsafe { automation.ControlViewWalker() } {
        Ok(w) => w,
        Err(_) => return Vec::new(),
    };

    let limit = max_elements.clamp(10, 100);
    let started = Instant::now();
    let deadline = Duration::from_millis(140);
    let mut queue: VecDeque<(IUIAutomationElement, u8)> = VecDeque::new();
    queue.push_back((root, 0));

    let mut visited = 0usize;
    let mut results: Vec<UiElementInfo> = Vec::new();
    let mut next_ref = 1u32;

    while let Some((el, depth)) = queue.pop_front() {
        if visited >= 650 || results.len() >= limit || started.elapsed() >= deadline {
            break;
        }
        visited += 1;

        let ct_id = unsafe { el.CurrentControlType().map(|c| c.0).unwrap_or(0) };
        let is_offscreen = unsafe { el.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(false) };
        let is_enabled = unsafe { el.CurrentIsEnabled().map(|b| b.as_bool()).unwrap_or(true) };

        if !is_offscreen && is_enabled {
            if let Some(role) = control_type_label(ct_id) {
                let raw_name = unsafe { el.CurrentName().map(|b| b.to_string()).unwrap_or_default() };
                let name = raw_name.trim().replace('\n', " ").replace('\r', "");
                let keep = match role {
                    "Edit" | "ComboBox" | "Document" | "Slider" => true,
                    "Text" => false, // keep tree concise; interactive controls only
                    _ => !name.is_empty(),
                };
                if keep {
                    if let Ok(rc) = unsafe { el.CurrentBoundingRectangle() } {
                        let rw = rc.right - rc.left;
                        let rh = rc.bottom - rc.top;
                        if rw >= 6 && rh >= 6 && rw <= mon.width && rh <= mon.height {
                            let cx = rc.left + rw / 2;
                            let cy = rc.top + rh / 2;
                            // Keep elements inside target monitor bounds
                            if cx >= mon.left
                                && cx < mon.left + mon.width
                                && cy >= mon.top
                                && cy < mon.top + mon.height
                            {
                                let nx = ((cx - mon.left) as f64 / mon.width.max(1) as f64).clamp(0.0, 1.0);
                                let ny = ((cy - mon.top) as f64 / mon.height.max(1) as f64).clamp(0.0, 1.0);
                                let nw = (rw as f64 / mon.width.max(1) as f64).clamp(0.0, 1.0);
                                let nh = (rh as f64 / mon.height.max(1) as f64).clamp(0.0, 1.0);
                                // Avoid near-duplicate overlapping refs with identical name & center
                                let dup = results.iter().any(|prev| {
                                    (prev.px - cx).abs() <= 4
                                        && (prev.py - cy).abs() <= 4
                                        && prev.role == role
                                });
                                if !dup {
                                    results.push(UiElementInfo {
                                        ref_id: next_ref,
                                        role: role.to_string(),
                                        name: name.chars().take(60).collect(),
                                        value: String::new(),
                                        x: (nx * 1000.0).round() / 1000.0,
                                        y: (ny * 1000.0).round() / 1000.0,
                                        w: (nw * 1000.0).round() / 1000.0,
                                        h: (nh * 1000.0).round() / 1000.0,
                                        px: cx,
                                        py: cy,
                                        monitor_index: mon.index,
                                    });
                                    next_ref += 1;
                                }
                            }
                        }
                    }
                }
            }
        }

        if depth < 10 && visited < 650 {
            if let Ok(mut child) = unsafe { walker.GetFirstChildElement(&el) } {
                let mut sib_count = 0usize;
                loop {
                    queue.push_back((child.clone(), depth + 1));
                    sib_count += 1;
                    if sib_count >= 48 || queue.len() >= 800 {
                        break;
                    }
                    match unsafe { walker.GetNextSiblingElement(&child) } {
                        Ok(next) => child = next,
                        Err(_) => break,
                    }
                }
            }
        }
    }

    if let Ok(mut cache) = ui_cache().lock() {
        *cache = results.clone();
    }
    results
}

#[cfg(not(target_os = "windows"))]
pub fn scan_foreground_ui_elements(_monitor_index: usize, _max_elements: usize) -> Vec<UiElementInfo> {
    Vec::new()
}
