use super::*;
use std::fs;

fn run(root: &Path, args: &[&str]) {
    let _ = output(root, args);
}

#[test]
fn switch_requires_clean_root_and_matching_head() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    run(root, &["init", "-b", "main"]);
    assert!(checkout_info(root).unwrap().head.is_empty());
    fs::create_dir(root.join("src")).unwrap();
    fs::write(root.join("src/a"), "one").unwrap();
    run(root, &["add", "."]);
    run(root, &["commit", "-m", "initial"]);
    run(root, &["branch", "review"]);
    let state = checkout_info(root).unwrap();
    let commit = &history(root).unwrap().commits[0];
    assert_eq!(commit.author, "Test");
    assert!(commit.time > 0);
    assert_eq!(commit.id, state.head);
    assert!(state.at_root);
    assert!(!checkout_info(&root.join("src")).unwrap().at_root);
    let switch = |base: &Path| switch_branch(base, "main", &state.head, "review");
    assert_eq!(switch(&root.join("src")).unwrap_err(), "stale");
    assert!(switch_branch(root, "main", "stale", "review").is_err());
    assert!(switch_branch(root, "main", &state.head, "--force").is_err());
    fs::write(root.join("untracked"), "local").unwrap();
    assert_eq!(switch(root).unwrap_err(), "dirty");
    fs::remove_file(root.join("untracked")).unwrap();
    fs::write(root.join("src/a"), "dirty").unwrap();
    assert_eq!(switch(root).unwrap_err(), "dirty");
    run(root, &["add", "."]);
    assert_eq!(switch(root).unwrap_err(), "dirty");
    run(root, &["commit", "-m", "local"]);
    assert_eq!(switch(root).unwrap_err(), "stale");
    let next = checkout_info(root).unwrap();
    switch_branch(root, "main", &next.head, "review").unwrap();
    assert_eq!(current_branch(root).unwrap(), "review");
    assert_eq!(fs::read_to_string(root.join("src/a")).unwrap(), "one");
}

#[test]
fn worktrees_are_validated_and_checked_out_branches_are_protected() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("main");
    fs::create_dir(&root).unwrap();
    run(&root, &["init", "-b", "main"]);
    run(&root, &["commit", "--allow-empty", "-m", "initial"]);
    let linked = dir.path().join("linked tree");
    run(
        &root,
        &["worktree", "add", "-b", "feature", linked.to_str().unwrap()],
    );
    let linked = linked.canonicalize().unwrap();
    let info = checkout_info(&root).unwrap();
    assert_eq!(info.worktrees.len(), 2);
    assert_eq!(
        worktree_path(&root, linked.to_str().unwrap()).unwrap(),
        linked
    );
    assert!(worktree_path(&root, dir.path().to_str().unwrap()).is_err());
    assert!(worktree_path(&root, root.canonicalize().unwrap().to_str().unwrap()).is_err());
    assert_eq!(
        switch_branch(&root, "main", &info.head, "feature").unwrap_err(),
        "inUse"
    );
    assert_eq!(checkout_info(&linked).unwrap().branch, "feature");
    assert_eq!(current_branch(&root).unwrap(), "main");
}

fn output(root: &Path, args: &[&str]) -> String {
    let result = Command::new("git")
        .current_dir(root)
        .args([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgSign=false",
            "-c",
            "core.hooksPath=/dev/null",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    String::from_utf8(result.stdout).unwrap()
}

#[test]
fn reads_only_the_correct_side_and_leaves_index_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let sub = root.join("nested");
    fs::create_dir(&sub).unwrap();
    assert_eq!(changes(&sub).unwrap_err(), "noRepo");
    run(root, &["init"]);
    let file = "例 [1].txt";
    let path = sub.join(file);
    fs::write(&path, "base\n").unwrap();
    assert_eq!(changes(&sub).unwrap()[0].status, '?');
    assert!(patch(&sub, file, false).unwrap().ends_with("+base\n"));
    run(root, &["add", "."]);
    assert!(patch(&sub, file, true).unwrap().contains("+base"));
    run(root, &["commit", "-m", "init"]);
    fs::write(&path, "staged\n").unwrap();
    run(root, &["add", "."]);
    fs::write(&path, "working\n").unwrap();
    fs::write(root.join("outside"), "outside\n").unwrap();
    let index = root.join(".git/index");
    let before = fs::read(&index).unwrap();
    let entries = changes(&sub).unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries.iter().all(|entry| entry.path == file));
    assert!(entries[0].staged && !entries[1].staged);
    let cached = patch(&sub, file, true).unwrap();
    let local = patch(&sub, file, false).unwrap();
    assert!(cached.contains("-base\n+staged") && !cached.contains("+working"));
    assert!(local.contains("-staged\n+working") && !local.contains("-base"));
    assert_eq!(before, fs::read(index).unwrap());
    assert_eq!(fs::read_to_string(&path).unwrap(), "working\n");
    assert!(patch(&sub, "../outside", false).is_err());
    run(root, &["add", "."]);
    assert!(patch(&sub, file, false).unwrap().is_empty());
    fs::remove_file(&path).unwrap();
    assert!(patch(&sub, file, false).unwrap().contains("-working"));
}

