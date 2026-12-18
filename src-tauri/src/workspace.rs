use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
};

const MAX_EXTERNAL_FILES: usize = 64;
// Exact file grants and their watchers live only as long as the owning window.
pub type ExternalFiles = Arc<Mutex<HashMap<String, Option<notify::RecommendedWatcher>>>>;

#[derive(Default)]
pub struct Workspace {
    selection: Mutex<Selection>,
    pub streams: crate::filesystem::media::Streams,
}

#[derive(Default)]
struct Selection {
    id: u64,
    root: PathBuf,
    file: bool,
    _watcher: Option<notify::RecommendedWatcher>,
    external: ExternalFiles,
}

impl Selection {
    fn can_attach(&self, id: u64, key: &str) -> Result<bool, String> {
        if self.id != id {
            return Err("workspace".into());
        }
        let external = self.external.lock().unwrap();
        if external.contains_key(key) {
            return Ok(false);
        }
        if external.len() >= MAX_EXTERNAL_FILES {
            return Err("read".into());
        }
        Ok(true)
    }
}

#[derive(serde::Serialize)]
pub struct Project {
    pub id: u64,
    name: String,
    file: bool,
    pub root: PathBuf,
    vscode: bool,
    #[serde(rename = "openExtensions")]
    open_extensions: &'static [&'static str],
}

impl Workspace {
    #[cfg(test)]
    pub fn select(&self, path: PathBuf) -> Result<Project, String> {
        self.select_watched(path, ExternalFiles::default(), |_| {})
    }

    pub fn select_watched(
        &self,
        path: PathBuf,
        external: ExternalFiles,
        send: impl Fn(crate::watch::Batch) + Send + 'static,
    ) -> Result<Project, String> {
        let root = path.canonicalize().map_err(|_| "read")?;
        let file = root.is_file();
        if !root.is_dir() && !file {
            return Err("read".into());
        }
        let name = root
            .file_name()
            .unwrap_or(root.as_os_str())
            .to_string_lossy()
            .into_owned();
        // Watch limits and network volumes must never block opening a file.
        let watcher = crate::watch::start(&root, file, send).ok();
        let mut state = self.selection.lock().unwrap();
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.streams.clear();
        *state = Selection {
            id,
            root: root.clone(),
            file,
            _watcher: watcher,
            external,
        };
        Ok(Project {
            open_extensions: crate::desktop::OPEN_EXTENSIONS,
            vscode: crate::desktop::vscode().is_some(),
            id,
            name,
            file,
            root,
        })
    }

    pub fn current(&self) -> Option<(u64, PathBuf)> {
        let state = self.selection.lock().unwrap();
        (state.id != 0).then(|| (state.id, state.root.clone()))
    }

    pub fn attach(
        &self,
        id: u64,
        path: PathBuf,
        send: impl Fn(crate::watch::Batch) + Send + 'static,
    ) -> Result<String, String> {
        // Independent files do not depend on the first file still existing.
        let (root, single) = self.selection(id)?;
        if !path.is_absolute() {
            return Err("read".into());
        }
        let target = path.canonicalize().map_err(|_| "read")?;
        if !target.is_file() {
            return Err("read".into());
        }
        if !single {
            let root = self.root(id)?;
            if let Ok(rel) = target.strip_prefix(&root) {
                let rel = relative_key(rel)?;
                if self.selection.lock().unwrap().id != id {
                    return Err("workspace".into());
                }
                return Ok(rel);
            }
        } else if target == root {
            let name = file_name(&target)?;
            if self.selection.lock().unwrap().id != id {
                return Err("workspace".into());
            }
            return Ok(name);
        }

        let key = target.to_str().ok_or("read")?.to_owned();
        if !self.selection.lock().unwrap().can_attach(id, &key)? {
            return Ok(key);
        }
        // Start outside the mutex so watch setup never stalls workspace state checks.
        let watcher = crate::watch::start(&target, true, send).ok();
        let state = self.selection.lock().unwrap();
        if state.id != id {
            return Err("workspace".into());
        }
        let mut external = state.external.lock().unwrap();
        if !external.contains_key(&key) {
            if external.len() >= MAX_EXTERNAL_FILES {
                return Err("read".into());
            }
            external.insert(key.clone(), watcher);
        }
        Ok(key)
    }

