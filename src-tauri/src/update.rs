use crate::kit::update::{self, ManagerState, UpdateConfig, UpdateState};
use crate::kit::updater;
use std::collections::HashSet;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, State, Window};
use tauri_plugin_opener::OpenerExt;

const REPO: &str = "Hxgh/jance";
const RELEASES_PREFIX: &str = "https://github.com/Hxgh/jance/releases/tag/";
const RELEASES_LATEST_URL: &str = "https://github.com/Hxgh/jance/releases/latest";
const UPDATE_PUBKEY: &str = include_str!("../jance-updater.key.pub");

fn dirty_windows() -> &'static Mutex<HashSet<String>> {
    static DIRTY: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    DIRTY.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn clear_window_unsaved(label: &str) {
    if let Ok(mut set) = dirty_windows().lock() {
        set.remove(label);
    }
}

pub fn create_manager() -> Result<ManagerState, String> {
    ManagerState::new(UpdateConfig {
        repo: REPO,
        bundle_name: "Jance.app",
        bundle_id: Some("com.github.hxgh.jance"),
        expected_team_id: None,
        user_agent: concat!("Jance/", env!("CARGO_PKG_VERSION")),
    })
    .with_before_install(Arc::new(|_app| {
        if dirty_windows()
            .lock()
            .map(|set| !set.is_empty())
            .unwrap_or(false)
        {
            return Err("unsaved_changes".to_owned());
        }
        Ok(())
    }))
    .with_minisign_pubkey(UPDATE_PUBKEY)
}

pub fn cleanup_stale_artifacts(app: &AppHandle) {
    if let Ok(dir) = update::updates_dir(app) {
        update::cleanup_updates_dir(&dir, &app.package_info().version.to_string());
    }
}

#[tauri::command]
pub fn set_unsaved_state(window: Window, dirty: bool) {
    if let Ok(mut set) = dirty_windows().lock() {
        if dirty {
            set.insert(window.label().to_owned());
        } else {
            set.remove(window.label());
        }
    }
}

#[tauri::command]
pub async fn update_state(mgr: State<'_, ManagerState>) -> Result<UpdateState, String> {
    Ok(mgr.snapshot().await)
}

#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    mgr: State<'_, ManagerState>,
    silent: Option<bool>,
) -> Result<UpdateState, String> {
    Ok(update::check_for_updates(&app, &mgr, silent.unwrap_or(false)).await)
}

#[tauri::command]
pub async fn download_update(
    app: AppHandle,
    mgr: State<'_, ManagerState>,
) -> Result<UpdateState, String> {
    update::start_download(&app, &mgr).await
}

#[tauri::command]
pub async fn pause_update(
    app: AppHandle,
    mgr: State<'_, ManagerState>,
) -> Result<UpdateState, String> {
    Ok(update::pause_download(&app, &mgr).await)
}

#[tauri::command]
pub async fn cancel_update(
    app: AppHandle,
    mgr: State<'_, ManagerState>,
) -> Result<UpdateState, String> {
    Ok(update::cancel_download(&app, &mgr).await)
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    mgr: State<'_, ManagerState>,
) -> Result<UpdateState, String> {
    update::install_update(&app, &mgr).await
}

#[tauri::command]
pub fn open_release_page(app: AppHandle, url: Option<String>) -> Result<(), String> {
    let target = match url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) if is_allowed_release_page_url(raw) => raw,
        Some(_) => return Err("unsupported".into()),
        None => RELEASES_LATEST_URL,
    };
    app.opener()
        .open_url(target, None::<&str>)
        .map_err(|_| "openError".into())
}

fn is_allowed_release_page_url(raw: &str) -> bool {
    if !updater::is_allowed_github_url(raw) {
        return false;
    }
    if raw == RELEASES_LATEST_URL {
        return true;
    }
    let Some(tag) = raw.strip_prefix(RELEASES_PREFIX) else {
        return false;
    };
    !tag.is_empty()
        && tag
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'+'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_minisign_pubkey_decodes_cleanly() {
        assert!(create_manager().is_ok());
    }

    #[test]
    fn release_page_allowlist_accepts_only_repo_release_pages() {
        assert!(is_allowed_release_page_url(
            "https://github.com/Hxgh/jance/releases/latest"
        ));
        assert!(is_allowed_release_page_url(
            "https://github.com/Hxgh/jance/releases/tag/v0.6.1"
        ));
        assert!(!is_allowed_release_page_url(
            "https://github.com/other/repo/releases/tag/v1.0.0"
        ));
        assert!(!is_allowed_release_page_url(
            "http://github.com/Hxgh/jance/releases/tag/v0.6.1"
        ));
        assert!(!is_allowed_release_page_url("https://example.com"));
        assert!(!is_allowed_release_page_url(
            "https://github.com/Hxgh/jance/releases/tag/v0.6.1\nfoo"
        ));
    }
}