#[test]
fn degrades_binary_and_large_diffs() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    run(root, &["init"]);
    fs::write(root.join("blob"), b"\0\x03\x04").unwrap();
    fs::write(root.join("big"), "line\n".repeat(240_000)).unwrap();
    run(root, &["add", "."]);
    assert_eq!(patch(root, "blob", true).unwrap_err(), "binary");
    assert_eq!(patch(root, "big", true).unwrap_err(), "large");
}

#[test]
fn untracked_patch_requires_the_exact_repo_relative_file() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    run(root, &["init"]);
    let nested = root.join("folder");
    fs::create_dir(&nested).unwrap();
    fs::write(nested.join("note"), "text").unwrap();
    assert!(patch(root, "folder", false).unwrap().is_empty());
    assert!(patch(&nested, "note", false).unwrap().contains("+text"));
}

#[test]
fn batch_patches_keeps_per_file_errors_and_stats() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    run(root, &["init"]);
    fs::write(root.join("ok.txt"), "one\n").unwrap();
    fs::write(root.join("blob.bin"), b"\0\x03").unwrap();
    run(root, &["add", "."]);
    run(root, &["commit", "-m", "initial"]);
    assert!(patch(root, "ok.txt", false).unwrap().is_empty());
    fs::write(root.join("ok.txt"), "two\nthree\n").unwrap();
    fs::write(root.join("blob.bin"), b"\0\x05").unwrap();
    fs::write(root.join("untracked.txt"), "new").unwrap();
    fs::write(root.join("empty.txt"), "").unwrap();
    fs::write(root.join("untracked.bin"), b"a\0b").unwrap();
    let files = batch_patches(root, None).unwrap();
    let find = |path: &str| files.iter().find(|file| file.path == path).unwrap();
    let ok = find("ok.txt");
    assert_eq!((ok.additions, ok.deletions), (2, 1));
    assert_eq!(ok.error, None);
    assert_eq!(find("blob.bin").error.as_deref(), Some("binary"));
    let new = find("untracked.txt");
    assert_eq!(new.status, '?');
    assert_eq!((new.additions, new.deletions), (1, 0));
    let expected = "diff --git a/untracked.txt b/untracked.txt\nnew file mode 100644\n--- /dev/null\n+++ b/untracked.txt\n@@ -0,0 +1,1 @@\n+new\n\\ No newline at end of file\n";
    assert_eq!(new.patch.as_deref(), Some(expected));
    assert_eq!(patch(root, "untracked.txt", false).unwrap(), expected);
    assert!(patch(root, "untracked.txt", true).unwrap().is_empty());
    assert!(find("empty.txt").patch.is_none());
    assert!(find("empty.txt").error.is_none());
    assert_eq!(find("untracked.bin").error.as_deref(), Some("binary"));
    run(root, &["add", "ok.txt"]);
    assert!(patch(root, "ok.txt", false).unwrap().is_empty());
    fs::write(root.join("ok.txt"), "+++ added\n").unwrap();
    let staged = batch_patches(root, Some(("staged", ""))).unwrap();
    let unstaged = batch_patches(root, Some(("unstaged", ""))).unwrap();
    assert_eq!(staged.len(), 1);
    assert_eq!(staged[0].additions, 2);
    assert!(unstaged.iter().all(|file| !file.staged));
    assert!(unstaged
        .iter()
        .any(|file| file.path == "ok.txt" && file.additions == 1));
    run(root, &["branch", "before"]);
    run(root, &["commit", "-m", "staged only"]);
    let head = history(root).unwrap().commits[0].id.clone();
    for scope in [("commit", head.as_str()), ("branch", "before")] {
        let files = batch_patches(root, Some(scope)).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "ok.txt");
        assert_eq!((files[0].additions, files[0].deletions), (2, 1));
    }
}

#[test]
fn untracked_patches_preserve_paths_lines_and_limits() {
    assert_eq!(
        patch_path('b', "例\t\"x\"\\\n.txt"),
        "\"b/例\\t\\\"x\\\"\\\\\\n.txt\""
    );
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("file");
    let read = || untracked_patch(dir.path(), "file");
    fs::write(&file, "例\r\n\n").unwrap();
    assert!(read().unwrap().ends_with("@@ -0,0 +1,2 @@\n+例\r\n+\n"));
    fs::write(&file, "\n".repeat(20_001)).unwrap();
    assert_eq!(read().unwrap_err(), "large");
    fs::write(&file, "x".repeat(16_385)).unwrap();
    assert_eq!(read().unwrap_err(), "large");
}

