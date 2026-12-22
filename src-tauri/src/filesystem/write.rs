use super::preview::{line_endings, revision};
use crate::workspace::resolve;
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::Path,
    sync::Mutex,
};

const WRITE_LIMIT: usize = 2 * 1024 * 1024;

#[derive(Debug, serde::Serialize)]
pub struct WriteResult {
    revision: String,
    size: u64,
    encoding: String,
    eol: String,
}

fn encode(text: &str, encoding: &str, eol: &str) -> Result<(Vec<u8>, String), String> {
    if text.contains('\0') {
        return Err("binary".into());
    }
    let mut normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    if eol == "crlf" {
        normalized = normalized.replace('\n', "\r\n");
    }
    let eol = line_endings(&normalized).to_owned();
    let bytes = match encoding {
        "utf-8" => normalized.into_bytes(),
        "utf-8-bom" => [b"\xef\xbb\xbf".as_slice(), normalized.as_bytes()].concat(),
        "utf-16le" => std::iter::once(0xfeff)
            .chain(normalized.encode_utf16())
            .flat_map(u16::to_le_bytes)
            .collect(),
        "utf-16be" => std::iter::once(0xfeff)
            .chain(normalized.encode_utf16())
            .flat_map(u16::to_be_bytes)
            .collect(),
        _ => return Err("read".into()),
    };
    if bytes.len() > WRITE_LIMIT {
        return Err("large".into());
    }
    Ok((bytes, eol))
}

