use crate::desktop_control::enumerate_monitors;
use crate::remote_screen::{matches_blacklist, RemoteScreenManager};
use crate::{query_frontmost_window_os, ActiveWindowInfo, TRUSTED_ORIGIN};
use futures_util::{SinkExt, StreamExt};
use openh264::encoder::{BitRate, Encoder, EncoderConfig, FrameRate, FrameType, IntraFramePeriod, RateControlMode, UsageType};
use openh264::formats::YUVSlices;
use openh264::OpenH264API;
use serde::Deserialize;
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Arc,
};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

const FRAME_MAGIC_H264: u8 = 0x01;
const FLAG_KEYFRAME: u8 = 0x01;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerControlMsg {
    #[serde(rename = "type")]
    msg_type: String,
    #[serde(default)]
    fps: Option<u32>,
    #[serde(default)]
    max_dim: Option<u32>,
    #[serde(default)]
    bitrate_kbps: Option<u32>,
    #[serde(default)]
    monitor_index: Option<u32>,
}

struct EncodedPacket {
    is_keyframe: bool,
    payload: Vec<u8>,
}

struct MetaPacket {
    json: String,
}

enum OutboundEvent {
    Video(EncodedPacket),
    Meta(MetaPacket),
}

/// Reusable in-memory Windows BitBlt capturer that avoids allocating Win32 DCs/Bitmaps
/// or pixel buffers on every frame and outputs even-dimension I420 planar YUV directly.
#[cfg(target_os = "windows")]
struct FastScreenCapturer {
    src_w: i32,
    src_h: i32,
    hdc_screen: *mut std::ffi::c_void,
    hdc_mem: *mut std::ffi::c_void,
    hbm: *mut std::ffi::c_void,
    old_obj: *mut std::ffi::c_void,
    bgra: Vec<u8>,
    y: Vec<u8>,
    u: Vec<u8>,
    v: Vec<u8>,
}

#[cfg(target_os = "windows")]
unsafe impl Send for FastScreenCapturer {}

#[cfg(target_os = "windows")]
impl FastScreenCapturer {
    fn new() -> Self {
        Self {
            src_w: 0,
            src_h: 0,
            hdc_screen: std::ptr::null_mut(),
            hdc_mem: std::ptr::null_mut(),
            hbm: std::ptr::null_mut(),
            old_obj: std::ptr::null_mut(),
            bgra: Vec::new(),
            y: Vec::new(),
            u: Vec::new(),
            v: Vec::new(),
        }
    }

    fn release_gdi(&mut self) {
        use std::ffi::c_void;
        #[link(name = "user32")]
        extern "system" {
            fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
        }
        #[link(name = "gdi32")]
        extern "system" {
            fn SelectObject(hdc: *mut c_void, h: *mut c_void) -> *mut c_void;
            fn DeleteObject(ho: *mut c_void) -> i32;
            fn DeleteDC(hdc: *mut c_void) -> i32;
        }
        unsafe {
            if !self.hdc_mem.is_null() {
                if !self.old_obj.is_null() {
                    SelectObject(self.hdc_mem, self.old_obj);
                    self.old_obj = std::ptr::null_mut();
                }
                DeleteDC(self.hdc_mem);
                self.hdc_mem = std::ptr::null_mut();
            }
            if !self.hbm.is_null() {
                DeleteObject(self.hbm);
                self.hbm = std::ptr::null_mut();
            }
            if !self.hdc_screen.is_null() {
                ReleaseDC(std::ptr::null_mut(), self.hdc_screen);
                self.hdc_screen = std::ptr::null_mut();
            }
        }
        self.src_w = 0;
        self.src_h = 0;
    }

