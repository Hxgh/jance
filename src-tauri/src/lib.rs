mod default_apps;
mod desktop;
mod dock;
mod filesystem;
mod git;
mod routing;
mod search;
#[rustfmt::skip]
#[allow(dead_code)]
mod kit {
    #[path = "lifecycle.rs"]
    pub mod lifecycle;
    #[cfg(target_os = "macos")]
    #[path = "macos.rs"]
    pub mod macos;
    #[path = "update.rs"]
    pub mod update;
    #[path = "update_verify.rs"]
    pub mod update_verify;
    #[path = "updater.rs"]
    pub mod updater;
    #[path = "window.rs"]
    pub mod window;
    #[cfg(windows)]
    #[allow(clippy::manual_div_ceil)]
    #[path = "windows.rs"]
    pub mod windows;
}
mod update;
mod watch;
use kit::window as window_geometry;
mod windows;
mod workspace;

#[cfg(target_os = "macos")]
use kit::macos;

#[cfg(windows)]
use kit::windows as windows_platform;

use std::sync::{atomic::Ordering, Arc};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_dialog::MessageDialogButtons;
use workspace::{Project, Workspace};

#[derive(serde::Deserialize)]
#[cfg_attr(not(windows), allow(dead_code))]
struct SnapRect {
    visible: bool,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[tauri::command]
fn sync_snap_button(window: WebviewWindow, rect: SnapRect) {
    #[cfg(windows)]
    windows_platform::sync_snap_button(
        &window,
        rect.visible,
        rect.x,
        rect.y,
        rect.width,
        rect.height,
    );
    #[cfg(not(windows))]
    let _ = (window, rect);
}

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

#[cfg(any(target_os = "macos", test))]
fn read_quit_on_last_window(path: &std::path::Path) -> bool {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn get_quit_on_last_window(app: tauri::AppHandle) -> Result<bool, String> {
    let dir = app.path().app_config_dir().map_err(|_| "config")?;
    Ok(read_quit_on_last_window(
        &dir.join("quit-on-last-window.json"),
    ))
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn set_quit_on_last_window(app: tauri::AppHandle, quit: bool) -> Result<(), String> {
    let dir = app.path().app_config_dir().map_err(|_| "config")?;
    std::fs::create_dir_all(&dir).map_err(|_| "config")?;
    std::fs::write(dir.join("quit-on-last-window.json"), quit.to_string())
        .map_err(|_| "config".into())
}

#[test]
fn quit_preference_round_trip_and_fallback() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("quit-on-last-window.json");
    assert!(!read_quit_on_last_window(&path));
    for quit in [true, false] {
        std::fs::write(&path, quit.to_string()).unwrap();
        assert_eq!(read_quit_on_last_window(&path), quit);
    }
    std::fs::write(&path, "broken").unwrap();
    assert!(!read_quit_on_last_window(&path));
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
    line: Option<u32>,
}

fn open_request(
    window: &tauri::WebviewWindow,
    request: desktop::Request,
    active: Option<u64>,
    redirect: bool,
    line: Option<u32>,
    strict: bool,
    updates: tauri::ipc::Channel<watch::Batch>,
) -> Result<Option<Opened>, String> {
    let state = windows::state(window);
    let first = request.paths.first().ok_or("read")?;
    // Only ordinary single-item picks without a line jump can redirect to an existing tab.
    // Incoming drops, startup and "add to this window" have a destination.
    if redirect
        && line.is_none()
        && request.paths.len() == 1
        && first
            .canonicalize()
            .is_ok_and(|path| dock::focus_opened(window.app_handle(), &path, Some(window.label())))
    {
        return Ok(None);
    }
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
        desktop::remember(window, &next.root);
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
    if strict && !is_folder && paths.is_empty() && skipped {
        return Err("read".into());
    }
    let more = !state.incoming.lock().unwrap().is_empty();
    Ok(Some(Opened {
        more,
        project,
        paths,
        position: request.position,
        skipped,
        line,
    }))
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
        let request = if let Some(source) = source.as_deref().filter(|s| *s != "current") {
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
        open_request(
            &window,
            request,
            active,
            source.is_none(),
            None,
            false,
            updates,
        )
    })
    .await
    .map_err(|_| "read")?
}

#[tauri::command]
async fn open_path(
    window: tauri::WebviewWindow,
    raw: String,
    active: Option<u64>,
    updates: tauri::ipc::Channel<watch::Batch>,
) -> Result<Option<Opened>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = windows::state(&window);
        let base = active
            .and_then(|id| state.get(id).ok())
            .zip(active)
            .and_then(|(ws, id)| ws.directory(id).ok());
        let home = window.path().home_dir().ok();
        let (path, line) = desktop::resolve_user_path(&raw, base.as_deref(), home.as_deref())
            .map_err(str::to_owned)?;
        let request = desktop::Request {
            paths: vec![path],
            position: None,
        };
        open_request(&window, request, active, true, line, true, updates)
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
async fn create_file(
    window: WebviewWindow,
    id: u64,
    directory: String,
    name: String,
) -> Result<String, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        filesystem::operations::create_file(&root, &directory, &name)
    })
    .await
    .map_err(|_| "read")?
}

