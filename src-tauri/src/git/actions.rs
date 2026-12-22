use super::{changes, ensure_repo, git, git_command, operations, validate};
use std::{
    collections::{hash_map::DefaultHasher, HashSet},
    hash::{Hash, Hasher},
    io::Write,
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ActionInfo {
    pub branch: String,
    pub token: String,
    pub at_root: bool,
    pub upstream: String,
    pub ahead: usize,
    pub behind: usize,
    pub operation: String,
}

#[derive(Hash, PartialEq, Eq)]
struct Upstream {
    remote: String,
    source: String,
    tracking: String,
    // Include endpoint changes in stale checks, never send URLs to the webview.
    fetch_url: String,
    push_url: String,
}

fn upstream(root: &Path, branch: &str) -> Option<Upstream> {
    let name = format!("refs/heads/{branch}");
    let raw = git(
        root,
        &[
            "for-each-ref",
            "--count=1",
            "--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)",
            "--",
            &name,
        ],
        65536,
    )
    .ok()?;
    let mut fields = raw.trim_end().split('\0');
    if fields.next()? != name {
        return None;
    }
    let remote = fields.next()?;
    let source = fields.next()?;
    let tracking = fields.next()?;
    if remote.is_empty()
        || remote.starts_with('-')
        || remote == "."
        || !source.starts_with("refs/heads/")
        || !tracking.starts_with("refs/remotes/")
    {
        return None;
    }
    let fetch_url = git(root, &["remote", "get-url", remote], 65536).ok()?;
    let push_url = git(
        root,
        &["remote", "get-url", "--push", "--all", remote],
        65536,
    )
    .ok()?;
    Some(Upstream {
        remote: remote.into(),
        source: source.into(),
        tracking: tracking.into(),
        fetch_url,
        push_url,
    })
}

pub struct ActionPreview {
    pub info: ActionInfo,
    pub file_count: usize,
    pub auto_stage: bool,
    pub tracked_count: usize,
    pub untracked_count: usize,
}

fn validate_discard_paths(
    root: &Path,
    paths: &[String],
) -> Result<(Vec<u8>, usize, Vec<String>), String> {
    if paths.is_empty() {
        return Err("read".into());
    }
    if paths.len() > 10_000 {
        return Err("large".into());
    }
    let entries = changes(root)?;
    let mut status_by_path = std::collections::HashMap::new();
    let mut parents = HashSet::new();
    for entry in &entries {
        if !entry.staged && entry.status != 'U' {
            status_by_path.insert(entry.path.as_str(), entry.status);
        }
        for (index, _) in entry.path.match_indices('/') {
            parents.insert(&entry.path[..index]);
        }
    }
    let mut tracked_input = Vec::new();
    let mut tracked_count = 0usize;
    let mut untracked = Vec::new();
    let mut seen = HashSet::new();
    for path in paths {
        validate(path)?;
        if path.contains('\0')
            || path
                .split('/')
                .any(|c| c.is_empty() || c == "." || c.eq_ignore_ascii_case(".git"))
            || !seen.insert(path)
            || parents.contains(path.as_str())
        {
            return Err("read".into());
        }
        let Some(&status) = status_by_path.get(path.as_str()) else {
            return Err("stale".into());
        };
        let mut item = root.to_owned();
        for part in Path::new(path).components() {
            item.push(part);
            match item.symlink_metadata() {
                Ok(meta) if meta.is_symlink() || (item == root.join(path) && !meta.is_file()) => {
                    return Err("read".into())
                }
                Ok(_) => (),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                Err(_) => return Err("read".into()),
            }
        }
        if status == '?' {
            untracked.push(path.clone());
        } else {
            tracked_input.extend_from_slice(path.as_bytes());
            tracked_input.push(0);
            tracked_count += 1;
        }
    }
    Ok((tracked_input, tracked_count, untracked))
}

fn remove_untracked_file(abs: &Path) -> Result<(), String> {
    let meta = abs.symlink_metadata().map_err(|_| "read".to_owned())?;
    if meta.is_symlink() || !meta.is_file() {
        return Err("read".into());
    }
    #[cfg(all(target_os = "macos", not(test)))]
    {
        use objc2_foundation::{NSFileManager, NSString, NSURL};
        let path_str = abs.to_str().ok_or_else(|| "read".to_owned())?;
        let url = NSURL::fileURLWithPath(&NSString::from_str(path_str));
        NSFileManager::defaultManager()
            .trashItemAtURL_resultingItemURL_error(&url, None)
            .map_err(|_| "gitError".to_owned())
    }
    #[cfg(all(windows, not(test)))]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::{
            SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
            FO_DELETE, SHFILEOPSTRUCTW,
        };
        let from: Vec<_> = crate::desktop::clean_path(abs)
            .as_os_str()
            .encode_wide()
            .chain([0, 0])
            .collect();
        let mut op = SHFILEOPSTRUCTW {
            wFunc: FO_DELETE,
            pFrom: from.as_ptr(),
            fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT) as u16,
            ..Default::default()
        };
        // The double-NUL terminated source list lives through this synchronous call.
        if unsafe { SHFileOperationW(&mut op) } == 0 && op.fAnyOperationsAborted == 0 {
            Ok(())
        } else {
            Err("gitError".into())
        }
    }
    #[cfg(any(not(any(target_os = "macos", windows)), test))]
    {
        std::fs::remove_file(abs).map_err(|_| "gitError".to_owned())
    }
}

