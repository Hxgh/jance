//! Open & recent workspace/file history (cross-platform), plus macOS Dock menu.
//! Only already-authorized workspaces can publish entries.
use std::{
    collections::{HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::{
    desktop, windows,
    workspace::{resolve, Workspace},
};

const MAX_RECENT: usize = 20;

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
struct Item {
    path: PathBuf,
    folder: bool,
}

impl Item {
    fn valid(&self) -> bool {
        self.path.is_absolute()
            && self.path.canonicalize().is_ok_and(|p| p == self.path)
            && if self.folder {
                self.path.is_dir()
            } else {
                self.path.is_file()
            }
    }

    fn name(&self) -> &Path {
        self.path.file_name().map(Path::new).unwrap_or(&self.path)
    }
}

struct Project {
    label: String,
    id: u64,
    // None denotes the project directory. Files retain the original tab key.
    entries: Vec<(Item, Option<String>)>,
}

impl Project {
    fn has_folder(&self) -> bool {
        self.entries.iter().any(|(item, _)| item.folder)
    }

    /// Global Dock & workspace history tracks folder workspaces and standalone/external
    /// documents, not relative files browsed inside a folder workspace.
    fn is_global_entry(has_folder: bool, item: &Item, key: Option<&str>) -> bool {
        item.folder || !has_folder || key.is_some_and(|k| Path::new(k).is_absolute())
    }

    fn collect(
        ws: &Workspace,
        label: &str,
        id: u64,
        paths: Vec<String>,
        active: Option<&str>,
    ) -> Self {
        let mut entries = Vec::new();
        if let Ok(path) = ws.directory(id) {
            entries.push((Item { path, folder: true }, None));
        }
        let mut seen = HashSet::new();
        let mut paths = paths;
        // Keep the active tab even if another key resolves to the same file.
        if let Some(index) = paths.iter().position(|p| Some(p.as_str()) == active) {
            paths[..=index].rotate_right(1);
        }
        for key in paths {
            let Ok((root, relative)) = ws.file_root(id, &key) else {
                continue;
            };
            let Ok(path) = resolve(&root, &relative) else {
                continue;
            };
            if path.is_file() && seen.insert(path.clone()) {
                entries.push((
                    Item {
                        path,
                        folder: false,
                    },
                    Some(key),
                ));
            }
        }
        Self {
            label: label.into(),
            id,
            entries,
        }
    }
}

#[derive(Clone)]
#[allow(dead_code)]
enum Action {
    New,
    Open(&'static str),
    Select {
        label: String,
        id: u64,
        key: Option<String>,
    },
    Recent(Item),
    Clear,
}

type Entries<'a> = Vec<(&'a Item, Action)>;

#[derive(Default)]
struct Dock {
    projects: Vec<Project>,
    recent: VecDeque<Item>,
    zh: bool,
    #[cfg(any(target_os = "macos", test))]
    actions: Vec<Action>,
    #[cfg(any(target_os = "macos", test))]
    first_tag: isize,
}

impl Dock {
    // Projects are newest first. A matching tab in the requesting window
    // takes precedence, even if a different window reported its tabs later.
    fn opened(
        &self,
        path: &Path,
        preferred: Option<&str>,
    ) -> Option<(String, u64, Option<String>)> {
        self.projects
            .iter()
            .filter_map(|project| {
                let (_, key) = project.entries.iter().find(|(item, _)| item.path == path)?;
                Some((project, key))
            })
            .min_by_key(|(project, _)| Some(project.label.as_str()) != preferred)
            .map(|(project, key)| (project.label.clone(), project.id, key.clone()))
    }

    fn update(&mut self, project: Project, active: Option<&str>) {
        self.projects
            .retain(|p| p.label != project.label || p.id != project.id);
        // Each update carries the complete window-wide external tab set.
        // Keep inactive folders' relative tabs, never stale absolute grants.
        for other in self
            .projects
            .iter_mut()
            .filter(|p| p.label == project.label)
        {
            let folder = other.entries.iter().any(|(item, _)| item.folder);
            other.entries.retain(|(_, key)| {
                folder && key.as_deref().is_none_or(|k| !Path::new(k).is_absolute())
            });
        }
        let has_folder = project.has_folder();
        for (item, key) in &project.entries {
            let global = Project::is_global_entry(has_folder, item, key.as_deref());
            if global && (item.folder || key.as_deref() == active || !has_folder) {
                self.recent.retain(|r| r.path != item.path);
                self.recent.push_front(item.clone());
            }
        }
        self.recent.truncate(MAX_RECENT);
        self.projects.insert(0, project);
    }

    fn lists(&self) -> (Entries<'_>, Entries<'_>) {
        let mut opened = HashSet::new();
        let mut current = Vec::new();
        for p in &self.projects {
            let has_folder = p.has_folder();
            for (item, key) in &p.entries {
                if !Project::is_global_entry(has_folder, item, key.as_deref()) {
                    continue;
                }
                if item.valid() {
                    opened.insert(&item.path);
                    current.push((
                        item,
                        Action::Select {
                            label: p.label.clone(),
                            id: p.id,
                            key: key.clone(),
                        },
                    ));
                }
            }
        }
        let mut recent: Entries<'_> = self
            .recent
            .iter()
            .filter(|item| !opened.contains(&item.path) && item.valid())
            .map(|item| (item, Action::Recent(item.clone())))
            .collect();
        current.sort_by_key(|(item, _)| !item.folder);
        recent.sort_by_key(|(item, _)| !item.folder);
        (current, recent)
    }

    fn snapshot_entries(&self, current_label: &str) -> HistorySnapshot {
        let (opened_entries, recent_entries) = self.lists();
        let opened = opened_entries
            .into_iter()
            .filter_map(|(item, action)| match action {
                Action::Select { label, id, key } => Some(HistoryEntry {
                    name: item.name().display().to_string(),
                    path: item.path.to_string_lossy().into_owned(),
                    folder: item.folder,
                    current_window: label == current_label,
                    window: Some(label),
                    project_id: Some(id),
                    key,
                }),
                _ => None,
            })
            .collect();
        let recent = recent_entries
            .into_iter()
            .map(|(item, _)| HistoryEntry {
                name: item.name().display().to_string(),
                path: item.path.to_string_lossy().into_owned(),
                folder: item.folder,
                current_window: false,
                window: None,
                project_id: None,
                key: None,
            })
            .collect();
        HistorySnapshot { opened, recent }
    }

    #[cfg(any(target_os = "macos", test))]
    fn next_tag(&self) -> isize {
        self.first_tag.wrapping_add(self.actions.len() as isize + 1)
    }

    #[cfg(any(target_os = "macos", test))]
    fn snapshot(&mut self, actions: Vec<Action>) {
        self.first_tag = self.next_tag();
        self.actions = actions;
    }

    #[cfg(any(target_os = "macos", test))]
    fn action(&self, tag: isize) -> Option<Action> {
        self.actions
            .get(tag.wrapping_sub(self.first_tag) as usize)
            .cloned()
    }
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub name: String,
    pub path: String,
    pub folder: bool,
    pub window: Option<String>,
    pub current_window: bool,
    pub project_id: Option<u64>,
    pub key: Option<String>,
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySnapshot {
    pub opened: Vec<HistoryEntry>,
    pub recent: Vec<HistoryEntry>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivateHistory {
    pub kind: String,
    pub path: Option<String>,
    pub window: Option<String>,
    pub project_id: Option<u64>,
    pub key: Option<String>,
    #[serde(default)]
    pub separate: bool,
}

fn config(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("dock-recent.json"))
}

fn save(app: &AppHandle, recent: &VecDeque<Item>) {
    let Some(path) = config(app) else { return };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(bytes) = serde_json::to_vec(recent) {
        let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        if fs::write(&temp, bytes)
            .and_then(|_| fs::rename(&temp, path))
            .is_err()
        {
            let _ = fs::remove_file(temp);
        }
    }
}

fn dock(app: &AppHandle) -> std::sync::MutexGuard<'_, Dock> {
    app.state::<Mutex<Dock>>()
        .inner()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

#[cfg(target_os = "macos")]
fn title(item: &Item, entries: &[(&Item, Action)]) -> String {
    let mut name = item.name().display().to_string();
    if item.folder && !name.ends_with('/') {
        name.push('/');
    }
    if entries
        .iter()
        .any(|(i, _)| i.name() == item.name() && i.path != item.path)
    {
        if let Some(parent) = item.path.parent() {
            let suffix = parent
                .ancestors()
                .skip(1)
                .filter_map(|prefix| parent.strip_prefix(prefix).ok())
                .find(|suffix| {
                    !entries.iter().any(|(i, _)| {
                        i.name() == item.name()
                            && i.path != item.path
                            && i.path.parent().is_some_and(|dir| dir.ends_with(suffix))
                    })
                })
                .unwrap_or(parent);
            name.push_str(&format!(" — {}", suffix.display()));
        }
    }
    name.replace(['\n', '\r', '\t'], " ")
}

pub fn focus(window: &WebviewWindow) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

fn entry_path(ws: &Workspace, id: u64, key: Option<&str>) -> Result<PathBuf, String> {
    let Some(key) = key else {
        return ws.directory(id);
    };
    let (root, relative) = ws.file_root(id, key)?;
    let path = resolve(&root, &relative)?;
    path.is_file().then_some(path).ok_or_else(|| "read".into())
}

/// Focus an exact, still-authorized tab or directory, without attaching the
/// file to the requesting window. The caller supplies a canonical path.
pub fn focus_opened(app: &AppHandle, path: &Path, preferred: Option<&str>) -> bool {
    let Some((label, id, key)) = dock(app).opened(path, preferred) else {
        return false;
    };
    let Some(target) = app.get_webview_window(&label) else {
        return false;
    };
    // Recheck after releasing the Dock lock: a folder could have been closed
    // or a relative tab key could now resolve to a different symlink target.
    let current =
        windows::workspace(&target, id).and_then(|ws| entry_path(&ws, id, key.as_deref()));
    if current.as_deref() != Ok(path) {
        return false;
    }
    focus(&target);
    app.emit_to(
        target.label(),
        "dock-select",
        serde_json::json!({"id": id, "path": key}),
    )
    .is_ok()
}

#[cfg(target_os = "macos")]
pub use macos_dock::{reopen, set_idle};

#[cfg(target_os = "macos")]
mod macos_dock {
    use std::sync::OnceLock;

    use objc2::{
        rc::Retained,
        runtime::{AnyObject, Imp, Sel},
        sel,
    };
    use objc2_app_kit::{NSApplication, NSApplicationTerminateReply, NSMenu, NSMenuItem};
    use objc2_foundation::{MainThreadMarker, NSLocale, NSString};
    use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
    use tauri_plugin_dialog::DialogExt;

    use super::{dock, focus, save, title, Action, Dock};
    use crate::{desktop, windows};

    static APP: OnceLock<AppHandle> = OnceLock::new();

    pub fn initial_zh() -> bool {
        NSLocale::currentLocale().languageCode().to_string() == "zh"
    }

    fn build_menu(target: &AnyObject, mtm: MainThreadMarker, dock: &mut Dock) -> Retained<NSMenu> {
        let menu = NSMenu::new(mtm);
        let mut actions = Vec::new();
        let base = dock.next_tag();
        let mut add = |parent: &NSMenu, title: &str, action: Action| {
            // SAFETY: the delegate implements this selector before the menu is registered.
            let item = unsafe {
                parent.addItemWithTitle_action_keyEquivalent(
                    &NSString::from_str(title),
                    Some(sel!(janceDockAction:)),
                    &NSString::from_str(""),
                )
            };
            item.setTag(base.wrapping_add(actions.len() as isize));
            unsafe { item.setTarget(Some(target)) };
            actions.push(action);
            item
        };
        let zh = dock.zh;
        add(
            &menu,
            if zh { "新建窗口" } else { "New Window" },
            Action::New,
        );
        add(
            &menu,
            if zh {
                "打开文件…"
            } else {
                "Open File…"
            },
            Action::Open("file"),
        );
        add(
            &menu,
            if zh {
                "打开文件夹…"
            } else {
                "Open Folder…"
            },
            Action::Open("folder"),
        );
        let (opened, recent) = dock.lists();
        // Direct top-level opened workspaces/documents (no nested submenu),
        // separated cleanly from file actions and the Open Recent submenu.
        if !opened.is_empty() {
            menu.addItem(&NSMenuItem::separatorItem(mtm));
            for (index, (item, action)) in opened.iter().take(10).enumerate() {
                if index > 0 && !item.folder && opened[index - 1].0.folder {
                    menu.addItem(&NSMenuItem::separatorItem(mtm));
                }
                let mut name = title(item, &opened);
                if let Action::Select { label, .. } = action {
                    if opened
                        .iter()
                        .filter(|(i, _)| i.path == item.path)
                        .nth(1)
                        .is_some()
                    {
                        if let Some(window) = label.strip_prefix("viewer-") {
                            let prefix = if zh { "窗口" } else { "Window" };
                            name.push_str(&format!(" · {prefix} {window}"));
                        } else {
                            name.push_str(if zh {
                                " · 主窗口"
                            } else {
                                " · Main Window"
                            });
                        }
                    }
                }
                add(&menu, &name, action.clone())
                    .setToolTip(Some(&NSString::from_str(&item.path.to_string_lossy())));
            }
        }
        if !recent.is_empty() || !dock.recent.is_empty() {
            menu.addItem(&NSMenuItem::separatorItem(mtm));
            let group = NSMenuItem::new(mtm);
            group.setTitle(&NSString::from_str(if zh {
                "最近打开"
            } else {
                "Open Recent"
            }));
            let submenu = NSMenu::new(mtm);
            group.setSubmenu(Some(&submenu));
            menu.addItem(&group);
            for (index, (item, action)) in recent.iter().enumerate() {
                if index > 0 && !item.folder && recent[index - 1].0.folder {
                    submenu.addItem(&NSMenuItem::separatorItem(mtm));
                }
                let name = title(item, &recent);
                add(&submenu, &name, action.clone())
                    .setToolTip(Some(&NSString::from_str(&item.path.to_string_lossy())));
            }
            if !recent.is_empty() {
                submenu.addItem(&NSMenuItem::separatorItem(mtm));
            }
            add(
                &submenu,
                if zh {
                    "清除最近记录"
                } else {
                    "Clear Menu"
                },
                Action::Clear,
            );
        }
        dock.snapshot(actions);
        menu
    }

    extern "C-unwind" fn dock_menu(delegate: &AnyObject, _: Sel, _: &NSApplication) -> *mut NSMenu {
        let (Some(mtm), Some(app)) = (MainThreadMarker::new(), APP.get()) else {
            return std::ptr::null_mut();
        };
        Retained::autorelease_return(build_menu(delegate, mtm, &mut dock(app)))
    }

    fn target(app: &AppHandle) -> Option<WebviewWindow> {
        let windows = app.webview_windows();
        let last = dock(app).projects.first().map(|p| p.label.clone());
        windows
            .values()
            .find(|w| w.is_focused().unwrap_or(false))
            .or_else(|| last.and_then(|label| windows.get(&label)))
            .or_else(|| windows.get("main"))
            .or_else(|| windows.values().next())
            .cloned()
    }

    pub fn reopen(app: &AppHandle) {
        if let Some(window) = target(app) {
            focus(&window);
        } else {
            let _ = windows::create(app, None);
        }
    }

    // Cmd+Q and Dock > Quit use NSApp.terminate directly, bypassing Tauri
    // close events. Ask one edited window at a time, without a nested run loop.
    extern "C-unwind" fn should_terminate(
        _: &AnyObject,
        _: Sel,
        _: &NSApplication,
    ) -> NSApplicationTerminateReply {
        use std::sync::atomic::Ordering;
        let Some(app) = APP.get() else {
            return NSApplicationTerminateReply::TerminateNow;
        };
        let edited = app
            .state::<windows::Windows>()
            .snapshot()
            .into_iter()
            .filter(|(_, state)| state.edited.load(Ordering::Acquire))
            .filter_map(|(label, state)| Some((app.get_webview_window(&label)?, state)))
            .max_by_key(|(win, _)| win.is_focused().unwrap_or(false));
        if let Some((window, state)) = edited {
            state.quit_prompted.store(true, Ordering::Release);
            focus(&window);
            let _ = app.emit_to(window.label(), "quit-request", ());
            return NSApplicationTerminateReply::TerminateCancel;
        }
        desktop::save_window(app);
        NSApplicationTerminateReply::TerminateNow
    }

    // Only install native accelerators while there is no WebView. The
    // workbench owns remappable shortcuts whenever a window exists.
    pub fn set_idle(app: &AppHandle, idle: bool) {
        use tauri::menu::{MenuItem, SubmenuBuilder};
        let Some(menu) = app.menu() else { return };
        if let Some(existing) = menu.get("idle-file") {
            if !idle {
                let _ = menu.remove(&existing);
            }
            return;
        }
        if !idle {
            return;
        }
        let zh = dock(app).zh;
        let mut file = SubmenuBuilder::with_id(app, "idle-file", if zh { "文件" } else { "File" });
        for (id, title, key) in [
            (
                "idle-new",
                if zh { "新建窗口" } else { "New Window" },
                "Cmd+N",
            ),
            (
                "idle-open",
                if zh {
                    "打开文件…"
                } else {
                    "Open File…"
                },
                "Cmd+O",
            ),
            (
                "idle-folder",
                if zh {
                    "打开文件夹…"
                } else {
                    "Open Folder…"
                },
                "Cmd+Shift+O",
            ),
        ] {
            if let Ok(item) = MenuItem::with_id(app, id, title, true, Some(key)) {
                file = file.item(&item);
            }
        }
        if let Ok(file) = file.build() {
            let _ = menu.insert(&file, 1);
        }
    }

    fn open(app: &AppHandle, mode: &str) {
        if let Some(window) = target(app) {
            focus(&window);
            let _ = app.emit_to(
                window.label(),
                "dock-open",
                serde_json::json!({"mode":mode}),
            );
            return;
        }
        // No parent or JS listener exists yet. Cancel must leave zero windows.
        let dialog = app.dialog().file();
        let app = app.clone();
        let picked = move |files: Option<Vec<tauri_plugin_dialog::FilePath>>| {
            let paths: Vec<_> = files
                .into_iter()
                .flatten()
                .filter_map(|path| path.into_path().ok())
                .collect();
            if paths.is_empty() {
                return;
            }
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                let _ = windows::create(
                    &handle,
                    Some(desktop::Request {
                        paths,
                        position: None,
                    }),
                );
            });
        };
        if mode == "file" {
            dialog.pick_files(picked);
        } else {
            dialog.pick_folder(move |folder| picked(folder.map(|p| vec![p])));
        }
    }

    extern "C-unwind" fn dock_action(_: &AnyObject, _: Sel, item: &NSMenuItem) {
        let Some(app) = APP.get() else { return };
        let action = dock(app).action(item.tag());
        match action {
            Some(Action::New) => {
                let _ = windows::create(app, None);
            }
            Some(Action::Open(mode)) => open(app, mode),
            Some(Action::Select { label, id, key }) => {
                if let Some(window) = app.get_webview_window(&label) {
                    if windows::workspace(&window, id).is_err() {
                        return;
                    }
                    focus(&window);
                    let _ = app.emit_to(
                        window.label(),
                        "dock-select",
                        serde_json::json!({"id":id,"path":key}),
                    );
                }
            }
            Some(Action::Recent(item)) if item.valid() && dock(app).recent.contains(&item) => {
                if let Some(window) = target(app) {
                    if super::focus_opened(app, &item.path, Some(window.label())) {
                        return;
                    }
                    focus(&window);
                    desktop::receive(app, window.label(), vec![item.path], None);
                } else {
                    let _ = windows::create(
                        app,
                        Some(desktop::Request {
                            paths: vec![item.path],
                            position: None,
                        }),
                    );
                }
            }
            Some(Action::Clear) => {
                let mut state = dock(app);
                state.recent.clear();
                save(app, &state.recent);
            }
            _ => {}
        }
    }

    pub fn install_menu(app: &AppHandle) {
        app.on_menu_event(|app, event| match event.id().as_ref() {
            "idle-new" => reopen(app),
            "idle-open" => open(app, "file"),
            "idle-folder" => open(app, "folder"),
            _ => {}
        });
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let ns_app = NSApplication::sharedApplication(mtm);
        let Some(delegate) = ns_app.delegate() else {
            return;
        };
        let object: &AnyObject = delegate.as_ref();
        let class = object.class();
        let menu = sel!(applicationDockMenu:);
        let action = sel!(janceDockAction:);
        if class.instance_method(menu).is_some()
            || class.instance_method(action).is_some()
            || APP.set(app.clone()).is_err()
        {
            return;
        }
        // SAFETY: these are the exact AppKit delegate/menu action ABIs. Add only
        // missing selectors, retaining Tao's own delegate and all of its methods.
        let quit = sel!(applicationShouldTerminate:);
        let install_quit = class.instance_method(quit).is_none();
        unsafe {
            let class = std::ptr::from_ref(class).cast_mut();
            if install_quit {
                let quit_handler = std::mem::transmute::<
                    extern "C-unwind" fn(
                        &AnyObject,
                        Sel,
                        &NSApplication,
                    ) -> NSApplicationTerminateReply,
                    Imp,
                >(should_terminate);
                // NSApplicationTerminateReply is NSUInteger on 64-bit macOS.
                objc2::ffi::class_addMethod(class, quit, quit_handler, c"Q@:@".as_ptr());
            }
            let handler = std::mem::transmute::<
                extern "C-unwind" fn(&AnyObject, Sel, &NSMenuItem),
                Imp,
            >(dock_action);
            if !objc2::ffi::class_addMethod(class, action, handler, c"v@:@".as_ptr()).as_bool() {
                return;
            }
            let callback = std::mem::transmute::<
                extern "C-unwind" fn(&AnyObject, Sel, &NSApplication) -> *mut NSMenu,
                Imp,
            >(dock_menu);
            if objc2::ffi::class_addMethod(class, menu, callback, c"@@:@".as_ptr()).as_bool() {
                // Refresh AppKit's cache of optional delegate methods.
                ns_app.setDelegate(Some(&delegate));
            }
        }
    }
}

pub fn install(app: &AppHandle) {
    let mut recent: VecDeque<Item> = config(app)
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    recent.truncate(MAX_RECENT);
    #[cfg(target_os = "macos")]
    let zh = macos_dock::initial_zh();
    #[cfg(not(target_os = "macos"))]
    let zh = false;
    app.manage(Mutex::new(Dock {
        recent,
        zh,
        ..Dock::default()
    }));
    #[cfg(target_os = "macos")]
    macos_dock::install_menu(app);
}

pub fn remove(app: &AppHandle, label: &str) {
    if let Some(state) = app.try_state::<Mutex<Dock>>() {
        state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .projects
            .retain(|p| p.label != label);
    }
}

pub fn close(window: &WebviewWindow, id: u64) {
    dock(window.app_handle())
        .projects
        .retain(|p| p.label != window.label() || p.id != id);
}

#[tauri::command]
pub async fn update_dock(
    window: WebviewWindow,
    id: u64,
    paths: Vec<String>,
    active: Option<String>,
    zh: bool,
) -> Result<(), String> {
    let ws = windows::workspace(&window, id)?;
    let project = Project::collect(&ws, window.label(), id, paths, active.as_deref());
    let app = window.app_handle();
    let mut state = dock(app);
    windows::workspace(&window, id)?;
    state.zh = zh;
    let old = state.recent.clone();
    state.update(project, active.as_deref());
    if old != state.recent {
        save(app, &state.recent);
    }
    Ok(())
}

#[tauri::command]
pub async fn history_list(window: WebviewWindow) -> Result<HistorySnapshot, String> {
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || Ok(dock(&app).snapshot_entries(&label)))
        .await
        .map_err(|_| "read".to_owned())?
}

