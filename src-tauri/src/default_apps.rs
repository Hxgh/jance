#[cfg(any(windows, test))]
const DEFAULT_APPS_URI: &str = "ms-settings:defaultapps";
#[cfg(any(windows, test))]
const USER_APP_URI: &str = "ms-settings:defaultapps?registeredAppUser=Jance";
#[cfg(any(windows, test))]
const MACHINE_APP_URI: &str = "ms-settings:defaultapps?registeredAppMachine=Jance";
#[cfg(windows)]
const CAPABILITIES_KEY: &str = r"Software\Hxgh\Jance\Capabilities";
#[cfg(windows)]
const REGISTERED_APPS_KEY: &str = r"Software\RegisteredApplications";
#[cfg(windows)]
const CURRENT_VERSION_KEY: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
#[cfg(windows)]
const APP_NAME: &str = "Jance";

#[cfg(any(windows, test))]
fn supports_registered_app_target(build: u32, ubr: u32) -> bool {
    match build {
        22000 => ubr >= 1817,
        22621 => ubr >= 1555,
        n if n > 22621 => true,
        _ => false,
    }
}

#[cfg(any(windows, test))]
fn icon_exe_path(raw: &str) -> &str {
    let trimmed = raw.trim();
    let without_index = match trimmed.rsplit_once(',') {
        Some((prefix, index)) if !index.is_empty() && index.bytes().all(|b| b.is_ascii_digit()) => {
            prefix.trim()
        }
        _ => trimmed,
    };
    without_index
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(without_index)
}

#[cfg(any(windows, test))]
fn choose_settings_uri(
    supports_target: bool,
    user_icon: Option<&str>,
    machine_icon: Option<&str>,
    current_exe: Option<&str>,
) -> &'static str {
    if !supports_target {
        return DEFAULT_APPS_URI;
    }
    match (user_icon, machine_icon) {
        (Some(user), Some(machine)) => {
            if let Some(exe) = current_exe {
                let exe = exe.trim_matches('"');
                if icon_exe_path(user).eq_ignore_ascii_case(exe) {
                    return USER_APP_URI;
                }
                if icon_exe_path(machine).eq_ignore_ascii_case(exe) {
                    return MACHINE_APP_URI;
                }
            }
            USER_APP_URI
        }
        (Some(_), None) => USER_APP_URI,
        (None, Some(_)) => MACHINE_APP_URI,
        (None, None) => DEFAULT_APPS_URI,
    }
}

