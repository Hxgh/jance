use crate::workspace::validate;
mod actions;
mod operations;
pub use actions::{action, action_info, preview_action, ActionInfo};
pub use operations::{checkout_info, switch_branch, worktree_path, CheckoutInfo};
#[cfg(test)]
mod tests;
use std::{
    io::Read,
    path::Path,
    process::{Command, Stdio},
};

#[derive(serde::Serialize, Debug)]
pub struct Change {
    pub path: String,
    pub status: char,
    pub staged: bool,
}

/// A bounded, render-ready diff entry used by the multi-file review surface.
/// Errors are kept per file so a binary, conflicted, or oversized file does not
/// prevent the remaining changes from being displayed.
#[derive(serde::Serialize, Debug)]
pub struct DiffFile {
    pub path: String,
    pub status: char,
    pub staged: bool,
    pub additions: u32,
    pub deletions: u32,
    pub patch: Option<String>,
    pub error: Option<String>,
}

#[derive(serde::Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffFileContents {
    pub old_contents: String,
    pub new_contents: String,
}

#[derive(serde::Serialize, Debug)]
pub struct Commit {
    pub id: String,
    pub subject: String,
    pub author: String,
    pub time: i64,
}

#[derive(serde::Serialize, Debug)]
pub struct History {
    pub branch: String,
    pub branches: Vec<String>,
    pub commits: Vec<Commit>,
}

const NAME_STATUS_FLAGS: &[&str] = &[
    "--name-status",
    "-z",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--relative",
    "--ignore-submodules=all",
];

const PATCH_FLAGS: &[&str] = &[
    "-p",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--relative",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--unified=3",
    "--ignore-submodules=all",
];

// No shell, optional index writes, user-defined diff tools or interactive prompts.
fn git_command(root: &Path) -> Command {
    let mut cmd = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.current_dir(root)
        .env_remove("GIT_DIR")
        .env_remove("GIT_COMMON_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .args([
            "--no-optional-locks",
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    cmd
}

fn git(root: &Path, args: &[&str], limit: usize) -> Result<String, String> {
    let mut child = git_command(root)
        .args(args)
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "noGit")?;
    let mut bytes = Vec::new();
    let result = child
        .stdout
        .take()
        .unwrap()
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes);
    if bytes.len() > limit || result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
        return Err(if result.is_err() { "gitError" } else { "large" }.into());
    }
    if !child.wait().map_err(|_| "gitError")?.success() {
        return Err("gitError".into());
    }
    String::from_utf8(bytes).map_err(|_| "binary".into())
}

// A project's .git directory can be outside it (subfolder or linked worktree).
pub fn has_metadata(root: &Path) -> bool {
    root.ancestors().any(|parent| parent.join(".git").exists())
}

pub fn metadata_dirs(root: &Path) -> Vec<std::path::PathBuf> {
    if !has_metadata(root) {
        return vec![];
    }
    git(
        root,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-dir",
            "--git-common-dir",
        ],
        65536,
    )
    .unwrap_or_default()
    .lines()
    .filter_map(|line| Path::new(line).canonicalize().ok())
    .collect()
}

fn status(root: &Path, path: &str) -> Result<String, String> {
    git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignore-submodules=all",
            "--",
            path,
        ],
        2 * 1024 * 1024,
    )
}

