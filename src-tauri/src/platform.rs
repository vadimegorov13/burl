//! macOS window details Tauri doesn't cover: Burl draws its own window buttons
//! in the left rail, so the standard ones are hidden; and pictures of the
//! window's contents for the test harness.

#[cfg(target_os = "macos")]
pub fn hide_traffic_lights(window: &tauri::WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowButton};
    let Ok(ptr) = window.ns_window() else { return };
    let w = window.clone();
    let ptr = ptr as usize;
    let _ = w.run_on_main_thread(move || {
        let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        for b in [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton] {
            if let Some(btn) = ns.standardWindowButton(b) {
                btn.setHidden(true);
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub fn hide_traffic_lights(_window: &tauri::WebviewWindow) {}

/// A PNG of the web view's contents (no Screen Recording permission needed).
#[cfg(all(target_os = "macos", feature = "harness"))]
pub fn snapshot(window: &tauri::WebviewWindow, done: Box<dyn FnOnce(Result<Vec<u8>, String>) + Send>) {
    use block2::RcBlock;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError};
    use objc2_web_kit::WKWebView;
    use std::sync::Mutex;
    let done = std::sync::Arc::new(Mutex::new(Some(done)));
    let d2 = done.clone();
    let r = window.with_webview(move |wv| {
        let view: &WKWebView = unsafe { &*(wv.inner() as *const WKWebView) };
        let done = d2.clone();
        let block = RcBlock::new(move |img: *mut NSImage, _err: *mut NSError| {
            let result = (|| {
                let img = unsafe { img.as_ref() }.ok_or("no image")?;
                let tiff = img.TIFFRepresentation().ok_or("no tiff")?;
                let rep = NSBitmapImageRep::imageRepWithData(&tiff).ok_or("no rep")?;
                let png = unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }.ok_or("no png")?;
                Ok::<Vec<u8>, &str>(png.to_vec())
            })()
            .map_err(|e| e.to_string());
            if let Some(f) = done.lock().unwrap().take() {
                f(result);
            }
        });
        unsafe { view.takeSnapshotWithConfiguration_completionHandler(None, &block) };
    });
    if let Err(e) = r {
        if let Some(f) = done.lock().unwrap().take() {
            f(Err(e.to_string()));
        }
    }
}
