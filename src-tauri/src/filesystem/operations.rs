use std::{
    fs::{self, Metadata, OpenOptions},
    io::{self, ErrorKind},
    path::{Component, Path, PathBuf},
    sync::Mutex,
};

pub(super) static OPS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenamedEntry {
    pub old_path: String,
    pub new_path: String,
    pub is_dir: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashedEntry {
    pub path: String,
    pub is_dir: bool,
}

fn validate_entry_name(name: &str) -> Result<(), String> {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || matches!(
            stem.as_bytes(),
            [b'C', b'O', b'M', b'1'..=b'9'] | [b'L', b'P', b'T', b'1'..=b'9']
        );
    if name.is_empty()
        || name.len() > 255
        || name.eq_ignore_ascii_case(".git")
        || name.ends_with(['.', ' '])
        || device
        || name
            .chars()
            .any(|c| c.is_control() || r#"\/<>:"|?*"#.contains(c))
    {
        return Err("invalidName".into());
    }
    Ok(())
}

fn checked_meta(path: &Path) -> Result<Metadata, String> {
    let meta = path.symlink_metadata().map_err(|_| "read")?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("read".into());
        }
    }
    if meta.is_symlink() || !(meta.is_file() || meta.is_dir()) {
        return Err("read".into());
    }
    Ok(meta)
}

// Only creation accepts an empty parent. Pierre marks directories with one final slash.
fn resolve<'a>(
    root: &Path,
    path: &'a str,
    parent: bool,
) -> Result<(&'a str, PathBuf, Metadata), String> {
    let mut meta = checked_meta(root)?;
    let root = root.canonicalize().map_err(|_| "read")?;
    if !meta.is_dir()
        || root
            .components()
            .any(|c| c.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err("read".into());
    }
    if parent && path.is_empty() {
        return Ok((path, root, meta));
    }
    let rel = path.strip_suffix('/').unwrap_or(path);
    let mut full = root.clone();
    for segment in rel.split('/') {
        if !meta.is_dir()
            || segment.contains(['\0', '\\'])
            || segment.eq_ignore_ascii_case(".git")
            || !matches!(
                Path::new(segment).components().next(),
                Some(Component::Normal(_))
            )
            || (cfg!(windows) && validate_entry_name(segment).is_err())
        {
            return Err("read".into());
        }
        full.push(segment);
        meta = checked_meta(&full)?;
    }
    let canonical = full.canonicalize().map_err(|_| "read")?;
    let relative = canonical.strip_prefix(&root).map_err(|_| "read")?;
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|c| c.as_os_str().eq_ignore_ascii_case(".git"))
        || ((parent || path.ends_with('/')) && !meta.is_dir())
    {
        return Err("read".into());
    }
    Ok((rel, full, meta))
}

fn conflict(err: io::Error) -> String {
    if err.kind() == ErrorKind::AlreadyExists {
        "alreadyExists"
    } else {
        "read"
    }
    .into()
}

fn create(root: &Path, directory: &str, name: &str, folder: bool) -> Result<String, String> {
    validate_entry_name(name)?;
    let _lock = OPS_LOCK.lock().map_err(|_| "read")?;
    let (rel, parent, _) = resolve(root, directory, true)?;
    let dst = parent.join(name);
    if folder {
        fs::create_dir(dst).map_err(conflict)?;
    } else {
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(dst)
            .map_err(conflict)?;
    }
    Ok(if rel.is_empty() {
        name.into()
    } else {
        format!("{rel}/{name}")
    })
}

pub fn create_file(root: &Path, directory: &str, name: &str) -> Result<String, String> {
    create(root, directory, name, false)
}

pub fn create_directory(root: &Path, directory: &str, name: &str) -> Result<String, String> {
    create(root, directory, name, true)
}

