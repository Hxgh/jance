mod desktop;
mod filesystem;
mod git;
mod search;
mod watch;
#[allow(dead_code)]
#[path = "kit/window.rs"]
mod window_geometry;
mod windows;
mod workspace;

#[cfg(target_os = "macos")]
#[path = "kit/macos.rs"]
mod macos;

use std::sync::{atomic::Ordering, Arc};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use workspace::{Project, Workspace};

#[derive(serde::Serialize)]
struct Opened {
    project: Option<Project>,
    paths: Vec<String>,
    position: Option<[f64; 2]>,
    skipped: bool,
    more: bool,
}

#[tauri::command]
async fn choose_project(
    window: tauri::WebviewWindow,
    file: bool,
    active: Option<u64>,
    separate: bool,
    source: Option<String>,
    updates: tauri::ipc::Channel<watch::Batch>,
) -> Result<Option<Opened>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = windows::state(&window);
        if source.as_deref() == Some("startup") {
            state.reset();
        }
        let request = if let Some(source) = source {
            desktop::incoming(&window, source == "startup")
        } else {
            let dialog = window.dialog().file().set_parent(&window);
            let selected = if file {
                dialog.blocking_pick_files()
            } else {
                dialog.blocking_pick_folder().map(|p| vec![p])
            };
            selected
                .map(|selected| {
                    let paths = selected
                        .into_iter()
                        .map(|p| p.into_path().map_err(|_| "read"))
                        .collect::<Result<Vec<_>, _>>()?;
                    Ok::<_, String>(desktop::Request {
                        paths,
                        position: None,
                    })
                })
                .transpose()?
        };
        let Some(request) = request else {
            return Ok(None);
        };
        if separate {
            windows::launch(&window, Some(request))?;
            return Ok(None);
        }
        let first = request.paths.first().ok_or("read")?;
        let is_folder = first.is_dir();
        let mut project = None;
        let workspace = if !is_folder && active.is_some() {
            state.get(active.ok_or("workspace")?)?
        } else {
            let workspace = Arc::new(Workspace::default());
            let sender = updates.clone();
            let next = workspace.select_watched(first.clone(), move |batch| {
                let _ = sender.send(batch);
            })?;
            desktop::remember(&window, &next.root);
            state.add(next.id, workspace.clone());
            project = Some(next);
            workspace
        };
        let (id, _) = workspace.current().ok_or("workspace")?;
        let mut paths = Vec::new();
        let mut skipped = false;
        for path in request.paths.into_iter().skip(usize::from(is_folder)) {
            let sender = updates.clone();
            match workspace.attach(id, path, move |batch| {
                let _ = sender.send(batch);
            }) {
                Ok(path) => paths.push(path),
                Err(_) => skipped = true,
            }
        }
        let more = !state.incoming.lock().unwrap().is_empty();
        Ok(Some(Opened {
            more,
            project,
            paths,
            position: request.position,
            skipped,
        }))
    })
    .await
    .map_err(|_| "read")?
}

#[tauri::command]
async fn list_directory(
    window: WebviewWindow,
    id: u64,
    directory: String,
) -> Result<Vec<String>, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || filesystem::list(&root, &directory))
        .await
        .map_err(|_| "read")?
}

#[tauri::command]
async fn read_file(
    window: WebviewWindow,
    id: u64,
    path: String,
    offset: u64,
) -> Result<filesystem::preview::Preview, String> {
    let (root, path) = windows::workspace(&window, id)?.file_root(id, &path)?;
    tauri::async_runtime::spawn_blocking(move || filesystem::read(&root, &path, offset))
        .await
        .map_err(|_| "read")?
}

#[tauri::command]
async fn read_image(
    window: WebviewWindow,
    id: u64,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let (root, path) = windows::workspace(&window, id)?.file_root(id, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        filesystem::image::read(&root, &path).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|_| "read")?
}

#[tauri::command]
async fn inspect_document(
    window: WebviewWindow,
    id: u64,
    path: String,
) -> Result<filesystem::document::Info, String> {
    let (root, path) = windows::workspace(&window, id)?.file_root(id, &path)?;
    tauri::async_runtime::spawn_blocking(move || filesystem::document::inspect(&root, &path))
        .await
        .map_err(|_| "read")?
}

#[tauri::command]
async fn read_document(
    window: WebviewWindow,
    id: u64,
    path: String,
    revision: String,
    offset: u64,
    length: u32,
) -> Result<tauri::ipc::Response, String> {
    let (root, path) = windows::workspace(&window, id)?.file_root(id, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        filesystem::document::read(&root, &path, &revision, offset, length)
            .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|_| "read")?
}

