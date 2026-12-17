// Call from Tauri setup on the main thread with Overlay and hiddenTitle.
use objc2::MainThreadOnly;
use objc2_app_kit::{NSTitlebarSeparatorStyle, NSToolbar, NSWindow, NSWindowToolbarStyle};
use objc2_foundation::{MainThreadMarker, NSString};

pub fn unified(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let main = MainThreadMarker::new().expect("window setup must run on AppKit's thread");
    // SAFETY: the live Tauri window owns this NSWindow throughout setup.
    let native = unsafe { &*window.ns_window()?.cast::<NSWindow>() };
    if native.toolbar().is_none() {
        let id = NSString::from_str("kit.toolbar");
        let toolbar = NSToolbar::initWithIdentifier(NSToolbar::alloc(main), &id);
        native.setToolbar(Some(&toolbar));
    }
    native.setToolbarStyle(NSWindowToolbarStyle::Unified);
    native.setTitlebarAppearsTransparent(true);
    native.setTitlebarSeparatorStyle(NSTitlebarSeparatorStyle::None);
    Ok(())
}