#[test]
fn history_handles_no_repo_unborn_branches_detached_and_commit_limit() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let sub = root.join("nested");
    fs::create_dir(&sub).unwrap();
    assert_eq!(history(&sub).unwrap_err(), "noRepo");

    run(root, &["init", "-b", "main"]);
    assert_eq!(history(&root.join(".git")).unwrap_err(), "noRepo");
    let unborn = history(&sub).unwrap();
    assert_eq!(unborn.branch, "main");
    assert!(unborn.branches.is_empty());
    assert!(unborn.commits.is_empty());

    let file = root.join("file.txt");
    for i in 0..32 {
        fs::write(&file, format!("{i}\n")).unwrap();
        run(root, &["add", "."]);
        if i == 0 {
            run(root, &["commit", "--allow-empty-message", "-m", ""]);
        } else if i == 31 {
            run(root, &["commit", "-m", "feat: 例 [1]\n\nbody"]);
        } else {
            run(root, &["commit", "-m", &format!("commit {i}")]);
        }
    }
    let head_sha = output(root, &["rev-parse", "HEAD"]).trim().to_owned();
    let oldest_30 = output(root, &["rev-parse", "HEAD~29"]).trim().to_owned();
    run(root, &["branch", "feat/例-1"]);
    run(root, &["branch", "origin/local"]);
    run(
        root,
        &["update-ref", "refs/remotes/origin/remote-only", &head_sha],
    );
    run(root, &["tag", "-a", "v1", "-m", "release"]);

    let hist = history(&sub).unwrap();
    assert_eq!(hist.branch, "main");
    assert_eq!(hist.branches, vec!["feat/例-1", "origin/local"]);
    assert_eq!(hist.commits.len(), 30);
    assert_eq!(hist.commits[0].id, head_sha);
    assert_eq!(hist.commits[0].subject, "feat: 例 [1]");
    assert_eq!(hist.commits[29].id, oldest_30);
    assert_eq!(hist.commits[29].subject, "commit 2");

    run(root, &["checkout", "--detach", "HEAD"]);
    let detached = history(root).unwrap();
    assert_eq!(detached.branch, "");
    assert_eq!(detached.branches, vec!["feat/例-1", "main", "origin/local"]);
    assert_eq!(detached.commits.len(), 30);
}

#[test]
fn compare_commit_covers_root_normal_merge_subdir_and_special_paths() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let sub = root.join("dir [例]");
    fs::create_dir(&sub).unwrap();
    assert_eq!(
        compare_changes(&sub, "commit", &"0".repeat(40)).unwrap_err(),
        "noRepo"
    );

    run(root, &["init", "-b", "main"]);
    assert_eq!(
        compare_changes(&sub, "commit", &"0".repeat(40)).unwrap_err(),
        "gitError"
    );

    run(root, &["commit", "--allow-empty", "-m", "empty root"]);
    let empty_root = output(root, &["rev-parse", "HEAD"]).trim().to_owned();
    assert!(compare_changes(root, "commit", &empty_root)
        .unwrap()
        .is_empty());

    let dir2 = tempfile::tempdir().unwrap();
    let root2 = dir2.path();
    let sub2 = root2.join("dir [例]");
    fs::create_dir(&sub2).unwrap();
    run(root2, &["init", "-b", "main"]);
    #[cfg(windows)]
    let special = ["-dash.txt", "例 [1].txt"];
    #[cfg(not(windows))]
    let special = ["-dash.txt", "q\"uote.txt", "star*.txt", "例 [1].txt"];
    for name in special {
        fs::write(sub2.join(name), format!("init {name}\n")).unwrap();
    }
    fs::write(root2.join("outside.txt"), "outside\n").unwrap();
    run(root2, &["add", "."]);
    run(root2, &["commit", "-m", "root commit"]);
    let c0 = output(root2, &["rev-parse", "HEAD"]).trim().to_owned();

    let root_changes = compare_changes(&sub2, "commit", &c0).unwrap();
    let root_paths: Vec<&str> = root_changes.iter().map(|c| c.path.as_str()).collect();
    assert_eq!(root_paths, special);
    assert!(root_changes.iter().all(|c| c.status == 'A' && !c.staged));
    assert!(compare_patch(&sub2, "commit", &c0, "-dash.txt")
        .unwrap()
        .contains("+init -dash.txt"));
    #[cfg(not(windows))]
    assert!(compare_patch(&sub2, "commit", &c0, "star*.txt")
        .unwrap()
        .contains("+init star*.txt"));
    assert!(compare_patch(&sub2, "commit", &c0, "例 [1].txt")
        .unwrap()
        .contains("+init 例 [1].txt"));
    assert!(compare_patch(&sub2, "commit", &c0, "outside.txt")
        .unwrap()
        .is_empty());

    // Normal commit: rename inside sub should remain D + A under --no-renames even if copies enabled
    fs::rename(sub2.join("-dash.txt"), sub2.join("renamed.txt")).unwrap();
    fs::write(sub2.join("例 [1].txt"), "updated\n").unwrap();
    fs::write(root2.join("outside.txt"), "outside v2\n").unwrap();
    run(root2, &["add", "-A"]);
    run(
        root2,
        &[
            "-c",
            "diff.renames=copies",
            "commit",
            "-m",
            "modify and rename",
        ],
    );
    let c1 = output(root2, &["rev-parse", "HEAD"]).trim().to_owned();
    let c1_changes = compare_changes(&sub2, "commit", &c1).unwrap();
    assert_eq!(c1_changes.len(), 3);
    assert!(c1_changes.iter().all(|c| !c.staged));
    assert!(c1_changes
        .iter()
        .any(|c| c.path == "-dash.txt" && c.status == 'D'));
    assert!(c1_changes
        .iter()
        .any(|c| c.path == "renamed.txt" && c.status == 'A'));
    assert!(c1_changes
        .iter()
        .any(|c| c.path == "例 [1].txt" && c.status == 'M'));
    assert!(compare_patch(&sub2, "commit", &c1, "例 [1].txt")
        .unwrap()
        .contains("-init 例 [1].txt\n+updated"));

    // Merge commit: diff must be relative to first parent only
    run(root2, &["checkout", "-b", "feat"]);
    fs::write(sub2.join("from_feat.txt"), "feat\n").unwrap();
    run(root2, &["add", "."]);
    run(root2, &["commit", "-m", "feat change"]);

    run(root2, &["checkout", "main"]);
    fs::write(sub2.join("from_main.txt"), "main\n").unwrap();
    run(root2, &["add", "."]);
    run(root2, &["commit", "-m", "main change"]);
    run(root2, &["merge", "--no-ff", "feat", "-m", "merge feat"]);
    let m1 = output(root2, &["rev-parse", "HEAD"]).trim().to_owned();

    // Dirty index & worktree must not leak into compare calls or mutate index
    fs::write(sub2.join("dirty.txt"), "staged\n").unwrap();
    run(root2, &["add", "."]);
    fs::write(sub2.join("dirty.txt"), "working\n").unwrap();
    let index = root2.join(".git/index");
    let before = fs::read(&index).unwrap();

    let merge_changes = compare_changes(&sub2, "commit", &m1).unwrap();
    assert_eq!(merge_changes.len(), 1);
    assert_eq!(merge_changes[0].path, "from_feat.txt");
    assert_eq!(merge_changes[0].status, 'A');
    assert!(!merge_changes[0].staged);
    assert!(compare_patch(&sub2, "commit", &m1, "from_feat.txt")
        .unwrap()
        .contains("+feat"));
    assert!(compare_patch(&sub2, "commit", &m1, "from_main.txt")
        .unwrap()
        .is_empty());
    assert_eq!(before, fs::read(index).unwrap());
}