// A mutex alone cannot stop another application creating the destination after our check.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn rename_exclusive(src: &Path, dst: &Path) -> io::Result<()> {
    use std::{
        ffi::{c_char, CString},
        os::unix::ffi::OsStrExt,
    };
    let src = CString::new(src.as_os_str().as_bytes())?;
    let dst = CString::new(dst.as_os_str().as_bytes())?;
    #[cfg(target_os = "macos")]
    let result = {
        const RENAME_EXCL: u32 = 4;
        unsafe extern "C" {
            fn renamex_np(src: *const c_char, dst: *const c_char, flags: u32) -> i32;
        }
        // Both NUL-terminated paths live for the duration of the call.
        unsafe { renamex_np(src.as_ptr(), dst.as_ptr(), RENAME_EXCL) }
    };
    #[cfg(target_os = "linux")]
    let result = {
        const AT_FDCWD: i32 = -100;
        const RENAME_NOREPLACE: u32 = 1;
        unsafe extern "C" {
            fn renameat2(
                oldfd: i32,
                src: *const c_char,
                newfd: i32,
                dst: *const c_char,
                flags: u32,
            ) -> i32;
        }
        unsafe {
            renameat2(
                AT_FDCWD,
                src.as_ptr(),
                AT_FDCWD,
                dst.as_ptr(),
                RENAME_NOREPLACE,
            )
        }
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn rename_exclusive(src: &Path, dst: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileW;
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let (src, dst) = (wide(src), wide(dst));
    // MoveFileW, unlike std::fs::rename, never replaces the destination.
    if unsafe { MoveFileW(src.as_ptr(), dst.as_ptr()) } != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn rename_exclusive(_: &Path, _: &Path) -> io::Result<()> {
    Err(ErrorKind::Unsupported.into())
}

pub fn rename_entry(root: &Path, path: &str, new_name: &str) -> Result<RenamedEntry, String> {
    validate_entry_name(new_name)?;
    let _lock = OPS_LOCK.lock().map_err(|_| "read")?;
    let (old_path, src, meta) = resolve(root, path, false)?;
    let old_name = src.file_name().and_then(|n| n.to_str()).ok_or("read")?;
    let parent = src.parent().ok_or("read")?;
    let dst = parent.join(new_name);
    let result = RenamedEntry {
        old_path: old_path.into(),
        new_path: format!("{}{new_name}", &old_path[..old_path.len() - old_name.len()]),
        is_dir: meta.is_dir(),
    };
    if old_name == new_name {
        return Ok(result);
    }
    match dst.symlink_metadata() {
        Ok(other) => {
            #[cfg(unix)]
            let same = {
                use std::os::unix::fs::MetadataExt;
                (meta.dev(), meta.ino()) == (other.dev(), other.ino())
            };
            #[cfg(not(unix))]
            let same = !other.is_symlink() && old_name.eq_ignore_ascii_case(new_name);
            if !same {
                return Err("alreadyExists".into());
            }
            let temp = parent.join(format!(".jance-rename-{}", uuid::Uuid::new_v4()));
            rename_exclusive(&src, &temp).map_err(conflict)?;
            if let Err(err) = rename_exclusive(&temp, &dst) {
                rename_exclusive(&temp, &src).map_err(|_| "renameFailed")?;
                return Err(conflict(err));
            }
        }
        Err(err) if err.kind() == ErrorKind::NotFound => {
            rename_exclusive(&src, &dst).map_err(conflict)?
        }
        Err(_) => return Err("read".into()),
    }
    Ok(result)
}

pub fn inspect_trash(root: &Path, path: &str) -> Result<(String, bool), String> {
    let _lock = OPS_LOCK.lock().map_err(|_| "read")?;
    let (rel, _, meta) = resolve(root, path, false)?;
    Ok((rel.into(), meta.is_dir()))
}

pub fn trash_entry(root: &Path, path: &str) -> Result<TrashedEntry, String> {
    let _lock = OPS_LOCK.lock().map_err(|_| "read")?;
    let (rel, target, meta) = resolve(root, path, false)?;
    super::trash::trash_path(&target)?;
    Ok(TrashedEntry {
        path: rel.into(),
        is_dir: meta.is_dir(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_and_rename_preserve_existing_entries() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert_eq!(create_directory(root, "", "src").unwrap(), "src");
        assert_eq!(
            create_directory(root, "", "src").unwrap_err(),
            "alreadyExists"
        );
        assert_eq!(
            create_file(root, "src/", "note.txt").unwrap(),
            "src/note.txt"
        );
        fs::write(root.join("src/note.txt"), "note").unwrap();
        assert_eq!(
            create_file(root, "src", "note.txt").unwrap_err(),
            "alreadyExists"
        );
        fs::write(root.join("src/other"), "other").unwrap();
        assert_eq!(
            rename_entry(root, "src/note.txt", "other").unwrap_err(),
            "alreadyExists"
        );
        assert_eq!(fs::read_to_string(root.join("src/other")).unwrap(), "other");
        let file = rename_entry(root, "src/note.txt", "Note.txt").unwrap();
        assert_eq!(
            file,
            RenamedEntry {
                old_path: "src/note.txt".into(),
                new_path: "src/Note.txt".into(),
                is_dir: false
            }
        );
        assert!(fs::read_dir(root.join("src"))
            .unwrap()
            .any(|e| e.unwrap().file_name() == "Note.txt"));
        assert_eq!(
            rename_entry(root, "src/Note.txt", "Note.txt")
                .unwrap()
                .old_path,
            file.new_path
        );
        rename_entry(root, "src/Note.txt", "new").unwrap();
        create_directory(root, "", "empty").unwrap();
        assert_eq!(
            rename_entry(root, "src/", "empty").unwrap_err(),
            "alreadyExists"
        );
        assert_eq!(
            rename_entry(root, "src/", "lib").unwrap(),
            RenamedEntry {
                old_path: "src".into(),
                new_path: "lib".into(),
                is_dir: true
            }
        );
        assert_eq!(fs::read_to_string(root.join("lib/new")).unwrap(), "note");
        assert_eq!(
            inspect_trash(root, "lib/new").unwrap(),
            ("lib/new".into(), false)
        );
        assert!(!trash_entry(root, "lib/new").unwrap().is_dir);
        assert!(!root.join("lib/new").exists());
        assert_eq!(inspect_trash(root, "lib/").unwrap(), ("lib".into(), true));
        assert_eq!(
            trash_entry(root, "lib/").unwrap(),
            TrashedEntry {
                path: "lib".into(),
                is_dir: true
            }
        );
        assert!(!root.join("lib").exists());
    }

    #[test]
    fn concurrent_renames_cannot_replace_the_winner() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for name in ["first", "second"] {
            fs::write(root.join(name), name).unwrap();
        }
        let (a, b) = std::thread::scope(|scope| {
            let first = scope.spawn(|| rename_entry(root, "first", "winner"));
            let second = scope.spawn(|| rename_entry(root, "second", "winner"));
            (first.join().unwrap(), second.join().unwrap())
        });
        let (winner, loser) = if a.is_ok() {
            assert_eq!(b.unwrap_err(), "alreadyExists");
            ("first", "second")
        } else {
            assert_eq!(a.unwrap_err(), "alreadyExists");
            assert!(b.is_ok());
            ("second", "first")
        };
        assert_eq!(fs::read_to_string(root.join("winner")).unwrap(), winner);
        assert_eq!(fs::read_to_string(root.join(loser)).unwrap(), loser);
    }

    #[test]
    fn invalid_names_are_never_used_for_creation_or_rename() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        create_file(root, "", "ok").unwrap();
        for bad in [
            "",
            ".",
            "..",
            ".Git",
            "a/b",
            "a\\b",
            "a\0",
            "a\n",
            "<",
            ">",
            ":",
            "\"",
            "|",
            "?",
            "*",
            "end.",
            "end ",
            "CON",
            "PrN.txt",
            "aux",
            "nul.a.b",
            "COM1",
            "com9.doc",
            "lpt1",
            "LPT9.log",
            &"界".repeat(86),
        ] {
            assert_eq!(create_file(root, "", bad).unwrap_err(), "invalidName");
            assert_eq!(create_directory(root, "", bad).unwrap_err(), "invalidName");
            assert_eq!(rename_entry(root, "ok", bad).unwrap_err(), "invalidName");
        }
        for good in ["COM0", "COM10", ".gitignore", "a b", &"a".repeat(255)] {
            assert!(validate_entry_name(good).is_ok());
        }
    }

    #[test]
    fn cannot_target_root_git_or_non_normal_paths() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("sub/.git")).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::write(root.join(".git/config"), "safe").unwrap();
        for path in [
            "",
            "/",
            ".",
            "..",
            ".git",
            ".GIT/",
            ".git/config",
            "sub/.git",
            "../escape",
            "sub/../sub",
            "./sub",
            "sub/.",
            "sub//",
            "/sub",
            "sub\0",
            "sub\\..",
            "sub//.git",
        ] {
            assert_eq!(inspect_trash(root, path).unwrap_err(), "read");
            assert_eq!(trash_entry(root, path).unwrap_err(), "read");
            assert_eq!(rename_entry(root, path, "new").unwrap_err(), "read");
            if !path.is_empty() {
                assert_eq!(create_file(root, path, "new").unwrap_err(), "read");
            }
        }
        assert!(create_file(&root.join(".git"), "", "new").is_err());
        assert!(create_file(&root.join(".git/config"), "", "new").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_and_preserves_distinct_hard_links() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("sub")).unwrap();
        fs::write(root.join("sub/file"), "safe").unwrap();
        symlink("sub/file", root.join("link")).unwrap();
        symlink("sub", root.join("alias")).unwrap();
        for path in ["link", "alias", "alias/file"] {
            assert!(inspect_trash(root, path).is_err());
            assert!(rename_entry(root, path, "other").is_err());
            assert!(trash_entry(root, path).is_err());
        }
        assert!(create_directory(root, "alias/", "new").is_err());
        assert!(super::super::trash::trash_path(&root.join("link")).is_err());
        fs::hard_link(root.join("sub/file"), root.join("sub/other")).unwrap();
        assert_eq!(
            rename_entry(root, "sub/file", "other").unwrap_err(),
            "alreadyExists"
        );
        for name in ["sub/file", "sub/other"] {
            assert_eq!(fs::read_to_string(root.join(name)).unwrap(), "safe");
        }
    }
}