fn discard_worktree(root: &Path, paths: &[String]) -> Result<(), String> {
    let (tracked_input, tracked_count, untracked) = validate_discard_paths(root, paths)?;
    if tracked_count > 0 {
        write_git(
            root,
            &[
                "restore",
                "--worktree",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ],
            tracked_input,
        )?;
    }
    for rel in untracked {
        remove_untracked_file(&root.join(rel))?;
    }
    Ok(())
}

fn validate_index_paths(root: &Path, paths: &[String], staged: bool) -> Result<Vec<u8>, String> {
    if paths.is_empty() {
        return Err("read".into());
    }
    if paths.len() > 10_000 {
        return Err("large".into());
    }
    let entries = changes(root)?;
    let allowed: HashSet<_> = entries
        .iter()
        .filter(|e| e.staged == staged && e.status != 'U')
        .map(|e| e.path.as_str())
        .collect();
    let mut parents = HashSet::new();
    for entry in &entries {
        for (index, _) in entry.path.match_indices('/') {
            parents.insert(&entry.path[..index]);
        }
    }
    let mut input = Vec::new();
    let mut seen = HashSet::new();
    for path in paths {
        validate(path)?;
        if path.contains('\0')
            || path
                .split('/')
                .any(|c| c.is_empty() || c == "." || c.eq_ignore_ascii_case(".git"))
            || !seen.insert(path)
            || parents.contains(path.as_str())
        {
            return Err("read".into());
        }
        if !allowed.contains(path.as_str()) {
            return Err("stale".into());
        }
        // Deleted files may have missing parents. Never let a symlink or a
        // file/directory replacement expand one selected path into a subtree.
        let mut item = root.to_owned();
        for part in Path::new(path).components() {
            item.push(part);
            match item.symlink_metadata() {
                Ok(meta) if meta.is_symlink() || (item == root.join(path) && !meta.is_file()) => {
                    return Err("read".into())
                }
                Ok(_) => (),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                Err(_) => return Err("read".into()),
            }
        }
        input.extend_from_slice(path.as_bytes());
        input.push(0);
    }
    Ok(input)
}

fn update_index(root: &Path, paths: &[String], staged: bool) -> Result<(), String> {
    let input = validate_index_paths(root, paths, staged)?;
    // Both commands accept literal NUL-separated names. Path-limited reset
    // also supports an unborn HEAD and leaves working files untouched.
    let cmd = if staged { "reset" } else { "add" };
    write_git(
        root,
        &[cmd, "--pathspec-from-file=-", "--pathspec-file-nul"],
        input,
    )
}

