use std::{
    borrow::Cow,
    fs,
    path::{Path, PathBuf},
};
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

fn unquote_path(input: &str) -> &str {
    let trimmed = input.trim();
    if trimmed.len() >= 2 {
        let bytes = trimmed.as_bytes();
        let first = bytes[0];
        if (first == b'"' || first == b'\'') && bytes[bytes.len() - 1] == first {
            return &trimmed[1..trimmed.len() - 1];
        }
    }
    trimmed
}

fn expand_home(input: &str, home: Option<&std::path::Path>) -> Result<PathBuf, &'static str> {
    if input == "~" {
        return home.map(PathBuf::from).ok_or("pathNotFound");
    }
    if let Some(rest) = input
        .strip_prefix("~/")
        .or_else(|| input.strip_prefix("~\\"))
    {
        return home.map(|dir| dir.join(rest)).ok_or("pathNotFound");
    }
    Ok(PathBuf::from(input))
}

#[cfg(not(windows))]
fn unescape_posix_path(input: &str) -> Option<String> {
    if !input.contains('\\') {
        return None;
    }
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars();
    let mut changed = false;
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(next) = chars.next() {
                if next.is_whitespace() || "()[]{}'\"&;|*?<>\\$`!".contains(next) {
                    out.push(next);
                    changed = true;
                    continue;
                }
                out.push('\\');
                out.push(next);
            } else {
                out.push('\\');
            }
        } else {
            out.push(ch);
        }
    }
    changed.then_some(out)
}

fn path_line_candidates(input: &str) -> Vec<(&str, u32)> {
    let min_colon = if input.len() >= 2
        && input.as_bytes()[0].is_ascii_alphabetic()
        && input.as_bytes()[1] == b':'
    {
        2
    } else {
        0
    };
    let Some((prefix, last)) = input.rsplit_once(':') else {
        return Vec::new();
    };
    if prefix.len() < min_colon || last.is_empty() || !last.bytes().all(|b| b.is_ascii_digit()) {
        return Vec::new();
    }
    let Ok(last_num) = last.parse::<u32>() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(2);
    if prefix.len() > min_colon && last_num > 0 {
        out.push((prefix, last_num));
    }
    if let Some((base, line_str)) = prefix.rsplit_once(':') {
        if base.len() > min_colon
            && !line_str.is_empty()
            && line_str.bytes().all(|b| b.is_ascii_digit())
        {
            if let Ok(line) = line_str.parse::<u32>() {
                if line > 0 {
                    out.push((base, line));
                }
            }
        }
    }
    out
}

fn canonical_target(
    path: PathBuf,
    base: Option<&std::path::Path>,
) -> Result<PathBuf, &'static str> {
    let target = if path.is_absolute() {
        path
    } else if let Some(root) = base {
        root.join(path)
    } else {
        return Err("pathRelative");
    };
    let canonical = target.canonicalize().map_err(|err| match err.kind() {
        std::io::ErrorKind::PermissionDenied => "read",
        _ => "pathNotFound",
    })?;
    if !canonical.is_file() && !canonical.is_dir() {
        return Err("pathInvalid");
    }
    Ok(canonical)
}

/// Normalize and validate a user-entered file or folder path (quotes, `~`, `file://`,
/// shell-escaped spaces, optional `:line[:col]`, and relative paths when a folder is open).
pub fn resolve_user_path(
    raw: &str,
    base: Option<&std::path::Path>,
    home: Option<&std::path::Path>,
) -> Result<(PathBuf, Option<u32>), &'static str> {
    let text = unquote_path(raw);
    if text.is_empty() {
        return Err("pathEmpty");
    }
    if text.len() > 4096 || text.contains('\0') {
        return Err("pathInvalid");
    }
    if text
        .get(..7)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("file://"))
    {
        let url = tauri::Url::parse(text).map_err(|_| "pathInvalid")?;
        let path = url.to_file_path().map_err(|_| "pathInvalid")?;
        let canonical = canonical_target(path, None)?;
        return Ok((canonical, None));
    }
    let try_text = |candidate: &str| {
        let path = expand_home(candidate, home)?;
        canonical_target(path, base)
    };
    match try_text(text) {
        Ok(path) => return Ok((path, None)),
        Err("pathNotFound") => {}
        Err(err) => return Err(err),
    }
    #[cfg(not(windows))]
    if let Some(unescaped) = unescape_posix_path(text) {
        if let Ok(path) = try_text(&unescaped) {
            return Ok((path, None));
        }
    }
    for (prefix, line) in path_line_candidates(text) {
        if let Ok(path) = try_text(prefix) {
            let line = path.is_file().then_some(line);
            return Ok((path, line));
        }
        #[cfg(not(windows))]
        if let Some(unescaped) = unescape_posix_path(prefix) {
            if let Ok(path) = try_text(&unescaped) {
                let line = path.is_file().then_some(line);
                return Ok((path, line));
            }
        }
    }
    Err("pathNotFound")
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
fn strip_verbatim_str(raw: &str) -> Cow<'_, str> {
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        return Cow::Owned(format!(r"\\{unc}"));
    }
    Cow::Borrowed(raw.strip_prefix(r"\\?\").unwrap_or(raw))
}

pub fn normalized_path(path: &Path) -> Cow<'_, Path> {
    match path.to_str().map(strip_verbatim_str) {
        Some(Cow::Borrowed(raw)) => Cow::Borrowed(Path::new(raw)),
        Some(Cow::Owned(raw)) => Cow::Owned(raw.into()),
        None => Cow::Borrowed(path),
    }
}

