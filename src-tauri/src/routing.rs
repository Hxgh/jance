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

fn contains(root: &Path, path: &Path) -> bool {
    path == root || path.starts_with(root)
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

    // A folder/file already belonging to an open folder workspace always wins
    // in the default document mode.  Do not match a standalone-file root as a
    // directory workspace; that would grant access to its siblings.
    if mode == ExternalFileOpenMode::DocumentWindow && !is_folder {
        for window in windows {
            if let Some(workspace) = window
                .workspaces
                .iter()
                .find(|workspace| workspace.folder && contains(&workspace.root, path))
            {
                return OpenTarget::ExistingWorkspace {
                    window: window.label.clone(),
                    workspace: workspace.id,
                };
            }
        }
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
            .or_else(|| windows.first())
            .map(|window| OpenTarget::ExistingWindow {
                window: window.label.clone(),
            })
            .unwrap_or(OpenTarget::NewWindow);
    }

    // Standalone files aggregate into an existing document-only window.  A
    // focused code workspace must not be disrupted when no document window is
    // available.
    windows
        .iter()
        .find(|window| window.standalone && window.workspaces.iter().all(|ws| !ws.folder))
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