fn sync(root: &Path, snapshot: State, op: &str) -> Result<(), String> {
    let target = snapshot.target.as_ref().ok_or("noUpstream")?;
    if op == "push" {
        if target.push_url.lines().count() != 1 {
            return Err("gitError".into());
        }
        return write_git(
            root,
            &[
                "push",
                "--no-follow-tags",
                "--no-recurse-submodules",
                "--",
                &target.remote,
                &format!("{}:{}", snapshot.head, target.source),
            ],
            vec![],
        );
    }
    if op == "pull" && snapshot.dirty {
        return Err("dirty".into());
    }
    write_git(
        root,
        &[
            "fetch",
            "--no-tags",
            "--no-prune",
            "--no-recurse-submodules",
            "--no-write-fetch-head",
            "--refmap=",
            "--",
            &target.remote,
            &format!("{}:{}", target.source, target.tracking),
        ],
        vec![],
    )?;
    if op == "pull" {
        // Fetch can take time. Don't merge onto a different checkout or stash
        // files written while the remote was being contacted.
        let next = state(root)?;
        if next.head != snapshot.head
            || next.info.branch != snapshot.info.branch
            || next.target != snapshot.target
            || !next.info.operation.is_empty()
        {
            return Err("stale".into());
        }
        if next.dirty {
            return Err("dirty".into());
        }
        write_git(
            root,
            &[
                "-c",
                "submodule.recurse=false",
                "merge",
                "--ff-only",
                "--no-autostash",
                "--no-overwrite-ignore",
                "--no-edit",
                "--",
                &target.tracking,
            ],
            vec![],
        )?;
    }
    Ok(())
}

struct State {
    info: ActionInfo,
    head: String,
    target: Option<Upstream>,
    dirty: bool,
    conflict: bool,
    staged: Vec<String>,
}

fn write_git(root: &Path, args: &[&str], input: Vec<u8>) -> Result<(), String> {
    let mut cmd = git_command(root);
    cmd.env("GIT_ASKPASS", "false")
        .env("SSH_ASKPASS", "false")
        .env("GCM_INTERACTIVE", "Never")
        .env("GIT_EDITOR", "false")
        .env(
            "GIT_SSH_COMMAND",
            "ssh -o BatchMode=yes -o StrictHostKeyChecking=yes",
        )
        .args(["-c", "credential.interactive=false"])
        .args(args)
        .stdout(Stdio::null());
    let timeout = if matches!(args.first(), Some(&"add" | &"reset" | &"restore")) {
        30
    } else {
        90
    };
    run_bounded(&mut cmd, input, Duration::from_secs(timeout))
}

fn run_bounded(cmd: &mut Command, input: Vec<u8>, timeout: Duration) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    if !input.is_empty() {
        cmd.stdin(Stdio::piped());
    }
    let mut child = cmd.spawn().map_err(|_| "noGit")?;
    // Don't block the timeout while a command or hook is waiting on stdin.
    let writer = child
        .stdin
        .take()
        .map(|mut pipe| thread::spawn(move || pipe.write_all(&input)));
    let start = Instant::now();
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            if !status.success() || writer.is_some_and(|w| !matches!(w.join(), Ok(Ok(())))) {
                return Err("gitError".into());
            }
            return Ok(());
        }
        if start.elapsed() >= timeout {
            // Stop Git and its helpers so a timed-out push can't continue unnoticed.
            #[cfg(unix)]
            let _ = Command::new("/bin/kill")
                .args(["-9", "--", &format!("-{}", child.id())])
                .output();
            #[cfg(windows)]
            use std::os::windows::process::CommandExt;
            #[cfg(windows)]
            let _ = Command::new("taskkill")
                .creation_flags(0x08000000)
                .args(["/F", "/T", "/PID", &child.id().to_string()])
                .output();
            let _ = child.kill();
            let _ = child.wait();
            return Err("gitTimeout".into());
        }
        thread::sleep(Duration::from_millis(15));
    }
}