    fn capture_i420(&mut self, monitor_index: usize, max_dim: u32) -> Result<(usize, usize), String> {
        use std::ffi::c_void;
        use std::ptr;

        const SRCCOPY: u32 = 0x00CC0020;
        const CAPTUREBLT: u32 = 0x40000000;
        const HALFTONE: i32 = 4;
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
        }
        #[link(name = "gdi32")]
        extern "system" {
            fn CreateCompatibleDC(hdc: *mut c_void) -> *mut c_void;
            fn CreateCompatibleBitmap(hdc: *mut c_void, cx: i32, cy: i32) -> *mut c_void;
            fn SelectObject(hdc: *mut c_void, h: *mut c_void) -> *mut c_void;
            fn SetStretchBltMode(hdc: *mut c_void, mode: i32) -> i32;
            fn SetBrushOrgEx(hdc: *mut c_void, x: i32, y: i32, lppt: *mut c_void) -> i32;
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
            fn StretchBlt(
                hdc_dest: *mut c_void,
                x_dest: i32,
                y_dest: i32,
                w_dest: i32,
                h_dest: i32,
                hdc_src: *mut c_void,
                x_src: i32,
                y_src: i32,
                w_src: i32,
                h_src: i32,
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
            .ok_or_else(|| "无法获取屏幕尺寸".to_string())?;
        let (mon_left, mon_top, w, h) = (mon.left, mon.top, mon.width, mon.height);
        if w <= 0 || h <= 0 || w > 16384 || h > 16384 {
            return Err("无法获取屏幕尺寸".to_string());
        }

        let src_w = w as usize;
        let src_h = h as usize;
        let max_side = src_w.max(src_h);
        let limit = (max_dim as usize).clamp(480, 2560);
        let (mut dst_w, mut dst_h) = if max_side > limit {
            let scale = limit as f64 / max_side as f64;
            (
                ((src_w as f64 * scale).round() as usize).max(16),
                ((src_h as f64 * scale).round() as usize).max(16),
            )
        } else {
            (src_w, src_h)
        };
        // H.264 YUV420 requires even width and height (and align to 2)
        dst_w &= !1;
        dst_h &= !1;
        dst_w = dst_w.max(16);
        dst_h = dst_h.max(16);
        let dw_i32 = dst_w as i32;
        let dh_i32 = dst_h as i32;

        // Allocate GDI offscreen bitmap at exact output size (dst_w x dst_h) so HALFTONE StretchBlt
        // performs anti-aliased area-averaged downscaling in GDI and GetDIBits copies minimal bytes.
        if dw_i32 != self.src_w || dh_i32 != self.src_h || self.hdc_mem.is_null() {
            self.release_gdi();
            unsafe {
                let hdc_screen = GetDC(ptr::null_mut());
                if hdc_screen.is_null() {
                    return Err("无法获取屏幕句柄".to_string());
                }
                let hdc_mem = CreateCompatibleDC(hdc_screen);
                if hdc_mem.is_null() {
                    self.hdc_screen = hdc_screen;
                    self.release_gdi();
                    return Err("无法创建内存DC".to_string());
                }
                let hbm = CreateCompatibleBitmap(hdc_screen, dw_i32, dh_i32);
                if hbm.is_null() {
                    self.hdc_screen = hdc_screen;
                    self.hdc_mem = hdc_mem;
                    self.release_gdi();
                    return Err("无法创建位图".to_string());
                }
                let old_obj = SelectObject(hdc_mem, hbm);
                SetStretchBltMode(hdc_mem, HALFTONE);
                SetBrushOrgEx(hdc_mem, 0, 0, ptr::null_mut());
                self.hdc_screen = hdc_screen;
                self.hdc_mem = hdc_mem;
                self.hbm = hbm;
                self.old_obj = old_obj;
                self.src_w = dw_i32;
                self.src_h = dh_i32;
                self.bgra.resize(dst_w * dst_h * 4, 0);
            }
        }

        let ok = unsafe {
            if dst_w == src_w && dst_h == src_h {
                BitBlt(self.hdc_mem, 0, 0, dw_i32, dh_i32, self.hdc_screen, mon_left, mon_top, SRCCOPY | CAPTUREBLT)
            } else {
                SetStretchBltMode(self.hdc_mem, HALFTONE);
                SetBrushOrgEx(self.hdc_mem, 0, 0, ptr::null_mut());
                StretchBlt(
                    self.hdc_mem,
                    0,
                    0,
                    dw_i32,
                    dh_i32,
                    self.hdc_screen,
                    mon_left,
                    mon_top,
                    w,
                    h,
                    SRCCOPY | CAPTUREBLT,
                )
            }
        };
        if ok == 0 {
            self.release_gdi();
            return Err("BitBlt 失败（可能处于锁屏或 UAC 桌面）".to_string());
        }

        let mut bmi = BitmapInfo {
            bmi_header: BitmapInfoHeader {
                bi_size: std::mem::size_of::<BitmapInfoHeader>() as u32,
                bi_width: dw_i32,
                bi_height: -dh_i32,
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
        let lines = unsafe {
            GetDIBits(
                self.hdc_mem,
                self.hbm,
                0,
                dst_h as u32,
                self.bgra.as_mut_ptr() as *mut c_void,
                &mut bmi,
                DIB_RGB_COLORS,
            )
        };
        if lines == 0 {
            return Err("GetDIBits 失败".to_string());
        }

        let y_len = dst_w * dst_h;
        let uv_len = (dst_w / 2) * (dst_h / 2);
        if self.y.len() != y_len {
            self.y.resize(y_len, 0);
        }
        if self.u.len() != uv_len {
            self.u.resize(uv_len, 128);
        }
        if self.v.len() != uv_len {
            self.v.resize(uv_len, 128);
        }

        // Crisp 1:1 BT.601 BGRA -> I420 with 2x2 box-averaged chroma (eliminates text color fringing)
        let bgra = &self.bgra;
        let y_plane = &mut self.y;
        let u_plane = &mut self.u;
        let v_plane = &mut self.v;
        let half_w = dst_w / 2;
        let stride = dst_w * 4;

        for by in 0..(dst_h / 2) {
            let dy0 = by * 2;
            let dy1 = dy0 + 1;
            let src0 = dy0 * stride;
            let src1 = dy1 * stride;
            let y0 = dy0 * dst_w;
            let y1 = dy1 * dst_w;
            let row_uv = by * half_w;

            for bx in 0..half_w {
                let dx0 = bx * 2;
                let i00 = src0 + dx0 * 4;
                let i01 = i00 + 4;
                let i10 = src1 + dx0 * 4;
                let i11 = i10 + 4;

                let b00 = bgra[i00] as i32;
                let g00 = bgra[i00 + 1] as i32;
                let r00 = bgra[i00 + 2] as i32;

                let b01 = bgra[i01] as i32;
                let g01 = bgra[i01 + 1] as i32;
                let r01 = bgra[i01 + 2] as i32;

                let b10 = bgra[i10] as i32;
                let g10 = bgra[i10 + 1] as i32;
                let r10 = bgra[i10 + 2] as i32;

                let b11 = bgra[i11] as i32;
                let g11 = bgra[i11 + 1] as i32;
                let r11 = bgra[i11 + 2] as i32;

                y_plane[y0 + dx0] = (((66 * r00 + 129 * g00 + 25 * b00 + 128) >> 8) + 16).clamp(0, 255) as u8;
                y_plane[y0 + dx0 + 1] = (((66 * r01 + 129 * g01 + 25 * b01 + 128) >> 8) + 16).clamp(0, 255) as u8;
                y_plane[y1 + dx0] = (((66 * r10 + 129 * g10 + 25 * b10 + 128) >> 8) + 16).clamp(0, 255) as u8;
                y_plane[y1 + dx0 + 1] = (((66 * r11 + 129 * g11 + 25 * b11 + 128) >> 8) + 16).clamp(0, 255) as u8;

                let r_avg = (r00 + r01 + r10 + r11 + 2) >> 2;
                let g_avg = (g00 + g01 + g10 + g11 + 2) >> 2;
                let b_avg = (b00 + b01 + b10 + b11 + 2) >> 2;

                let uv = ((-38 * r_avg - 74 * g_avg + 112 * b_avg + 128) >> 8) + 128;
                let vv = ((112 * r_avg - 94 * g_avg - 18 * b_avg + 128) >> 8) + 128;
                u_plane[row_uv + bx] = uv.clamp(0, 255) as u8;
                v_plane[row_uv + bx] = vv.clamp(0, 255) as u8;
            }
        }

        Ok((dst_w, dst_h))
    }
}

#[cfg(target_os = "windows")]
impl Drop for FastScreenCapturer {
    fn drop(&mut self) {
        self.release_gdi();
    }
}

#[cfg(not(target_os = "windows"))]
struct FastScreenCapturer {
    y: Vec<u8>,
    u: Vec<u8>,
    v: Vec<u8>,
}

#[cfg(not(target_os = "windows"))]
impl FastScreenCapturer {
    fn new() -> Self {
        Self { y: Vec::new(), u: Vec::new(), v: Vec::new() }
    }
    fn capture_i420(&mut self, _monitor_index: usize, _max_dim: u32) -> Result<(usize, usize), String> {
        Err("H.264 实时推流当前优先在 Windows 桌面端启用".to_string())
    }
}

fn build_h264_encoder(fps: u32, bitrate_kbps: u32) -> Result<Encoder, String> {
    let bps = (bitrate_kbps.clamp(500, 8000) as u32) * 1000;
    let hz = fps.clamp(5, 30) as f32;
    let gop = (fps.clamp(5, 30) * 2).max(20);
    let config = EncoderConfig::new()
        .usage_type(UsageType::ScreenContentRealTime)
        .rate_control_mode(RateControlMode::Bitrate)
        .bitrate(BitRate::from_bps(bps))
        .max_frame_rate(FrameRate::from_hz(hz))
        .skip_frames(false)
        .intra_frame_period(IntraFramePeriod::from_num_frames(gop));
    Encoder::with_api_config(OpenH264API::from_source(), config)
        .map_err(|e| format!("初始化 H.264 编码器失败: {e}"))
}

fn pack_h264_packet(is_keyframe: bool, w: usize, h: usize, ts_us: u64, h264_bytes: &[u8]) -> Vec<u8> {
    let mut pkt = Vec::with_capacity(14 + h264_bytes.len());
    pkt.push(FRAME_MAGIC_H264);
    pkt.push(if is_keyframe { FLAG_KEYFRAME } else { 0x00 });
    pkt.extend_from_slice(&(w as u16).to_be_bytes());
    pkt.extend_from_slice(&(h as u16).to_be_bytes());
    pkt.extend_from_slice(&ts_us.to_be_bytes());
    pkt.extend_from_slice(h264_bytes);
    pkt
}

#[cfg(target_os = "windows")]
fn read_windows_http_proxy() -> Option<String> {
    use std::ffi::c_void;
    const HKEY_CURRENT_USER: isize = 0x80000001u32 as isize;
    const KEY_READ: u32 = 0x20019;
    const REG_DWORD: u32 = 4;
    const REG_SZ: u32 = 1;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            hkey: isize,
            lp_sub_key: *const u16,
            ul_options: u32,
            sam_desired: u32,
            phk_result: *mut isize,
        ) -> i32;
        fn RegQueryValueExW(
            hkey: isize,
            lp_value_name: *const u16,
            lp_reserved: *mut u32,
            lp_type: *mut u32,
            lp_data: *mut c_void,
            lpcb_data: *mut u32,
        ) -> i32;
        fn RegCloseKey(hkey: isize) -> i32;
    }

    let to_wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let subkey = to_wide("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings");
    let mut hkey: isize = 0;
    if unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_READ, &mut hkey) } != 0 {
        return None;
    }

    let enable_name = to_wide("ProxyEnable");
    let mut val_type: u32 = 0;
    let mut enable_val: u32 = 0;
    let mut enable_len: u32 = std::mem::size_of::<u32>() as u32;
    let enabled = unsafe {
        RegQueryValueExW(
            hkey,
            enable_name.as_ptr(),
            std::ptr::null_mut(),
            &mut val_type,
            (&mut enable_val as *mut u32) as *mut c_void,
            &mut enable_len,
        ) == 0
            && val_type == REG_DWORD
            && enable_val != 0
    };

    let mut proxy_addr: Option<String> = None;
    if enabled {
        let server_name = to_wide("ProxyServer");
        let mut buf = [0u16; 256];
        let mut buf_bytes = (buf.len() * 2) as u32;
        let mut stype: u32 = 0;
        if unsafe {
            RegQueryValueExW(
                hkey,
                server_name.as_ptr(),
                std::ptr::null_mut(),
                &mut stype,
                buf.as_mut_ptr() as *mut c_void,
                &mut buf_bytes,
            ) == 0
                && stype == REG_SZ
                && buf_bytes >= 2
        } {
            let chars = (buf_bytes as usize) / 2;
            let raw = String::from_utf16_lossy(&buf[..chars])
                .trim_end_matches('\0')
                .trim()
                .to_string();
            // Handle either "127.0.0.1:7890" or "http=127.0.0.1:7890;https=127.0.0.1:7890"
            let picked = if raw.contains('=') {
                raw.split(';')
                    .find_map(|part| part.strip_prefix("https=").or_else(|| part.strip_prefix("http=")))
                    .unwrap_or("")
                    .trim()
                    .to_string()
            } else {
                raw
            };
            let cleaned = picked
                .trim_start_matches("http://")
                .trim_start_matches("https://")
                .trim_end_matches('/')
                .to_string();
            if cleaned.contains(':') {
                proxy_addr = Some(cleaned);
            }
        }
    }
    unsafe { RegCloseKey(hkey) };
    proxy_addr
}

