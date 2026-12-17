use crate::workspace::validate;
mod operations;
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
    path: String,
    status: char,
    staged: bool,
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
fn git(root: &Path, args: &[&str], limit: usize) -> Result<String, String> {
    let mut cmd = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .current_dir(root)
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
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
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
    let raw = git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignore-submodules=all",
            "--",
            ".",
        ],
        2 * 1024 * 1024,
    )?;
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
    check_patch(git(root, &args, 1024 * 1024)?)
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
        let time = fields.next().ok_or("gitError")?.parse().map_err(|_| "gitError")?;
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
    if path.contains('\0') {
        return Err("read".into());
    }
    validate(path)?;
    let target = resolve_compare(root, kind, reference)?;
    let patch = target.run(root, PATCH_FLAGS, path, 1024 * 1024)?;
    check_patch(patch)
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
