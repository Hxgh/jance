use super::{current_branch, ensure_repo, git, local_branches};
use std::path::{Path, PathBuf};

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutInfo {
    pub branch: String,
    pub head: String,
    pub branches: Vec<String>,
    pub worktrees: Vec<Worktree>,
    pub at_root: bool,
}

#[derive(serde::Serialize, Debug)]
pub struct Worktree {
    pub path: String,
    pub branch: String,
    pub current: bool,
}

pub(super) fn git_path(root: &Path, option: &str) -> Result<PathBuf, String> {
    let raw = git(
        root,
        &["rev-parse", "--path-format=absolute", option],
        65536,
    )?;
    let line = raw.strip_suffix('\n').ok_or("gitError")?;
    Path::new(line)
        .canonicalize()
        .map_err(|_| "gitError".into())
}

pub(super) fn operation(root: &Path) -> Result<&'static str, String> {
    let metadata = git_path(root, "--git-dir")?;
    Ok([
        ("index.lock", "locked"),
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
        ("BISECT_START", "bisect"),
        ("sequencer", "sequencer"),
    ]
    .into_iter()
    .find_map(|(file, name)| metadata.join(file).exists().then_some(name))
    .unwrap_or(""))
}

pub fn checkout_info(root: &Path) -> Result<CheckoutInfo, String> {
    ensure_repo(root)?;
    let top = git_path(root, "--show-toplevel")?;
    let branch = current_branch(root)?;
    let branches = local_branches(root, &branch)?;
    let raw = git(
        root,
        &["worktree", "list", "--porcelain", "-z"],
        1024 * 1024,
    )?;
    let mut head = None;
    let mut worktrees = Vec::new();
    for record in raw.split("\0\0") {
        let mut fields = record.split('\0');
        let Some(name) = fields.next().and_then(|s| s.strip_prefix("worktree ")) else {
            continue;
        };
        if fields
            .clone()
            .any(|s| s == "bare" || s.starts_with("prunable"))
        {
            continue;
        }
        let Ok(path) = Path::new(name).canonicalize() else {
            continue;
        };
        if !path.is_dir() {
            continue;
        }
        let current = path == top;
        if current {
            head = fields
                .clone()
                .find_map(|s| s.strip_prefix("HEAD "))
                .map(|sha| {
                    if sha.bytes().all(|b| b == b'0') {
                        ""
                    } else {
                        sha
                    }
                });
        }
        let tree_branch = fields
            .find_map(|s| s.strip_prefix("branch refs/heads/"))
            .unwrap_or_default();
        worktrees.push(Worktree {
            current,
            path: path.to_str().ok_or("gitError")?.to_owned(),
            branch: tree_branch.into(),
        });
    }
    let at_root = root.canonicalize().map_err(|_| "workspace")? == top;
    Ok(CheckoutInfo {
        branch,
        head: head.ok_or("gitError")?.into(),
        branches,
        worktrees,
        at_root,
    })
}

pub fn worktree_path(root: &Path, path: &str) -> Result<PathBuf, String> {
    let info = checkout_info(root)?;
    if !info
        .worktrees
        .iter()
        .any(|tree| !tree.current && tree.path == path)
    {
        return Err("workspace".into());
    }
    let target = Path::new(path);
    if git_path(target, "--show-toplevel")? != target
        || git_path(target, "--git-common-dir")? != git_path(root, "--git-common-dir")?
    {
        return Err("workspace".into());
    }
    Ok(target.to_owned())
}

pub fn switch_branch(
    root: &Path,
    expected_branch: &str,
    expected_head: &str,
    target: &str,
) -> Result<(), String> {
    let info = checkout_info(root)?;
    if !info.at_root
        || info.branch != expected_branch
        || info.head != expected_head
        || target.starts_with('-')
        || !info.branches.iter().any(|name| name == target)
    {
        return Err("stale".into());
    }
    if info.worktrees.iter().any(|tree| tree.branch == target) {
        return Err("inUse".into());
    }
    if !operation(root)?.is_empty() {
        return Err("switchFailed".into());
    }
    // Check the entire tree including untracked files and submodules. No implicit stash.
    match git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ],
        65536,
    ) {
        Ok(status) if status.is_empty() => (),
        _ => return Err("dirty".into()),
    }
    git(
        root,
        &[
            "-c",
            "core.hooksPath=/dev/null",
            "switch",
            "--no-guess",
            "--no-overwrite-ignore",
            "--no-recurse-submodules",
            "--",
            target,
        ],
        65536,
    )
    .map_err(|_| "switchFailed")?;
    if current_branch(root)? != target {
        return Err("switchFailed".into());
    }
    Ok(())
}
