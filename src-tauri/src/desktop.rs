use std::{fs, path::PathBuf};
use tauri::{Emitter, Manager, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

use crate::{
    window_geometry as geometry,
    workspace::{resolve, Workspace},
};

pub struct Request {
    pub paths: Vec<PathBuf>,
    pub position: Option<[f64; 2]>,
}

pub fn enqueue(
    state: &crate::windows::WindowState,
    paths: Vec<PathBuf>,
    position: Option<[f64; 2]>,
) {
    let mut queue = state.incoming.lock().unwrap();
    let mut files = Vec::new();
    for path in paths {
        if path.is_dir() {
            queue.push_back(Request {
                paths: vec![path],
                position: None,
            });
        } else {
            files.push(path);
        }
    }
    if !files.is_empty() {
        queue.push_back(Request {
            paths: files,
            position,
        });
    }
}

pub fn receive(
    app: &tauri::AppHandle,
    label: &str,
    paths: Vec<PathBuf>,
    position: Option<[f64; 2]>,
) {
    if paths.is_empty() {
        return;
    }
    let state = app.state::<crate::windows::Windows>().get(label);
    enqueue(&state, paths, position);
    let _ = app.emit_to(label, "open-source", ());
}

pub fn drag(app: &tauri::AppHandle, label: &str, event: &tauri::DragDropEvent) {
    use tauri::DragDropEvent::*;
    match event {
        Enter { position, .. } | Over { position } => {
            let _ = app.emit_to(label, "drag-position", [position.x, position.y]);
        }
        Drop { paths, position } => {
            let _ = app.emit_to(label, "drag-position", ());
            receive(app, label, paths.clone(), Some([position.x, position.y]));
        }
        Leave => {
            let _ = app.emit_to(label, "drag-position", ());
        }
        _ => {}
    }
}

fn config(window: &WebviewWindow, name: &str) -> Option<PathBuf> {
    let dir = window.path().app_config_dir().ok()?;
    fs::create_dir_all(&dir).ok()?;
    Some(dir.join(name))
}

pub fn incoming(window: &WebviewWindow, startup: bool) -> Option<Request> {
    if let Some(path) = crate::windows::state(window)
        .incoming
        .lock()
        .unwrap()
        .pop_front()
    {
        return Some(path);
    }
    if !startup || window.label() != "main" {
        return None;
    }
    let (path, file): (PathBuf, bool) =
        serde_json::from_slice(&fs::read(config(window, "last.json")?).ok()?).ok()?;
    (path.canonicalize().ok()? == path && path.is_file() == file).then_some(Request {
        paths: vec![path],
        position: None,
    })
}

pub fn is_primary(app: &tauri::AppHandle, label: &str) -> bool {
    label == "main" || cfg!(target_os = "macos") && app.webview_windows().len() == 1
}

pub fn remember(window: &WebviewWindow, root: &std::path::Path) {
    if !is_primary(window.app_handle(), window.label()) {
        return;
    }
    if let (Some(path), Ok(data)) = (
        config(window, "last.json"),
        serde_json::to_vec(&(root, root.is_file())),
    ) {
        let _ = fs::write(path, data);
    }
}

// Intentionally excludes executable/script formats (.sh, .bat, .cmd, .ps1, .js, .py, .rb, .pl, .php, .html)
// because OS default open (`ShellExecute` / `open`) may execute them instead of opening a viewer.
// Those remain openable via explicit VS Code or Reveal in File Manager actions.
pub const OPEN_EXTENSIONS: &[&str] = &[
    "txt",
    "pdf",
    "md",
    "markdown",
    "mdx",
    "json",
    "jsonc",
    "json5",
    "jsonl",
    "yaml",
    "yml",
    "xml",
    "csv",
    "tsv",
    "doc",
    "docx",
    "odt",
    "rtf",
    "xls",
    "xlsx",
    "ods",
    "ppt",
    "pptx",
    "odp",
    "pages",
    "key",
    "numbers",
    "mp4",
    "m4v",
    "mov",
    "mkv",
    "webm",
    "mp3",
    "wav",
    "flac",
    "m4a",
    "ogg",
    "aac",
    "png",
    "jpeg",
    "jpg",
    "gif",
    "webp",
    "heic",
    "bmp",
    "tiff",
    "avif",
    "svg",
    "rs",
    "ts",
    "tsx",
    "mts",
    "cts",
    "go",
    "java",
    "kt",
    "kts",
    "swift",
    "c",
    "h",
    "cc",
    "cpp",
    "cxx",
    "hpp",
    "hxx",
    "cs",
    "css",
    "scss",
    "sass",
    "less",
    "vue",
    "svelte",
    "astro",
    "lua",
    "dart",
    "scala",
    "zig",
    "ex",
    "exs",
    "m",
    "mm",
    "r",
    "toml",
    "ini",
    "conf",
    "cfg",
    "env",
    "properties",
    "sql",
    "graphql",
    "gql",
    "proto",
    "prisma",
    "tf",
    "tfvars",
    "hcl",
    "nix",
    "cmake",
    "gradle",
    "dockerfile",
    "diff",
    "patch",
    "mmd",
    "mermaid",
    "log",
    "avi",
    "m2t",
    "m2ts",
    "ogv",
    "oga",
    "opus",
    "aiff",
    "webm-audio",
    "weba",
    "apng",
    "jfif",
    "ico",
    "heif",
    "tif",
    "epub",
];

// Never accept a program name or command line from the WebView.
pub fn vscode() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let candidates = [
        Some(PathBuf::from("/Applications/Visual Studio Code.app")),
        std::env::var_os("HOME")
            .map(|p| PathBuf::from(p).join("Applications/Visual Studio Code.app")),
    ];
    #[cfg(windows)]
    let candidates = [
        std::env::var_os("LOCALAPPDATA")
            .map(|p| PathBuf::from(p).join("Programs/Microsoft VS Code/Code.exe")),
        std::env::var_os("ProgramFiles")
            .map(|p| PathBuf::from(p).join("Microsoft VS Code/Code.exe")),
    ];
    #[cfg(not(any(windows, target_os = "macos")))]
    let candidates =
        ["/usr/bin/code", "/usr/local/bin/code", "/snap/bin/code"].map(|p| Some(PathBuf::from(p)));
    candidates.into_iter().flatten().find(|path| {
        if cfg!(target_os = "macos") {
            path.join("Contents/Info.plist").is_file()
        } else {
            path.is_file()
        }
    })
}