pub fn changes(root: &Path) -> Result<Vec<Change>, String> {
    if !has_metadata(root) {
        return Err("noRepo".into());
    }
    // Porcelain v1 paths are always relative to the repo, even from a subfolder.
    let base = git(root, &["rev-parse", "--show-prefix"], 65536).map_err(|e| {
        if e == "gitError" {
            "noRepo".into()
        } else {
            e
        }
    })?;
    let prefix = base.strip_suffix('\n').unwrap_or(&base);
    let raw = status(root, ".")?;
    let mut entries = Vec::new();
    for item in raw.split_terminator('\0') {
        let (xy, path) = item.split_at_checked(3).ok_or("gitError")?;
        let Some(path) = path.strip_prefix(prefix) else {
            continue;
        };
        let mut push = |status: char, staged| {
            if status != ' ' {
                entries.push(Change {
                    path: path.into(),
                    status,
                    staged,
                });
            }
        };
        match xy {
            "?? " => push('?', false),
            "DD " | "AU " | "UD " | "UA " | "DU " | "AA " | "UU " => push('U', false),
            _ => {
                push(xy.as_bytes()[0] as char, true);
                push(xy.as_bytes()[1] as char, false);
            }
        }
        if entries.len() > 10_000 {
            return Err("large".into());
        }
    }
    Ok(entries)
}

pub fn patch(root: &Path, path: &str, staged: bool) -> Result<String, String> {
    validate(path)?;
    let mut args = vec!["diff"];
    args.extend_from_slice(&PATCH_FLAGS[1..]);
    if staged {
        args.push("--cached");
    }
    args.extend(["--", path]);
    let patch = git(root, &args, 1024 * 1024)?;
    if !staged && patch.is_empty() {
        let raw = status(root, path)?;
        if let Some(entry) = raw.strip_prefix("?? ") {
            let base = git(root, &["rev-parse", "--show-prefix"], 65536)?;
            let prefix = base.strip_suffix('\n').unwrap_or(&base);
            if entry
                .strip_suffix('\0')
                .and_then(|p| p.strip_prefix(prefix))
                == Some(path)
            {
                return untracked_patch(root, path);
            }
        }
    }
    check_patch(patch)
}

fn patch_path(prefix: char, path: &str) -> String {
    if !path
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '\\'))
    {
        return format!("{prefix}/{path}");
    }
    let mut quoted = format!("\"{prefix}/");
    for c in path.chars() {
        match c {
            '"' => quoted.push_str("\\\""),
            '\\' => quoted.push_str("\\\\"),
            '\n' => quoted.push_str("\\n"),
            '\r' => quoted.push_str("\\r"),
            '\t' => quoted.push_str("\\t"),
            c if c.is_control() => {
                for byte in c.encode_utf8(&mut [0; 4]).bytes() {
                    quoted.push_str(&format!("\\{byte:03o}"));
                }
            }
            c => quoted.push(c),
        }
    }
    quoted.push('"');
    quoted
}

fn untracked_patch(root: &Path, path: &str) -> Result<String, String> {
    let text = read_worktree_file(root, path)?;
    if text.is_empty() {
        return Ok(String::new());
    }
    let lines = text.strip_suffix('\n').unwrap_or(&text).split('\n');
    let count = lines.clone().count();
    if count > 20_000 || lines.clone().any(|line| line.len() > 16384) {
        return Err("large".into());
    }
    let old = patch_path('a', path);
    let new = patch_path('b', path);
    let mut patch = format!(
        "diff --git {old} {new}\nnew file mode 100644\n--- /dev/null\n+++ {new}\n@@ -0,0 +1,{count} @@\n"
    );
    for line in lines {
        patch.push('+');
        patch.push_str(line);
        patch.push('\n');
    }
    if !text.ends_with('\n') {
        patch.push_str("\\ No newline at end of file\n");
    }
    check_patch(patch)
}