pub fn clean_path(path: &Path) -> PathBuf {
    normalized_path(path).into_owned()
}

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
        std::env::var_os("ProgramFiles(x86)")
            .map(|p| PathBuf::from(p).join("Microsoft VS Code/Code.exe")),
        std::env::var_os("PATH").and_then(|paths| {
            std::env::split_paths(&paths)
                .filter(|dir| dir.is_absolute())
                .map(|dir| dir.join("Code.exe"))
                .find(|path| path.is_file())
        }),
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
    let item = clean_path(&item);
    match action.as_str() {
        "vscode" => {
            let editor = clean_path(&vscode().ok_or("openError")?);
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

    #[test]
    fn strips_windows_verbatim_prefixes() {
        assert_eq!(
            strip_verbatim_str(r"\\?\UNC\server\share"),
            r"\\server\share"
        );
        assert_eq!(strip_verbatim_str(r"\\?\C:\dir"), r"C:\dir");
        assert_eq!(strip_verbatim_str("/dir"), "/dir");
    }

    #[test]
    fn resolve_user_path_handles_quotes_home_urls_escapes_lines_and_errors() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().canonicalize().unwrap();
        let dir = home.join("dir name");
        fs::create_dir(&dir).unwrap();
        let file = dir.join("note file.md");
        fs::write(&file, "hello\nworld\n").unwrap();

        assert_eq!(
            resolve_user_path("   ", None, Some(&home)),
            Err("pathEmpty")
        );
        assert_eq!(
            resolve_user_path("a\0b", None, Some(&home)),
            Err("pathInvalid")
        );
        assert_eq!(
            resolve_user_path("dir name/note file.md", None, Some(&home)),
            Err("pathRelative")
        );
        assert_eq!(
            resolve_user_path("dir name/note file.md:2", Some(&home), Some(&home)).unwrap(),
            (file.clone(), Some(2))
        );
        assert_eq!(
            resolve_user_path("dir name/note file.md:2:5", Some(&home), Some(&home)).unwrap(),
            (file.clone(), Some(2))
        );
        let quoted = format!("  \"{}\"  ", file.display());
        assert_eq!(
            resolve_user_path(&quoted, None, Some(&home)).unwrap(),
            (file.clone(), None)
        );
        assert_eq!(
            resolve_user_path("~/dir name/note file.md", None, Some(&home)).unwrap(),
            (file.clone(), None)
        );
        assert_eq!(
            resolve_user_path("~", None, Some(&home)).unwrap(),
            (home.clone(), None)
        );
        let file_url = tauri::Url::from_file_path(&file).unwrap();
        assert_eq!(
            resolve_user_path(file_url.as_str(), None, Some(&home)).unwrap(),
            (file.clone(), None)
        );
        assert_eq!(
            resolve_user_path("file://[::1/bad", None, Some(&home)),
            Err("pathInvalid")
        );
        // On Windows, `url.to_file_path()` maps non-empty hosts to UNC paths,
        // so `file://invalid/%` resolves as a missing network path instead.
        #[cfg(not(windows))]
        assert_eq!(
            resolve_user_path("file://invalid/%", None, Some(&home)),
            Err("pathInvalid")
        );
        #[cfg(not(windows))]
        {
            let colon = home.join("a:12");
            fs::write(&colon, "literal").unwrap();
            assert_eq!(
                resolve_user_path(&format!("{}:9", colon.display()), None, Some(&home)).unwrap(),
                (colon.clone(), Some(9))
            );
            assert_eq!(
                resolve_user_path(&colon.display().to_string(), None, Some(&home)).unwrap(),
                (colon, None)
            );
        }
        assert_eq!(
            resolve_user_path(&format!("{}:12", dir.display()), None, Some(&home)).unwrap(),
            (dir.clone(), None)
        );
        assert_eq!(
            resolve_user_path(
                &home.join("missing.md").display().to_string(),
                None,
                Some(&home)
            ),
            Err("pathNotFound")
        );
        #[cfg(not(windows))]
        {
            let escaped = file.display().to_string().replace(' ', "\\ ");
            assert_eq!(
                resolve_user_path(&format!("{escaped}:3"), None, Some(&home)).unwrap(),
                (file, Some(3))
            );
        }
        assert_eq!(path_line_candidates("C:\\a.rs:12"), vec![("C:\\a.rs", 12)]);
        assert_eq!(
            path_line_candidates("C:\\a.rs:12:4"),
            vec![("C:\\a.rs:12", 4), ("C:\\a.rs", 12)]
        );
        assert!(path_line_candidates("C:\\a.rs").is_empty());
        assert!(path_line_candidates("C:12").is_empty());
        assert!(path_line_candidates(":12").is_empty());
        assert!(path_line_candidates("/a.rs:0").is_empty());
    }
}
