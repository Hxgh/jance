//! Pure window routing decisions for files and folders opened by the OS.
//!
//! Keeping this policy independent from Tauri makes the rather subtle
//! document/folder aggregation rules testable without launching a desktop
//! window.  The caller is responsible for applying the returned target and
//! attaching the file to the selected workspace.

use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::enum_variant_names)] // Mirrors the persisted and IPC mode names.
pub enum ExternalFileOpenMode {
    /// Reuse a matching folder workspace, otherwise a standalone document
    /// window, creating one only when necessary.
    #[default]
    DocumentWindow,
    /// Always route to the focused window when one exists.
    ActiveWindow,
    /// Always create a new window for an incoming path.
    NewWindow,
}

impl ExternalFileOpenMode {
    pub fn from_config(value: Option<&str>) -> Self {
        match value {
            Some("activeWindow") => Self::ActiveWindow,
            Some("newWindow") => Self::NewWindow,
            _ => Self::DocumentWindow,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::DocumentWindow => "documentWindow",
            Self::ActiveWindow => "activeWindow",
            Self::NewWindow => "newWindow",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkspaceSnapshot {
    pub id: u64,
    pub root: PathBuf,
    pub folder: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WindowSnapshot {
    pub label: String,
    pub focused: bool,
    pub workspaces: Vec<WorkspaceSnapshot>,
    /// A standalone-document window has no folder workspaces.  Keeping this
    /// explicit avoids treating a single-file workspace as a document window.
    pub standalone: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OpenTarget {
    ExistingWorkspace { window: String, workspace: u64 },
    ExistingWindow { window: String },
    NewWindow,
}

/// Select the window/workspace that should receive an externally opened path.
///
/// `is_folder` is supplied by the caller after canonicalising the path.  The
/// function deliberately does no filesystem access, so tests can use temporary
/// paths and callers can preserve their existing security checks.
pub fn route_external_path(
    path: &Path,
    is_folder: bool,
    mode: ExternalFileOpenMode,
    windows: &[WindowSnapshot],
    active_window: Option<&str>,
) -> OpenTarget {
    if mode == ExternalFileOpenMode::NewWindow {
        return OpenTarget::NewWindow;
    }

    let focused = active_window
        .and_then(|label| windows.iter().find(|window| window.label == label))
        .or_else(|| windows.iter().find(|window| window.focused));

    if mode == ExternalFileOpenMode::ActiveWindow {
        return focused
            .map(|window| OpenTarget::ExistingWindow {
                window: window.label.clone(),
            })
            .unwrap_or(OpenTarget::NewWindow);
    }

    if is_folder {
        return focused
            .or_else(|| windows.iter().min_by_key(|&window| &window.label))
            .map(|window| OpenTarget::ExistingWindow {
                window: window.label.clone(),
            })
            .unwrap_or(OpenTarget::NewWindow);
    }

    // Exact tabs were handled by the caller. Prefer the most specific folder,
    // then focus, then newest workspace ID (both snapshot maps are unordered).
    let matching = windows
        .iter()
        .flat_map(|window| window.workspaces.iter().map(move |ws| (window, ws)))
        .filter(|(_, ws)| ws.folder && path.starts_with(&ws.root))
        .max_by_key(|(window, ws)| {
            (
                ws.root.components().count(),
                focused.is_some_and(|w| w.label == window.label),
                ws.id,
            )
        });
    if let Some((window, ws)) = matching {
        return OpenTarget::ExistingWorkspace {
            window: window.label.clone(),
            workspace: ws.id,
        };
    }

    // Standalone files aggregate into an existing document-only window.  A
    // focused code workspace must not be disrupted when no document window is
    // available.
    windows
        .iter()
        .filter(|window| window.standalone && window.workspaces.iter().all(|ws| !ws.folder))
        .min_by_key(|&window| {
            (
                focused.is_none_or(|w| w.label != window.label),
                &window.label,
            )
        })
        .map(|window| OpenTarget::ExistingWindow {
            window: window.label.clone(),
        })
        .unwrap_or(OpenTarget::NewWindow)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(id: u64, root: &str) -> WorkspaceSnapshot {
        WorkspaceSnapshot {
            id,
            root: PathBuf::from(root),
            folder: true,
        }
    }

    #[test]
    fn persisted_modes_round_trip_through_the_settings_reader() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("mode.json");
        for raw in ["documentWindow", "activeWindow", "newWindow"] {
            std::fs::write(&file, serde_json::to_vec(raw).unwrap()).unwrap();
            assert_eq!(crate::read_open_mode(&file).as_str(), raw);
        }
        std::fs::write(&file, "incomplete").unwrap();
        assert_eq!(
            crate::read_open_mode(&file),
            ExternalFileOpenMode::DocumentWindow
        );
    }

    #[test]
    fn document_mode_prefers_matching_workspace_across_windows() {
        let windows = [
            WindowSnapshot {
                label: "main".into(),
                focused: true,
                workspaces: vec![folder(7, "/work/project")],
                standalone: false,
            },
            WindowSnapshot {
                label: "viewer-1".into(),
                focused: false,
                workspaces: vec![],
                standalone: true,
            },
        ];
        assert_eq!(
            route_external_path(
                Path::new("/work/project/src/main.rs"),
                false,
                ExternalFileOpenMode::DocumentWindow,
                &windows,
                Some("main"),
            ),
            OpenTarget::ExistingWorkspace {
                window: "main".into(),
                workspace: 7,
            }
        );
    }

    #[test]
    fn nested_roots_prefer_depth_then_focus_then_newest_regardless_of_map_order() {
        let window = |label: &str, id, path| WindowSnapshot {
            label: label.into(),
            focused: false,
            workspaces: vec![folder(id, path)],
            standalone: false,
        };
        let mut windows = [
            window("main", 30, "/work"),
            window("one", 10, "/work/app"),
            window("two", 20, "/work/app"),
        ];
        let target = |label: &str, workspace| OpenTarget::ExistingWorkspace {
            window: label.into(),
            workspace,
        };
        for _ in 0..2 {
            let route = |focus, mode| {
                route_external_path(Path::new("/work/app/code.rs"), false, mode, &windows, focus)
            };
            use ExternalFileOpenMode::*;
            assert_eq!(route(Some("main"), DocumentWindow), target("two", 20));
            assert_eq!(route(Some("one"), DocumentWindow), target("one", 10));
            assert_eq!(route(None, DocumentWindow), target("two", 20));
            assert_eq!(
                route(Some("main"), ActiveWindow),
                OpenTarget::ExistingWindow {
                    window: "main".into()
                }
            );
            assert_eq!(route(Some("one"), NewWindow), OpenTarget::NewWindow);
            assert_eq!(
                route_external_path(
                    Path::new("/work/apple/a"),
                    false,
                    DocumentWindow,
                    &windows,
                    None
                ),
                target("main", 30)
            );
            windows.reverse();
        }
    }

    #[test]
    fn standalone_documents_aggregate_without_disrupting_code_window() {
        let windows = [
            WindowSnapshot {
                label: "main".into(),
                focused: true,
                workspaces: vec![folder(1, "/work/project")],
                standalone: false,
            },
            WindowSnapshot {
                label: "viewer-1".into(),
                focused: false,
                workspaces: vec![WorkspaceSnapshot {
                    id: 8,
                    root: PathBuf::from("/tmp/first.txt"),
                    folder: false,
                }],
                standalone: true,
            },
        ];
        assert_eq!(
            route_external_path(
                Path::new("/tmp/readme.txt"),
                false,
                ExternalFileOpenMode::DocumentWindow,
                &windows,
                Some("main"),
            ),
            OpenTarget::ExistingWindow {
                window: "viewer-1".into()
            }
        );
    }

    #[test]
    fn folder_uses_focused_window_and_modes_are_explicit() {
        let windows = [WindowSnapshot {
            label: "main".into(),
            focused: true,
            workspaces: vec![],
            standalone: true,
        }];
        assert_eq!(
            route_external_path(
                Path::new("/work/new"),
                true,
                ExternalFileOpenMode::DocumentWindow,
                &windows,
                Some("main"),
            ),
            OpenTarget::ExistingWindow {
                window: "main".into()
            }
        );
        assert_eq!(
            route_external_path(
                Path::new("/tmp/a.txt"),
                false,
                ExternalFileOpenMode::NewWindow,
                &windows,
                Some("main"),
            ),
            OpenTarget::NewWindow
        );
    }
}
