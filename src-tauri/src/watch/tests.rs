use super::*;
use notify::{
    event::{AccessKind, CreateKind, Flag, ModifyKind},
    Error, EventKind,
};
use std::{fs, process::Command};

#[test]
fn matches_verbatim_and_plain_windows_paths() {
    let scope = Scope {
        root: r"\\?\C:\dir\file".into(),
        file: true,
        metadata: vec![],
    };
    let mut batch = Batch::default();
    assert!(scope.record(&mut batch, Path::new(r"C:\dir\file")));
    assert!(batch.full);
    let scope = Scope {
        root: r"C:\dir".into(),
        file: false,
        metadata: vec![],
    };
    assert!(scope.record(&mut batch, &Path::new(r"\\?\C:\dir").join("file")));
}

fn run_git(root: &Path, args: &[&str]) {
    let result = Command::new("git")
        .current_dir(root)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgSign=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
}

#[test]
fn batches_directory_file_changes() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let nested = root.join("nested");
    fs::create_dir(&nested).unwrap();
    let (tx, rx) = mpsc::channel();
    let _watcher = start(&root, false, move |batch| {
        let _ = tx.send(batch);
    })
    .unwrap();

    let mut last = None;
    for attempt in 0..3 {
        let a = format!("a{attempt}.txt");
        let b = format!("b{attempt}.txt");
        let b_rel = format!("nested/{b}");
        fs::write(root.join(&a), "one").unwrap();
        fs::write(nested.join(&b), "two").unwrap();

        let deadline = Instant::now() + Duration::from_secs(5);
        while let Some(wait) = deadline.checked_duration_since(Instant::now()) {
            let Ok(batch) = rx.recv_timeout(wait) else {
                break;
            };
            assert!(!batch.git, "{batch:?}");
            if !batch.full && batch.paths.contains(&a) && batch.paths.contains(&b_rel) {
                return;
            }
            let saw_current = batch.paths.contains(&a) || batch.paths.contains(&b_rel);
            let should_retry = batch.full || saw_current;
            last = Some(batch);
            if should_retry {
                // Virtualized macOS FSEvents runners can emit a transient MustScanSubDirs
                // or root directory event right after attaching to a fresh tempdir.
                break;
            }
        }
    }
    panic!("expected batched directory changes without full rescan, last={last:?}");
}

#[test]
fn watches_single_file_across_atomic_replace() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let target = root.join("target.txt");
    let sibling = root.join("sibling.txt");
    let staging = root.join(".target.txt.tmp");
    fs::write(&target, "before").unwrap();
    fs::write(&sibling, "keep").unwrap();

    let (tx, rx) = mpsc::channel();
    let _watcher = start(&target, true, move |batch| {
        let _ = tx.send(batch);
    })
    .unwrap();

    fs::write(&sibling, "ignored").unwrap();
    fs::write(&staging, "after").unwrap();
    fs::rename(&staging, &target).unwrap();

    let batch = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(
        batch.full && !batch.git && batch.paths.is_empty(),
        "{batch:?}"
    );

    fs::write(&target, "again").unwrap();
    let batch = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(
        batch.full && !batch.git && batch.paths.is_empty(),
        "{batch:?}"
    );
}

#[test]
fn refreshes_git_flag_on_subdirectory_index_stage() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    run_git(&root, &["init"]);
    let sub = root.join("sub");
    fs::create_dir(&sub).unwrap();
    fs::write(sub.join("base.txt"), "base\n").unwrap();
    run_git(&root, &["add", "sub/base.txt"]);
    fs::write(sub.join("staged.txt"), "staged\n").unwrap();
    run_git(&root, &["commit", "-m", "init"]);

    let (tx, rx) = mpsc::channel();
    let _watcher = start(&sub, false, move |batch| {
        let _ = tx.send(batch);
    })
    .unwrap();

    run_git(&sub, &["add", "staged.txt"]);
    let batch = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(
        batch.git && !batch.full && batch.paths.is_empty(),
        "{batch:?}"
    );
}

#[test]
fn scope_filters_siblings_and_git_noise() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let target = root.join("target.txt");

    let file_scope = Scope {
        root: target.clone(),
        file: true,
        metadata: vec![],
    };
    let mut file_batch = Batch::default();
    assert!(!file_scope.collect(
        Ok(Event::new(EventKind::Create(CreateKind::File)).add_path(root.join("sibling.txt"))),
        &mut file_batch,
    ));
    assert!(!file_scope.collect(
        Ok(Event::new(EventKind::Modify(ModifyKind::Any)).add_path(root.clone())),
        &mut file_batch,
    ));
    assert!(!file_batch.full && !file_batch.git && file_batch.paths.is_empty());

    assert!(file_scope.collect(
        Ok(Event::new(EventKind::Modify(ModifyKind::Any)).add_path(target)),
        &mut file_batch,
    ));
    assert!(file_batch.full && !file_batch.git && file_batch.paths.is_empty());

    let sub = root.join("sub");
    let git_dir = root.join(".git");
    let dir_scope = Scope {
        root: sub.clone(),
        file: false,
        metadata: vec![git_dir.clone()],
    };

    let mut ignored = Batch::default();
    assert!(!dir_scope.collect(
        Ok(Event::new(EventKind::Access(AccessKind::Read)).add_path(sub.join("a.txt"))),
        &mut ignored,
    ));
    assert!(!dir_scope.collect(
        Ok(Event::new(EventKind::Create(CreateKind::File)).add_path(root.join("sibling.txt"))),
        &mut ignored,
    ));
    for noise in [
        "index.lock",
        "objects/ab/cdef",
        "logs/HEAD",
        "COMMIT_EDITMSG",
    ] {
        assert!(!dir_scope.collect(
            Ok(Event::new(EventKind::Modify(ModifyKind::Any)).add_path(git_dir.join(noise))),
            &mut ignored,
        ));
    }
    assert!(!ignored.git && !ignored.full && ignored.paths.is_empty());

    for signal in [
        git_dir.clone(),
        git_dir.join("index"),
        git_dir.join("HEAD"),
        git_dir.join("packed-refs"),
        git_dir.join("config"),
        git_dir.join("refs/heads/main"),
        git_dir.join("info/exclude"),
    ] {
        let mut git_batch = Batch::default();
        assert!(
            dir_scope.collect(
                Ok(Event::new(EventKind::Modify(ModifyKind::Any)).add_path(signal.clone())),
                &mut git_batch,
            ),
            "{signal:?}"
        );
        assert!(git_batch.git && !git_batch.full && git_batch.paths.is_empty());
    }

    let mut rescan = Batch::default();
    assert!(dir_scope.collect(
        Ok(Event::new(EventKind::Other)
            .set_flag(Flag::Rescan)
            .add_path(sub.join("a.txt"))),
        &mut rescan,
    ));
    assert!(rescan.full);

    let mut err_batch = Batch::default();
    assert!(dir_scope.collect(Err(Error::generic("dropped")), &mut err_batch));
    assert!(err_batch.full);

    let mut overflow = Batch::default();
    for i in 0..256 {
        assert!(dir_scope.collect(
            Ok(Event::new(EventKind::Create(CreateKind::File))
                .add_path(sub.join(format!("f{i}.txt")))),
            &mut overflow,
        ));
    }
    assert!(!overflow.full && overflow.paths.len() == 256);
    assert!(dir_scope.collect(
        Ok(Event::new(EventKind::Create(CreateKind::File)).add_path(sub.join("f256.txt"))),
        &mut overflow,
    ));
    assert!(overflow.full && overflow.paths.is_empty());
}