/// Collect patches and line statistics for a bounded set of changed files.
/// Git worktrees can contain tens of thousands of paths; the UI intentionally
/// receives at most 500 entries and each patch remains subject to `check_patch`.
pub fn batch_patches(root: &Path, scope: Option<(&str, &str)>) -> Result<Vec<DiffFile>, String> {
    let (scope, staged) = match scope {
        Some(("staged", "")) => (None, Some(true)),
        Some(("unstaged", "")) => (None, Some(false)),
        _ => (scope, None),
    };
    // Resolve a commit and its parent once for the entire review, not per file.
    let target = scope
        .map(|(kind, reference)| resolve_compare(root, kind, reference))
        .transpose()?;
    let mut changes = match &target {
        Some(target) => comparison_entries(root, target)?,
        None => changes(root)?,
    };
    if let Some(staged) = staged {
        changes.retain(|change| change.staged == staged);
    }
    if changes.len() > 500 {
        return Err("large".into());
    }
    let collect_one = |change: &Change| -> DiffFile {
        let path = change.path.clone();
        let patch_result = match &target {
            None if change.status == '?' => untracked_patch(root, &path),
            None if change.status == 'U' => Err("conflict".into()),
            Some(target) => comparison_patch(root, target, &path),
            None => patch(root, &path, change.staged),
        };
        match patch_result {
            Ok(text) => {
                let (additions, deletions) = patch_stats(&text);
                DiffFile {
                    path,
                    status: change.status,
                    staged: change.staged,
                    additions,
                    deletions,
                    patch: if text.is_empty() { None } else { Some(text) },
                    error: None,
                }
            }
            Err(error) => DiffFile {
                path,
                status: change.status,
                staged: change.staged,
                additions: 0,
                deletions: 0,
                patch: None,
                error: Some(error),
            },
        }
    };
    if changes.len() < 4 {
        return Ok(changes.iter().map(collect_one).collect());
    }
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(8)
        .min(changes.len());
    let next = std::sync::atomic::AtomicUsize::new(0);
    let mut results: Vec<Option<DiffFile>> = (0..changes.len()).map(|_| None).collect();
    let slots = std::sync::Mutex::new(&mut results);
    let changes_ref = &changes;
    let collect_ref = &collect_one;
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let idx = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                if idx >= changes_ref.len() {
                    break;
                }
                let item = collect_ref(&changes_ref[idx]);
                slots.lock().unwrap()[idx] = Some(item);
            });
        }
    });
    Ok(results.into_iter().flatten().collect())
}

fn patch_stats(patch: &str) -> (u32, u32) {
    let mut additions: u32 = 0;
    let mut deletions: u32 = 0;
    for line in patch.lines().skip_while(|line| !line.starts_with("@@ ")) {
        if line.starts_with('+') {
            additions = additions.saturating_add(1);
        } else if line.starts_with('-') {
            deletions = deletions.saturating_add(1);
        }
    }
    (additions, deletions)
}

pub fn current_branch(root: &Path) -> Result<String, String> {
    Ok(git(root, &["branch", "--show-current"], 65536)?
        .trim_end_matches(['\r', '\n'])
        .to_owned())
}

fn local_branches(root: &Path, current: &str) -> Result<Vec<String>, String> {
    Ok(git(
        root,
        &["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"],
        1024 * 1024,
    )?
    .lines()
    .filter(|name| !name.is_empty() && *name != current)
    .map(str::to_owned)
    .collect())
}

pub fn history(root: &Path) -> Result<History, String> {
    ensure_repo(root)?;
    let branch = current_branch(root)?;
    match git(root, &["rev-parse", "--verify", "HEAD"], 65536) {
        Ok(_) => {}
        Err(e) if e == "gitError" => {
            return Ok(History {
                branch,
                branches: Vec::new(),
                commits: Vec::new(),
            });
        }
        Err(e) => return Err(e),
    }
    let branches = local_branches(root, &branch)?;
    let raw = git(
        root,
        &[
            "-c",
            "log.showSignature=false",
            "log",
            "-n",
            "30",
            "-z",
            "--format=%H%x00%s%x00%an%x00%at",
            "HEAD",
            "--",
        ],
        1024 * 1024,
    )?;
    let mut fields = raw.split_terminator('\0');
    let mut commits = Vec::new();
    while let Some(id) = fields.next() {
        let subject = fields.next().ok_or("gitError")?;
        let author = fields.next().ok_or("gitError")?;
        let time = fields
            .next()
            .ok_or("gitError")?
            .parse()
            .map_err(|_| "gitError")?;
        commits.push(Commit {
            id: id.into(),
            subject: subject.into(),
            author: author.into(),
            time,
        });
    }
    Ok(History {
        branch,
        branches,
        commits,
    })
}

