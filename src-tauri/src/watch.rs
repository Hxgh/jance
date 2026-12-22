#[cfg(test)]
mod tests;

use crate::desktop::normalized_path;
use notify::{Config, Event, RecommendedWatcher, RecursiveMode::*, Watcher};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};

#[derive(Debug, Default, serde::Serialize)]
pub struct Batch {
    paths: BTreeSet<String>,
    git: bool,
    full: bool,
}

struct Scope {
    root: PathBuf,
    file: bool,
    metadata: Vec<PathBuf>,
}

impl Scope {
    fn record(&self, batch: &mut Batch, path: &Path) -> bool {
        let path = normalized_path(path);
        if self.file {
            if path != normalized_path(&self.root) {
                return false;
            }
            batch.full = true;
            return true;
        }
        for dir in &self.metadata {
            if let Ok(rel) = path.strip_prefix(normalized_path(dir)) {
                if rel.starts_with("refs")
                    || rel == Path::new("info/exclude")
                    || matches!(
                        rel.to_str(),
                        Some("index" | "HEAD" | "packed-refs" | "config" | "")
                    )
                {
                    batch.git = true;
                    return true;
                }
                return false;
            }
        }
        let Ok(rel) = path.strip_prefix(normalized_path(&self.root)) else {
            return false;
        };
        if rel.starts_with(".git") {
            batch.git = true;
        } else if rel.as_os_str().is_empty() || batch.paths.len() >= 256 {
            batch.full = true;
            batch.paths.clear();
        } else if !batch.full {
            batch.paths.insert(
                rel.to_string_lossy()
                    .replace(std::path::MAIN_SEPARATOR, "/"),
            );
        }
        true
    }

    fn collect(&self, event: notify::Result<Event>, batch: &mut Batch) -> bool {
        match event {
            Ok(e) if e.kind.is_access() => false,
            Ok(e) if !e.need_rescan() && !e.paths.is_empty() => {
                let mut changed = false;
                for path in e.paths {
                    changed |= self.record(batch, &path);
                }
                changed
            }
            _ => {
                batch.full = true;
                true
            }
        }
    }
}

pub fn start(
    root: &Path,
    file: bool,
    send: impl Fn(Batch) + Send + 'static,
) -> notify::Result<RecommendedWatcher> {
    let mut metadata = if file {
        vec![]
    } else {
        crate::git::metadata_dirs(root)
    };
    metadata.dedup();
    let scope = Scope {
        root: root.into(),
        file,
        metadata: metadata.clone(),
    };
    // Only one wake-up can be outstanding, including during a checkout or a large build.
    let (wake, events) = mpsc::sync_channel(1);
    let pending = Arc::new(Mutex::new(Batch::default()));
    let queue = pending.clone();
    let mut watcher = RecommendedWatcher::new(
        move |event| {
            if scope.collect(event, &mut queue.lock().unwrap()) {
                let _ = wake.try_send(());
            }
        },
        Config::default().with_follow_symlinks(false),
    )?;

    if file {
        // Editors often replace the inode. Observe the parent but expose no sibling paths.
        watcher.watch(root.parent().unwrap_or(root), NonRecursive)?;
    } else {
        watcher.watch(root, Recursive)?;
        for dir in metadata.iter().filter(|dir| !dir.starts_with(root)) {
            // Only metadata, never another worktree or its object database.
            let _ = watcher.watch(dir, NonRecursive);
            for sub in ["refs", "info"] {
                let _ = watcher.watch(&dir.join(sub), Recursive);
            }
        }
    }
    // Dropping the previous workspace drops the watcher's sender and stops this worker.
    std::thread::Builder::new()
        .name("jance-watch".into())
        .spawn(move || {
            while events.recv().is_ok() {
                let deadline = Instant::now() + Duration::from_secs(1);
                loop {
                    let remaining = deadline.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        break;
                    }
                    match events.recv_timeout(remaining.min(Duration::from_millis(300))) {
                        Ok(()) => continue,
                        Err(mpsc::RecvTimeoutError::Disconnected) => return,
                        Err(mpsc::RecvTimeoutError::Timeout) => break,
                    }
                }
                let batch = std::mem::take(&mut *pending.lock().unwrap());
                if batch.full || batch.git || !batch.paths.is_empty() {
                    send(batch);
                }
            }
        })?;
    Ok(watcher)
}