#[test]
fn compare_branch_uses_merge_base_and_handles_unrelated_branches() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let sub = root.join("sub");
    fs::create_dir(&sub).unwrap();
    run(root, &["init", "-b", "main"]);

    fs::write(sub.join("shared.txt"), "base\n").unwrap();
    fs::write(root.join("outside.txt"), "base\n").unwrap();
    run(root, &["add", "."]);
    run(root, &["commit", "-m", "base"]);

    run(root, &["checkout", "-b", "feat/topic"]);
    fs::write(sub.join("feat.txt"), "feat\n").unwrap();
    fs::write(sub.join("shared.txt"), "feat\n").unwrap();
    run(root, &["add", "."]);
    run(root, &["commit", "-m", "feat commit"]);

    run(root, &["checkout", "main"]);
    fs::write(sub.join("main_only.txt"), "main\n").unwrap();
    fs::write(root.join("outside.txt"), "main\n").unwrap();
    run(root, &["add", "."]);
    run(root, &["commit", "-m", "main commit"]);

    let on_main = compare_changes(&sub, "branch", "feat/topic").unwrap();
    assert_eq!(on_main.len(), 1);
    assert_eq!(on_main[0].path, "main_only.txt");
    assert_eq!(on_main[0].status, 'A');
    assert!(!on_main[0].staged);
    assert!(compare_patch(&sub, "branch", "feat/topic", "main_only.txt")
        .unwrap()
        .contains("+main"));
    assert!(compare_patch(&sub, "branch", "feat/topic", "feat.txt")
        .unwrap()
        .is_empty());

    run(root, &["checkout", "feat/topic"]);
    let on_feat = compare_changes(&sub, "branch", "main").unwrap();
    let paths: Vec<(&str, char)> = on_feat
        .iter()
        .map(|c| (c.path.as_str(), c.status))
        .collect();
    assert_eq!(paths, vec![("feat.txt", 'A'), ("shared.txt", 'M')]);
    assert!(on_feat.iter().all(|c| !c.staged));
    assert!(compare_patch(&sub, "branch", "main", "shared.txt")
        .unwrap()
        .contains("-base\n+feat"));

    run(root, &["checkout", "--orphan", "orphan"]);
    run(root, &["rm", "-rf", "."]);
    fs::create_dir_all(&sub).unwrap();
    fs::write(sub.join("orphan.txt"), "orphan\n").unwrap();
    run(root, &["add", "."]);
    run(root, &["commit", "-m", "orphan"]);
    assert_eq!(
        compare_changes(&sub, "branch", "main").unwrap_err(),
        "gitError"
    );
    assert_eq!(
        compare_patch(&sub, "branch", "main", "orphan.txt").unwrap_err(),
        "gitError"
    );
}

