use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopControlAction {
    #[serde(rename = "type")]
    pub action_type: String,
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    #[serde(default)]
    pub to_x: Option<f64>,
    #[serde(default)]
    pub to_y: Option<f64>,
    #[serde(default)]
    pub button: Option<String>,
    #[serde(default)]
    pub double: Option<bool>,
    #[serde(default)]
    pub count: Option<u32>,
    #[serde(default)]
    pub interval_ms: Option<u64>,
    #[serde(default, alias = "ref")]
    pub ref_id: Option<u32>,
    #[serde(default)]
    pub delta_x: Option<i32>,
    #[serde(default)]
    pub delta_y: Option<i32>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub keys: Option<Vec<String>>,
    #[serde(default)]
    pub ms: Option<u64>,
    #[serde(default)]
    pub window_title: Option<String>,
    #[serde(default)]
    pub app_name: Option<String>,
    #[serde(default)]
    pub hwnd: Option<u64>,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub restore_clipboard: Option<bool>,
}

#[derive(Clone, Debug, Default)]
pub struct ControlExecOutput {
    pub executed: usize,
    pub clipboard_text: Option<String>,
    pub notes: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub index: usize,
    pub name: String,
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
    pub primary: bool,
}

#[cfg(target_os = "windows")]
pub fn enumerate_monitors() -> Vec<MonitorInfo> {
    use std::ffi::c_void;
    use std::ptr;

    const MONITORINFOF_PRIMARY: u32 = 1;
    const SM_CXSCREEN: i32 = 0;
    const SM_CYSCREEN: i32 = 1;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct WinMonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn EnumDisplayMonitors(
            hdc: *mut c_void,
            lprc_clip: *const Rect,
            lpfn_enum: extern "system" fn(*mut c_void, *mut c_void, *const Rect, isize) -> i32,
            dw_data: isize,
        ) -> i32;
        fn GetMonitorInfoW(hmonitor: *mut c_void, lpmi: *mut WinMonitorInfo) -> i32;
        fn GetSystemMetrics(n_index: i32) -> i32;
    }

    extern "system" fn enum_proc(
        hmon: *mut c_void,
        _hdc: *mut c_void,
        _lprc: *const Rect,
        lparam: isize,
    ) -> i32 {
        let list = unsafe { &mut *(lparam as *mut Vec<MonitorInfo>) };
        let mut info = WinMonitorInfo {
            cb_size: std::mem::size_of::<WinMonitorInfo>() as u32,
            rc_monitor: Rect { left: 0, top: 0, right: 0, bottom: 0 },
            rc_work: Rect { left: 0, top: 0, right: 0, bottom: 0 },
            dw_flags: 0,
        };
        if unsafe { GetMonitorInfoW(hmon, &mut info) } != 0 {
            let w = (info.rc_monitor.right - info.rc_monitor.left).max(0);
            let h = (info.rc_monitor.bottom - info.rc_monitor.top).max(0);
            if w > 0 && h > 0 {
                list.push(MonitorInfo {
                    index: 0,
                    name: String::new(),
                    left: info.rc_monitor.left,
                    top: info.rc_monitor.top,
                    width: w,
                    height: h,
                    primary: (info.dw_flags & MONITORINFOF_PRIMARY) != 0,
                });
            }
        }
        1
    }

    let mut list: Vec<MonitorInfo> = Vec::new();
    unsafe {
        EnumDisplayMonitors(
            ptr::null_mut(),
            ptr::null(),
            enum_proc,
            (&mut list as *mut Vec<MonitorInfo>) as isize,
        );
    }
    if list.is_empty() {
        let w = unsafe { GetSystemMetrics(SM_CXSCREEN) };
        let h = unsafe { GetSystemMetrics(SM_CYSCREEN) };
        if w > 0 && h > 0 {
            list.push(MonitorInfo {
                index: 0,
                name: "主屏".to_string(),
                left: 0,
                top: 0,
                width: w,
                height: h,
                primary: true,
            });
        }
        return list;
    }

    list.sort_by(|a, b| {
        b.primary
            .cmp(&a.primary)
            .then_with(|| a.left.cmp(&b.left))
            .then_with(|| a.top.cmp(&b.top))
    });
    for (i, m) in list.iter_mut().enumerate() {
        m.index = i;
        m.name = if m.primary {
            "主屏".to_string()
        } else {
            format!("副屏 {}", i + 1)
        };
    }
    list
}