fn action_target(workspace: &Workspace, id: u64, path: &str) -> Result<PathBuf, String> {
    if path.is_empty() {
        return workspace.directory(id);
    }
    let (root, path) = workspace.file_root(id, path)?;
    resolve(&root, &path)
}

#[tauri::command]
pub async fn file_action(
    app: tauri::AppHandle,
    window: WebviewWindow,
    id: u64,
    path: String,
    action: String,
) -> Result<(), String> {
    let workspace = crate::windows::workspace(&window, id)?;
    let item = action_target(&workspace, id, &path)?;
    if !item.is_file() && !item.is_dir() {
        return Err("read".into());
    }
    match action.as_str() {
        "vscode" => {
            let editor = vscode().ok_or("openError")?;
            app.opener()
                .open_path(item.to_string_lossy(), Some(editor.to_string_lossy()))
        }
        "reveal" => app.opener().reveal_item_in_dir(item),
        "open" if item.is_file() => {
            let extension = item
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            if !OPEN_EXTENSIONS.contains(&extension.as_str()) {
                return Err("unsupported".into());
            }
            app.opener().open_path(item.to_string_lossy(), None::<&str>)
        }
        _ => return Err("read".into()),
    }
    .map_err(|_| "openError")?;
    Ok(())
}

pub fn restore_window(window: &WebviewWindow) -> Option<()> {
    let saved: [i32; 5] =
        serde_json::from_slice(&fs::read(config(window, "window.json")?).ok()?).ok()?;
    let [x, y, w, h, maximized] = saved;
    let width = w.try_into().ok()?;
    let height = h.try_into().ok()?;
    if !geometry::is_valid_size(width, height, (690, 450), (32768, 32768)) {
        return None;
    }
    let area = |monitor: &tauri::Monitor| {
        let work = monitor.work_area();
        let factor = monitor.scale_factor();
        let p = work.position.to_logical::<i32>(factor);
        let s = work.size.to_logical::<u32>(factor);
        geometry::Rect {
            x: p.x,
            y: p.y,
            width: s.width,
            height: s.height,
        }
    };
    let screens = window
        .available_monitors()
        .ok()?
        .iter()
        .map(area)
        .collect::<Vec<_>>();
    let primary = area(&window.primary_monitor().ok()??);
    let (next, should_maximize) = geometry::compute_restore(
        geometry::Bounds {
            x: Some(x),
            y: Some(y),
            width,
            height,
            maximized: maximized != 0,
        },
        &screens,
        Some(primary),
        (690, 450),
    );
    let _ = window.set_size(tauri::LogicalSize::new(next.width, next.height));
    let _ = window.set_position(tauri::LogicalPosition::new(next.x, next.y));
    if should_maximize {
        let _ = window.maximize();
    }
    Some(())
}

