use std::path::Path;

pub fn trash_path(abs: &Path) -> Result<(), String> {
    let meta = abs.symlink_metadata().map_err(|_| "read")?;
    if meta.is_symlink() || !(meta.is_file() || meta.is_dir()) {
        return Err("read".into());
    }
    #[cfg(all(target_os = "macos", not(test)))]
    {
        use objc2_foundation::{NSFileManager, NSString, NSURL};
        let path_str = abs.to_str().ok_or_else(|| "read".to_owned())?;
        let url = NSURL::fileURLWithPath(&NSString::from_str(path_str));
        NSFileManager::defaultManager()
            .trashItemAtURL_resultingItemURL_error(&url, None)
            .map_err(|_| "trashFailed".to_owned())
    }
    #[cfg(all(windows, not(test)))]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::{
            SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
            FO_DELETE, SHFILEOPSTRUCTW,
        };
        let from: Vec<_> = crate::desktop::clean_path(abs)
            .as_os_str()
            .encode_wide()
            .chain([0, 0])
            .collect();
        let mut op = SHFILEOPSTRUCTW {
            wFunc: FO_DELETE,
            pFrom: from.as_ptr(),
            fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT) as u16,
            ..Default::default()
        };
        // The double-NUL terminated source list lives through this synchronous call.
        if unsafe { SHFileOperationW(&mut op) } == 0 && op.fAnyOperationsAborted == 0 {
            Ok(())
        } else {
            Err("trashFailed".into())
        }
    }
    #[cfg(any(not(any(target_os = "macos", windows)), test))]
    {
        if meta.is_dir() {
            std::fs::remove_dir_all(abs)
        } else {
            std::fs::remove_file(abs)
        }
        .map_err(|_| "trashFailed".to_owned())
    }
}