#[test]
fn compare_rejects_invalid_inputs_and_degrades_empty_binary_and_large() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    run(root, &["init", "-b", "main"]);

    fs::write(root.join("exec.txt"), "base\n").unwrap();
    run(root, &["add", "."]);
    run(root, &["commit", "-m", "init"]);
    let c0 = output(root, &["rev-parse", "HEAD"]).trim().to_owned();

    fs::write(root.join("empty.txt"), "").unwrap();
    fs::write(root.join("blob.bin"), b"\0\x03\x04").unwrap();
    fs::write(root.join("big.txt"), "line\n".repeat(240_000)).unwrap();
    fs::write(root.join("wide.txt"), format!("{}\n", "x".repeat(20_000))).unwrap();
    run(root, &["add", "."]);
    run(root, &["commit", "-m", "edge files"]);
    let c1 = output(root, &["rev-parse", "HEAD"]).trim().to_owned();

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(root.join("exec.txt")).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(root.join("exec.txt"), perms).unwrap();
        run(root, &["add", "."]);
        run(root, &["commit", "-m", "chmod"]);
        let c2 = output(root, &["rev-parse", "HEAD"]).trim().to_owned();
        assert_eq!(
            compare_patch(root, "commit", &c2, "exec.txt").unwrap_err(),
            "metadata"
        );
    }

    let tree_oid = output(root, &["rev-parse", "HEAD^{tree}"])
        .trim()
        .to_owned();
    let blob_oid = output(root, &["rev-parse", "HEAD:exec.txt"])
        .trim()
        .to_owned();
    run(root, &["tag", "-a", "v1", "-m", "annotated"]);
    let tag_oid = output(root, &["rev-parse", "v1"]).trim().to_owned();
    run(root, &["update-ref", "refs/remotes/origin/rem", &c1]);

    // Invalid kind / reference / path
    for kind in ["", "tag", "Commit"] {
        assert_eq!(compare_changes(root, kind, &c1).unwrap_err(), "gitError");
    }
    for bad_commit in [
        "",
        "HEAD",
        "main",
        &c1[..7],
        &tree_oid,
        &blob_oid,
        &tag_oid,
        &"f".repeat(40),
        "--help",
        "bad\0ref",
    ] {
        assert_eq!(
            compare_changes(root, "commit", bad_commit).unwrap_err(),
            "gitError"
        );
    }
    for bad_branch in [
        "",
        "HEAD",
        "missing",
        "origin/rem",
        "v1",
        &c0,
        "main^",
        "main\0x",
    ] {
        assert_eq!(
            compare_changes(root, "branch", bad_branch).unwrap_err(),
            "gitError"
        );
    }
    for bad_path in ["", ".", "../outside", "/abs/path", "a\0b"] {
        assert_eq!(
            compare_patch(root, "commit", &c1, bad_path).unwrap_err(),
            "read"
        );
    }

    assert_eq!(
        compare_patch(root, "commit", &c1, "empty.txt").unwrap_err(),
        "metadata"
    );
    assert_eq!(
        compare_patch(root, "commit", &c1, "blob.bin").unwrap_err(),
        "binary"
    );
    assert_eq!(
        compare_patch(root, "commit", &c1, "big.txt").unwrap_err(),
        "large"
    );
    assert_eq!(
        compare_patch(root, "commit", &c1, "wide.txt").unwrap_err(),
        "large"
    );
}

fn action_repo() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    run(root, &["init", "-b", "main"]);
    for (name, value) in [
        ("user.name", "Test"),
        ("user.email", "test@example.invalid"),
        ("commit.gpgSign", "false"),
        ("push.gpgSign", "false"),
        ("core.autocrlf", "false"),
        ("core.hooksPath", ".git/hooks"),
    ] {
        run(root, &["config", "--local", name, value]);
    }
    dir
}

fn act(root: &Path, op: &str, paths: &[&str], message: &str) -> Result<(), String> {
    let token = action_info(root)?.token;
    let paths: Vec<_> = paths.iter().map(|s| s.to_string()).collect();
    action(root, op, &paths, message, &token)
}

#[test]
fn actions_stage_unstage_and_commit_only_index() {
    let dir = action_repo();
    let root = dir.path();
    fs::write(root.join("a.txt"), "a\n").unwrap();
    let token = action_info(root).unwrap().token;
    assert!(action(root, "stage", &["a.txt".into()], "", &token).is_ok());
    let staged = action_info(root).unwrap();
    assert_ne!(staged.token, token);
    fs::write(root.join("b.txt"), "b\n").unwrap();
    let before_unstage = action_info(root).unwrap().token;
    assert!(action(root, "unstage", &["a.txt".into()], "", &before_unstage).is_ok());
    assert!(action_info(root).unwrap().upstream.is_empty());
    let current = action_info(root).unwrap();
    assert_eq!(
        action(root, "commit", &[], "initial", &current.token).unwrap_err(),
        "noStaged"
    );
    let stage_again = action_info(root).unwrap().token;
    action(root, "stage", &["a.txt".into()], "", &stage_again).unwrap();
    fs::write(root.join("a.txt"), "unstaged version\n").unwrap();
    let commit_state = action_info(root).unwrap();
    action(root, "commit", &[], "initial", &commit_state.token).unwrap();
    assert_eq!(
        output(root, &["show", "-s", "--format=%s", "HEAD"]).trim(),
        "initial"
    );
    assert_eq!(output(root, &["show", "HEAD:a.txt"]), "a\n");
    assert_eq!(
        output(root, &["ls-tree", "-r", "--name-only", "HEAD"]),
        "a.txt\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("a.txt")).unwrap(),
        "unstaged version\n"
    );
    assert_eq!(fs::read_to_string(root.join("b.txt")).unwrap(), "b\n");
}

