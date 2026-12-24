use crate::{desktop::Request, workspace::Workspace};
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tauri::{Manager, WebviewWindow};

#[derive(Default)]
pub struct Windows(Mutex<HashMap<String, Arc<WindowState>>>);

#[derive(Default)]
pub struct WindowState {
    #[cfg(target_os = "macos")]
    pub edited: std::sync::atomic::AtomicBool,
    #[cfg(target_os = "macos")]
    pub quit_prompted: std::sync::atomic::AtomicBool,
    pub incoming: Mutex<VecDeque<Request>>,
    pub external: crate::workspace::ExternalFiles,
    workspaces: Mutex<HashMap<u64, Arc<Workspace>>>,
    search: AtomicU64,
    tree_search: AtomicU64,
}

impl Windows {
    /// Snapshot workspace roots for external-file routing.  The returned
    /// states are Arc-backed so callers may inspect them without holding the
    /// global map lock while filesystem validation runs.
    pub fn snapshot(&self) -> Vec<(String, Arc<WindowState>)> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .map(|(label, state)| (label.clone(), state.clone()))
            .collect()
    }
}

impl Windows {
    pub fn get(&self, label: &str) -> Arc<WindowState> {
        self.0
            .lock()
            .unwrap()
            .entry(label.into())
            .or_default()
            .clone()
    }

    pub fn remove(&self, label: &str) {
        self.0.lock().unwrap().remove(label);
    }
}

impl WindowState {
    pub fn add(&self, id: u64, workspace: Arc<Workspace>) {
        self.workspaces.lock().unwrap().insert(id, workspace);
    }
    pub fn get(&self, id: u64) -> Result<Arc<Workspace>, String> {
        self.workspaces
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or("workspace".into())
    }
    pub fn close(&self, id: u64) {
        self.workspaces.lock().unwrap().remove(&id);
    }
    // The tree filter stays mounted while the user searches in Finder.
    pub fn search_ticket(&self, tree: bool) -> &AtomicU64 {
        if tree {
            &self.tree_search
        } else {
            &self.search
        }
    }
    pub fn reset(&self) {
        self.workspaces.lock().unwrap().clear();
        self.external.lock().unwrap().clear();
        self.search.fetch_add(1, Ordering::Relaxed);
        self.tree_search.fetch_add(1, Ordering::Relaxed);
    }

    pub fn workspace_snapshot(&self) -> Vec<(u64, std::path::PathBuf, bool)> {
        self.workspaces
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(id, workspace)| {
                let (current, root) = workspace.current()?;
                if current != *id {
                    return None;
                }
                let folder = root.is_dir();
                Some((*id, root, folder))
            })
            .collect()
    }
}

pub fn state(window: &WebviewWindow) -> Arc<WindowState> {
    window.state::<Windows>().get(window.label())
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn window_edited(window: WebviewWindow, edited: bool, resume_quit: bool) {
    let state = state(&window);
    state.edited.store(edited, Ordering::Release);
    if !edited && resume_quit && state.quit_prompted.swap(false, Ordering::AcqRel) {
        // Re-enter AppKit so another window can still veto quitting.
        let _ = window.run_on_main_thread(|| {
            if let Some(mtm) = objc2_foundation::MainThreadMarker::new() {
                objc2_app_kit::NSApplication::sharedApplication(mtm).terminate(None);
            }
        });
    }
}

pub fn workspace(window: &WebviewWindow, id: u64) -> Result<Arc<Workspace>, String> {
    state(window).get(id)
}

#[tauri::command]
pub fn close_project(window: WebviewWindow, id: u64) {
    state(&window).close(id);
    crate::dock::close(&window, id);
}

#[tauri::command]
pub fn activate_project(window: WebviewWindow, id: u64) -> Result<(), String> {
    let root = workspace(&window, id)?.root(id)?;
    crate::desktop::remember(&window, &root);
    Ok(())
}

pub fn create(app: &tauri::AppHandle, request: Option<Request>) -> Result<(), String> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let mut config = app.config().app.windows[0].clone();
    config.label = format!("viewer-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let label = config.label.clone();
    let windows = app.state::<Windows>();
    #[cfg(target_os = "macos")]
    let from_idle = app.webview_windows().is_empty();
    if let Some(request) = request {
        crate::desktop::enqueue(&windows.get(&label), request.paths, request.position);
    }
    let result = tauri::WebviewWindowBuilder::from_config(app, &config)
        .and_then(|builder| builder.visible(false).build())
        .and_then(|window| {
            #[cfg(windows)]
            crate::windows_platform::configure_webview(&window);
            #[cfg(target_os = "macos")]
            crate::macos::unified_compact(&window)?;
            #[cfg(target_os = "macos")]
            if from_idle {
                crate::desktop::restore_window(&window);
            }
            window.show()?;
            #[cfg(target_os = "macos")]
            crate::macos::refresh(&window);
            window.set_focus()?;
            #[cfg(target_os = "macos")]
            if from_idle {
                crate::dock::set_idle(app, false);
            }
            Ok(())
        });
    result.map_err(|_| {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.destroy();
        }
        windows.remove(&label);
        "openError".into()
    })
}

#[tauri::command]
pub async fn new_window(
    window: WebviewWindow,
    id: Option<u64>,
    path: Option<String>,
) -> Result<(), String> {
    let request = if let Some(id) = id {
        let ws = workspace(&window, id)?;
        let item = match path {
            Some(path) => {
                let (root, key) = ws.file_root(id, &path)?;
                crate::workspace::resolve(&root, &key)?
            }
            None => ws.directory(id)?,
        };
        Some(Request {
            paths: vec![item],
            position: None,
        })
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || launch(&window, request))
        .await
        .map_err(|_| "openError")?
}

// The caller is on a blocking worker. AppKit window setup belongs to the main thread.
pub fn launch(window: &WebviewWindow, request: Option<Request>) -> Result<(), String> {
    let app = window.app_handle().clone();
    let (send, receive) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let _ = send.send(create(&app, request));
        })
        .map_err(|_| "openError")?;
    receive.recv().map_err(|_| "openError")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grants_and_cancellation_are_per_window_and_project() {
        let windows = Windows::default();
        let root = tempfile::tempdir().unwrap();
        let a = windows.get("main");
        let b = windows.get("viewer-2");
        let ws = Arc::new(Workspace::default());
        let id = ws.select(root.path().into()).unwrap().id;
        a.add(id, ws);
        assert!(a.get(id).is_ok());
        assert!(b.get(id).is_err());
        a.search_ticket(false).fetch_add(1, Ordering::Relaxed);
        assert_eq!(b.search_ticket(false).load(Ordering::Relaxed), 0);
        assert_eq!(a.search_ticket(true).load(Ordering::Relaxed), 0);
        a.search_ticket(true).fetch_add(1, Ordering::Relaxed);
        assert_eq!(a.search_ticket(false).load(Ordering::Relaxed), 1);
        assert_eq!(b.search_ticket(true).load(Ordering::Relaxed), 0);
        a.close(id);
        assert!(a.get(id).is_err());
        a.reset();
        assert_eq!(a.search_ticket(false).load(Ordering::Relaxed), 2);
        assert_eq!(a.search_ticket(true).load(Ordering::Relaxed), 2);
        windows.remove("main");
        assert!(!Arc::ptr_eq(&windows.get("main"), &a));
    }
}
