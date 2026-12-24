pub mod document;
pub mod image;
pub mod media;
pub mod operations;
pub mod preview;
pub mod trash;
pub mod write;

use crate::workspace::resolve;
use std::{fs, path::Path};

// Pierre Trees uses workspace-relative paths with a trailing slash for folders.
pub fn list(root: &Path, directory: &str) -> Result<Vec<String>, String> {
    let dir = if directory.is_empty() {
        root.to_owned()
    } else {
        resolve(root, directory)?
    };
    let mut paths = Vec::new();
    for item in fs::read_dir(dir).map_err(|_| "read")? {
        let item = item.map_err(|_| "read")?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        if name.eq_ignore_ascii_case(".git") {
            continue;
        }
        let kind = item.file_type().map_err(|_| "read")?;
        if !kind.is_file() && !kind.is_dir() {
            continue;
        }
        let mut path = if directory.is_empty() {
            name
        } else {
            format!("{}/{name}", directory.trim_end_matches('/'))
        };
        if kind.is_dir() {
            path.push('/');
        }
        paths.push(path);
    }
    Ok(paths)
}

pub fn read(root: &Path, path: &str, offset: u64) -> Result<preview::Preview, String> {
    let file = resolve(root, path)?;
    if !file.is_file() {
        return Err("read".into());
    }
    preview::read(fs::File::open(file).map_err(|_| "read")?, offset)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_only_immediate_children() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::create_dir(root.join("src")).unwrap();
        fs::write(root.join("src/例 子"), "abc").unwrap();
        assert_eq!(list(&root, "").unwrap(), ["src/"]);
        assert_eq!(list(&root, "src/").unwrap(), ["src/例 子"]);
        assert_eq!(read(&root, "src/例 子", 0).unwrap().text, "abc");
        assert!(read(&root, "src", 0).is_err());
    }
}
