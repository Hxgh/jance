mod desktop;
mod dock;
mod filesystem;
mod git;
mod routing;
mod search;
mod watch;
#[allow(dead_code)]
#[rustfmt::skip]
#[path = "kit/window.rs"]
mod window_geometry;
mod windows;
mod workspace;

#[cfg(target_os = "macos")]
#[rustfmt::skip]
#[path = "kit/macos.rs"]
#[allow(dead_code)]
mod macos;

use std::sync::{atomic::Ordering, Arc};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_dialog::MessageDialogButtons;
use workspace::{Project, Workspace};

#[tauri::command]
fn set_external_file_open_mode(window: WebviewWindow, mode: String) -> Result<(), String> {
    let mode = routing::ExternalFileOpenMode::from_config(Some(&mode));
    let dir = window.path().app_config_dir().map_err(|_| "config")?;
    std::fs::create_dir_all(&dir).map_err(|_| "config")?;
    std::fs::write(
        dir.join("external-file-open-mode.json"),
        serde_json::to_vec(&mode.as_str()).map_err(|_| "config")?,
    )
    .map_err(|_| "config".to_owned())
}

#[tauri::command]
fn get_external_file_open_mode(window: WebviewWindow) -> Result<String, String> {
    let path = window
        .path()
        .app_config_dir()
        .map_err(|_| "config")?
        .join("external-file-open-mode.json");
    Ok(read_open_mode(&path).as_str().into())
}

fn read_open_mode(path: &std::path::Path) -> routing::ExternalFileOpenMode {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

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
            dock::remove(window.app_handle(), window.label());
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
            let receiver = window.clone();
            let next =
                workspace.select_watched(first.clone(), state.external.clone(), move |batch| {
                    if is_folder {
                        let _ = sender.send(batch);
                    } else {
                        use tauri::Emitter;
                        let _ = receiver.emit_to(receiver.label(), "external-change", ());
                    }
                })?;
            if !is_folder {
                // A document window may later acquire its first folder.
                let key = next.root.to_str().ok_or("read")?.to_owned();
                state.external.lock().unwrap().insert(key, None);
            }
            desktop::remember(&window, &next.root);
            state.add(next.id, workspace.clone());
            project = Some(next);
            workspace
        };
        let (id, _) = workspace.current().ok_or("workspace")?;
        let mut paths = Vec::new();
        let mut skipped = false;
        for path in request.paths.into_iter().skip(usize::from(is_folder)) {
            let receiver = window.clone();
            match workspace.attach(id, path, move |_| {
                use tauri::Emitter;
                let _ = receiver.emit_to(receiver.label(), "external-change", ());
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
async fn current_branch(window: WebviewWindow, id: u64) -> Result<String, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || git::current_branch(&root))
        .await
        .map_err(|_| "gitError")?
}

#[tauri::command]
async fn checkout_info(window: WebviewWindow, id: u64) -> Result<git::CheckoutInfo, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || git::checkout_info(&root))
        .await
        .map_err(|_| "gitError")?
}

fn confirm(window: &WebviewWindow, zh: bool, action: &str, message: String) -> bool {
    window
        .dialog()
        .message(message)
        .title(action)
        .parent(window)
        .buttons(MessageDialogButtons::OkCancelCustom(
            action.into(),
            if zh { "取消" } else { "Cancel" }.into(),
        ))
        .blocking_show()
}

#[tauri::command]
async fn git_action_info(window: WebviewWindow, id: u64) -> Result<git::ActionInfo, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || git::action_info(&root))
        .await
        .map_err(|_| "gitError")?
}

#[derive(serde::Deserialize)]
struct GitAction {
    op: String,
    paths: Vec<String>,
    message: String,
    expected: String,
}

#[tauri::command]
async fn git_action(
    window: WebviewWindow,
    id: u64,
    request: GitAction,
    zh: bool,
) -> Result<bool, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let GitAction { op, paths, message, expected } = request;
        let index = matches!(op.as_str(), "stage" | "unstage");
        if paths.len() > 10000 || message.len() > 65536 || index == paths.is_empty() {
            return Err("read".into());
        }
        if !index || paths.len() > 1 {
            let info = git::action_info(&root)?;
            if info.token != expected {
                return Err("stale".into());
            }
            let title = match op.as_str() {
                "stage" => ["Stage changes", "暂存更改"],
                "unstage" => ["Unstage changes", "取消暂存"],
                "commit" => ["Commit staged changes", "提交已暂存的更改"],
                "fetch" => ["Fetch", "获取远程更新"],
                "pull" => ["Fast-forward only", "仅快进拉取"],
                "push" => ["Push", "推送"],
                _ => return Err("gitError".into()),
            }[zh as usize];
            let branch = if info.branch.is_empty() { "HEAD" } else { &info.branch };
            let detail = match op.as_str() {
                "stage" | "unstage" => {
                    let count = paths.len();
                    let files = paths.iter().take(6).cloned().collect::<Vec<_>>().join("\n");
                    if zh { format!("{count} 个文件\n{files}") } else { format!("{count} files\n{files}") }
                }
                "commit" => {
                    let subject: String = message.trim().lines().next().unwrap_or_default().chars().take(200).collect();
                    if zh { format!("仅提交暂存区内容，可能运行仓库钩子。\n\n{subject}") }
                    else { format!("Only staged changes will be committed. Repository hooks may run.\n\n{subject}") }
                }
                _ if info.upstream.is_empty() => return Err("noUpstream".into()),
                "push" => format!("{branch} → {}  (↑{})", info.upstream, info.ahead),
                _ => format!("{} → {branch}", info.upstream),
            };
            if !confirm(&window, zh, title, format!("{}  ·  {branch}\n{}\n\n{detail}", title, root.display())) {
                return Ok(false);
            }
        }
        windows::workspace(&window, id)?;
        git::action(&root, &op, &paths, &message, &expected)?;
        Ok(true)
    }).await.map_err(|_| "gitError")?
}