fn state(root: &Path) -> Result<State, String> {
    ensure_repo(root)?;
    let at_root = git(root, &["rev-parse", "--show-prefix"], 65536)? == "\n";
    let operation = operations::operation(root)?;
    // Full index blob IDs distinguish two staged versions even when both say "M".
    let status = git(
        root,
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--no-renames",
            "--ignore-submodules=none",
            "--untracked-files=normal",
        ],
        4 * 1024 * 1024,
    )?;
    let records = status.split_terminator('\0');
    let field = |key: &str| records.clone().find_map(|s| s.strip_prefix(key));
    let head = field("# branch.oid ").ok_or("gitError")?;
    let branch = match field("# branch.head ").ok_or("gitError")? {
        "(detached)" => "",
        name => name,
    };
    let target = field("# branch.upstream ").and_then(|_| upstream(root, branch));
    let mut counts = field("# branch.ab ").unwrap_or("").split_whitespace();
    let mut count = || counts.next().and_then(|n| n[1..].parse().ok()).unwrap_or(0);
    let mut hash = DefaultHasher::new();
    (root, &status, operation, &target).hash(&mut hash);
    let mut staged = Vec::new();
    for item in records
        .clone()
        .filter(|s| s.starts_with("1 ") && !s.starts_with("1 ."))
    {
        // Porcelain v2 without renames: 1 XY sub mH mI mW hH hI path
        staged.push(item.splitn(9, ' ').nth(8).ok_or("gitError")?.to_owned());
    }
    Ok(State {
        info: ActionInfo {
            branch: branch.into(),
            at_root,
            token: format!("{:016x}", hash.finish()),
            operation: operation.into(),
            upstream: target
                .as_ref()
                .map(|t| format!("{}/{}", t.remote, &t.source[11..]))
                .unwrap_or_default(),
            ahead: count(),
            behind: count(),
        },
        head: head.into(),
        target,
        dirty: records.clone().any(|s| !s.starts_with("# ")),
        conflict: records.clone().any(|s| s.starts_with("u ")),
        staged,
    })
}

pub fn action_info(root: &Path) -> Result<ActionInfo, String> {
    Ok(state(root)?.info)
}

fn verify_visible_staged(root: &Path, staged: &[String]) -> Result<(), String> {
    // A normal commit includes every staged path, even gitlinks that
    // the change panel deliberately omits. Never commit a hidden path.
    let visible: HashSet<_> = changes(root)?
        .into_iter()
        .filter(|item| item.staged)
        .map(|item| item.path)
        .collect();
    if visible.len() != staged.len() || staged.iter().any(|path| !visible.contains(path)) {
        return Err("gitError".into());
    }
    Ok(())
}

fn check_commit_state(
    root: &Path,
    snapshot: &State,
    paths: &[String],
    message: &str,
    push: bool,
) -> Result<(usize, bool), String> {
    if !snapshot.info.at_root {
        return Err("read".into());
    }
    if message.trim().is_empty() || message.contains('\0') {
        return Err("gitError".into());
    }
    if message.len() > 65536 {
        return Err("large".into());
    }
    let (count, auto_stage) = if paths.is_empty() {
        if snapshot.staged.is_empty() {
            return Err("noStaged".into());
        }
        verify_visible_staged(root, &snapshot.staged)?;
        (snapshot.staged.len(), false)
    } else {
        if !snapshot.staged.is_empty() {
            return Err("stale".into());
        }
        validate_index_paths(root, paths, false)?;
        (paths.len(), true)
    };
    if push {
        let target = snapshot.target.as_ref().ok_or("noUpstream")?;
        if snapshot.info.behind > 0 {
            return Err("behind".into());
        }
        if target.push_url.lines().count() != 1 {
            return Err("gitError".into());
        }
    }
    Ok((count, auto_stage))
}