pub fn compare_changes(root: &Path, kind: &str, reference: &str) -> Result<Vec<Change>, String> {
    let target = resolve_compare(root, kind, reference)?;
    comparison_entries(root, &target)
}

fn comparison_entries(root: &Path, target: &Compare) -> Result<Vec<Change>, String> {
    let raw = target.run(root, NAME_STATUS_FLAGS, ".", 2 * 1024 * 1024)?;
    let mut fields = raw.split_terminator('\0');
    let mut entries = Vec::new();
    while let Some(code) = fields.next() {
        let path = fields.next().ok_or("gitError")?;
        let status = code.chars().next().ok_or("gitError")?;
        if code.len() != 1 {
            return Err("gitError".into());
        }
        entries.push(Change {
            path: path.into(),
            status,
            staged: false,
        });
        if entries.len() > 10_000 {
            return Err("large".into());
        }
    }
    Ok(entries)
}

pub fn compare_patch(
    root: &Path,
    kind: &str,
    reference: &str,
    path: &str,
) -> Result<String, String> {
    let target = resolve_compare(root, kind, reference)?;
    comparison_patch(root, &target, path)
}

fn comparison_patch(root: &Path, target: &Compare, path: &str) -> Result<String, String> {
    if path.contains('\0') {
        return Err("read".into());
    }
    validate(path)?;
    let patch = target.run(root, PATCH_FLAGS, path, 1024 * 1024)?;
    check_patch(patch)
}

fn read_git_blob(root: &Path, spec: &str) -> Result<String, String> {
    let exists = git_command(root)
        .args(["cat-file", "-e", spec])
        .stdout(Stdio::null())
        .status()
        .map_err(|_| "noGit")?
        .success();
    if !exists {
        return Ok(String::new());
    }
    let text = git(root, &["show", spec], 1024 * 1024)?;
    if text.contains('\0') {
        return Err("binary".into());
    }
    Ok(text)
}

fn read_worktree_file(root: &Path, path: &str) -> Result<String, String> {
    let root = root.canonicalize().map_err(|_| "read")?;
    let resolved = match crate::workspace::resolve(&root, path) {
        Ok(file) => file,
        Err(_) => {
            if !root.join(path).exists() {
                return Ok(String::new());
            }
            return Err("read".into());
        }
    };
    if !resolved.is_file() {
        return Err("read".into());
    }
    let file = std::fs::File::open(resolved).map_err(|_| "read")?;
    let mut bytes = Vec::new();
    file.take(1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "read")?;
    if bytes.len() > 1024 * 1024 {
        return Err("large".into());
    }
    if bytes.contains(&0) {
        return Err("binary".into());
    }
    String::from_utf8(bytes).map_err(|_| "binary".into())
}

pub fn diff_files(
    root: &Path,
    path: &str,
    staged: bool,
    scope: Option<(&str, &str)>,
) -> Result<DiffFileContents, String> {
    if path.contains('\0') {
        return Err("read".into());
    }
    validate(path)?;
    ensure_repo(root)?;
    let base = git(root, &["rev-parse", "--show-prefix"], 65536)?;
    let prefix = base.strip_suffix('\n').unwrap_or(&base);
    let repo_path = format!("{prefix}{path}");
    match scope {
        Some((kind, reference)) => match resolve_compare(root, kind, reference)? {
            Compare::Root(sha) => Ok(DiffFileContents {
                old_contents: String::new(),
                new_contents: read_git_blob(root, &format!("{sha}:{repo_path}"))?,
            }),
            Compare::Pair(parent, sha) => Ok(DiffFileContents {
                old_contents: read_git_blob(root, &format!("{parent}:{repo_path}"))?,
                new_contents: read_git_blob(root, &format!("{sha}:{repo_path}"))?,
            }),
            Compare::Range(_) => {
                let full_ref = format!("refs/heads/{reference}");
                let base_sha = git(root, &["merge-base", &full_ref, "HEAD"], 65536)?;
                let base_sha = base_sha.trim_end_matches(['\r', '\n']);
                Ok(DiffFileContents {
                    old_contents: read_git_blob(root, &format!("{base_sha}:{repo_path}"))?,
                    new_contents: read_git_blob(root, &format!("HEAD:{repo_path}"))?,
                })
            }
        },
        None if staged => Ok(DiffFileContents {
            old_contents: read_git_blob(root, &format!("HEAD:{repo_path}"))?,
            new_contents: read_git_blob(root, &format!(":{repo_path}"))?,
        }),
        None => Ok(DiffFileContents {
            old_contents: read_git_blob(root, &format!(":{repo_path}"))?,
            new_contents: read_worktree_file(root, path)?,
        }),
    }
}

