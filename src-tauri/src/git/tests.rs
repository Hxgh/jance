use super::*;
use std::fs;

fn run(root: &Path, args: &[&str]) {
    let _ = output(root, args);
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
