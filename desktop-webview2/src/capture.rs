use base64::Engine as _;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::RgbImage;
use windows_sys::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CAPTUREBLT, CreateCompatibleBitmap,
    CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC,
    SRCCOPY, SelectObject,
};

use crate::win32::DisplayInfo;

const CAPTURE_MAX_WIDTH: u32 = 1920;

#[derive(Debug)]
pub struct CapturedScreen {
    pub data_base64: String,
    pub width: u32,
    pub height: u32,
}

pub fn capture_display(display: &DisplayInfo) -> Option<CapturedScreen> {
    let width = display.full_width.max(1) as u32;
    let height = display.full_height.max(1) as u32;
    let mut bgra = vec![0u8; (width as usize) * (height as usize) * 4];

    unsafe {
        let screen_dc = GetDC(std::ptr::null_mut());
        if screen_dc.is_null() {
            return None;
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.is_null() {
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            return None;
        }
        let bmp = CreateCompatibleBitmap(screen_dc, width as i32, height as i32);
        if bmp.is_null() {
            DeleteDC(mem_dc);
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            return None;
        }
        let prev = SelectObject(mem_dc, bmp);
        let blt_ok = BitBlt(
            mem_dc,
            0,
            0,
            width as i32,
            height as i32,
            screen_dc,
            display.full_left,
            display.full_top,
            SRCCOPY | CAPTUREBLT,
        );

        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = width as i32;
        // Negative height requests a top-down DIB.
        bmi.bmiHeader.biHeight = -(height as i32);
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;

        let dib_ok = if blt_ok != 0 {
            GetDIBits(
                mem_dc,
                bmp,
                0,
                height,
                bgra.as_mut_ptr() as *mut _,
                &mut bmi,
                DIB_RGB_COLORS,
            )
        } else {
            0
        };

        SelectObject(mem_dc, prev);
        DeleteObject(bmp);
        DeleteDC(mem_dc);
        ReleaseDC(std::ptr::null_mut(), screen_dc);

        if dib_ok == 0 {
            return None;
        }
    }

    let mut rgb = Vec::with_capacity((width as usize) * (height as usize) * 3);
    for px in bgra.chunks_exact(4) {
        rgb.push(px[2]);
        rgb.push(px[1]);
        rgb.push(px[0]);
    }
    let img = RgbImage::from_raw(width, height, rgb)?;
    let (out_w, out_h, final_img) = if width > CAPTURE_MAX_WIDTH {
        let target_h = ((CAPTURE_MAX_WIDTH as f64 * height as f64) / width as f64).round().max(1.0) as u32;
        (CAPTURE_MAX_WIDTH, target_h, image::imageops::resize(&img, CAPTURE_MAX_WIDTH, target_h, FilterType::Triangle))
    } else {
        (width, height, img)
    };

    let mut jpeg_bytes = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut jpeg_bytes, 82);
    encoder.encode_image(&final_img).ok()?;

    Some(CapturedScreen {
        data_base64: base64::engine::general_purpose::STANDARD.encode(&jpeg_bytes),
        width: out_w,
        height: out_h,
    })
}