#[tauri::command]
async fn create_directory(
    window: WebviewWindow,
    id: u64,
    directory: String,
    name: String,
) -> Result<String, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        filesystem::operations::create_directory(&root, &directory, &name)
    })
    .await
    .map_err(|_| "read")?
}

#[tauri::command]
async fn rename_entry(
    window: WebviewWindow,
    id: u64,
    path: String,
    new_name: String,
) -> Result<filesystem::operations::RenamedEntry, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        filesystem::operations::rename_entry(&root, &path, &new_name)
    })
    .await
    .map_err(|_| "read")?
}

#[tauri::command]
async fn trash_entry(
    window: WebviewWindow,
    id: u64,
    path: String,
    zh: bool,
) -> Result<Option<filesystem::operations::TrashedEntry>, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (path, is_dir) = filesystem::operations::inspect_trash(&root, &path)?;
        let workspace = desktop::clean_path(&root);
        let workspace = workspace.display();
        let trash = cfg!(any(target_os = "macos", windows));
        let (bin_zh, bin_en) = if cfg!(windows) { ("回收站", "Recycle Bin") } else { ("废纸篓", "Trash") };
        let (title, body) = if zh {
            let kind = if is_dir { "文件夹" } else { "文件" };
            if trash {
                (format!("移至{bin_zh}"), format!("将{kind}“{path}”移至{bin_zh}？\n\n工作区：{workspace}"))
            } else {
                ("永久删除".into(), format!("永久删除{kind}“{path}”？此操作无法撤销。\n\n工作区：{workspace}"))
            }
        } else {
            let kind = if is_dir { "folder" } else { "file" };
            if trash {
                (format!("Move to {bin_en}"), format!("Move the {kind} “{path}” to the {bin_en}?\n\nWorkspace: {workspace}"))
            } else {
                ("Permanently delete".into(), format!("Permanently delete the {kind} “{path}”? This cannot be undone.\n\nWorkspace: {workspace}"))
            }
        };
        if !confirm(&window, zh, &title, body) {
            return Ok(None);
        }
        let root = windows::workspace(&window, id)?.directory(id)?;
        if filesystem::operations::inspect_trash(&root, &path)?.1 != is_dir {
            return Err("trashFailed".into());
        }
        filesystem::operations::trash_entry(&root, &path).map(Some)
    })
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
async fn write_file(
    window: WebviewWindow,
    id: u64,
    path: String,
    text: String,
    expected_revision: String,
    encoding: String,
    eol: String,
) -> Result<filesystem::write::WriteResult, String> {
    let (root, key) = windows::workspace(&window, id)?.file_root(id, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        filesystem::write::save(&root, &key, &text, &expected_revision, &encoding, &eol)
    })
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
        let GitAction {
            op,
            paths,
            message,
            expected,
        } = request;
        let index = matches!(op.as_str(), "stage" | "unstage");
        let discard = op == "discard";
        let commit = matches!(op.as_str(), "commit" | "commit_and_push");
        if paths.len() > 10000
            || message.len() > 65536
            || ((index || discard) && paths.is_empty())
            || (!index && !discard && !commit && !paths.is_empty())
        {
            return Err("read".into());
        }
        if !index {
            let preview = git::preview_action(&root, &op, &paths, &message, &expected)?;
            let info = &preview.info;
            let branch = if info.branch.is_empty() {
                "HEAD"
            } else {
                &info.branch
            };
            let count = preview.file_count;
            let title = match (op.as_str(), preview.auto_stage) {
                ("discard", _) => ["Discard changes", "放弃更改"],
                ("commit", true) => ["Stage & commit", "暂存并提交"],
                ("commit", false) => ["Commit staged changes", "提交已暂存的更改"],
                ("commit_and_push", true) => ["Stage, commit & push", "暂存、提交并推送"],
                ("commit_and_push", false) => ["Commit & push", "提交并推送"],
                ("fetch", _) => ["Fetch", "获取远程更新"],
                ("pull", _) => ["Fast-forward only", "仅快进拉取"],
                ("push", _) => ["Push", "推送"],
                _ => return Err("gitError".into()),
            }[zh as usize];
            let body = if discard {
                let trash = cfg!(any(target_os = "macos", windows));
                let (bin_zh, bin_en) = if cfg!(windows) { ("回收站", "Recycle Bin") } else { ("废纸篓", "Trash") };
                let summary = if count == 1 {
                    let target = &paths[0];
                    if preview.untracked_count == 1 {
                        if zh {
                            if trash {
                                format!("将未跟踪文件移到{bin_zh}：\n{target}")
                            } else {
                                format!("永久删除未跟踪文件（不可撤销）：\n{target}")
                            }
                        } else if trash {
                            format!("Move untracked file to {bin_en}:\n{target}")
                        } else {
                            format!("Permanently delete untracked file (cannot be undone):\n{target}")
                        }
                    } else if zh {
                        format!("放弃未暂存更改（不可撤销）：\n{target}")
                    } else {
                        format!("Discard unstaged changes (cannot be undone):\n{target}")
                    }
                } else {
                    let tracked = preview.tracked_count;
                    let untracked = preview.untracked_count;
                    match (tracked > 0, untracked > 0, zh) {
                        (true, true, true) => format!(
                            "还原 {tracked} 个已修改文件（不可撤销），并将 {untracked} 个未跟踪文件{}。",
                            if trash { &format!("移到{bin_zh}") } else { "永久删除" }
                        ),
                        (true, true, false) => format!(
                            "Restore {tracked} modified files (cannot be undone) and {} {untracked} untracked files.",
                            if trash { &format!("move to {bin_en}") } else { "permanently delete" }
                        ),
                        (true, false, true) => format!("还原 {tracked} 个已修改文件的未暂存更改（不可撤销）。"),
                        (true, false, false) => format!("Restore unstaged changes in {tracked} files (cannot be undone)."),
                        (false, true, true) => format!(
                            "将 {untracked} 个未跟踪文件{}。",
                            if trash { &format!("移到{bin_zh}") } else { "永久删除（不可撤销）" }
                        ),
                        _ => format!(
                            "{} {untracked} untracked files.",
                            if trash { &format!("Move to {bin_en}") } else { "Permanently delete (cannot be undone)" }
                        ),
                    }
                };
                format!("{title}  ·  {branch}\n{}\n\n{summary}", root.display())
            } else if commit {
                let subject: String = message
                    .trim()
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .chars()
                    .take(200)
                    .collect();
                let files = if zh {
                    if preview.auto_stage {
                        format!("暂存并提交 {count} 个文件")
                    } else {
                        format!("提交已暂存的 {count} 个文件")
                    }
                } else {
                    let noun = if count == 1 { "file" } else { "files" };
                    if preview.auto_stage {
                        format!("Stage and commit {count} {noun}")
                    } else {
                        format!("Commit {count} staged {noun}")
                    }
                };
                let head = if op == "commit_and_push" {
                    format!("{branch} → {}", info.upstream)
                } else {
                    format!("{title}  ·  {branch}")
                };
                let note = match (op == "commit_and_push", zh) {
                    (true, true) => format!("随后推送至 {}，可能运行仓库钩子。", info.upstream),
                    (true, false) => {
                        format!("Then push to {}. Repository hooks may run.", info.upstream)
                    }
                    (false, true) => "可能运行仓库钩子。".into(),
                    (false, false) => "Repository hooks may run.".into(),
                };
                format!("{head}\n{}\n\n{files}\n{note}\n\n{subject}", root.display())
            } else {
                let detail = match op.as_str() {
                    "push" => format!("{branch} → {}  (↑{})", info.upstream, info.ahead),
                    _ => format!("{} → {branch}", info.upstream),
                };
                format!("{title}  ·  {branch}\n{}\n\n{detail}", root.display())
            };
            if !confirm(&window, zh, title, body) {
                return Ok(false);
            }
        }
        windows::workspace(&window, id)?;
        git::action(&root, &op, &paths, &message, &expected)?;
        Ok(true)
    })
    .await
    .map_err(|_| "gitError")?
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
fn stop_search(window: WebviewWindow, tree: Option<bool>) {
    windows::state(&window)
        .search_ticket(tree.unwrap_or_default())
        .fetch_add(1, Ordering::Relaxed);
}