#[test]
fn actions_reject_stale_invalid_subdirectory_and_locked_writes() {
    let dir = action_repo();
    let root = dir.path();
    let sub = root.join("nested");
    fs::create_dir(&sub).unwrap();
    fs::write(root.join("untouched"), "one").unwrap();
    #[cfg(windows)]
    let star = "star[2].txt";
    #[cfg(not(windows))]
    let star = "star*.txt";
    for name in ["-dash", "例 [1].txt", star, "star2.txt"] {
        fs::write(sub.join(name), "one").unwrap();
    }
    assert!(!action_info(&sub).unwrap().at_root);
    assert!(action_info(root).unwrap().at_root);
    for bad in [
        "",
        ".",
        "/bad",
        "../untouched",
        "bad\0",
        "nested//-dash",
        "nested/./-dash",
        "nested/",
    ] {
        assert_eq!(act(root, "stage", &[bad], "").unwrap_err(), "read");
    }
    assert!(act(root, "stage", &["nested"], "").is_err());
    assert!(act(root, "stage", &["untouched", "missing"], "").is_err());
    assert!(output(root, &["ls-files"]).is_empty());
    act(&sub, "stage", &["-dash", "例 [1].txt", star], "").unwrap();
    assert_eq!(
        output(root, &["ls-files", "-z"]),
        format!("nested/-dash\0nested/{star}\0nested/例 [1].txt\0")
    );
    let previous = action_info(root).unwrap().token;
    fs::write(sub.join("-dash"), "two").unwrap();
    run(root, &["add", "--", "nested/-dash"]);
    assert_eq!(
        action(root, "commit", &[], "oops", &previous).unwrap_err(),
        "stale"
    );
    assert_eq!(act(&sub, "commit", &[], "oops").unwrap_err(), "read");
    assert!(act(root, "commit", &[], "  ").is_err());
    assert_eq!(act(root, "push", &[], "").unwrap_err(), "noUpstream");
    let lock = root.join(".git/index.lock");
    fs::write(&lock, "").unwrap();
    assert_eq!(action_info(root).unwrap().operation, "locked");
    assert_eq!(
        act(root, "unstage", &["nested/-dash"], "").unwrap_err(),
        "gitBusy"
    );
    fs::remove_file(lock).unwrap();
    act(&sub, "unstage", &["-dash", star], "").unwrap();
    assert_eq!(output(root, &["ls-files", "-z"]), "nested/例 [1].txt\0");
    assert_eq!(fs::read_to_string(sub.join("-dash")).unwrap(), "two");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.join("untouched"), sub.join("link")).unwrap();
        assert_eq!(act(&sub, "stage", &["link"], "").unwrap_err(), "read");
    }
}

#[test]
fn actions_refuse_conflicts_and_invisible_staged_gitlinks() {
    let dir = action_repo();
    let root = dir.path();
    fs::write(root.join("file"), "base\n").unwrap();
    run(root, &["add", "."]);
    run(root, &["commit", "-m", "initial"]);
    let original = output(root, &["rev-parse", "HEAD"]);
    run(
        root,
        &[
            "update-index",
            "--add",
            "--cacheinfo",
            "160000",
            original.trim(),
            "vendor",
        ],
    );
    fs::write(root.join("file"), "main\n").unwrap();
    run(root, &["add", "file"]);
    assert_eq!(act(root, "commit", &[], "oops").unwrap_err(), "gitError");
    assert_eq!(output(root, &["rev-parse", "HEAD"]), original);
    run(root, &["reset", "--", "vendor"]);
    run(root, &["commit", "-m", "main"]);
    run(root, &["checkout", "-b", "topic", original.trim()]);
    fs::write(root.join("file"), "topic\n").unwrap();
    run(root, &["commit", "-am", "topic"]);
    let result = Command::new("git")
        .current_dir(root)
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "merge",
            "--no-edit",
            "main",
        ])
        .output()
        .unwrap();
    assert!(!result.status.success());
    assert_eq!(action_info(root).unwrap().operation, "merge");
    assert_eq!(act(root, "stage", &["file"], "").unwrap_err(), "conflict");
    assert_eq!(act(root, "commit", &[], "oops").unwrap_err(), "conflict");
    assert!(fs::read_to_string(root.join("file"))
        .unwrap()
        .contains("<<<<<<<"));
}

#[test]
fn actions_sync_only_configured_branch_and_reject_divergence() {
    let dir = action_repo();
    let root = dir.path();
    let remote = tempfile::tempdir().unwrap();
    run(remote.path(), &["init", "--bare", "-b", "upstream"]);
    run(root, &["commit", "--allow-empty", "-m", "initial"]);
    run(
        root,
        &["remote", "add", "origin", remote.path().to_str().unwrap()],
    );
    run(root, &["push", "-u", "origin", "main:upstream"]);
    let other = action_repo();
    let peer = other.path();
    run(
        peer,
        &["remote", "add", "origin", remote.path().to_str().unwrap()],
    );
    run(peer, &["fetch", "origin"]);
    run(
        peer,
        &["checkout", "-b", "upstream", "--track", "origin/upstream"],
    );
    fs::write(peer.join("file"), "peer\n").unwrap();
    run(peer, &["add", "."]);
    run(peer, &["commit", "-m", "peer"]);
    run(peer, &["push", "origin", "upstream"]);
    assert_eq!(action_info(root).unwrap().upstream, "origin/upstream");
    act(root, "fetch", &[], "").unwrap();
    assert!(!root.join("file").exists());
    assert_eq!(action_info(root).unwrap().behind, 1);
    fs::write(root.join("note"), "unsaved").unwrap();
    assert_eq!(act(root, "pull", &[], "").unwrap_err(), "dirty");
    fs::remove_file(root.join("note")).unwrap();
    act(root, "pull", &[], "").unwrap();
    assert_eq!(fs::read_to_string(root.join("file")).unwrap(), "peer\n");
    run(root, &["commit", "--allow-empty", "-m", "local"]);
    assert_eq!(action_info(root).unwrap().ahead, 1);
    act(root, "push", &[], "").unwrap();
    assert_eq!(action_info(root).unwrap().ahead, 0);
    let remote_head = output(remote.path(), &["rev-parse", "upstream"]);
    assert_eq!(output(root, &["rev-parse", "main"]), remote_head);
    run(peer, &["commit", "--allow-empty", "-m", "diverged"]);
    let local_head = output(peer, &["rev-parse", "HEAD"]);
    assert_eq!(act(peer, "push", &[], "").unwrap_err(), "gitError");
    assert_eq!(act(peer, "pull", &[], "").unwrap_err(), "gitError");
    assert_eq!(output(peer, &["rev-parse", "HEAD"]), local_head);
    assert_eq!(
        output(remote.path(), &["rev-parse", "upstream"]),
        remote_head
    );
}