#[cfg(not(target_os = "windows"))]
fn read_windows_http_proxy() -> Option<String> {
    None
}

fn detect_http_proxy() -> Option<String> {
    for key in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"] {
        if let Ok(val) = std::env::var(key) {
            let cleaned = val
                .trim()
                .trim_start_matches("http://")
                .trim_start_matches("https://")
                .trim_end_matches('/')
                .to_string();
            if cleaned.contains(':') {
                return Some(cleaned);
            }
        }
    }
    read_windows_http_proxy()
}

async fn connect_ws_direct(
    ws_url: &str,
    token: &str,
) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, String> {
    let mut req = ws_url
        .into_client_request()
        .map_err(|e| format!("构造 WS 请求失败: {e}"))?;
    req.headers_mut().insert(
        "Authorization",
        format!("Bearer {token}")
            .parse()
            .map_err(|e| format!("无效 Token 头: {e}"))?,
    );
    let (stream, _) = tokio_tungstenite::connect_async_with_config(req, None, true)
        .await
        .map_err(|e| format!("直连 WS 失败: {e}"))?;
    Ok(stream)
}

async fn connect_ws_via_proxy(
    proxy_addr: &str,
    target_host: &str,
    target_port: u16,
    ws_url: &str,
    token: &str,
) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut tcp = tokio::net::TcpStream::connect(proxy_addr)
        .await
        .map_err(|e| format!("连接本地代理失败: {e}"))?;
    let _ = tcp.set_nodelay(true);
    let connect_req = format!(
        "CONNECT {target_host}:{target_port} HTTP/1.1\r\nHost: {target_host}:{target_port}\r\nProxy-Connection: Keep-Alive\r\n\r\n"
    );
    tcp.write_all(connect_req.as_bytes())
        .await
        .map_err(|e| format!("代理 CONNECT 发送失败: {e}"))?;

    let mut resp_buf = [0u8; 1024];
    let mut total = 0usize;
    loop {
        if total >= resp_buf.len() {
            return Err("代理响应头过长".to_string());
        }
        let n = tcp
            .read(&mut resp_buf[total..])
            .await
            .map_err(|e| format!("读取代理响应失败: {e}"))?;
        if n == 0 {
            return Err("代理提前关闭连接".to_string());
        }
        total += n;
        if resp_buf[..total].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let header_str = String::from_utf8_lossy(&resp_buf[..total]);
    let status_line = header_str.lines().next().unwrap_or("");
    if !status_line.contains(" 200 ") {
        return Err(format!("代理 CONNECT 拒绝: {status_line}"));
    }

    let mut req = ws_url
        .into_client_request()
        .map_err(|e| format!("构造代理 WS 请求失败: {e}"))?;
    req.headers_mut().insert(
        "Authorization",
        format!("Bearer {token}")
            .parse()
            .map_err(|e| format!("无效 Token 头: {e}"))?,
    );
    let (stream, _) = tokio_tungstenite::client_async_tls_with_config(req, tcp, None, None)
        .await
        .map_err(|e| format!("代理 WS TLS 握手失败: {e}"))?;
    Ok(stream)
}