    pub fn file_root(&self, id: u64, path: &str) -> Result<(PathBuf, String), String> {
        if !Path::new(path).is_absolute() {
            validate(path)?;
            return Ok((self.root(id)?, path.to_owned()));
        }
        {
            let state = self.selection.lock().unwrap();
            if state.id != id {
                return Err("workspace".into());
            }
            if !state.external.lock().unwrap().contains_key(path) {
                return Err("read".into());
            }
        }
        let file = Path::new(path);
        let canonical = file.canonicalize().map_err(|_| "read")?;
        if canonical.as_path() != file || !canonical.is_file() {
            return Err("read".into());
        }
        let name = file_name(&canonical)?;
        Ok((canonical, name))
    }

    fn selection(&self, id: u64) -> Result<(PathBuf, bool), String> {
        let state = self.selection.lock().unwrap();
        if id == 0 || id != state.id {
            return Err("workspace".into());
        }
        Ok((state.root.clone(), state.file))
    }

    pub fn root(&self, id: u64) -> Result<PathBuf, String> {
        // A file selection must not become a directory grant after a rename.
        let (path, file) = self.selection(id)?;
        let root = path.canonicalize().map_err(|_| "read")?;
        if root != path || (file && !root.is_file()) || (!file && !root.is_dir()) {
            return Err("read".into());
        }
        Ok(root)
    }

    pub fn directory(&self, id: u64) -> Result<PathBuf, String> {
        let root = self.root(id)?;
        if !root.is_dir() {
            return Err("workspace".into());
        }
        Ok(root)
    }
}

fn relative_key(rel: &Path) -> Result<String, String> {
    let mut parts = Vec::new();
    for part in rel.components() {
        match part {
            Component::Normal(name) => parts.push(name.to_str().ok_or("read")?),
            _ => return Err("read".into()),
        }
    }
    if parts.is_empty() {
        return Err("read".into());
    }
    Ok(parts.join("/"))
}

fn file_name(path: &Path) -> Result<String, String> {
    path.file_name()
        .and_then(|name| name.to_str())
        .map(str::to_owned)
        .ok_or_else(|| "read".into())
}

// Git also needs paths for files that were deleted from the working tree.
pub fn validate(path: &str) -> Result<(), String> {
    if path.is_empty()
        || Path::new(path)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("read".into());
    }
    Ok(())
}