#[cfg(windows)]
mod win {
    use super::{
        choose_settings_uri, supports_registered_app_target, APP_NAME, CAPABILITIES_KEY,
        CURRENT_VERSION_KEY, DEFAULT_APPS_URI, REGISTERED_APPS_KEY,
    };
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
    };
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    fn wide_nul(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    fn read_sz(root: HKEY, subkey: &str, name: &str) -> Option<String> {
        let subkey = wide_nul(subkey);
        let name = wide_nul(name);
        let mut bytes: u32 = 0;
        let rc = unsafe {
            RegGetValueW(
                root,
                subkey.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut bytes,
            )
        };
        if rc != 0 || !(2..=8192).contains(&bytes) {
            return None;
        }
        let mut buf = vec![0u16; (bytes as usize).div_ceil(2)];
        let rc = unsafe {
            RegGetValueW(
                root,
                subkey.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        if rc != 0 {
            return None;
        }
        let units = ((bytes as usize) / 2).min(buf.len());
        let slice = &buf[..units];
        let len = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        String::from_utf16(&slice[..len]).ok()
    }

    fn read_dword(root: HKEY, subkey: &str, name: &str) -> Option<u32> {
        let subkey = wide_nul(subkey);
        let name = wide_nul(name);
        let mut value: u32 = 0;
        let mut bytes = std::mem::size_of::<u32>() as u32;
        let rc = unsafe {
            RegGetValueW(
                root,
                subkey.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                (&mut value as *mut u32).cast(),
                &mut bytes,
            )
        };
        (rc == 0).then_some(value)
    }

    fn registered_icon(root: HKEY) -> Option<String> {
        let target = read_sz(root, REGISTERED_APPS_KEY, APP_NAME)?;
        if !target.eq_ignore_ascii_case(CAPABILITIES_KEY) {
            return None;
        }
        read_sz(root, CAPABILITIES_KEY, "ApplicationIcon")
    }

    fn open_uri(uri: &str) -> bool {
        let verb = wide_nul("open");
        let target = wide_nul(uri);
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        (result as isize) > 32
    }

    pub(super) fn open() -> Result<(), String> {
        let supports_target = read_sz(
            HKEY_LOCAL_MACHINE,
            CURRENT_VERSION_KEY,
            "CurrentBuildNumber",
        )
        .and_then(|s| s.trim().parse::<u32>().ok())
        .zip(read_dword(HKEY_LOCAL_MACHINE, CURRENT_VERSION_KEY, "UBR"))
        .is_some_and(|(build, ubr)| supports_registered_app_target(build, ubr));
        let user_icon = registered_icon(HKEY_CURRENT_USER);
        let machine_icon = registered_icon(HKEY_LOCAL_MACHINE);
        let current_exe = std::env::current_exe()
            .ok()
            .and_then(|p| p.to_str().map(str::to_owned));
        let uri = choose_settings_uri(
            supports_target,
            user_icon.as_deref(),
            machine_icon.as_deref(),
            current_exe.as_deref(),
        );
        if open_uri(uri) {
            return Ok(());
        }
        if uri != DEFAULT_APPS_URI && open_uri(DEFAULT_APPS_URI) {
            return Ok(());
        }
        Err("openError".into())
    }
}

#[tauri::command]
pub fn open_default_apps_settings() -> Result<(), String> {
    #[cfg(windows)]
    {
        win::open()
    }
    #[cfg(not(windows))]
    {
        Err("unsupported".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win11_registered_app_target_requires_minimum_build_and_ubr() {
        assert!(!supports_registered_app_target(19045, 9999));
        assert!(!supports_registered_app_target(22000, 1816));
        assert!(supports_registered_app_target(22000, 1817));
        assert!(!supports_registered_app_target(22621, 1554));
        assert!(supports_registered_app_target(22621, 1555));
        assert!(supports_registered_app_target(22631, 0));
        assert!(supports_registered_app_target(26100, 0));
    }

    #[test]
    fn settings_uri_matches_scope_and_current_exe_with_fallback() {
        assert_eq!(
            choose_settings_uri(false, Some(r#""C:\App\jance.exe",0"#), None, None),
            DEFAULT_APPS_URI
        );
        assert_eq!(
            choose_settings_uri(true, None, None, None),
            DEFAULT_APPS_URI
        );
        assert_eq!(
            choose_settings_uri(true, Some(r#""C:\User\jance.exe",0"#), None, None),
            USER_APP_URI
        );
        assert_eq!(
            choose_settings_uri(
                true,
                None,
                Some(r#""C:\Program Files\Jance\jance.exe",0"#),
                None
            ),
            MACHINE_APP_URI
        );
        assert_eq!(
            choose_settings_uri(
                true,
                Some(r#""C:\User\jance.exe",0"#),
                Some(r#""C:\Program Files\Jance\jance.exe",0"#),
                Some(r"c:\program files\jance\jance.exe"),
            ),
            MACHINE_APP_URI
        );
        assert_eq!(
            choose_settings_uri(
                true,
                Some(r#""C:\User\jance.exe",0"#),
                Some(r#""C:\Program Files\Jance\jance.exe",0"#),
                Some(r"D:\Other\jance.exe"),
            ),
            USER_APP_URI
        );
    }

    #[test]
    fn icon_exe_path_strips_quotes_and_resource_index() {
        assert_eq!(
            icon_exe_path(r#""C:\App\jance.exe",0"#),
            r"C:\App\jance.exe"
        );
        assert_eq!(icon_exe_path(r"C:\App\jance.exe,12"), r"C:\App\jance.exe");
        assert_eq!(icon_exe_path(r"C:\App\jance.exe"), r"C:\App\jance.exe");
    }
}