pub fn save(
    root: &Path,
    key: &str,
    text: &str,
    expected_revision: &str,
    encoding: &str,
    eol: &str,
) -> Result<WriteResult, String> {
    let canonical = resolve(root, key)?;
    if !canonical.is_file() || canonical.canonicalize().map_err(|_| "read")? != canonical {
        return Err("read".into());
    }
    if fs::metadata(&canonical)
        .map_err(|_| "read")?
        .permissions()
        .readonly()
    {
        return Err("readonly".into());
    }
    let (bytes, eol) = encode(text, encoding, eol)?;
    let parent = canonical.parent().ok_or("read")?;
    let temp = parent.join(format!(".jance-{}.tmp", uuid::Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temp).map_err(|_| "read")?;
    let replace = || -> Result<(), String> {
        file.write_all(&bytes).map_err(|_| "read")?;
        file.sync_all().map_err(|_| "read")?;

        // Serialize the final check + replace across windows. Never unlink the
        // destination on failure (including a Windows sharing violation).
        static COMMIT: Mutex<()> = Mutex::new(());
        let _guard = COMMIT.lock().map_err(|_| "read")?;
        if resolve(root, key)? != canonical
            || canonical.canonicalize().map_err(|_| "read")? != canonical
        {
            return Err("read".into());
        }
        let meta = fs::metadata(&canonical).map_err(|_| "read")?;
        if !meta.is_file() {
            return Err("read".into());
        }
        if meta.permissions().readonly() {
            return Err("readonly".into());
        }
        let mut current = Vec::new();
        File::open(&canonical)
            .map_err(|_| "read")?
            .take(WRITE_LIMIT as u64 + 1)
            .read_to_end(&mut current)
            .map_err(|_| "read")?;
        if current.len() > WRITE_LIMIT || revision(&current) != expected_revision {
            return Err("conflict".into());
        }
        file.set_permissions(meta.permissions())
            .map_err(|_| "read")?;
        drop(file);
        fs::rename(&temp, &canonical).map_err(|err| {
            if cfg!(windows) && matches!(err.raw_os_error(), Some(32 | 33)) {
                "fileLocked".into()
            } else {
                "read".into()
            }
        })
    };
    if let Err(error) = replace() {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    Ok(WriteResult {
        revision: revision(&bytes),
        size: bytes.len() as u64,
        encoding: encoding.into(),
        eol,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{filesystem::read, workspace::Workspace};

    #[test]
    fn folder_and_document_windows_cannot_both_replace_the_same_revision() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let path = root.join("note.md");
        fs::write(&path, "base").unwrap();
        let base = read(&root, "note.md", 0).unwrap();
        let start = std::sync::Barrier::new(2);
        let write = |project: &Path, text| {
            let ws = Workspace::default();
            let id = ws.select(project.into()).unwrap().id;
            let (root, key) = ws.file_root(id, "note.md").unwrap();
            start.wait();
            save(&root, &key, text, &base.revision, "utf-8", "lf")
        };
        let (a, b) = std::thread::scope(|scope| {
            let a = scope.spawn(|| write(&root, "folder"));
            let b = write(&path, "document");
            (a.join().unwrap(), b)
        });
        let (winner, loser, value) = if a.is_ok() {
            (a, b, "folder")
        } else {
            (b, a, "document")
        };
        assert_eq!(loser.unwrap_err(), "conflict");
        assert_eq!(fs::read_to_string(&path).unwrap(), value);

        // Another window saves again while the conflict prompt is visible.
        let shown = winner.unwrap().revision;
        save(&root, "note.md", "later", &shown, "utf-8", "lf").unwrap();
        let stale = save(&path, "note.md", "stale", &shown, "utf-8", "lf");
        assert_eq!(stale.unwrap_err(), "conflict");
        assert_eq!(fs::read_to_string(&path).unwrap(), "later");
        assert_eq!(fs::read_dir(root).unwrap().count(), 1);
    }

    #[test]
    fn atomic_replace_checks_content_and_cleans_up_after_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let path = root.join("test");
        fs::write(&path, b"").unwrap();
        let first = read(&root, "test", 0).unwrap();
        assert!(first.editable);
        fs::write(&path, b"").unwrap();
        let old = File::open(&path).unwrap();
        let result = save(&root, "test", "one", &first.revision, "utf-8", "none").unwrap();
        assert_eq!(old.metadata().unwrap().len(), 0);
        assert_eq!(result.size, 3);
        assert_ne!(first.revision, result.revision);
        assert_eq!(read(&root, "test", 0).unwrap().revision, result.revision);
        fs::write(&path, b"two").unwrap();
        let overwrite = |expected| save(&root, "test", "new", expected, "utf-8", "lf");
        assert_eq!(overwrite(&result.revision).unwrap_err(), "conflict");
        assert_eq!(fs::read(&path).unwrap(), b"two");
        overwrite(&revision(b"two")).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(fs::read_dir(root).unwrap().count(), 1);
    }

    #[test]
    fn round_trips_boms_non_bmp_and_line_endings() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        for (encoding, original) in [
            ("utf-8", b"A".as_slice()),
            ("utf-8-bom", b"\xef\xbb\xbfA"),
            ("utf-16le", b"\xff\xfeA\0"),
            ("utf-16be", b"\xfe\xff\0A"),
        ] {
            fs::write(root.join("x"), original).unwrap();
            let before = read(&root, "x", 0).unwrap();
            assert_eq!(before.encoding, encoding);
            assert_eq!(before.eol, "none");
            for eol in ["lf", "crlf", "mixed"] {
                let current = read(&root, "x", 0).unwrap();
                let result = save(
                    &root,
                    "x",
                    "文\r\n🦀\rb\n",
                    &current.revision,
                    encoding,
                    eol,
                )
                .unwrap();
                let after = read(&root, "x", 0).unwrap();
                assert_eq!(after.encoding, encoding);
                assert_eq!(after.revision, result.revision);
                assert_eq!(after.size, result.size);
                assert_eq!(after.eol, result.eol);
                assert_eq!(after.eol, if eol == "crlf" { "crlf" } else { "lf" });
                assert_eq!(
                    after.text,
                    if eol == "crlf" {
                        "文\r\n🦀\r\nb\r\n"
                    } else {
                        "文\n🦀\nb\n"
                    }
                );
            }
        }
        assert_eq!(line_endings("abc\r\ndef\n"), "mixed");
    }

    #[test]
    fn rejects_binary_oversized_and_readonly_writes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let path = root.join("x");
        fs::write(&path, "safe").unwrap();
        let write = |text: &str, codec: &str| save(&root, "x", text, "", codec, "lf").unwrap_err();
        assert_eq!(write("x\0y", "utf-8"), "binary");
        assert_eq!(write(&"a".repeat(WRITE_LIMIT + 1), "utf-8"), "large");
        assert_eq!(write(&"a".repeat(WRITE_LIMIT / 2), "utf-16le"), "large");
        let permissions = fs::metadata(&path).unwrap().permissions();
        let mut readonly = permissions.clone();
        readonly.set_readonly(true);
        fs::set_permissions(&path, readonly).unwrap();
        let preview = read(&root, "x", 0).unwrap();
        assert!(preview.readonly && !preview.editable);
        assert_eq!(write("test", "utf-8"), "readonly");
        fs::set_permissions(&path, permissions).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"safe");
    }

    #[test]
    fn respects_folder_single_file_and_attached_file_grants() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let folder = root.join("project");
        fs::create_dir(&folder).unwrap();
        fs::write(root.join("allowed"), b"").unwrap();
        fs::write(root.join("sibling"), b"safe").unwrap();
        let workspace = Workspace::default();
        let write = |id, path: &str| {
            let (root, key) = workspace.file_root(id, path)?;
            let current = read(&root, &key, 0)?;
            save(&root, &key, "ok", &current.revision, "utf-8", "lf")
        };
        let id = workspace.select(folder.clone()).unwrap().id;
        assert!(write(id, "../sibling").is_err());
        assert!(write(id, "missing").is_err());
        let attached = workspace.attach(id, root.join("allowed"), |_| {}).unwrap();
        write(id, &attached).unwrap();
        assert!(write(id, root.join("sibling").to_str().unwrap()).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("../sibling", folder.join("link")).unwrap();
            assert!(write(id, "link").is_err());
        }
        let single = workspace.select(root.join("allowed")).unwrap().id;
        assert!(write(id, &attached).is_err());
        assert!(write(single, "sibling").is_err());
        write(single, "allowed").unwrap();
        assert_eq!(fs::read(root.join("sibling")).unwrap(), b"safe");
    }

    #[cfg(unix)]
    #[test]
    fn preserves_in_workspace_symlink_and_executable_bits() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let target = root.join("target");
        fs::write(&target, "before").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).unwrap();
        symlink("target", root.join("link")).unwrap();
        save(&root, "link", "after", &revision(b"before"), "utf-8", "lf").unwrap();
        assert!(root.join("link").is_symlink());
        assert_eq!(fs::read(&target).unwrap(), b"after");
        assert_eq!(
            fs::metadata(&target).unwrap().permissions().mode() & 0o777,
            0o755
        );
    }
}