#[tauri::command]
async fn open_worktree(
    window: WebviewWindow,
    id: u64,
    path: String,
    zh: bool,
) -> Result<(), String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let target = git::worktree_path(&root, &path)?;
        if confirm(
            &window,
            zh,
            if zh {
                "打开工作树"
            } else {
                "Open worktree"
            },
            target.display().to_string(),
        ) {
            windows::workspace(&window, id)?;
            if target != git::worktree_path(&root, &path)? {
                return Err("stale".into());
            }
            desktop::receive(window.app_handle(), window.label(), vec![target], None);
        }
        Ok(())
    })
    .await
    .map_err(|_| "gitError")?
}

#[tauri::command]
async fn switch_branch(
    window: WebviewWindow,
    id: u64,
    branch: String,
    head: String,
    target: String,
    zh: bool,
) -> Result<bool, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let info = git::checkout_info(&root)?;
        if !info.at_root
            || info.branch != branch
            || info.head != head
            || !info.branches.contains(&target)
        {
            return Err("stale".into());
        }
        let from = if branch.is_empty() { &head } else { &branch };
        let detail = if zh {
            "切换分支会更新此工作树的文件。"
        } else {
            "Switching branches updates files in this worktree."
        };
        let message = format!("{from} → {target}\n{}\n\n{detail}", root.display());
        if !confirm(
            &window,
            zh,
            if zh { "切换分支" } else { "Switch branch" },
            message,
        ) {
            return Ok(false);
        }
        windows::workspace(&window, id)?;
        git::switch_branch(&root, &branch, &head, &target)?;
        Ok(true)
    })
    .await
    .map_err(|_| "gitError")?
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

#[tauri::command]
async fn git_batch_patches(
    window: WebviewWindow,
    id: u64,
    scope: Option<Comparison>,
) -> Result<Vec<git::DiffFile>, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let pair = scope
            .as_ref()
            .map(|value| (value.kind.as_str(), value.reference.as_str()));
        git::batch_patches(&root, pair)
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
                dock::remove(window.app_handle(), window.label());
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
            set_external_file_open_mode,
            get_external_file_open_mode,
            dock::update_dock,
            dock::history_list,
            dock::history_activate,
            dock::history_clear,
            git_action_info,
            git_action,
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
            current_branch,
            checkout_info,
            open_worktree,
            switch_branch,
            desktop::file_action,
            list_directory,
            read_file,
            read_image,
            git_changes,
            git_patch,
            git_batch_patches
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
                    .cut()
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
        dock::install(app.handle());
        desktop::receive(app.handle(), "main", launch, None);
        let window = app.get_webview_window("main").unwrap();
        #[cfg(target_os = "macos")]
        macos::unified_compact(&window)?;
        desktop::restore_window(&window);
        Ok(())
    })
    .build(tauri::generate_context!())
    .expect("Jance could not start")
    .run(|app, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { ref urls } = event {
            let windows = app.webview_windows();
            let focused = windows
                .values()
                .find(|w| w.is_focused().unwrap_or(false))
                .map(|w| w.label().to_owned());
            let mode = app
                .path()
                .app_config_dir()
                .ok()
                .map(|dir| read_open_mode(&dir.join("external-file-open-mode.json")))
                .unwrap_or_default();
            let state = app.state::<windows::Windows>();
            let snapshots = state
                .snapshot()
                .into_iter()
                .map(|(label, state)| routing::WindowSnapshot {
                    focused: focused.as_deref() == Some(label.as_str()),
                    standalone: state
                        .workspace_snapshot()
                        .iter()
                        .all(|(_, _, folder)| !*folder),
                    workspaces: state
                        .workspace_snapshot()
                        .into_iter()
                        .map(|(id, root, folder)| routing::WorkspaceSnapshot { id, root, folder })
                        .collect(),
                    label,
                })
                .collect::<Vec<_>>();
            for path in urls
                .iter()
                .filter_map(|url| url.to_file_path().ok()?.canonicalize().ok())
            {
                let target = routing::route_external_path(
                    &path,
                    path.is_dir(),
                    mode,
                    &snapshots,
                    focused.as_deref(),
                );
                match target {
                    routing::OpenTarget::ExistingWorkspace { window, workspace } => {
                        use tauri::Emitter;
                        let Some(target) = windows.get(&window) else {
                            continue;
                        };
                        dock::focus(target);
                        // Activate and open atomically: a subsequent Opened URL can
                        // target another workspace before the webview drains its queue.
                        if let Ok(ws) = windows::workspace(target, workspace) {
                            if let Ok(key) = ws.attach(workspace, path, |_| {}) {
                                let _ = app.emit_to(
                                    target.label(),
                                    "dock-select",
                                    serde_json::json!({"id":workspace,"path":key}),
                                );
                            }
                        }
                    }
                    routing::OpenTarget::ExistingWindow { window } => {
                        if let Some(target) = windows.get(&window) {
                            dock::focus(target);
                        }
                        desktop::receive(app, &window, vec![path], None);
                    }
                    routing::OpenTarget::NewWindow => {
                        let request = desktop::Request {
                            paths: vec![path],
                            position: None,
                        };
                        let _ = windows::create(app, Some(request));
                    }
                }
            }
        }
        if let tauri::RunEvent::ExitRequested { .. } = event {
            desktop::save_window(app);
        }
    });
}