#[tauri::command]
pub async fn history_activate(
    window: WebviewWindow,
    request: ActivateHistory,
) -> Result<(), String> {
    let app = window.app_handle().clone();
    match request.kind.as_str() {
        "opened" => {
            let label = request.window.ok_or("read")?;
            let id = request.project_id.ok_or("read")?;
            let target = app.get_webview_window(&label).ok_or("workspace")?;
            let ws = windows::workspace(&target, id)?;
            if request.separate {
                let item = entry_path(&ws, id, request.key.as_deref())?;
                return tauri::async_runtime::spawn_blocking(move || {
                    windows::launch(
                        &window,
                        Some(desktop::Request {
                            paths: vec![item],
                            position: None,
                        }),
                    )
                })
                .await
                .map_err(|_| "openError")?;
            }
            focus(&target);
            let _ = app.emit_to(
                target.label(),
                "dock-select",
                serde_json::json!({ "id": id, "path": request.key }),
            );
            Ok(())
        }
        "recent" => {
            let path = PathBuf::from(request.path.ok_or("read")?);
            let item = tauri::async_runtime::spawn_blocking(move || {
                let state = dock(&app);
                let found = state
                    .recent
                    .iter()
                    .find(|entry| entry.path == path)
                    .cloned()
                    .ok_or_else(|| "read".to_owned())?;
                if !found.valid() {
                    return Err("read".to_owned());
                }
                Ok(found)
            })
            .await
            .map_err(|_| "read")??;
            if request.separate {
                let paths = vec![item.path];
                tauri::async_runtime::spawn_blocking(move || {
                    windows::launch(
                        &window,
                        Some(desktop::Request {
                            paths,
                            position: None,
                        }),
                    )
                })
                .await
                .map_err(|_| "openError")??;
            } else if !focus_opened(window.app_handle(), &item.path, Some(window.label())) {
                desktop::receive(window.app_handle(), window.label(), vec![item.path], None);
            }
            Ok(())
        }
        _ => Err("read".into()),
    }
}