enum Compare {
    Root(String),
    Pair(String, String),
    Range(String),
}

impl Compare {
    fn run(
        &self,
        root: &Path,
        flags: &[&str],
        target_path: &str,
        limit: usize,
    ) -> Result<String, String> {
        let mut args = match self {
            Self::Root(_) => vec!["diff-tree", "--root", "--no-commit-id", "-r"],
            Self::Pair(..) | Self::Range(_) => vec!["diff"],
        };
        args.extend_from_slice(flags);
        match self {
            Self::Root(sha) | Self::Range(sha) => args.push(sha),
            Self::Pair(parent, sha) => args.extend([parent.as_str(), sha.as_str()]),
        }
        args.extend(["--", target_path]);
        git(root, &args, limit)
    }
}

fn ensure_repo(root: &Path) -> Result<(), String> {
    let inside = git(root, &["rev-parse", "--is-inside-work-tree"], 65536).map_err(|e| {
        if e == "gitError" {
            "noRepo".into()
        } else {
            e
        }
    })?;
    if inside.trim_end_matches(['\r', '\n']) != "true" {
        return Err("noRepo".into());
    }
    Ok(())
}

fn resolve_compare(root: &Path, kind: &str, reference: &str) -> Result<Compare, String> {
    ensure_repo(root)?;
    if reference.is_empty() || reference.contains('\0') {
        return Err("gitError".into());
    }
    match kind {
        "commit" => {
            if !matches!(reference.len(), 40 | 64)
                || !reference.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err("gitError".into());
            }
            let target = format!("{reference}^{{commit}}");
            let resolved = git(
                root,
                &["rev-parse", "--verify", "--end-of-options", &target],
                65536,
            )?;
            let sha = resolved.trim_end_matches(['\r', '\n']);
            if !sha.eq_ignore_ascii_case(reference) {
                return Err("gitError".into());
            }
            let parents = git(
                root,
                &["rev-list", "--parents", "-n", "1", sha, "--"],
                65536,
            )?;
            let mut ids = parents.split_whitespace();
            let _self_sha = ids.next().ok_or("gitError")?;
            match ids.next() {
                Some(parent) => Ok(Compare::Pair(parent.into(), sha.into())),
                None => Ok(Compare::Root(sha.into())),
            }
        }
        "branch" => {
            let full_ref = format!("refs/heads/{reference}");
            git(root, &["show-ref", "--verify", "--", &full_ref], 65536)?;
            Ok(Compare::Range(format!("{full_ref}...HEAD")))
        }
        _ => Err("gitError".into()),
    }
}

fn check_patch(patch: String) -> Result<String, String> {
    if patch.lines().any(|line| line.starts_with("Binary files ")) {
        return Err("binary".into());
    }
    if patch.starts_with("diff --cc ") || patch.starts_with("* Unmerged path") {
        return Err("conflict".into());
    }
    if patch.lines().any(|line| line.len() > 16384) || patch.lines().count() > 20_000 {
        return Err("large".into());
    }
    if !patch.is_empty() && !patch.contains("\n@@ ") {
        return Err("metadata".into());
    }
    Ok(patch)
}