#[cfg(not(target_os = "windows"))]
pub fn enumerate_monitors() -> Vec<MonitorInfo> {
    Vec::new()
}

/// Fast in-memory screen capture returning JPEG bytes + a lightweight content hash
/// so live streaming skips identical frames without burning bandwidth.
#[cfg(target_os = "windows")]
pub fn capture_screen_fast_jpeg(max_dim: u32, quality: u8) -> Result<(Vec<u8>, u32, u32, u64), String> {
    capture_monitor_fast_jpeg(0, max_dim, quality)
}

#[cfg(target_os = "windows")]
pub fn capture_monitor_fast_jpeg(
    monitor_index: usize,
    max_dim: u32,
    quality: u8,
) -> Result<(Vec<u8>, u32, u32, u64), String> {
    use std::ffi::c_void;
    use std::ptr;

    const SRCCOPY: u32 = 0x00CC0020;
    const CAPTUREBLT: u32 = 0x40000000;
    const BI_RGB: u32 = 0;
    const DIB_RGB_COLORS: u32 = 0;

    #[repr(C)]
    struct BitmapInfoHeader {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[repr(C)]
    struct BitmapInfo {
        bmi_header: BitmapInfoHeader,
        bmi_colors: [u32; 3],
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetDC(hwnd: *mut c_void) -> *mut c_void;
        fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn CreateCompatibleDC(hdc: *mut c_void) -> *mut c_void;
        fn DeleteDC(hdc: *mut c_void) -> i32;
        fn CreateCompatibleBitmap(hdc: *mut c_void, cx: i32, cy: i32) -> *mut c_void;
        fn SelectObject(hdc: *mut c_void, h: *mut c_void) -> *mut c_void;
        fn DeleteObject(ho: *mut c_void) -> i32;
        fn BitBlt(
            hdc: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            hdc_src: *mut c_void,
            x1: i32,
            y1: i32,
            rop: u32,
        ) -> i32;
        fn GetDIBits(
            hdc: *mut c_void,
            hbm: *mut c_void,
            start: u32,
            c_lines: u32,
            lpv_bits: *mut c_void,
            lpbmi: *mut BitmapInfo,
            usage: u32,
        ) -> i32;
    }

    let monitors = enumerate_monitors();
    let mon = monitors
        .get(monitor_index)
        .or_else(|| monitors.first())
        .ok_or_else(|| "无法获取有效屏幕尺寸（可能已锁屏）".to_string())?;
    let (mon_left, mon_top, w, h) = (mon.left, mon.top, mon.width, mon.height);

    let (src_w, src_h, bgra) = unsafe {
        if w <= 0 || h <= 0 || w > 16384 || h > 16384 {
            return Err("无法获取有效屏幕尺寸（可能已锁屏）".to_string());
        }
        let hdc_screen = GetDC(ptr::null_mut());
        if hdc_screen.is_null() {
            return Err("无法获取屏幕句柄".to_string());
        }
        let hdc_mem = CreateCompatibleDC(hdc_screen);
        if hdc_mem.is_null() {
            ReleaseDC(ptr::null_mut(), hdc_screen);
            return Err("无法创建内存绘图上下文".to_string());
        }
        let hbm = CreateCompatibleBitmap(hdc_screen, w, h);
        if hbm.is_null() {
            DeleteDC(hdc_mem);
            ReleaseDC(ptr::null_mut(), hdc_screen);
            return Err("无法创建屏幕位图".to_string());
        }
        let old = SelectObject(hdc_mem, hbm);
        let blt_ok = BitBlt(hdc_mem, 0, 0, w, h, hdc_screen, mon_left, mon_top, SRCCOPY | CAPTUREBLT);
        if blt_ok == 0 {
            SelectObject(hdc_mem, old);
            DeleteObject(hbm);
            DeleteDC(hdc_mem);
            ReleaseDC(ptr::null_mut(), hdc_screen);
            return Err("截屏失败（可能处于锁屏或 UAC 安全桌面）".to_string());
        }

        let mut bmi = BitmapInfo {
            bmi_header: BitmapInfoHeader {
                bi_size: std::mem::size_of::<BitmapInfoHeader>() as u32,
                bi_width: w,
                bi_height: -h, // top-down DIB
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                bi_size_image: 0,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            bmi_colors: [0; 3],
        };

        let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
        let lines = GetDIBits(
            hdc_mem,
            hbm,
            0,
            h as u32,
            buf.as_mut_ptr() as *mut c_void,
            &mut bmi,
            DIB_RGB_COLORS,
        );
        SelectObject(hdc_mem, old);
        DeleteObject(hbm);
        DeleteDC(hdc_mem);
        ReleaseDC(ptr::null_mut(), hdc_screen);

        if lines == 0 {
            return Err("读取屏幕像素失败".to_string());
        }
        (w as u32, h as u32, buf)
    };

    let (dst_w, dst_h) = if src_w.max(src_h) > max_dim && max_dim >= 320 {
        let scale = (max_dim as f64) / (src_w.max(src_h) as f64);
        (
            ((src_w as f64) * scale).round().max(1.0) as u32,
            ((src_h as f64) * scale).round().max(1.0) as u32,
        )
    } else {
        (src_w, src_h)
    };

    let mut rgb = vec![0u8; (dst_w as usize) * (dst_h as usize) * 3];
    let sw = src_w as usize;
    let sh = src_h as usize;
    let dw = dst_w as usize;
    let dh = dst_h as usize;

    // Fast 2x2 box average when downscaling ~2x (e.g. 2560x1600 -> 1280x800), else bilinear-lite nearest/2x2.
    for dy in 0..dh {
        let sy0 = (dy * sh) / dh;
        let sy1 = (((dy + 1) * sh) / dh).min(sh - 1);
        for dx in 0..dw {
            let sx0 = (dx * sw) / dw;
            let sx1 = (((dx + 1) * sw) / dw).min(sw - 1);
            let i00 = (sy0 * sw + sx0) * 4;
            let i10 = (sy0 * sw + sx1) * 4;
            let i01 = (sy1 * sw + sx0) * 4;
            let i11 = (sy1 * sw + sx1) * 4;
            let out = (dy * dw + dx) * 3;
            rgb[out] = ((bgra[i00 + 2] as u16
                + bgra[i10 + 2] as u16
                + bgra[i01 + 2] as u16
                + bgra[i11 + 2] as u16)
                >> 2) as u8;
            rgb[out + 1] = ((bgra[i00 + 1] as u16
                + bgra[i10 + 1] as u16
                + bgra[i01 + 1] as u16
                + bgra[i11 + 1] as u16)
                >> 2) as u8;
            rgb[out + 2] = ((bgra[i00] as u16
                + bgra[i10] as u16
                + bgra[i01] as u16
                + bgra[i11] as u16)
                >> 2) as u8;
        }
    }

    // Fast sampled FNV-1a hash over RGB pixels for change detection.
    let mut hash: u64 = 0xcbf29ce484222325;
    let step = (rgb.len() / 2048).max(3);
    let mut idx = 0;
    while idx < rgb.len() {
        hash ^= rgb[idx] as u64;
        hash = hash.wrapping_mul(0x100000001b3);
        idx += step;
    }

    let mut jpeg_out = Vec::with_capacity(96 * 1024);
    let encoder = jpeg_encoder::Encoder::new(&mut jpeg_out, quality.clamp(35, 92));
    encoder
        .encode(&rgb, dst_w as u16, dst_h as u16, jpeg_encoder::ColorType::Rgb)
        .map_err(|e| format!("JPEG 编码失败：{e}"))?;

    Ok((jpeg_out, dst_w, dst_h, hash))
}

#[cfg(not(target_os = "windows"))]
pub fn capture_screen_fast_jpeg(_max_dim: u32, _quality: u8) -> Result<(Vec<u8>, u32, u32, u64), String> {
    match crate::capture_screen_bytes(false)? {
        Some((bytes, _)) => {
            let mut hash: u64 = 0xcbf29ce484222325;
            for b in bytes.iter().step_by((bytes.len() / 1024).max(1)) {
                hash ^= *b as u64;
                hash = hash.wrapping_mul(0x100000001b3);
            }
            Ok((bytes, 0, 0, hash))
        }
        None => Err("截屏失败（可能缺少屏幕录制权限或处于锁屏状态）".to_string()),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn capture_monitor_fast_jpeg(
    _monitor_index: usize,
    max_dim: u32,
    quality: u8,
) -> Result<(Vec<u8>, u32, u32, u64), String> {
    capture_screen_fast_jpeg(max_dim, quality)
}

/// Fast Win32 native mouse/keyboard injection via SendInput (normalized 0..1 on target monitor).
#[cfg(target_os = "windows")]
pub fn execute_control_actions(actions: &[DesktopControlAction], monitor_index: usize) -> Result<ControlExecOutput, String> {
    const INPUT_MOUSE: u32 = 0;
    const INPUT_KEYBOARD: u32 = 1;

    const MOUSEEVENTF_MOVE: u32 = 0x0001;
    const MOUSEEVENTF_LEFTDOWN: u32 = 0x0002;
    const MOUSEEVENTF_LEFTUP: u32 = 0x0004;
    const MOUSEEVENTF_RIGHTDOWN: u32 = 0x0008;
    const MOUSEEVENTF_RIGHTUP: u32 = 0x0010;
    const MOUSEEVENTF_MIDDLEDOWN: u32 = 0x0020;
    const MOUSEEVENTF_MIDDLEUP: u32 = 0x0040;
    const MOUSEEVENTF_WHEEL: u32 = 0x0800;
    const MOUSEEVENTF_HWHEEL: u32 = 0x1000;
    const MOUSEEVENTF_VIRTUALDESK: u32 = 0x4000;
    const MOUSEEVENTF_ABSOLUTE: u32 = 0x8000;

    const SM_XVIRTUALSCREEN: i32 = 76;
    const SM_YVIRTUALSCREEN: i32 = 77;
    const SM_CXVIRTUALSCREEN: i32 = 78;
    const SM_CYVIRTUALSCREEN: i32 = 79;

    const KEYEVENTF_EXTENDEDKEY: u32 = 0x0001;
    const KEYEVENTF_KEYUP: u32 = 0x0002;
    const KEYEVENTF_UNICODE: u32 = 0x0004;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MouseInput {
        dx: i32,
        dy: i32,
        mouse_data: u32,
        dw_flags: u32,
        time: u32,
        dw_extra_info: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct KeybdInput {
        w_vk: u16,
        w_scan: u16,
        dw_flags: u32,
        time: u32,
        dw_extra_info: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct HardwareInput {
        u_msg: u32,
        w_param_l: u16,
        w_param_h: u16,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    union InputUnion {
        mi: MouseInput,
        ki: KeybdInput,
        hi: HardwareInput,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Input {
        r#type: u32,
        u: InputUnion,
    }

    #[cfg(target_arch = "x86_64")]
    const _: () = assert!(std::mem::size_of::<Input>() == 40);

    #[link(name = "user32")]
    extern "system" {
        fn SendInput(c_inputs: u32, p_inputs: *const Input, cb_size: i32) -> u32;
        fn GetSystemMetrics(n_index: i32) -> i32;
    }

    let send_inputs = |inputs: &[Input]| {
        if !inputs.is_empty() {
            unsafe {
                SendInput(
                    inputs.len() as u32,
                    inputs.as_ptr(),
                    std::mem::size_of::<Input>() as i32,
                );
            }
        }
    };

    let mouse_ev = |dx: i32, dy: i32, mouse_data: u32, dw_flags: u32| Input {
        r#type: INPUT_MOUSE,
        u: InputUnion {
            mi: MouseInput {
                dx,
                dy,
                mouse_data,
                dw_flags,
                time: 0,
                dw_extra_info: 0,
            },
        },
    };

    let key_ev = |w_vk: u16, w_scan: u16, dw_flags: u32| Input {
        r#type: INPUT_KEYBOARD,
        u: InputUnion {
            ki: KeybdInput {
                w_vk,
                w_scan,
                dw_flags,
                time: 0,
                dw_extra_info: 0,
            },
        },
    };

    let monitors = enumerate_monitors();
    let target_mon = monitors.get(monitor_index).or_else(|| monitors.first()).cloned();
    let (vx, vy, vw, vh) = unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1),
            GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1),
        )
    };
    let abs_flags = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;

    let map_px = |px: i32, py: i32| -> (i32, i32) {
        let nx = (((px as f64 - vx as f64) * 65535.0) / (vw - 1).max(1) as f64).round() as i32;
        let ny = (((py as f64 - vy as f64) * 65535.0) / (vh - 1).max(1) as f64).round() as i32;
        (nx.clamp(0, 65535), ny.clamp(0, 65535))
    };

    let map_xy = |x: f64, y: f64| -> (i32, i32) {
        let cx = x.clamp(0.0, 1.0);
        let cy = y.clamp(0.0, 1.0);
        if let Some(ref m) = target_mon {
            let px = m.left as f64 + cx * (m.width - 1).max(1) as f64;
            let py = m.top as f64 + cy * (m.height - 1).max(1) as f64;
            let nx = (((px - vx as f64) * 65535.0) / (vw - 1).max(1) as f64).round() as i32;
            let ny = (((py - vy as f64) * 65535.0) / (vh - 1).max(1) as f64).round() as i32;
            (nx.clamp(0, 65535), ny.clamp(0, 65535))
        } else {
            ((cx * 65535.0).round() as i32, (cy * 65535.0).round() as i32)
        }
    };

    let button_flags = |btn: Option<&str>| -> (u32, u32) {
        match btn.unwrap_or("left").to_ascii_lowercase().as_str() {
            "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
            "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
            _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        }
    };

    let mut out = ControlExecOutput::default();
    let mut held_keys: Vec<(u16, bool)> = Vec::new();
    let mut held_mouse_up: Vec<u32> = Vec::new();

    for act in actions.iter().take(20) {
        let kind = act.action_type.trim().to_ascii_lowercase();
        match kind.as_str() {
            "move" => {
                if let (Some(x), Some(y)) = (act.x, act.y) {
                    let (nx, ny) = map_xy(x, y);
                    send_inputs(&[mouse_ev(nx, ny, 0, MOUSEEVENTF_MOVE | abs_flags)]);
                    out.executed += 1;
                }
            }
            "click" | "double_click" | "triple_click" | "right_click" => {
                let (down, up) = if kind == "right_click" {
                    (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
                } else {
                    button_flags(act.button.as_deref())
                };
                if let (Some(x), Some(y)) = (act.x, act.y) {
                    let (nx, ny) = map_xy(x, y);
                    let clicks = if let Some(c) = act.count {
                        c.clamp(1, 20)
                    } else if kind == "triple_click" {
                        3
                    } else if kind == "double_click" || act.double.unwrap_or(false) {
                        2
                    } else {
                        1
                    };
                    let gap = act.interval_ms.unwrap_or(40).clamp(15, 500);
                    send_inputs(&[mouse_ev(nx, ny, 0, MOUSEEVENTF_MOVE | abs_flags)]);
                    std::thread::sleep(Duration::from_millis(10));
                    for idx in 0..clicks {
                        send_inputs(&[
                            mouse_ev(nx, ny, 0, down | abs_flags),
                            mouse_ev(nx, ny, 0, up | abs_flags),
                        ]);
                        if idx + 1 < clicks {
                            std::thread::sleep(Duration::from_millis(gap));
                        }
                    }
                    out.executed += 1;
                }
            }
            "click_ref" | "double_click_ref" | "right_click_ref" | "hover_ref" => {
                if let Some(ref_id) = act.ref_id {
                    if let Some(el) = crate::ui_automation::lookup_cached_ui_ref(ref_id) {
                        let (nx, ny) = map_px(el.px, el.py);
                        send_inputs(&[mouse_ev(nx, ny, 0, MOUSEEVENTF_MOVE | abs_flags)]);
                        if kind != "hover_ref" {
                            let (down, up) = if kind == "right_click_ref" {
                                (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
                            } else {
                                button_flags(act.button.as_deref())
                            };
                            let clicks = if let Some(c) = act.count {
                                c.clamp(1, 20)
                            } else if kind == "double_click_ref" || act.double.unwrap_or(false) {
                                2
                            } else {
                                1
                            };
                            let gap = act.interval_ms.unwrap_or(40).clamp(15, 500);
                            std::thread::sleep(Duration::from_millis(8));
                            for idx in 0..clicks {
                                send_inputs(&[
                                    mouse_ev(nx, ny, 0, down | abs_flags),
                                    mouse_ev(nx, ny, 0, up | abs_flags),
                                ]);
                                if idx + 1 < clicks {
                                    std::thread::sleep(Duration::from_millis(gap));
                                }
                            }
                        }
                        out.notes.push(format!("命中控件 #{ref_id}({})", el.name));
                        out.executed += 1;
                    } else {
                        out.notes.push(format!("未找到控件编号 #{ref_id}（请先刷新 UI 控件树）"));
                    }
                }
            }
            "mouse_down" => {
                let (down, up) = button_flags(act.button.as_deref());
                if let (Some(x), Some(y)) = (act.x, act.y) {
                    let (nx, ny) = map_xy(x, y);
                    send_inputs(&[mouse_ev(nx, ny, 0, MOUSEEVENTF_MOVE | abs_flags)]);
                    std::thread::sleep(Duration::from_millis(8));
                    send_inputs(&[mouse_ev(nx, ny, 0, down | abs_flags)]);
                } else {
                    send_inputs(&[mouse_ev(0, 0, 0, down)]);
                }
                if !held_mouse_up.contains(&up) {
                    held_mouse_up.push(up);
                }
                out.executed += 1;
            }
            "mouse_up" => {
                let (_down, up) = button_flags(act.button.as_deref());
                if let (Some(x), Some(y)) = (act.x, act.y) {
                    let (nx, ny) = map_xy(x, y);
                    send_inputs(&[mouse_ev(nx, ny, 0, MOUSEEVENTF_MOVE | abs_flags)]);
                    std::thread::sleep(Duration::from_millis(8));
                    send_inputs(&[mouse_ev(nx, ny, 0, up | abs_flags)]);
                } else {
                    send_inputs(&[mouse_ev(0, 0, 0, up)]);
                }
                held_mouse_up.retain(|&f| f != up);
                out.executed += 1;
            }
            "drag" => {
                if let (Some(x1), Some(y1), Some(x2), Some(y2)) = (act.x, act.y, act.to_x, act.to_y) {
                    let (down, up) = button_flags(act.button.as_deref());
                    let (nx1, ny1) = map_xy(x1, y1);
                    send_inputs(&[mouse_ev(nx1, ny1, 0, MOUSEEVENTF_MOVE | abs_flags)]);
                    std::thread::sleep(Duration::from_millis(12));
                    send_inputs(&[mouse_ev(nx1, ny1, 0, down | abs_flags)]);
                    let steps = act.count.unwrap_or(10).clamp(4, 24);
                    for step in 1..=steps {
                        let t = (step as f64) / (steps as f64);
                        let (nx, ny) = map_xy(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t);
                        send_inputs(&[mouse_ev(nx, ny, 0, MOUSEEVENTF_MOVE | abs_flags)]);
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    let (nx2, ny2) = map_xy(x2, y2);
                    send_inputs(&[mouse_ev(nx2, ny2, 0, up | abs_flags)]);
                    out.executed += 1;
                }
            }
            "scroll" => {
                if let (Some(x), Some(y)) = (act.x, act.y) {
                    let (nx, ny) = map_xy(x, y);
                    send_inputs(&[mouse_ev(nx, ny, 0, MOUSEEVENTF_MOVE | abs_flags)]);
                    std::thread::sleep(Duration::from_millis(8));
                }
                if let Some(dy) = act.delta_y {
                    if dy != 0 {
                        let clicks = (-dy).clamp(-15, 15) * 120;
                        send_inputs(&[mouse_ev(0, 0, clicks as u32, MOUSEEVENTF_WHEEL)]);
                    }
                }
                if let Some(dx) = act.delta_x {
                    if dx != 0 {
                        let clicks = dx.clamp(-15, 15) * 120;
                        send_inputs(&[mouse_ev(0, 0, clicks as u32, MOUSEEVENTF_HWHEEL)]);
                    }
                }
                out.executed += 1;
            }
            "type_text" => {
                if let Some(ref text) = act.text {
                    let clipped: String = text.chars().take(2000).collect();
                    let mut batch = Vec::with_capacity(clipped.len() * 2);
                    for ch in clipped.chars() {
                        if ch == '\r' {
                            continue;
                        }
                        if ch == '\n' {
                            batch.push(key_ev(0x0D, 0, 0));
                            batch.push(key_ev(0x0D, 0, KEYEVENTF_KEYUP));
                            continue;
                        }
                        let mut u16_buf = [0u16; 2];
                        for &mut code_unit in ch.encode_utf16(&mut u16_buf) {
                            batch.push(key_ev(0, code_unit, KEYEVENTF_UNICODE));
                            batch.push(key_ev(0, code_unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                        }
                    }
                    for chunk in batch.chunks(32) {
                        send_inputs(chunk);
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    out.executed += 1;
                }
            }
            "paste_text" => {
                if let Some(ref text) = act.text {
                    let clipped: String = text.chars().take(8000).collect();
                    let restore = act.restore_clipboard.unwrap_or(true);
                    let prev = if restore {
                        crate::ui_automation::read_clipboard_text().ok()
                    } else {
                        None
                    };
                    if crate::ui_automation::write_clipboard_text(&clipped).is_ok() {
                        std::thread::sleep(Duration::from_millis(18));
                        send_inputs(&[
                            key_ev(0x11, 0, 0),
                            key_ev(0x56, 0, 0),
                            key_ev(0x56, 0, KEYEVENTF_KEYUP),
                            key_ev(0x11, 0, KEYEVENTF_KEYUP),
                        ]);
                        std::thread::sleep(Duration::from_millis(65));
                        if let Some(old_txt) = prev {
                            let _ = crate::ui_automation::write_clipboard_text(&old_txt);
                        }
                        out.executed += 1;
                    }
                }
            }
            "read_clipboard" => {
                match crate::ui_automation::read_clipboard_text() {
                    Ok(txt) => {
                        out.clipboard_text = Some(txt);
                        out.executed += 1;
                    }
                    Err(e) => out.notes.push(e),
                }
            }
            "set_clipboard" => {
                if let Some(ref text) = act.text {
                    let clipped: String = text.chars().take(8000).collect();
                    match crate::ui_automation::write_clipboard_text(&clipped) {
                        Ok(()) => out.executed += 1,
                        Err(e) => out.notes.push(e),
                    }
                }
            }
            "hotkey" | "key" => {
                if let Some(ref keys) = act.keys {
                    let mut vks: Vec<(u16, bool)> = Vec::new();
                    for k in keys.iter().take(6) {
                        if let Some(pair) = map_key_to_vk(k) {
                            vks.push(pair);
                        }
                    }
                    if !vks.is_empty() {
                        let repeats = act.count.unwrap_or(1).clamp(1, 20);
                        let gap = act.interval_ms.unwrap_or(30).clamp(15, 400);
                        for idx in 0..repeats {
                            let mut seq = Vec::with_capacity(vks.len() * 2);
                            for &(vk, ext) in &vks {
                                seq.push(key_ev(vk, 0, if ext { KEYEVENTF_EXTENDEDKEY } else { 0 }));
                            }
                            for &(vk, ext) in vks.iter().rev() {
                                seq.push(key_ev(
                                    vk,
                                    0,
                                    KEYEVENTF_KEYUP | if ext { KEYEVENTF_EXTENDEDKEY } else { 0 },
                                ));
                            }
                            send_inputs(&seq);
                            if idx + 1 < repeats {
                                std::thread::sleep(Duration::from_millis(gap));
                            }
                        }
                        out.executed += 1;
                    }
                }
            }
            "key_down" => {
                if let Some(ref keys) = act.keys {
                    let mut seq = Vec::new();
                    for k in keys.iter().take(6) {
                        if let Some((vk, ext)) = map_key_to_vk(k) {
                            seq.push(key_ev(vk, 0, if ext { KEYEVENTF_EXTENDEDKEY } else { 0 }));
                            if !held_keys.contains(&(vk, ext)) {
                                held_keys.push((vk, ext));
                            }
                        }
                    }
                    if !seq.is_empty() {
                        send_inputs(&seq);
                        out.executed += 1;
                    }
                }
            }
            "key_up" => {
                if let Some(ref keys) = act.keys {
                    let mut seq = Vec::new();
                    for k in keys.iter().take(6) {
                        if let Some((vk, ext)) = map_key_to_vk(k) {
                            seq.push(key_ev(
                                vk,
                                0,
                                KEYEVENTF_KEYUP | if ext { KEYEVENTF_EXTENDEDKEY } else { 0 },
                            ));
                            held_keys.retain(|&p| p != (vk, ext));
                        }
                    }
                    if !seq.is_empty() {
                        send_inputs(&seq);
                        out.executed += 1;
                    }
                }
            }
            "focus_window" => {
                let q = act
                    .window_title
                    .as_deref()
                    .or(act.app_name.as_deref())
                    .or(act.target.as_deref())
                    .unwrap_or("");
                match crate::ui_automation::focus_window_by_query(q, act.hwnd) {
                    Ok(matched) => {
                        out.notes.push(format!("已切换窗口：{matched}"));
                        std::thread::sleep(Duration::from_millis(120));
                        out.executed += 1;
                    }
                    Err(e) => out.notes.push(e),
                }
            }
            "open_app" | "open_url" => {
                let target = act
                    .target
                    .as_deref()
                    .or(act.text.as_deref())
                    .or(act.app_name.as_deref())
                    .unwrap_or("");
                match crate::ui_automation::open_shell_target(target) {
                    Ok(opened) => {
                        out.notes.push(format!("已打开：{opened}"));
                        std::thread::sleep(Duration::from_millis(180));
                        out.executed += 1;
                    }
                    Err(e) => out.notes.push(e),
                }
            }
            "wait" => {
                let ms = act.ms.unwrap_or(400).clamp(30, 5000);
                std::thread::sleep(Duration::from_millis(ms));
                out.executed += 1;
            }
            _ => {}
        }
        std::thread::sleep(Duration::from_millis(15));
    }

    // Safety cleanup: always release any keys or mouse buttons left held at end of batch
    for up in held_mouse_up.drain(..) {
        send_inputs(&[mouse_ev(0, 0, 0, up)]);
    }
    if !held_keys.is_empty() {
        let mut rel = Vec::with_capacity(held_keys.len());
        for (vk, ext) in held_keys.drain(..).rev() {
            rel.push(key_ev(
                vk,
                0,
                KEYEVENTF_KEYUP | if ext { KEYEVENTF_EXTENDEDKEY } else { 0 },
            ));
        }
        send_inputs(&rel);
    }

    Ok(out)
}

#[cfg(target_os = "windows")]
fn map_key_to_vk(raw: &str) -> Option<(u16, bool)> {
    let k = raw.trim().to_ascii_lowercase();
    let pair = match k.as_str() {
        "ctrl" | "control" => (0x11, false),
        "alt" | "option" => (0x12, false),
        "shift" => (0x10, false),
        "win" | "meta" | "super" | "cmd" | "command" => (0x5B, true),
        "enter" | "return" => (0x0D, false),
        "esc" | "escape" => (0x1B, false),
        "tab" => (0x09, false),
        "space" | " " => (0x20, false),
        "backspace" | "bs" => (0x08, false),
        "delete" | "del" => (0x2E, true),
        "insert" | "ins" => (0x2D, true),
        "home" => (0x24, true),
        "end" => (0x23, true),
        "pageup" | "pgup" => (0x21, true),
        "pagedown" | "pgdn" => (0x22, true),
        "left" | "arrowleft" => (0x25, true),
        "up" | "arrowup" => (0x26, true),
        "right" | "arrowright" => (0x27, true),
        "down" | "arrowdown" => (0x28, true),
        "f1" => (0x70, false),
        "f2" => (0x71, false),
        "f3" => (0x72, false),
        "f4" => (0x73, false),
        "f5" => (0x74, false),
        "f6" => (0x75, false),
        "f7" => (0x76, false),
        "f8" => (0x77, false),
        "f9" => (0x78, false),
        "f10" => (0x79, false),
        "f11" => (0x7A, false),
        "f12" => (0x7B, false),
        "-" | "minus" => (0xBD, false),
        "=" | "equal" => (0xBB, false),
        "[" => (0xDB, false),
        "]" => (0xDD, false),
        "\\" => (0xDC, false),
        ";" => (0xBA, false),
        "'" => (0xDE, false),
        "," => (0xBC, false),
        "." => (0xBE, false),
        "/" => (0xBF, false),
        "`" => (0xC0, false),
        s if s.len() == 1 => {
            let b = s.as_bytes()[0];
            if b.is_ascii_lowercase() {
                ((b - b'a' + 0x41) as u16, false)
            } else if b.is_ascii_digit() {
                (b as u16, false)
            } else {
                return None;
            }
        }
        _ => return None,
    };
    Some(pair)
}

#[cfg(not(target_os = "windows"))]
pub fn execute_control_actions(_actions: &[DesktopControlAction], _monitor_index: usize) -> Result<ControlExecOutput, String> {
    Err("当前系统暂不支持内置键鼠远控（目前原生支持 Windows 端）".to_string())
}