#[tauri::command]
pub fn history_remove(window: WebviewWindow, path: String) {
    let app = window.app_handle();
    let mut state = dock(app);
    let target = Path::new(&path);
    let before = state.recent.len();
    state.recent.retain(|item| item.path != target);
    if state.recent.len() != before {
        save(app, &state.recent);
    }
}

#[tauri::command]
pub fn history_clear(window: WebviewWindow) {
    let app = window.app_handle();
    let mut state = dock(app);
    state.recent.clear();
    save(app, &state.recent);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_and_windows_retain_their_own_tab_keys() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let mut dock = Dock::default();
        for (label, folder) in [("main", "a"), ("main", "b"), ("viewer-1", "c")] {
            let dir = root.join(folder);
            fs::create_dir(&dir).unwrap();
            fs::write(dir.join("note.md"), "Hi").unwrap();
            fs::write(dir.join("other.txt"), "Hi").unwrap();
            let ws = Workspace::default();
            let id = ws.select(dir).unwrap().id;
            let keys = vec![
                "missing".into(),
                "../outside".into(),
                "other.txt".into(),
                "note.md".into(),
            ];
            let project = Project::collect(&ws, label, id, keys, Some("note.md"));
            dock.update(project, Some("note.md"));
        }
        assert_eq!(dock.projects.len(), 3);
        // Only folder workspaces (not internal relative files) populate global recent & lists.
        assert_eq!(dock.recent.len(), 3);
        let (open, recent) = dock.lists();
        assert_eq!(open.len(), 3);
        assert!(recent.is_empty());
        let id = dock.projects[1].id;
        assert!(
            matches!(&open[1].1, Action::Select { id:x, label, key: None } if *x == id && label == "main")
        );
        // Exact tab focus still knows about relative open file tabs inside a folder.
        assert_eq!(
            dock.opened(&root.join("b/note.md"), Some("main")),
            Some(("main".into(), id, Some("note.md".into())))
        );
        dock.snapshot(open.into_iter().map(|(_, action)| action).collect());
        let tag = dock.first_tag + 1;
        dock.projects.remove(0);
        assert!(matches!(dock.action(tag), Some(Action::Select { id:x, .. }) if x == id));
        assert_eq!(dock.lists().1.len(), 1);
        dock.snapshot(vec![Action::Clear]);
        assert!(dock.action(tag).is_none());
    }

    #[test]
    fn exact_open_prefers_requested_window_then_latest_and_keeps_original_tab_key() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let sub = root.join("sub");
        fs::create_dir(&sub).unwrap();
        let file = sub.join("note.md");
        fs::write(&file, "text").unwrap();
        let mut dock = Dock::default();
        let add = |dock: &mut Dock, label: &str, dir: &Path| {
            let ws = Workspace::default();
            let id = ws.select(dir.to_owned()).unwrap().id;
            let key = ws.attach(id, file.clone(), |_| {}).unwrap();
            dock.update(
                Project::collect(&ws, label, id, vec![key.clone()], Some(&key)),
                Some(&key),
            );
            (label.to_owned(), id, Some(key))
        };
        let parent = add(&mut dock, "main", &root);
        let child = add(&mut dock, "viewer-1", &sub);
        assert_eq!(parent.2.as_deref(), Some("sub/note.md"));
        assert_eq!(child.2.as_deref(), Some("note.md"));
        assert_eq!(dock.opened(&file, Some("main")), Some(parent.clone()));
        assert_eq!(dock.opened(&file, None), Some(child.clone()));
        assert_eq!(
            dock.opened(&sub, Some("main")),
            Some((child.0, child.1, None))
        );
        assert_eq!(dock.opened(&root.join("note.md"), None), None);
        let external = root.join("elsewhere");
        fs::create_dir(&external).unwrap();
        let other = add(&mut dock, "viewer-2", &external);
        assert_eq!(other.2.as_deref(), file.to_str());
        assert_eq!(dock.opened(&file, Some("other")), Some(other));
        assert_eq!(dock.opened(&file, Some("main")), Some(parent));
    }

    #[test]
    fn folders_precede_files_in_open_and_recent_groups() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let mut dock = Dock::default();
        for id in 1..=4 {
            let folder = root.join(format!("dir-{id}"));
            fs::create_dir(&folder).unwrap();
            let inside = folder.join("inner.rs");
            fs::write(&inside, "fn main() {}").unwrap();
            let standalone = root.join(format!("doc-{id}.md"));
            fs::write(&standalone, "x").unwrap();
            let ws_dir = Workspace::default();
            let dir_id = ws_dir.select(folder).unwrap().id;
            // Relative files inside folders must stay searchable via opened(),
            // without polluting global open/recent lists.
            dock.update(
                Project::collect(
                    &ws_dir,
                    "main",
                    dir_id,
                    vec!["inner.rs".into()],
                    Some("inner.rs"),
                ),
                Some("inner.rs"),
            );
            assert_eq!(
                dock.opened(&inside, Some("main")),
                Some(("main".into(), dir_id, Some("inner.rs".into())))
            );
            let ws_file = Workspace::default();
            let file_id = ws_file.select(standalone).unwrap().id;
            let name = format!("doc-{id}.md");
            let doc_win = format!("viewer-{id}");
            dock.update(
                Project::collect(&ws_file, &doc_win, file_id, vec![name.clone()], Some(&name)),
                Some(&name),
            );
        }
        dock.projects.truncate(4);
        let (open, recent) = dock.lists();
        for entries in [&open, &recent] {
            assert_eq!(
                entries
                    .iter()
                    .map(|(item, _)| item.folder)
                    .collect::<Vec<_>>(),
                [true, true, false, false]
            );
            assert!(!entries
                .iter()
                .any(|(item, _)| item.name() == Path::new("inner.rs")));
        }
        // Removing a single recent entry leaves the rest intact.
        let drop_path = recent[0].0.path.clone();
        dock.recent.retain(|item| item.path != drop_path);
        assert_eq!(dock.lists().1.len(), 3);
        assert!(!dock
            .lists()
            .1
            .iter()
            .any(|(item, _)| item.path == drop_path));
    }

    #[test]
    fn shared_documents_move_to_the_active_folder_and_disappear_on_close() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let doc = root.join("outside.txt");
        fs::write(&doc, "shared").unwrap();
        let mut dock = Dock::default();
        let shared = crate::workspace::ExternalFiles::default();
        let key = doc.to_str().unwrap().to_owned();
        for (name, open) in [("one", true), ("two", true), ("three", false)] {
            let path = root.join(name);
            fs::create_dir(&path).unwrap();
            let ws = Workspace::default();
            let id = ws.select_watched(path, shared.clone(), |_| {}).unwrap().id;
            if name == "one" {
                ws.attach(id, doc.clone(), |_| {}).unwrap();
            }
            let keys = if open { vec![key.clone()] } else { vec![] };
            let active = open.then_some(key.as_str());
            dock.update(Project::collect(&ws, "main", id, keys, active), active);
            let (items, recent) = dock.lists();
            let docs: Vec<_> = items.iter().filter(|(item, _)| item.path == doc).collect();
            if open {
                assert_eq!(docs.len(), 1);
                assert!(matches!(docs[0].1, Action::Select { id: owner, .. } if owner == id));
            } else {
                assert!(docs.is_empty());
                assert!(recent.iter().any(|(item, _)| item.path == doc));
            }
        }
    }

    #[test]
    fn single_file_is_not_duplicated_and_stale_targets_are_rejected() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let file = root.join("note.txt");
        let external = root.join("external.txt");
        fs::write(&file, "Hi").unwrap();
        fs::write(&external, "Hi").unwrap();
        let ws = Workspace::default();
        let id = ws.select(file.clone()).unwrap().id;
        let active = Some("note.txt");
        let key = ws.attach(id, external.clone(), |_| {}).unwrap();
        let mut dock = Dock::default();
        dock.update(
            Project::collect(
                &ws,
                "main",
                id,
                vec!["note.txt".into(), key.clone()],
                active,
            ),
            active,
        );
        assert_eq!(dock.lists().0.len(), 2);
        assert_eq!(dock.recent.len(), 2);
        assert_eq!(dock.projects[0].entries[1].1.as_ref(), Some(&key));
        fs::remove_file(&file).unwrap();
        assert_eq!(dock.lists().0.len(), 1);
        dock.projects.clear();
        assert_eq!(dock.lists().1.len(), 1);
        fs::create_dir(&file).unwrap();
        assert!(!dock.recent.iter().find(|r| r.path == file).unwrap().valid());
        #[cfg(unix)]
        {
            fs::remove_dir(&file).unwrap();
            std::os::unix::fs::symlink(&external, &file).unwrap();
            assert!(!dock.recent.iter().find(|r| r.path == file).unwrap().valid());
        }
    }

    #[test]
    fn history_is_bounded_and_most_recent_first() {
        let mut dock = Dock::default();
        for i in 0..30 {
            let item = Item {
                path: format!("/test/{i}").into(),
                folder: true,
            };
            dock.update(
                Project {
                    label: "main".into(),
                    id: 1,
                    entries: vec![(item, None)],
                },
                None,
            );
        }
        assert_eq!(dock.recent.len(), 20);
        assert_eq!(dock.projects.len(), 1);
        assert_eq!(dock.recent[0].path, Path::new("/test/29"));
    }

    #[test]
    fn snapshot_entries_splits_opened_windows_and_recent_history() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let a = root.join("alpha");
        let b = root.join("beta");
        fs::create_dir(&a).unwrap();
        fs::create_dir(&b).unwrap();
        fs::write(a.join("a.ts"), "export const a = 1;").unwrap();
        fs::write(b.join("b.ts"), "export const b = 2;").unwrap();
        let ws_a = Workspace::default();
        let id_a = ws_a.select(a).unwrap().id;
        let ws_b = Workspace::default();
        let id_b = ws_b.select(b).unwrap().id;
        let mut dock = Dock::default();
        dock.update(
            Project::collect(&ws_a, "main", id_a, vec!["a.ts".into()], Some("a.ts")),
            Some("a.ts"),
        );
        dock.update(
            Project::collect(&ws_b, "viewer-1", id_b, vec!["b.ts".into()], Some("b.ts")),
            Some("b.ts"),
        );
        // Close viewer-1 so beta moves from opened -> recent without internal source files.
        dock.projects.retain(|p| p.label != "viewer-1");
        let snap = dock.snapshot_entries("main");
        assert_eq!(snap.opened.len(), 1);
        assert!(
            snap.opened[0].current_window
                && snap.opened[0].folder
                && snap.opened[0].name == "alpha"
        );
        assert_eq!(snap.recent.len(), 1);
        assert!(snap.recent[0].folder && snap.recent[0].name == "beta");
    }
}