pub fn preview_action(
    root: &Path,
    op: &str,
    paths: &[String],
    message: &str,
    expected: &str,
) -> Result<ActionPreview, String> {
    let snapshot = state(root)?;
    if snapshot.info.token != expected {
        return Err("stale".into());
    }
    if snapshot.conflict {
        return Err("conflict".into());
    }
    if !snapshot.info.operation.is_empty() {
        return Err("gitBusy".into());
    }
    match op {
        "discard" => {
            if !snapshot.info.at_root || !message.is_empty() {
                return Err("read".into());
            }
            let (_, tracked_count, untracked) = validate_discard_paths(root, paths)?;
            let untracked_count = untracked.len();
            Ok(ActionPreview {
                info: snapshot.info,
                file_count: tracked_count + untracked_count,
                auto_stage: false,
                tracked_count,
                untracked_count,
            })
        }
        "commit" | "commit_and_push" => {
            let (file_count, auto_stage) =
                check_commit_state(root, &snapshot, paths, message, op == "commit_and_push")?;
            Ok(ActionPreview {
                info: snapshot.info,
                file_count,
                auto_stage,
                tracked_count: 0,
                untracked_count: 0,
            })
        }
        "fetch" | "pull" | "push" => {
            if !snapshot.info.at_root || !paths.is_empty() || !message.is_empty() {
                return Err("read".into());
            }
            if snapshot.target.is_none() {
                return Err("noUpstream".into());
            }
            Ok(ActionPreview {
                info: snapshot.info,
                file_count: 0,
                auto_stage: false,
                tracked_count: 0,
                untracked_count: 0,
            })
        }
        _ => Err("gitError".into()),
    }
}

pub fn action(
    root: &Path,
    op: &str,
    paths: &[String],
    message: &str,
    expected: &str,
) -> Result<(), String> {
    let snapshot = state(root)?;
    let info = &snapshot.info;
    if info.token != expected {
        return Err("stale".into());
    }
    if snapshot.conflict {
        return Err("conflict".into());
    }
    if !info.operation.is_empty() {
        return Err("gitBusy".into());
    }
    if matches!(op, "stage" | "unstage") && message.is_empty() {
        return update_index(root, paths, op == "unstage");
    }
    if op == "discard" && message.is_empty() {
        if !info.at_root {
            return Err("read".into());
        }
        return discard_worktree(root, paths);
    }
    if matches!(op, "commit" | "commit_and_push") {
        let push = op == "commit_and_push";
        check_commit_state(root, &snapshot, paths, message, push)?;
        if !paths.is_empty() {
            update_index(root, paths, false)?;
            let after_stage = state(root)?;
            if after_stage.conflict
                || !after_stage.info.operation.is_empty()
                || after_stage.staged.is_empty()
            {
                return Err("stale".into());
            }
            if push
                && (after_stage.target != snapshot.target
                    || after_stage.info.branch != snapshot.info.branch
                    || after_stage.info.behind > 0)
            {
                return Err("stale".into());
            }
            verify_visible_staged(root, &after_stage.staged)?;
        }
        // No pathspec and no -a: commit exactly the index, running normal hooks.
        write_git(
            root,
            &["commit", "--quiet", "-F", "-"],
            message.as_bytes().to_vec(),
        )?;
        if !push {
            return Ok(());
        }
        // Once the commit exists locally, never roll it back if push fails.
        let next = state(root).map_err(|_| "commitSavedPushFailed".to_owned())?;
        if next.target.is_none()
            || next.info.behind > 0
            || next.info.branch != snapshot.info.branch
            || next.target != snapshot.target
            || !next.info.operation.is_empty()
        {
            return Err("commitSavedPushFailed".into());
        }
        return sync(root, next, "push").map_err(|_| "commitSavedPushFailed".to_owned());
    }
    if !info.at_root || !paths.is_empty() {
        return Err("read".into());
    }
    match op {
        "fetch" | "pull" | "push" if message.is_empty() => sync(root, snapshot, op),
        _ => Err("gitError".into()),
    }
}