pub fn save_window(window: &impl Manager<tauri::Wry>) -> Option<()> {
    let win = window.get_webview_window("main").or_else(|| {
        let windows = window.webview_windows();
        if windows.len() == 1 {
            windows.into_values().next()
        } else {
            None
        }
    })?;
    if win.is_minimized().ok()? || win.is_fullscreen().ok()? {
        return None;
    }
    let scale = win.scale_factor().ok()?;
    let pos = win.outer_position().ok()?.to_logical::<i32>(scale);
    let size = win.inner_size().ok()?.to_logical::<i32>(scale);
    let data = [
        pos.x,
        pos.y,
        size.width,
        size.height,
        win.is_maximized().ok()? as i32,
    ];
    fs::write(
        config(&win, "window.json")?,
        serde_json::to_vec(&data).ok()?,
    )
    .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopening_without_windows_queues_each_folder_and_groups_selected_files() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let folder = root.join("folder");
        let first = root.join("一.txt");
        let second = root.join("二.txt");
        fs::create_dir(&folder).unwrap();
        fs::write(&first, "").unwrap();
        fs::write(&second, "").unwrap();
        let state = crate::windows::WindowState::default();
        enqueue(
            &state,
            vec![first.clone(), folder.clone(), second.clone()],
            None,
        );
        let mut queue = state.incoming.lock().unwrap();
        assert_eq!(queue.pop_front().unwrap().paths, [folder]);
        assert_eq!(queue.pop_front().unwrap().paths, [first, second]);
        assert!(queue.is_empty());
    }

    #[test]
    fn desktop_targets_stay_inside_the_selected_scope() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        fs::create_dir(root.join("src")).unwrap();
        let file = root.join("src/a file.ts");
        fs::write(&file, "").unwrap();
        let ws = Workspace::default();
        ws.select(root.clone()).unwrap();
        let id = ws.current().unwrap().0;
        assert_eq!(action_target(&ws, id, "").unwrap(), root);
        assert_eq!(action_target(&ws, id, "src").unwrap(), root.join("src"));
        assert_eq!(action_target(&ws, id, "src/a file.ts").unwrap(), file);
        assert!(action_target(&ws, id, "../").is_err());
        assert!(action_target(&ws, id, "/").is_err());
        ws.select(file.clone()).unwrap();
        let next = ws.current().unwrap().0;
        assert!(action_target(&ws, id, "").is_err());
        assert!(action_target(&ws, next, "").is_err());
        assert_eq!(action_target(&ws, next, "a file.ts").unwrap(), file);
    }
}