pub fn resolve(root: &Path, path: &str) -> Result<PathBuf, String> {
    validate(path)?;
    if root.is_file() {
        return if root.file_name() == Some(std::ffi::OsStr::new(path)) {
            Ok(root.to_owned())
        } else {
            Err("read".into())
        };
    }
    let full = root.join(path).canonicalize().map_err(|_| "read")?;
    if !full.starts_with(root) {
        return Err("read".into());
    }
    Ok(full)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::{
            atomic::{AtomicUsize, Ordering},
            mpsc, Arc,
        },
        time::Duration,
    };

    struct DropCounter(Arc<AtomicUsize>);

    impl DropCounter {
        fn touch(&self) {}
    }

    impl Drop for DropCounter {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn tracked_sender(
        tx: Option<mpsc::Sender<crate::watch::Batch>>,
    ) -> (
        Arc<AtomicUsize>,
        impl Fn(crate::watch::Batch) + Send + 'static,
    ) {
        let drops = Arc::new(AtomicUsize::new(0));
        let guard = DropCounter(drops.clone());
        let send = move |batch| {
            guard.touch();
            if let Some(tx) = &tx {
                let _ = tx.send(batch);
            }
        };
        (drops, send)
    }

    #[test]
    fn single_file_does_not_grant_sibling_access() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("one.txt");
        std::fs::write(&path, "one").unwrap();
        std::fs::write(dir.path().join("two.txt"), "two").unwrap();
        let workspace = Workspace::default();
        let project = workspace.select(path).unwrap();
        let root = workspace.root(project.id).unwrap();
        assert!(project.file);
        assert!(workspace.directory(project.id).is_err());
        assert_eq!(resolve(&root, "one.txt").unwrap(), root);
        assert!(resolve(&root, "two.txt").is_err());
        std::fs::remove_file(&root).unwrap();
        std::fs::create_dir(&root).unwrap();
        assert!(workspace.root(project.id).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn selected_path_cannot_be_redirected_to_another_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chosen");
        let other = dir.path().join("other");
        std::fs::write(&path, "one").unwrap();
        std::fs::write(&other, "two").unwrap();
        let workspace = Workspace::default();
        let project = workspace.select(path.clone()).unwrap();
        std::fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink(other, path).unwrap();
        assert!(workspace.root(project.id).is_err());
    }

    #[test]
    fn only_current_project_can_be_read() {
        let ws = Workspace::default();
        let dir = tempfile::tempdir().unwrap();
        assert!(ws.root(0).is_err());
        let old = ws.select(dir.path().into()).unwrap();
        let new = ws.select(dir.path().into()).unwrap();
        assert!(ws.root(old.id).is_err());
        let root = ws.root(new.id).unwrap();
        assert!(resolve(&root, "../").is_err());
        assert!(resolve(&root, root.to_str().unwrap()).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.parent().unwrap(), root.join("escape")).unwrap();
            assert!(resolve(&root, "escape").is_err());
        }
    }

    #[test]
    fn current_and_project_attachments_preserve_keys() {
        let ws = Workspace::default();
        assert!(ws.current().is_none());

        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("nested");
        std::fs::create_dir(&nested).unwrap();
        let inside = nested.join("inside.txt");
        std::fs::write(&inside, "inside").unwrap();

        assert!(ws.attach(1, inside.clone(), |_| {}).is_err());

        let dir_proj = ws.select(dir.path().into()).unwrap();
        assert_eq!(ws.current(), Some((dir_proj.id, dir_proj.root.clone())));

        let rel = ws.attach(dir_proj.id, inside, |_| {}).unwrap();
        assert_eq!(rel, "nested/inside.txt");
        let (resolved_root, resolved_rel) = ws.file_root(dir_proj.id, &rel).unwrap();
        assert_eq!(
            (&resolved_root, resolved_rel.as_str()),
            (&dir_proj.root, "nested/inside.txt")
        );
        assert_eq!(
            resolve(&resolved_root, &resolved_rel).unwrap(),
            dir_proj.root.join("nested").join("inside.txt")
        );

        let inside_abs = dir_proj.root.join("nested").join("inside.txt");
        assert!(ws
            .file_root(dir_proj.id, inside_abs.to_str().unwrap())
            .is_err());
        assert!(ws.file_root(dir_proj.id, "../outside.txt").is_err());
        assert!(ws.file_root(dir_proj.id, "").is_err());
        assert!(ws
            .attach(dir_proj.id, PathBuf::from("nested/inside.txt"), |_| {})
            .is_err());
        assert!(ws.attach(dir_proj.id, nested, |_| {}).is_err());

        let single_dir = tempfile::tempdir().unwrap();
        let one = single_dir.path().join("one.txt");
        let two = single_dir.path().join("two.txt");
        std::fs::write(&one, "one").unwrap();
        std::fs::write(&two, "two").unwrap();
        let file_proj = ws.select(one.clone()).unwrap();
        assert_eq!(ws.current(), Some((file_proj.id, file_proj.root.clone())));
        assert!(ws.attach(dir_proj.id, one.clone(), |_| {}).is_err());

        let self_key = ws.attach(file_proj.id, one, |_| {}).unwrap();
        assert_eq!(self_key, "one.txt");
        let (root, path) = ws.file_root(file_proj.id, &self_key).unwrap();
        assert_eq!(resolve(&root, &path).unwrap(), file_proj.root);

        let (bad_root, bad_path) = ws.file_root(file_proj.id, "two.txt").unwrap();
        assert!(resolve(&bad_root, &bad_path).is_err());
    }

    #[test]
    fn independent_files_survive_deleting_the_first_file() {
        let dir = tempfile::tempdir().unwrap();
        let one = dir.path().join("one");
        let two = dir.path().join("two");
        std::fs::write(&one, "one").unwrap();
        std::fs::write(&two, "two").unwrap();
        let ws = Workspace::default();
        let id = ws.select(one.clone()).unwrap().id;
        std::fs::remove_file(&one).unwrap();
        let key = ws.attach(id, two.clone(), |_| {}).unwrap();
        let (file, name) = ws.file_root(id, &key).unwrap();
        assert_eq!(resolve(&file, &name).unwrap(), two.canonicalize().unwrap());
        assert!(ws.file_root(id, "one").is_err());
        assert!(ws.directory(id).is_err());
    }

    #[test]
    fn external_attachment_is_exact_watched_and_reset_on_reselect() {
        let proj_dir = tempfile::tempdir().unwrap();
        let ext_dir = tempfile::tempdir().unwrap();
        let ext = ext_dir.path().join("ext.txt");
        let sibling = ext_dir.path().join("sibling.txt");
        let pic = ext_dir.path().join("pic.png");
        let sub = ext_dir.path().join("sub");
        std::fs::create_dir(&sub).unwrap();
        std::fs::write(&ext, "v1").unwrap();
        std::fs::write(&sibling, "sib").unwrap();
        std::fs::write(&pic, b"\x89PNG\r\n\x1a\npayload").unwrap();

        let ws = Workspace::default();
        let proj = ws.select(proj_dir.path().into()).unwrap();

        let (tx, rx) = mpsc::channel();
        let (drops_first, send_first) = tracked_sender(Some(tx));
        let ext_canon = ext.canonicalize().unwrap();
        let key = ws.attach(proj.id, ext.clone(), send_first).unwrap();
        assert_eq!(key, ext_canon.to_str().unwrap());
        assert_eq!(drops_first.load(Ordering::Relaxed), 0);

        let (drops_dup, send_dup) = tracked_sender(None);
        assert_eq!(
            ws.attach(proj.id, ext_canon.clone(), send_dup).unwrap(),
            key
        );
        assert_eq!(drops_dup.load(Ordering::Relaxed), 1);

        let alias = ext_dir.path().join("sub").join("..").join("ext.txt");
        let (drops_alias, send_alias) = tracked_sender(None);
        assert_eq!(ws.attach(proj.id, alias.clone(), send_alias).unwrap(), key);
        assert_eq!(drops_alias.load(Ordering::Relaxed), 1);
        assert_eq!(drops_first.load(Ordering::Relaxed), 0);

        let (ext_root, ext_name) = ws.file_root(proj.id, &key).unwrap();
        assert_eq!(ext_root, ext_canon);
        assert_eq!(ext_name, "ext.txt");
        assert_eq!(resolve(&ext_root, &ext_name).unwrap(), ext_canon);
        assert_eq!(
            crate::filesystem::read(&ext_root, &ext_name, 0)
                .unwrap()
                .text,
            "v1"
        );
        assert!(resolve(&ext_root, "sibling.txt").is_err());

        let pic_key = ws.attach(proj.id, pic, |_| {}).unwrap();
        let (img_root, img_name) = ws.file_root(proj.id, &pic_key).unwrap();
        assert_eq!(
            crate::filesystem::image::read(&img_root, &img_name).unwrap(),
            b"\x89PNG\r\n\x1a\npayload"
        );

        let sibling_canon = sibling.canonicalize().unwrap();
        assert!(ws
            .file_root(proj.id, sibling_canon.to_str().unwrap())
            .is_err());
        assert!(ws.file_root(proj.id, alias.to_str().unwrap()).is_err());
        assert_eq!(ws.directory(proj.id).unwrap(), proj.root);

        std::fs::write(&ext_canon, "v2").unwrap();
        let batch = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(serde_json::to_value(&batch).unwrap()["full"], true);

        let next = ws.select(proj_dir.path().into()).unwrap();
        assert!(ws.file_root(proj.id, &key).is_err());
        assert!(ws.file_root(next.id, &key).is_err());
    }

    #[test]
    fn external_attachment_cannot_be_redirected_or_deleted() {
        let proj_dir = tempfile::tempdir().unwrap();
        let ext_dir = tempfile::tempdir().unwrap();
        let ext = ext_dir.path().join("ext.txt");
        let other = ext_dir.path().join("other.txt");
        std::fs::write(&ext, "one").unwrap();
        std::fs::write(&other, "two").unwrap();

        let ws = Workspace::default();
        let proj = ws.select(proj_dir.path().into()).unwrap();
        let key = ws.attach(proj.id, ext.clone(), |_| {}).unwrap();
        assert!(ws.file_root(proj.id, &key).is_ok());

        #[cfg(unix)]
        {
            std::fs::remove_file(&ext).unwrap();
            std::os::unix::fs::symlink(&other, &ext).unwrap();
            assert!(ws.file_root(proj.id, &key).is_err());
        }

        std::fs::remove_file(&ext).unwrap();
        assert!(ws.file_root(proj.id, &key).is_err());

        std::fs::create_dir(&ext).unwrap();
        assert!(ws.file_root(proj.id, &key).is_err());
    }

    #[test]
    fn external_grants_follow_the_window_and_never_grant_siblings() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let path = outside.path().join("note");
        std::fs::write(&path, "ok").unwrap();
        let sibling = outside.path().join("other");
        std::fs::write(&sibling, "no").unwrap();
        let shared = ExternalFiles::default();
        let a = Workspace::default();
        let b = Workspace::default();
        let one = a
            .select_watched(first.path().into(), shared.clone(), |_| {})
            .unwrap();
        let two = b
            .select_watched(second.path().into(), shared, |_| {})
            .unwrap();
        let key = a.attach(one.id, path, |_| {}).unwrap();
        drop(a);
        assert!(b.file_root(two.id, &key).is_ok());
        assert!(b
            .file_root(two.id, sibling.canonicalize().unwrap().to_str().unwrap())
            .is_err());
        let other = Workspace::default();
        let third = other.select(second.path().into()).unwrap();
        assert!(other.file_root(third.id, &key).is_err());
    }

    #[test]
    fn external_attachments_are_capped_at_64() {
        let proj_dir = tempfile::tempdir().unwrap();
        let ext_dir = tempfile::tempdir().unwrap();
        let inside = proj_dir.path().join("inside.txt");
        std::fs::write(&inside, "inside").unwrap();

        let ws = Workspace::default();
        let proj = ws.select(proj_dir.path().into()).unwrap();

        let mut keys = Vec::new();
        for i in 0..MAX_EXTERNAL_FILES {
            let file = ext_dir.path().join(format!("ext_{i}.txt"));
            std::fs::write(&file, format!("{i}")).unwrap();
            keys.push(ws.attach(proj.id, file, |_| {}).unwrap());
        }

        let (dup_drops, dup_send) = tracked_sender(None);
        let first_file = ext_dir.path().join("ext_0.txt");
        assert_eq!(ws.attach(proj.id, first_file, dup_send).unwrap(), keys[0]);
        assert_eq!(dup_drops.load(Ordering::Relaxed), 1);

        let extra = ext_dir.path().join("ext_64.txt");
        std::fs::write(&extra, "64").unwrap();
        let (cap_drops, cap_send) = tracked_sender(None);
        assert!(ws.attach(proj.id, extra.clone(), cap_send).is_err());
        assert_eq!(cap_drops.load(Ordering::Relaxed), 1);

        assert_eq!(ws.attach(proj.id, inside, |_| {}).unwrap(), "inside.txt");

        let next = ws.select(proj_dir.path().into()).unwrap();
        assert!(ws.attach(next.id, extra, |_| {}).is_ok());
    }
}