#[derive(serde::Deserialize)]
struct Comparison {
    kind: String,
    reference: String,
}

#[tauri::command]
async fn git_history(window: WebviewWindow, id: u64) -> Result<git::History, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || git::history(&root))
        .await
        .map_err(|_| "gitError")?
}

#[tauri::command]
fn stop_search(window: WebviewWindow) {
    windows::state(&window)
        .search
        .fetch_add(1, Ordering::Relaxed);
}

#[tauri::command]
async fn search_project(
    window: WebviewWindow,
    id: u64,
    query: String,
    content: bool,
) -> Result<search::Results, String> {
    let root = windows::workspace(&window, id)?.root(id)?;
    let state = windows::state(&window);
    let ticket = state.search.fetch_add(1, Ordering::Relaxed) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        search::search(&root, &query, content, || {
            state.search.load(Ordering::Relaxed) != ticket
        })
    })
    .await
    .map_err(|_| "read")?
}

#[tauri::command]
async fn git_changes(
    window: WebviewWindow,
    id: u64,
    scope: Option<Comparison>,
) -> Result<Vec<git::Change>, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || match scope {
        Some(scope) => git::compare_changes(&root, &scope.kind, &scope.reference),
        None => git::changes(&root),
    })
    .await
    .map_err(|_| "gitError")?
}

#[tauri::command]
async fn git_patch(
    window: WebviewWindow,
    id: u64,
    path: String,
    staged: bool,
    scope: Option<Comparison>,
) -> Result<String, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || match scope {
        Some(scope) => git::compare_patch(&root, &scope.kind, &scope.reference, &path),
        None => git::patch(&root, &path, staged),
    })
    .await
    .map_err(|_| "gitError")?
}

pub fn run() {
    let launch: Vec<_> = std::env::args_os()
        .skip(1)
        .filter_map(|p| std::path::PathBuf::from(p).canonicalize().ok())
        .collect();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(windows::Windows::default())
        .register_asynchronous_uri_scheme_protocol("jance-media", filesystem::media::serve)
        .on_webview_event(|view, event| {
            if let tauri::WebviewEvent::DragDrop(event) = event {
                desktop::drag(view.app_handle(), view.label(), event);
            }
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::DragDrop(event) => {
                desktop::drag(window.app_handle(), window.label(), event)
            }
            tauri::WindowEvent::Destroyed => {
                window.state::<windows::Windows>().remove(window.label())
            }
            tauri::WindowEvent::CloseRequested { .. } => {
                if window.label() == "main" {
                    desktop::save_window(window);
                }
            }
            _ => (),
        })
        .invoke_handler(tauri::generate_handler![
            choose_project,
            filesystem::media::open_media,
            filesystem::media::close_media,
            windows::new_window,
            windows::close_project,
            windows::activate_project,
            inspect_document,
            read_document,
            search_project,
            stop_search,
            git_history,
            desktop::file_action,
            list_directory,
            read_file,
            read_image,
            git_changes,
            git_patch
        ]);
    #[cfg(target_os = "macos")]
    let app = app.menu(|app| {
        // Leave Cmd+W to the tab strip instead of the default Close Window accelerator.
        use tauri::menu::{MenuBuilder, SubmenuBuilder};
        MenuBuilder::new(app)
            .item(
                &SubmenuBuilder::new(app, "Jance")
                    .hide()
                    .hide_others()
                    .show_all()
                    .separator()
                    .quit()
                    .build()?,
            )
            .item(
                &SubmenuBuilder::new(app, "Edit")
                    .copy()
                    .paste()
                    .select_all()
                    .build()?,
            )
            .item(
                &SubmenuBuilder::new(app, "Window")
                    .minimize()
                    .maximize()
                    .fullscreen()
                    .build()?,
            )
            .build()
    });
    app.setup(move |app| {
        desktop::receive(app.handle(), "main", launch, None);
        let window = app.get_webview_window("main").unwrap();
        #[cfg(target_os = "macos")]
        macos::unified(&window)?;
        desktop::restore_window(&window);
        Ok(())
    })
    .build(tauri::generate_context!())
    .expect("Jance could not start")
    .run(|app, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { ref urls } = event {
            let windows = app.webview_windows();
            let Some(target) = windows
                .values()
                .find(|w| w.is_focused().unwrap_or(false))
                .or_else(|| windows.get("main"))
                .or_else(|| windows.values().next())
            else {
                return;
            };
            desktop::receive(
                app,
                target.label(),
                urls.iter()
                    .filter_map(|url| url.to_file_path().ok())
                    .collect(),
                None,
            );
        }
        if let tauri::RunEvent::ExitRequested { .. } = event {
            desktop::save_window(app);
        }
    });
}