/// Runs a persistent WebSocket H.264 session using direct-first + 450ms delayed proxy race
/// so direct 53ms wins when healthy and system proxy (e.g. Clash) rescues instantly if direct TLS stalls.
pub(crate) async fn run_h264_ws_session(
    manager: Arc<RemoteScreenManager>,
    token: String,
    session_id: String,
    init_fps: u32,
    init_max_dim: u32,
    init_bitrate_kbps: u32,
    init_monitor_index: u32,
    mut stop_rx: oneshot::Receiver<()>,
) -> Result<(), String> {
    let ws_origin = if TRUSTED_ORIGIN.starts_with("https://") {
        TRUSTED_ORIGIN.replacen("https://", "wss://", 1)
    } else if TRUSTED_ORIGIN.starts_with("http://") {
        TRUSTED_ORIGIN.replacen("http://", "ws://", 1)
    } else {
        TRUSTED_ORIGIN.to_string()
    };
    let ws_url = format!("{ws_origin}/api/devices/live-ingest?sessionId={session_id}");
    let target_host = TRUSTED_ORIGIN
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap_or("famila.taliaterritory.com")
        .split(':')
        .next()
        .unwrap_or("famila.taliaterritory.com")
        .to_string();
    let target_port: u16 = if TRUSTED_ORIGIN.starts_with("http://") { 80 } else { 443 };
    let proxy_opt = detect_http_proxy();

    let ws_stream = tokio::time::timeout(Duration::from_secs(7), async {
        if let Some(proxy_addr) = proxy_opt {
            let direct_fut = connect_ws_direct(&ws_url, &token);
            let proxy_fut = async {
                tokio::time::sleep(Duration::from_millis(450)).await;
                connect_ws_via_proxy(&proxy_addr, &target_host, target_port, &ws_url, &token).await
            };
            tokio::pin!(direct_fut);
            tokio::pin!(proxy_fut);
            let mut direct_err: Option<String> = None;
            let mut proxy_err: Option<String> = None;
            loop {
                tokio::select! {
                    res = &mut direct_fut, if direct_err.is_none() => {
                        match res {
                            Ok(s) => return Ok(s),
                            Err(e) => {
                                direct_err = Some(e);
                                if proxy_err.is_some() {
                                    return Err(format!("直连与代理均失败: {:?} / {:?}", direct_err, proxy_err));
                                }
                            }
                        }
                    }
                    res = &mut proxy_fut, if proxy_err.is_none() => {
                        match res {
                            Ok(s) => return Ok(s),
                            Err(e) => {
                                proxy_err = Some(e);
                                if direct_err.is_some() {
                                    return Err(format!("直连与代理均失败: {:?} / {:?}", direct_err, proxy_err));
                                }
                            }
                        }
                    }
                }
            }
        } else {
            connect_ws_direct(&ws_url, &token).await
        }
    })
    .await
    .map_err(|_| "WS 连接超时".to_string())??;

    let (mut ws_write, mut ws_read) = ws_stream.split();

    let stop_flag = Arc::new(AtomicBool::new(false));
    let force_idr = Arc::new(AtomicBool::new(true));
    let target_fps = Arc::new(AtomicU32::new(init_fps.clamp(5, 30)));
    let target_max_dim = Arc::new(AtomicU32::new(init_max_dim.clamp(640, 2560)));
    let target_bitrate = Arc::new(AtomicU32::new(init_bitrate_kbps.clamp(500, 8000)));
    let target_monitor = Arc::new(AtomicU32::new(init_monitor_index));
    let reconfig_flag = Arc::new(AtomicBool::new(false));

    let (out_tx, mut out_rx) = mpsc::channel::<OutboundEvent>(24);

    // Capture + OpenH264 encoding runs on its own dedicated OS thread so network I/O never stalls it
    let cap_stop = Arc::clone(&stop_flag);
    let cap_idr = Arc::clone(&force_idr);
    let cap_fps = Arc::clone(&target_fps);
    let cap_dim = Arc::clone(&target_max_dim);
    let cap_br = Arc::clone(&target_bitrate);
    let cap_mon = Arc::clone(&target_monitor);
    let cap_reconf = Arc::clone(&reconfig_flag);
    let cap_mgr = Arc::clone(&manager);

    let enc_handle = std::thread::spawn(move || {
        let started_at = Instant::now();
        let max_duration = Duration::from_secs(600);
        let mut capturer = FastScreenCapturer::new();
        let mut cur_fps = cap_fps.load(Ordering::Relaxed);
        let mut cur_br = cap_br.load(Ordering::Relaxed);
        let mut cur_mon = cap_mon.load(Ordering::Relaxed) as usize;
        let mut encoder = match build_h264_encoder(cur_fps, cur_br) {
            Ok(e) => e,
            Err(_) => return,
        };
        let mut last_w: usize = 0;
        let mut last_h: usize = 0;
        let mut last_meta_at = Instant::now() - Duration::from_secs(10);
        let mut last_app = String::new();
        let mut last_blocked = false;
        let mut last_mon_count: usize = 0;
        let mut frame_index: u64 = 0;
        let mut need_idr_after_drop = false;

        while !cap_stop.load(Ordering::Relaxed) && started_at.elapsed() < max_duration && cap_mgr.is_enabled() {
            let tick_start = Instant::now();
            let fps_now = cap_fps.load(Ordering::Relaxed).clamp(5, 30);
            let dim_now = cap_dim.load(Ordering::Relaxed).clamp(640, 2560);
            let br_now = cap_br.load(Ordering::Relaxed).clamp(500, 8000);
            let mon_now = cap_mon.load(Ordering::Relaxed) as usize;
            let frame_period = Duration::from_micros(1_000_000 / (fps_now as u64));

            if mon_now != cur_mon {
                cur_mon = mon_now;
                cap_idr.store(true, Ordering::Relaxed);
                last_meta_at = Instant::now() - Duration::from_secs(10);
            }

            if cap_reconf.swap(false, Ordering::Relaxed) || fps_now != cur_fps || br_now != cur_br {
                if let Ok(next_enc) = build_h264_encoder(fps_now, br_now) {
                    encoder = next_enc;
                    cur_fps = fps_now;
                    cur_br = br_now;
                    cap_idr.store(true, Ordering::Relaxed);
                }
            }

            // Check frontmost app, monitor list & privacy blacklist every ~4 frames (~150ms)
            let check_meta = frame_index % 4 == 0 || last_meta_at.elapsed() >= Duration::from_millis(600);
            if check_meta {
                let front: ActiveWindowInfo = query_frontmost_window_os().unwrap_or_default();
                let privacy = cap_mgr.current_privacy();
                let blocked_match = matches_blacklist(&front.app_name, &front.window_title, &privacy);
                let is_blocked = blocked_match.is_some();
                let app_clean: String = front.app_name.chars().take(60).collect();
                let monitors = enumerate_monitors();
                let mon_count = monitors.len();

                if is_blocked != last_blocked
                    || app_clean != last_app
                    || mon_count != last_mon_count
                    || last_meta_at.elapsed() >= Duration::from_millis(1600)
                {
                    if last_blocked && !is_blocked {
                        cap_idr.store(true, Ordering::Relaxed);
                    }
                    last_blocked = is_blocked;
                    last_app = app_clean.clone();
                    last_mon_count = mon_count;
                    last_meta_at = Instant::now();
                    let mon_idx = if mon_count > 0 { cur_mon.min(mon_count - 1) } else { 0 };
                    let mon_summary: Vec<serde_json::Value> = monitors
                        .iter()
                        .map(|m| {
                            serde_json::json!({
                                "index": m.index,
                                "name": m.name,
                                "width": m.width,
                                "height": m.height,
                                "primary": m.primary
                            })
                        })
                        .collect();
                    let meta_json = serde_json::json!({
                        "type": "meta",
                        "blocked": is_blocked,
                        "blockedReason": blocked_match.unwrap_or_default(),
                        "activeApp": if is_blocked { "隐私保护中" } else { app_clean.as_str() },
                        "activeWindowTitle": if is_blocked { "" } else { front.window_title.as_str() },
                        "width": last_w,
                        "height": last_h,
                        "monitorIndex": mon_idx,
                        "monitors": mon_summary
                    })
                    .to_string();
                    let _ = out_tx.try_send(OutboundEvent::Meta(MetaPacket { json: meta_json }));
                }
            }

            frame_index += 1;

            if last_blocked {
                std::thread::sleep(Duration::from_millis(120));
                continue;
            }

            match capturer.capture_i420(cur_mon, dim_now) {
                Ok((w, h)) => {
                    if w != last_w || h != last_h {
                        last_w = w;
                        last_h = h;
                        if let Ok(next_enc) = build_h264_encoder(cur_fps, cur_br) {
                            encoder = next_enc;
                        }
                        cap_idr.store(true, Ordering::Relaxed);
                    }
                    if cap_idr.swap(false, Ordering::Relaxed) {
                        encoder.force_intra_frame();
                    }
                    let yuv = YUVSlices::new(
                        (&capturer.y, &capturer.u, &capturer.v),
                        (w, h),
                        (w, w / 2, w / 2),
                    );
                    if let Ok(bitstream) = encoder.encode(&yuv) {
                        let raw = bitstream.to_vec();
                        if !raw.is_empty() {
                            let is_key = matches!(bitstream.frame_type(), FrameType::IDR | FrameType::I);
                            let ts_us = started_at.elapsed().as_micros() as u64;
                            let pkt = pack_h264_packet(is_key, w, h, ts_us, &raw);
                            if need_idr_after_drop && out_tx.capacity() >= 12 {
                                need_idr_after_drop = false;
                                cap_idr.store(true, Ordering::Relaxed);
                            }
                            if out_tx.try_send(OutboundEvent::Video(EncodedPacket {
                                is_keyframe: is_key,
                                payload: pkt,
                            })).is_err() {
                                // Channel momentarily full: wait until backlog drains before requesting a fresh IDR
                                need_idr_after_drop = true;
                            }
                        }
                    }
                }
                Err(_) => {
                    std::thread::sleep(Duration::from_millis(250));
                    continue;
                }
            }

            let elapsed = tick_start.elapsed();
            if elapsed < frame_period {
                std::thread::sleep(frame_period - elapsed);
            }
        }
    });

    // Async WebSocket pump: forwards frames immediately + receives server/viewer control messages
    loop {
        tokio::select! {
            _ = &mut stop_rx => {
                break;
            }
            maybe_out = out_rx.recv() => {
                match maybe_out {
                    Some(OutboundEvent::Video(pkt)) => {
                        let _ = pkt.is_keyframe;
                        if ws_write.send(Message::Binary(pkt.payload.into())).await.is_err() {
                            break;
                        }
                    }
                    Some(OutboundEvent::Meta(meta)) => {
                        if ws_write.send(Message::Text(meta.json.into())).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                }
            }
            maybe_in = ws_read.next() => {
                match maybe_in {
                    Some(Ok(Message::Text(txt))) => {
                        if let Ok(cmd) = serde_json::from_str::<ServerControlMsg>(txt.as_str()) {
                            match cmd.msg_type.as_str() {
                                "stop" => break,
                                "idr" => force_idr.store(true, Ordering::Relaxed),
                                "config" => {
                                    if let Some(f) = cmd.fps { target_fps.store(f.clamp(5, 30), Ordering::Relaxed); }
                                    if let Some(d) = cmd.max_dim { target_max_dim.store(d.clamp(640, 2560), Ordering::Relaxed); }
                                    if let Some(b) = cmd.bitrate_kbps { target_bitrate.store(b.clamp(500, 8000), Ordering::Relaxed); }
                                    if let Some(m) = cmd.monitor_index { target_monitor.store(m.min(7), Ordering::Relaxed); }
                                    reconfig_flag.store(true, Ordering::Relaxed);
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(Message::Ping(p))) => {
                        let _ = ws_write.send(Message::Pong(p)).await;
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    _ => {}
                }
            }
        }
    }

    stop_flag.store(true, Ordering::Relaxed);
    let _ = ws_write.close().await;
    let _ = tokio::task::spawn_blocking(move || { let _ = enc_handle.join(); }).await;
    Ok(())
}