#[test]
fn actions_commit_explicit_paths_and_reject_mixed_staging() {
    let dir = action_repo();
    let root = dir.path();
    fs::write(root.join("a.txt"), "a\n").unwrap();
    fs::write(root.join("b.txt"), "b\n").unwrap();
    fs::write(root.join("keep.txt"), "keep\n").unwrap();
    act(root, "commit", &["a.txt", "b.txt"], "explicit").unwrap();
    assert_eq!(
        output(root, &["ls-tree", "-r", "--name-only", "HEAD"]),
        "a.txt\nb.txt\n"
    );
    assert!(root.join("keep.txt").exists());
    fs::write(root.join("a.txt"), "a2\n").unwrap();
    act(root, "stage", &["a.txt"], "").unwrap();
    assert_eq!(
        act(root, "commit", &["keep.txt"], "mixed").unwrap_err(),
        "stale"
    );
    assert_eq!(
        output(root, &["show", "-s", "--format=%s", "HEAD"]).trim(),
        "explicit"
    );
}

#[test]
fn actions_commit_and_push_validates_and_preserves_commit_on_push_failure() {
    let dir = action_repo();
    let root = dir.path();
    let remote = tempfile::tempdir().unwrap();
    run(remote.path(), &["init", "--bare", "-b", "upstream"]);
    fs::write(root.join("base.txt"), "base\n").unwrap();
    assert_eq!(
        act(root, "commit_and_push", &["base.txt"], "no remote").unwrap_err(),
        "noUpstream"
    );
    run(root, &["add", "base.txt"]);
    run(root, &["commit", "-m", "initial"]);
    run(
        root,
        &["remote", "add", "origin", remote.path().to_str().unwrap()],
    );
    run(root, &["push", "-u", "origin", "main:upstream"]);

    // End-to-end auto-stage + commit + push succeeds against the bare remote.
    fs::write(root.join("next.txt"), "next\n").unwrap();
    let tok = action_info(root).unwrap().token;
    let plan = preview_action(
        root,
        "commit_and_push",
        &["next.txt".into()],
        "ship it",
        &tok,
    )
    .unwrap();
    assert_eq!((plan.file_count, plan.auto_stage), (1, true));
    action(
        root,
        "commit_and_push",
        &["next.txt".into()],
        "ship it",
        &tok,
    )
    .unwrap();
    assert_eq!(
        output(root, &["rev-parse", "main"]),
        output(remote.path(), &["rev-parse", "upstream"])
    );
    assert_eq!(action_info(root).unwrap().ahead, 0);

    // Behind remote rejects before modifying index or committing.
    let other = action_repo();
    let peer = other.path();
    run(
        peer,
        &["remote", "add", "origin", remote.path().to_str().unwrap()],
    );
    run(peer, &["fetch", "origin"]);
    run(
        peer,
        &["checkout", "-b", "upstream", "--track", "origin/upstream"],
    );
    fs::write(peer.join("base.txt"), "peer\n").unwrap();
    run(peer, &["commit", "-am", "peer"]);
    run(peer, &["push", "origin", "upstream"]);
    act(root, "fetch", &[], "").unwrap();
    fs::write(root.join("local.txt"), "local\n").unwrap();
    assert_eq!(
        act(root, "commit_and_push", &["local.txt"], "behind").unwrap_err(),
        "behind"
    );
    assert!(output(root, &["diff", "--cached", "--name-only"]).is_empty());

    // Push failure keeps the local commit and reports commitSavedPushFailed.
    run(root, &["merge", "--ff-only", "origin/upstream"]);
    fs::remove_dir_all(remote.path()).unwrap();
    act(root, "stage", &["local.txt"], "").unwrap();
    assert_eq!(
        act(root, "commit_and_push", &[], "saved locally").unwrap_err(),
        "commitSavedPushFailed"
    );
    assert_eq!(
        output(root, &["show", "-s", "--format=%s", "HEAD"]).trim(),
        "saved locally"
    );
    assert_eq!(action_info(root).unwrap().ahead, 1);

    // Conflicts reject commit_and_push immediately.
    run(root, &["checkout", "-b", "side", "HEAD~1"]);
    fs::write(root.join("local.txt"), "side\n").unwrap();
    run(root, &["add", "local.txt"]);
    run(root, &["commit", "-m", "side"]);
    let merge = Command::new("git")
        .current_dir(root)
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "merge",
            "--no-edit",
            "main",
        ])
        .output()
        .unwrap();
    assert!(!merge.status.success());
    assert_eq!(
        act(root, "commit_and_push", &[], "conflict").unwrap_err(),
        "conflict"
    );
}

