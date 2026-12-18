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
    pub incoming: Mutex<VecDeque<Request>>,
    pub external: crate::workspace::ExternalFiles,
    workspaces: Mutex<HashMap<u64, Arc<Workspace>>>,
    pub search: AtomicU64,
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
    pub fn reset(&self) {
        self.workspaces.lock().unwrap().clear();
        self.external.lock().unwrap().clear();
        self.search.fetch_add(1, Ordering::Relaxed);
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
    if let Some(request) = request {
        windows
            .get(&label)
            .incoming
            .lock()
            .unwrap()
            .push_back(request);
    }
    let result = tauri::WebviewWindowBuilder::from_config(app, &config)
        .and_then(|builder| builder.visible(false).build())
        .and_then(|window| {
            #[cfg(target_os = "macos")]
            crate::macos::unified_compact(&window)?;
            window.show()?;
            #[cfg(target_os = "macos")]
            crate::macos::refresh(&window);
            window.set_focus()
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
        a.search.fetch_add(1, Ordering::Relaxed);
        assert_eq!(b.search.load(Ordering::Relaxed), 0);
        a.close(id);
        assert!(a.get(id).is_err());
        windows.remove("main");
        assert!(!Arc::ptr_eq(&windows.get("main"), &a));
    }
}