#[tauri::command]
async fn search_project(
    window: WebviewWindow,
    id: u64,
    query: String,
    content: bool,
    options: Option<search::SearchOptions>,
    tree: Option<bool>,
) -> Result<search::Results, String> {
    let tree = tree.unwrap_or_default();
    let state = windows::state(&window);
    let workspace = state.get(id)?;
    let root = if tree {
        workspace.directory(id)?
    } else {
        workspace.root(id)?
    };
    let ticket = state.search_ticket(tree).fetch_add(1, Ordering::Relaxed) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        let cancelled = || state.search_ticket(tree).load(Ordering::Relaxed) != ticket;
        if tree {
            search::search_tree(&root, &query, cancelled)
        } else {
            search::search_with_options(
                &root,
                &query,
                content,
                options.unwrap_or_default(),
                cancelled,
            )
        }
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
async fn git_diff_files(
    window: WebviewWindow,
    id: u64,
    path: String,
    staged: bool,
    scope: Option<Comparison>,
) -> Result<git::DiffFileContents, String> {
    let root = windows::workspace(&window, id)?.directory(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let pair = scope
            .as_ref()
            .map(|value| (value.kind.as_str(), value.reference.as_str()));
        git::diff_files(&root, &path, staged, pair)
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

fn route_external_paths(app: &tauri::AppHandle, paths: Vec<std::path::PathBuf>) {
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
    if windows.is_empty() && mode != routing::ExternalFileOpenMode::NewWindow {
        if !paths.is_empty() {
            let _ = windows::create(
                app,
                Some(desktop::Request {
                    paths,
                    position: None,
                }),
            );
        }
        return;
    }
    let snapshots = state
        .snapshot()
        .into_iter()
        .map(|(label, state)| {
            let workspaces = state.workspace_snapshot();
            routing::WindowSnapshot {
                focused: focused.as_deref() == Some(label.as_str()),
                standalone: workspaces.iter().all(|(_, _, folder)| !*folder),
                workspaces: workspaces
                    .into_iter()
                    .map(|(id, root, folder)| routing::WorkspaceSnapshot { id, root, folder })
                    .collect(),
                label,
            }
        })
        .collect::<Vec<_>>();
    let single = paths.len() == 1;
    for path in paths {
        if mode == routing::ExternalFileOpenMode::DocumentWindow
            && single
            && dock::focus_opened(app, &path, focused.as_deref())
        {
            continue;
        }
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

pub fn run() {
    let launch: Vec<_> = std::env::args_os()
        .skip(1)
        .filter_map(|p| std::path::PathBuf::from(p).canonicalize().ok())
        .collect();
    let app = tauri::Builder::default();
    #[cfg(not(target_os = "macos"))]
    let app = app.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        let cwd = std::path::Path::new(&cwd);
        let paths: Vec<_> = args
            .into_iter()
            .skip(1)
            .filter_map(|arg| cwd.join(arg).canonicalize().ok())
            .filter(|path| path.is_file() || path.is_dir())
            .collect();
        if !paths.is_empty() {
            route_external_paths(app, paths);
        } else if let Some(window) = app.webview_windows().values().next() {
            dock::focus(window);
        } else {
            let _ = windows::create(app, None);
        }
    }));
    let app = app
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(windows::Windows::default())
        .manage(update::create_manager().expect("Invalid updater public key"))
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
                update::clear_window_unsaved(window.label());
                dock::remove(window.app_handle(), window.label());
                window.state::<windows::Windows>().remove(window.label())
            }
            tauri::WindowEvent::CloseRequested { .. } => {
                if desktop::is_primary(window.app_handle(), window.label()) {
                    desktop::save_window(window);
                }
            }
            _ => (),
        })
        .invoke_handler(tauri::generate_handler![
            sync_snap_button,
            update::set_unsaved_state,
            update::update_state,
            update::check_update,
            update::download_update,
            update::pause_update,
            update::cancel_update,
            update::install_update,
            update::open_release_page,
            default_apps::open_default_apps_settings,
            #[cfg(target_os = "macos")]
            get_quit_on_last_window,
            #[cfg(target_os = "macos")]
            set_quit_on_last_window,
            choose_project,
            open_path,
            set_external_file_open_mode,
            get_external_file_open_mode,
            dock::update_dock,
            dock::history_list,
            dock::history_activate,
            dock::history_remove,
            dock::history_clear,
            git_action_info,
            git_action,
            filesystem::media::open_media,
            filesystem::media::close_media,
            windows::new_window,
            #[cfg(target_os = "macos")]
            windows::window_edited,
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
            create_file,
            create_directory,
            rename_entry,
            trash_entry,
            read_file,
            write_file,
            read_image,
            git_changes,
            git_patch,
            git_diff_files,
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
        update::cleanup_stale_artifacts(app.handle());
        dock::install(app.handle());
        desktop::receive(app.handle(), "main", launch, None);
        let window = app.get_webview_window("main").unwrap();
        #[cfg(target_os = "macos")]
        macos::unified_compact(&window)?;
        #[cfg(windows)]
        windows_platform::configure_webview(&window);
        desktop::restore_window(&window);
        Ok(())
    })
    .build(tauri::generate_context!())
    .expect("Jance could not start")
    .run(|app, event| {
        #[cfg(target_os = "macos")]
        match &event {
            // Tauri requests an implicit exit after destroying the last
            // window. Keep the regular Dock app, not a hidden WebView.
            tauri::RunEvent::ExitRequested {
                api, code: None, ..
            } if !get_quit_on_last_window(app.clone()).unwrap_or(false) => {
                api.prevent_exit();
                dock::set_idle(app, true);
                return;
            }
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => {
                dock::reopen(app);
                return;
            }
            _ => {}
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { ref urls } = event {
            let paths = urls
                .iter()
                .filter_map(|url| url.to_file_path().ok()?.canonicalize().ok())
                .collect();
            route_external_paths(app, paths);
        }
        if let tauri::RunEvent::ExitRequested { .. } = event {
            desktop::save_window(app);
        }
    });
}