#[test]
fn actions_discard_restores_worktree_preserves_index_and_removes_untracked() {
    let dir = action_repo();
    let root = dir.path();

    // Commit a second tracked file first so we can test restoring a deleted file.
    fs::write(root.join("extra.txt"), "keep\n").unwrap();
    run(root, &["add", "extra.txt"]);
    run(root, &["commit", "-m", "add extra"]);

    // Partially staged file: discarding unstaged worktree restores to staged index.
    fs::write(root.join("base.txt"), "staged\n").unwrap();
    act(root, "stage", &["base.txt"], "").unwrap();
    fs::write(root.join("base.txt"), "staged\nunstaged\n").unwrap();
    // Untracked file + deleted tracked file.
    fs::write(root.join("temp.txt"), "scratch\n").unwrap();
    fs::remove_file(root.join("extra.txt")).unwrap();

    let tok = action_info(root).unwrap().token;
    let preview = preview_action(
        root,
        "discard",
        &["base.txt".into(), "extra.txt".into(), "temp.txt".into()],
        "",
        &tok,
    )
    .unwrap();
    assert_eq!(preview.tracked_count, 2);
    assert_eq!(preview.untracked_count, 1);
    assert_eq!(preview.file_count, 3);

    action(
        root,
        "discard",
        &["base.txt".into(), "extra.txt".into(), "temp.txt".into()],
        "",
        &tok,
    )
    .unwrap();
    // Staged content on base.txt stays intact in both index and worktree!
    assert_eq!(
        fs::read_to_string(root.join("base.txt")).unwrap(),
        "staged\n"
    );
    assert_eq!(
        output(root, &["diff", "--cached", "--name-only"]).trim(),
        "base.txt"
    );
    // Deleted tracked file is restored; untracked file is removed.
    assert_eq!(
        fs::read_to_string(root.join("extra.txt")).unwrap(),
        "keep\n"
    );
    assert!(!root.join("temp.txt").exists());

    // Staged-only file cannot be discarded directly (must unstage first).
    assert_eq!(
        act(root, "discard", &["base.txt"], "").unwrap_err(),
        "stale"
    );

    // Stale token rejected.
    fs::write(root.join("extra.txt"), "changed\n").unwrap();
    assert_eq!(
        action(root, "discard", &["extra.txt".into()], "", &tok).unwrap_err(),
        "stale"
    );
}

#[test]
fn diff_files_loads_worktree_staged_commit_and_branch_contents() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let sub = root.join("nested");
    fs::create_dir(&sub).unwrap();
    run(root, &["init", "-b", "main"]);

    fs::write(sub.join("a.txt"), "line1\nline2\n").unwrap();
    run(root, &["add", "."]);
    run(root, &["commit", "-m", "base"]);
    let c0 = output(root, &["rev-parse", "HEAD"]).trim().to_owned();

    run(root, &["checkout", "-b", "feat"]);
    fs::write(sub.join("a.txt"), "line1\nfeat\n").unwrap();
    run(root, &["add", "."]);
    run(root, &["commit", "-m", "feat"]);
    let c1 = output(root, &["rev-parse", "HEAD"]).trim().to_owned();

    // Commit scope: parent vs commit, and root commit (empty old)
    assert_eq!(
        diff_files(&sub, "a.txt", false, Some(("commit", &c0))).unwrap(),
        DiffFileContents {
            old_contents: String::new(),
            new_contents: "line1\nline2\n".into(),
        }
    );
    assert_eq!(
        diff_files(&sub, "a.txt", false, Some(("commit", &c1))).unwrap(),
        DiffFileContents {
            old_contents: "line1\nline2\n".into(),
            new_contents: "line1\nfeat\n".into(),
        }
    );

    // Branch merge-base scope
    assert_eq!(
        diff_files(&sub, "a.txt", false, Some(("branch", "main"))).unwrap(),
        DiffFileContents {
            old_contents: "line1\nline2\n".into(),
            new_contents: "line1\nfeat\n".into(),
        }
    );

    // Staged vs worktree
    fs::write(sub.join("a.txt"), "line1\nstaged\n").unwrap();
    run(root, &["add", "."]);
    fs::write(sub.join("a.txt"), "line1\nworking\n").unwrap();
    assert_eq!(
        diff_files(&sub, "a.txt", true, None).unwrap(),
        DiffFileContents {
            old_contents: "line1\nfeat\n".into(),
            new_contents: "line1\nstaged\n".into(),
        }
    );
    assert_eq!(
        diff_files(&sub, "a.txt", false, None).unwrap(),
        DiffFileContents {
            old_contents: "line1\nstaged\n".into(),
            new_contents: "line1\nworking\n".into(),
        }
    );

    // Reject path traversal & binary
    assert!(diff_files(&sub, "../outside", false, None).is_err());
    fs::write(sub.join("bin.dat"), b"\0abc").unwrap();
    assert_eq!(
        diff_files(&sub, "bin.dat", false, None).unwrap_err(),
        "binary"
    );
}
