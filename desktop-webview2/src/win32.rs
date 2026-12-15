use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use windows_sys::Win32::Foundation::{BOOL, CloseHandle, HWND, LPARAM, POINT, RECT, STILL_ACTIVE};
use windows_sys::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO,
};
use windows_sys::Win32::System::SystemInformation::GetTickCount;
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetWindowLongPtrW, GWL_EXSTYLE, HWND_TOPMOST, SetForegroundWindow,
    SetWindowLongPtrW, SetWindowPos, ShowWindow, SW_HIDE, SW_SHOW, SW_SHOWNOACTIVATE,
    SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER,
    WS_EX_APPWINDOW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
};

#[derive(Clone, Debug)]
pub struct DisplayInfo {
    pub id: i64,
    pub work_left: i32,
    pub work_top: i32,
    pub work_width: i32,
    pub work_height: i32,
    pub full_left: i32,
    pub full_top: i32,
    pub full_width: i32,
    pub full_height: i32,
    pub scale_factor: f64,
    pub is_primary: bool,
}

impl DisplayInfo {
    pub fn logical_size(&self) -> (i32, i32) {
        (
            (self.full_width as f64 / self.scale_factor).round() as i32,
            (self.full_height as f64 / self.scale_factor).round() as i32,
        )
    }
}

unsafe extern "system" fn enum_monitor_proc(
    hmonitor: HMONITOR,
    _hdc: HDC,
    _rect: *mut RECT,
    data: LPARAM,
) -> BOOL {
    let list = &mut *(data as *mut Vec<DisplayInfo>);
    let mut info: MONITORINFO = std::mem::zeroed();
    info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
    if GetMonitorInfoW(hmonitor, &mut info) != 0 {
        let mut dpi_x: u32 = 96;
        let mut dpi_y: u32 = 96;
        let _ = GetDpiForMonitor(hmonitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);
        let scale = if dpi_x >= 96 { dpi_x as f64 / 96.0 } else { 1.0 };
        let w = info.rcWork;
        let m = info.rcMonitor;
        list.push(DisplayInfo {
            id: hmonitor as isize as i64,
            work_left: w.left,
            work_top: w.top,
            work_width: (w.right - w.left).max(1),
            work_height: (w.bottom - w.top).max(1),
            full_left: m.left,
            full_top: m.top,
            full_width: (m.right - m.left).max(1),
            full_height: (m.bottom - m.top).max(1),
            scale_factor: scale,
            is_primary: (info.dwFlags & 1) != 0, // MONITORINFOF_PRIMARY
        });
    }
    1
}

pub fn enumerate_displays() -> Vec<DisplayInfo> {
    let mut list: Vec<DisplayInfo> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(
            std::ptr::null_mut(),
            std::ptr::null(),
            Some(enum_monitor_proc),
            (&mut list as *mut Vec<DisplayInfo>) as LPARAM,
        );
    }
    list.sort_by(|a, b| b.is_primary.cmp(&a.is_primary).then(a.full_left.cmp(&b.full_left)).then(a.full_top.cmp(&b.full_top)));
    list
}

pub fn apply_overlay_styles(hwnd_raw: isize, ignore_cursor: bool, focusable: bool) {
    let hwnd = hwnd_raw as HWND;
    unsafe {
        let mut ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        // Always keep WS_EX_TOOLWINDOW: hides from Taskbar & Alt+Tab AND makes Chromium's
        // NativeWindowOcclusionTrackerWin skip this window even while interactive (preventing
        // browsers underneath from going white due to false full-screen occlusion).
        ex = (ex & !(WS_EX_APPWINDOW as isize)) | (WS_EX_TOOLWINDOW as isize);
        if focusable {
            ex &= !(WS_EX_NOACTIVATE as isize);
        } else {
            ex |= WS_EX_NOACTIVATE as isize;
        }
        if ignore_cursor {
            ex |= (WS_EX_LAYERED | WS_EX_TRANSPARENT) as isize;
        } else {
            ex &= !((WS_EX_LAYERED | WS_EX_TRANSPARENT) as isize);
        }
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex);
        SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_NOOWNERZORDER,
        );
        if focusable {
            let _ = SetForegroundWindow(hwnd);
        }
    }
}

pub fn fit_to_display(hwnd_raw: isize, d: &DisplayInfo) {
    let hwnd = hwnd_raw as HWND;
    unsafe {
        SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            d.work_left,
            d.work_top,
            d.work_width,
            d.work_height,
            SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        );
    }
}

pub fn show_inactive(hwnd_raw: isize) {
    let hwnd = hwnd_raw as HWND;
    unsafe {
        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER,
        );
    }
}

pub fn hide_window(hwnd_raw: isize) {
    let hwnd = hwnd_raw as HWND;
    unsafe {
        ShowWindow(hwnd, SW_HIDE);
    }
}

pub fn get_cursor_pos() -> Option<(i32, i32)> {
    let mut pt = POINT { x: 0, y: 0 };
    let ok = unsafe { GetCursorPos(&mut pt) };
    if ok != 0 { Some((pt.x, pt.y)) } else { None }
}

pub fn get_system_idle_ms() -> u64 {
    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    let ok = unsafe { GetLastInputInfo(&mut info) };
    if ok == 0 {
        return 0;
    }
    let now = unsafe { GetTickCount() };
    now.wrapping_sub(info.dwTime) as u64
}

pub fn is_process_alive(pid: u32) -> bool {
    if pid <= 1 {
        return true;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code: u32 = 0;
        let ok = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        ok != 0 && code == STILL_ACTIVE as u32
    }
}

pub fn open_external_url(url: &str) {
    if !url.starts_with("https://") {
        return;
    }
    let op: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
    let target: Vec<u16> = OsStr::new(url).encode_wide().chain(Some(0)).collect();
    unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            op.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOW,
        );
    }
}
