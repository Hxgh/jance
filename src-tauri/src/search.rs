use std::{
    cmp::Ordering,
    collections::BinaryHeap,
    fs,
    io::Read,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering::Relaxed},
        Mutex,
    },
};

use grep_regex::RegexMatcherBuilder;
use grep_searcher::{sinks::UTF8, BinaryDetection, SearcherBuilder};
use ignore::{DirEntry, WalkBuilder, WalkState};
use nucleo_matcher::{
    pattern::{CaseMatching, Normalization, Pattern},
    Config, Matcher, Utf32Str,
};
use serde::Serialize;

const MAX_HITS: usize = 200;
const MAX_FILE_BYTES: u64 = 1024 * 1024;
const PROBE_BYTES: usize = 8192;
const MAX_PREVIEW_CHARS: usize = 200;
const CANCEL_CHECK_INTERVAL: usize = 64;
// Allow for directory entries in the common case of a dense first page.
const LIST_PROBE_ENTRIES: usize = MAX_HITS + 16;
const CONTENT_PROBE_ENTRIES: usize = 8;

const IGNORED_DIRS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    ".pnpm-store",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".turbo",
    ".cache",
    ".parcel-cache",
    ".vite",
    ".svelte-kit",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".venv",
    "venv",
];

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    #[serde(default)]
    pub regex: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Hit {
    pub path: String,
    pub line: Option<u64>,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub matches: Vec<[usize; 2]>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Results {
    pub hits: Vec<Hit>,
    pub truncated: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Targets {
    SingleFile,
    Files,
    Tree,
}

pub fn search_tree(
    root: &Path,
    query: &str,
    cancelled: impl Fn() -> bool + Sync,
) -> Result<Results, String> {
    if cancelled() {
        return Err("cancelled".into());
    }
    if !fs::symlink_metadata(root).map_err(|_| "read")?.is_dir() {
        return Err("workspace".into());
    }
    // Match Pierre's path filter, not Finder's smart-case fuzzy ranking.
    let query = query.trim().replace('\\', "/").to_lowercase();
    if query.is_empty() {
        return Ok(Results {
            hits: Vec::new(),
            truncated: false,
        });
    }
    collect_hits(root, Targets::Tree, &cancelled, LIST_PROBE_ENTRIES, || {
        |_, path, hits| {
            if path.to_lowercase().contains(&query) {
                hits.push(file_hit(path));
            }
        }
    })
}

#[allow(dead_code)]
pub fn search(
    root: &Path,
    query: &str,
    content: bool,
    cancelled: impl Fn() -> bool + Sync,
) -> Result<Results, String> {
    search_with_options(root, query, content, SearchOptions::default(), cancelled)
}

pub fn search_with_options(
    root: &Path,
    query: &str,
    content: bool,
    options: SearchOptions,
    cancelled: impl Fn() -> bool + Sync,
) -> Result<Results, String> {
    if cancelled() {
        return Err("cancelled".into());
    }

    let meta = fs::symlink_metadata(root).map_err(|_| "read".to_string())?;
    if meta.file_type().is_symlink() {
        return Ok(Results {
            hits: Vec::new(),
            truncated: false,
        });
    }

    let targets = if meta.is_file() {
        Targets::SingleFile
    } else if meta.is_dir() {
        Targets::Files
    } else {
        return Err("read".into());
    };

    if content {
        if query.is_empty() {
            return Ok(Results {
                hits: Vec::new(),
                truncated: false,
            });
        }
        return search_contents(root, query, options, targets, &cancelled);
    }

    let trimmed = query.trim();
    if trimmed.is_empty() {
        list_files(root, targets, &cancelled)
    } else {
        search_filenames(root, trimmed, targets, &cancelled)
    }
}

type Cancel<'a> = &'a (dyn Fn() -> bool + Sync);

#[derive(Eq, PartialEq)]
struct ScoredPath {
    score: u32,
    path: String,
}

impl Ord for ScoredPath {
    fn cmp(&self, other: &Self) -> Ordering {
        // Better matches sort Less so Vec::sort orders best-first and BinaryHeap peeks the worst.
        other
            .score
            .cmp(&self.score)
            .then_with(|| self.path.len().cmp(&other.path.len()))
            .then_with(|| self.path.cmp(&other.path))
    }
}

impl PartialOrd for ScoredPath {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn build_walker(root: &Path) -> WalkBuilder {
    let mut builder = WalkBuilder::new(root);
    builder
        .threads(
            std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(4)
                .clamp(1, 6),
        )
        .hidden(false)
        .follow_links(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .ignore(true)
        .parents(true)
        .require_git(false)
        .sort_by_file_name(Ord::cmp)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.path_is_symlink() {
                return false;
            }
            let Some(name) = entry.file_name().to_str() else {
                return false;
            };
            if name == ".git" || name == ".DS_Store" {
                return false;
            }
            if entry.file_type().is_some_and(|ft| ft.is_dir()) && IGNORED_DIRS.contains(&name) {
                return false;
            }
            true
        });
    builder
}

fn single_file_name(root: &Path) -> Option<String> {
    root.file_name()?.to_str().map(str::to_owned)
}

fn relative_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let rel_str = rel.to_str()?;
    if rel_str.is_empty() {
        return None;
    }
    if std::path::MAIN_SEPARATOR == '/' {
        Some(rel_str.to_owned())
    } else {
        Some(rel_str.replace(std::path::MAIN_SEPARATOR, "/"))
    }
}

fn entry_path(root: &Path, entry: &DirEntry, targets: Targets) -> Option<String> {
    let kind = entry.file_type()?;
    if entry.path_is_symlink() || !(kind.is_file() || targets == Targets::Tree && kind.is_dir()) {
        return None;
    }
    let mut path = relative_path(root, entry.path())?;
    if kind.is_dir() {
        path.push('/');
    }
    Some(path)
}

fn file_hit(path: String) -> Hit {
    Hit {
        path,
        line: None,
        text: String::new(),
        matches: Vec::new(),
    }
}

fn list_files(root: &Path, targets: Targets, cancelled: Cancel<'_>) -> Result<Results, String> {
    collect_hits(root, targets, cancelled, LIST_PROBE_ENTRIES, || {
        |_, path, hits| hits.push(file_hit(path))
    })
}

fn parallel_paths<F>(
    root: &Path,
    targets: Targets,
    walker: &WalkBuilder,
    cancelled: Cancel<'_>,
    make_visit: impl Fn() -> F,
) -> Result<(), String>
where
    F: FnMut(&Path, String) -> WalkState + Send,
{
    let stopped = AtomicBool::new(false);
    walker.build_parallel().run(|| {
        let stopped = &stopped;
        let mut visit = make_visit();
        Box::new(move |entry| {
            if cancelled() {
                stopped.store(true, Relaxed);
                return WalkState::Quit;
            }
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            let Some(path) = entry_path(root, &entry, targets) else {
                return WalkState::Continue;
            };
            visit(entry.path(), path)
        })
    });
    if stopped.into_inner() || cancelled() {
        return Err("cancelled".into());
    }
    Ok(())
}

fn search_filenames(
    root: &Path,
    query: &str,
    targets: Targets,
    cancelled: Cancel<'_>,
) -> Result<Results, String> {
    let pattern = Pattern::parse(query, CaseMatching::Smart, Normalization::Smart);
    let best = Mutex::new(BinaryHeap::with_capacity(MAX_HITS + 1));
    let make_visit = || {
        let (pattern, best) = (&pattern, &best);
        let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
        let mut chars = Vec::new();
        move |_: &Path, path: String| {
            chars.clear();
            if let Some(score) = pattern.score(Utf32Str::new(&path, &mut chars), &mut matcher) {
                let candidate = ScoredPath { score, path };
                let mut heap = best.lock().unwrap();
                if heap.len() <= MAX_HITS {
                    heap.push(candidate);
                } else if heap.peek().is_some_and(|worst| candidate < *worst) {
                    *heap.peek_mut().unwrap() = candidate;
                }
            }
            WalkState::Continue
        }
    };
    if targets == Targets::SingleFile {
        if let Some(name) = single_file_name(root) {
            make_visit()(root, name);
        }
    } else {
        parallel_paths(root, targets, &build_walker(root), cancelled, make_visit)?;
    }
    let ranked = best.into_inner().unwrap().into_sorted_vec();
    let truncated = ranked.len() > MAX_HITS;
    let hits = ranked
        .into_iter()
        .take(MAX_HITS)
        .map(|item| file_hit(item.path))
        .collect();
    Ok(Results { hits, truncated })
}

// A small sorted prefix avoids thread startup for dense listings and common
// words. Keep the iterator to resolve ties at the cutoff: the parallel walk
// ignores sort_by_file_name, so its first 201 arrivals are NOT a stable set.
fn collect_hits<F>(
    root: &Path,
    targets: Targets,
    cancelled: Cancel<'_>,
    probe_entries: usize,
    make_visit: impl Fn() -> F,
) -> Result<Results, String>
where
    F: FnMut(&Path, String, &mut Vec<Hit>) + Send,
{
    let mut hits = Vec::new();
    let mut visit = make_visit();
    if targets == Targets::SingleFile {
        if let Some(path) = single_file_name(root) {
            visit(root, path, &mut hits);
        }
    } else {
        let walker = build_walker(root);
        let mut probed = 0;
        for entry in walker.build() {
            if cancelled() {
                return Err("cancelled".into());
            }
            let Ok(entry) = entry else { continue };
            if probed == probe_entries {
                let start = entry.path();
                let remaining = MAX_HITS - hits.len();
                let tail = Mutex::new(Vec::new());
                parallel_paths(root, targets, &walker, cancelled, || {
                    let tail = &tail;
                    let mut visit = make_visit();
                    let mut local = Vec::new();
                    move |abs, path| {
                        if abs < start {
                            return WalkState::Continue;
                        }
                        visit(abs, path, &mut local);
                        if !local.is_empty() {
                            let mut found = tail.lock().unwrap();
                            found.append(&mut local);
                            if found.len() > remaining {
                                return WalkState::Quit;
                            }
                        }
                        WalkState::Continue
                    }
                })?;
                let mut tail = tail.into_inner().unwrap();
                if tail.len() <= remaining {
                    tail.sort_by(|a, b| {
                        Path::new(&a.path)
                            .cmp(Path::new(&b.path))
                            .then(a.line.cmp(&b.line))
                    });
                    hits.append(&mut tail);
                    break;
                }
                // Overflow: resume here only until we know the ordered prefix.
            }
            probed += 1;
            if let Some(path) = entry_path(root, &entry, targets) {
                visit(entry.path(), path, &mut hits);
                if hits.len() > MAX_HITS {
                    break;
                }
            }
        }
    }
    if cancelled() {
        return Err("cancelled".into());
    }
    let truncated = hits.len() > MAX_HITS;
    hits.truncate(MAX_HITS);
    Ok(Results { hits, truncated })
}

fn search_contents(
    root: &Path,
    query: &str,
    options: SearchOptions,
    targets: Targets,
    cancelled: Cancel<'_>,
) -> Result<Results, String> {
    let pattern = if options.regex {
        query.to_owned()
    } else {
        regex::escape(query)
    };
    let matcher = RegexMatcherBuilder::new()
        .case_insensitive(!options.case_sensitive)
        .word(options.whole_word)
        .build(&pattern)
        .map_err(|_| {
            if options.regex {
                "invalidRegex".to_string()
            } else {
                "query".to_string()
            }
        })?;
    let preview_pattern = if options.whole_word {
        format!(r"\b(?:{pattern})\b")
    } else {
        pattern
    };
    let preview_re = regex::RegexBuilder::new(&preview_pattern)
        .case_insensitive(!options.case_sensitive)
        .size_limit(2 * 1024 * 1024)
        .build()
        .ok();
    let interrupted = AtomicBool::new(false);
    let check = || interrupted.load(Relaxed) || cancelled();
    collect_hits(root, targets, &check, CONTENT_PROBE_ENTRIES, || {
        let mut searcher = SearcherBuilder::new()
            .binary_detection(BinaryDetection::quit(b'\x00'))
            .line_number(true)
            .build();
        let mut buf = Vec::new();
        let (matcher, preview_re, interrupted) = (&matcher, preview_re.as_ref(), &interrupted);
        move |path, rel_path, hits| {
            if !read_utf8_file(path, &mut buf) {
                return;
            }
            let _ = searcher.search_slice(
                matcher,
                &buf,
                UTF8(|line_num, line| {
                    if hits.len() % CANCEL_CHECK_INTERVAL == 0 && cancelled() {
                        interrupted.store(true, Relaxed);
                        return Ok(false);
                    }
                    let text = format_preview(line, preview_re);
                    let matches = find_utf16_matches(&text, preview_re);
                    hits.push(Hit {
                        path: rel_path.clone(),
                        line: Some(line_num),
                        text,
                        matches,
                    });
                    Ok(hits.len() <= MAX_HITS)
                }),
            );
        }
    })
}

fn find_utf16_matches(text: &str, preview_re: Option<&regex::Regex>) -> Vec<[usize; 2]> {
    let Some(re) = preview_re else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut last_byte = 0;
    let mut last_utf16 = 0;
    for m in re.find_iter(text).take(8) {
        if m.start() == m.end() {
            continue;
        }
        last_utf16 += text[last_byte..m.start()].encode_utf16().count();
        let start = last_utf16;
        last_utf16 += text[m.start()..m.end()].encode_utf16().count();
        let end = last_utf16;
        last_byte = m.end();
        out.push([start, end]);
    }
    out
}

fn read_utf8_file(path: &Path, buf: &mut Vec<u8>) -> bool {
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let Ok(meta) = file.metadata() else {
        return false;
    };
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_FILE_BYTES {
        return false;
    }

    buf.clear();
    if meta.len() > PROBE_BYTES as u64 {
        if file
            .by_ref()
            .take(PROBE_BYTES as u64)
            .read_to_end(buf)
            .is_err()
        {
            return false;
        }
        if buf.contains(&0) {
            return false;
        }
        if let Err(err) = std::str::from_utf8(buf) {
            if err.error_len().is_some() || buf.len() < PROBE_BYTES {
                return false;
            }
        }
    }

    let remaining_limit = MAX_FILE_BYTES
        .saturating_sub(buf.len() as u64)
        .saturating_add(1);
    if file.take(remaining_limit).read_to_end(buf).is_err() {
        return false;
    }
    if buf.is_empty() || (buf.len() as u64) > MAX_FILE_BYTES || buf.contains(&0) {
        return false;
    }
    std::str::from_utf8(buf).is_ok()
}

fn format_preview(line: &str, preview_re: Option<&regex::Regex>) -> String {
    let clean = line.trim_end_matches(['\r', '\n']);
    let trimmed = clean.trim();
    let text = if trimmed.is_empty() { clean } else { trimmed };
    if text.len() <= MAX_PREVIEW_CHARS {
        return text.to_owned();
    }
    let total_chars = text.chars().count();
    if total_chars <= MAX_PREVIEW_CHARS {
        return text.to_owned();
    }

    let match_char = preview_re
        .and_then(|re| re.find(text))
        .map(|m| text[..m.start()].chars().count());
    let start_char = match match_char {
        Some(idx) if idx >= MAX_PREVIEW_CHARS / 2 => idx
            .saturating_sub(MAX_PREVIEW_CHARS / 2)
            .min(total_chars.saturating_sub(MAX_PREVIEW_CHARS)),
        _ => 0,
    };

    let (start_byte, end_byte, has_more) = char_slice_bounds(text, start_char, MAX_PREVIEW_CHARS);
    let mut out = String::with_capacity(end_byte - start_byte + 8);
    if start_char > 0 {
        out.push('…');
    }
    out.push_str(&text[start_byte..end_byte]);
    if has_more {
        out.push('…');
    }
    out
}

fn char_slice_bounds(text: &str, start_char: usize, max_chars: usize) -> (usize, usize, bool) {
    let mut start_byte = text.len();
    let mut end_byte = text.len();
    let mut has_more = false;
    let end_char = start_char.saturating_add(max_chars);

    for (idx, (byte_idx, _)) in text.char_indices().enumerate() {
        if idx == start_char {
            start_byte = byte_idx;
        }
        if idx == end_char {
            end_byte = byte_idx;
            has_more = true;
            break;
        }
    }

    (start_byte, end_byte, has_more)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    fn assert_serialize<T: Serialize>(_: &T) {}

    #[test]
    fn tree_matches_pierre_paths_but_finder_only_returns_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join(".notes/文档/空目录")).unwrap();
        fs::write(root.join(".notes/文档/Plan.md"), "todo").unwrap();
        fs::write(root.join("p_l_a_n.md"), "unrelated").unwrap();

        let results = search_tree(root, r" NOTES\文档 ", || false).unwrap();
        assert_eq!(
            results.hits,
            vec![
                file_hit(".notes/文档/".into()),
                file_hit(".notes/文档/Plan.md".into()),
                file_hit(".notes/文档/空目录/".into()),
            ]
        );
        assert!(!results.truncated);
        assert_eq!(
            search_tree(root, "plan", || false).unwrap().hits,
            vec![file_hit(".notes/文档/Plan.md".into())]
        );
        assert!(search_tree(root, "   ", || false).unwrap().hits.is_empty());
        assert!(search_tree(&root.join("p_l_a_n.md"), "plan", || false).is_err());
        assert_eq!(search(root, "plan", false, || false).unwrap().hits.len(), 2);
        assert_eq!(search(root, "", false, || false).unwrap().hits.len(), 2);
    }

    #[test]
    fn tree_supports_bounded_parallel_results_and_cancellation() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for index in 0..=LIST_PROBE_ENTRIES {
            fs::write(root.join(format!("item-{index:03}")), "").unwrap();
        }
        fs::create_dir_all(root.join("z/empty")).unwrap();
        assert_eq!(
            search_tree(root, "empty", || false).unwrap().hits,
            vec![file_hit("z/empty/".into())]
        );
        let results = search_tree(root, "item", || false).unwrap();
        assert_eq!(results.hits.len(), MAX_HITS);
        assert!(results.truncated);
        let caller = std::thread::current().id();
        assert_eq!(
            search_tree(root, "empty", || std::thread::current().id() != caller),
            Err("cancelled".into())
        );
    }

    #[test]
    fn filename_empty_query_lists_sorted_and_truncates() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();

        assert_eq!(
            search(root, "", false, || false).unwrap(),
            Results {
                hits: Vec::new(),
                truncated: false,
            }
        );

        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join(".github/workflows")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join("target/debug")).unwrap();
        fs::write(root.join(".git/config"), "git").unwrap();
        fs::write(root.join(".DS_Store"), "ds").unwrap();
        fs::write(root.join("node_modules/pkg/index.js"), "nm").unwrap();
        fs::write(root.join("target/debug/app"), "bin").unwrap();
        fs::write(root.join(".github/workflows/ci.yml"), "ci").unwrap();
        fs::write(root.join("src/例 子.txt"), "hi").unwrap();
        fs::write(root.join("a.txt"), "a").unwrap();

        let res = search(root, "", false, || false).unwrap();
        assert_serialize(&res);
        assert!(!res.truncated);
        let paths: Vec<&str> = res.hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(
            paths,
            vec![".github/workflows/ci.yml", "a.txt", "src/例 子.txt"]
        );
        assert!(res
            .hits
            .iter()
            .all(|h| h.line.is_none() && h.text.is_empty()));

        let cap_dir = tempfile::tempdir().unwrap();
        for i in 0..MAX_HITS {
            fs::write(cap_dir.path().join(format!("f_{i:03}.txt")), "x").unwrap();
        }
        let exact = search(cap_dir.path(), "", false, || false).unwrap();
        assert_eq!(exact.hits.len(), MAX_HITS);
        assert!(!exact.truncated);

        fs::write(cap_dir.path().join("f_200.txt"), "x").unwrap();
        let over = search(cap_dir.path(), "   ", false, || false).unwrap();
        assert_eq!(over.hits.len(), MAX_HITS);
        assert!(over.truncated);
    }

    #[test]
    fn filename_fuzzy_ranks_relevance_and_bounds_results() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("src/deep/nested")).unwrap();
        fs::write(root.join("README.md"), "readme").unwrap();
        fs::write(root.join("src/deep/nested/s_e_a_r_c_h.rs"), "far").unwrap();
        fs::write(root.join("src/search.rs"), "near").unwrap();

        let res = search(root, "search", false, || false).unwrap();
        assert!(!res.truncated);
        assert_eq!(res.hits.len(), 2);
        assert_eq!(res.hits[0].path, "src/search.rs");
        assert_eq!(res.hits[1].path, "src/deep/nested/s_e_a_r_c_h.rs");
        assert!(res.hits.iter().all(|h| h.line.is_none()));

        let cap_dir = tempfile::tempdir().unwrap();
        for i in 0..(MAX_HITS + 5) {
            fs::write(
                cap_dir
                    .path()
                    .join(format!("deep_prefix_long_name_item_{i:03}.txt")),
                "x",
            )
            .unwrap();
        }
        // Lexicographically late yet best match for "item".
        fs::write(cap_dir.path().join("z_item.txt"), "best").unwrap();

        let over = search(cap_dir.path(), "item", false, || false).unwrap();
        assert_eq!(over.hits.len(), MAX_HITS);
        assert!(over.truncated);
        assert_eq!(over.hits[0].path, "z_item.txt");
    }

    #[test]
    fn content_search_is_literal_case_insensitive_and_1_based() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(
            root.join("src/lib.rs"),
            "  Hello[0].World\r\nother line\nhello[0].world and HELLO[0].WORLD\n",
        )
        .unwrap();

        let empty = search(root, "", true, || false).unwrap();
        assert!(empty.hits.is_empty());
        assert!(!empty.truncated);

        let res = search(root, "hello[0].world", true, || false).unwrap();
        assert!(!res.truncated);
        assert_eq!(
            res.hits,
            vec![
                Hit {
                    path: "src/lib.rs".into(),
                    line: Some(1),
                    text: "Hello[0].World".into(),
                    matches: vec![[0, 14]],
                },
                Hit {
                    path: "src/lib.rs".into(),
                    line: Some(3),
                    text: "hello[0].world and HELLO[0].WORLD".into(),
                    matches: vec![[0, 14], [19, 33]],
                },
            ]
        );
    }

    #[test]
    fn content_search_supports_case_whole_word_regex_and_utf16_matches() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("sample.rs"), "🦀 foo Foo foobar\nfoo_123 bar\n").unwrap();

        let case_only = search_with_options(
            root,
            "Foo",
            true,
            SearchOptions {
                case_sensitive: true,
                whole_word: false,
                regex: false,
            },
            || false,
        )
        .unwrap();
        assert_eq!(case_only.hits.len(), 1);
        // "🦀 " is 3 UTF-16 code units, "foo " is 4 -> "Foo" sits at [7, 10].
        assert_eq!(case_only.hits[0].matches, vec![[7, 10]]);

        let word_only = search_with_options(
            root,
            "foo",
            true,
            SearchOptions {
                case_sensitive: false,
                whole_word: true,
                regex: false,
            },
            || false,
        )
        .unwrap();
        assert_eq!(word_only.hits.len(), 1);
        assert_eq!(word_only.hits[0].matches, vec![[3, 6], [7, 10]]);

        let regex_hits = search_with_options(
            root,
            r"foo_\d+",
            true,
            SearchOptions {
                case_sensitive: true,
                whole_word: false,
                regex: true,
            },
            || false,
        )
        .unwrap();
        assert_eq!(regex_hits.hits.len(), 1);
        assert_eq!(regex_hits.hits[0].line, Some(2));
        assert_eq!(regex_hits.hits[0].matches, vec![[0, 7]]);

        assert_eq!(
            search_with_options(
                root,
                "[unclosed",
                true,
                SearchOptions {
                    case_sensitive: false,
                    whole_word: false,
                    regex: true,
                },
                || false,
            )
            .unwrap_err(),
            "invalidRegex"
        );
    }

    #[test]
    fn content_search_truncates_long_line_previews() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let prefix = "中".repeat(220);
        let suffix = "🦀".repeat(100);
        let long_line = format!("{prefix}NEEDLE{suffix}\n");
        fs::write(root.join("long.txt"), long_line).unwrap();

        let res = search(root, "needle", true, || false).unwrap();
        assert_eq!(res.hits.len(), 1);
        let text = &res.hits[0].text;
        assert!(text.starts_with('…'));
        assert!(text.ends_with('…'));
        assert!(text.contains("NEEDLE"));
        assert!(text.chars().count() <= MAX_PREVIEW_CHARS + 2);
    }

    #[test]
    fn content_search_skips_oversized_binary_and_non_utf8_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();

        // Exactly 1 MiB valid UTF-8 file is searched.
        let mut exact_mib = vec![b'a'; (MAX_FILE_BYTES as usize) - 7];
        exact_mib.extend_from_slice(b"\nneedle");
        assert_eq!(exact_mib.len(), MAX_FILE_BYTES as usize);
        fs::write(root.join("exact_mib.txt"), &exact_mib).unwrap();

        // 1 MiB + 1 byte is skipped.
        let mut over_mib = vec![b'a'; (MAX_FILE_BYTES as usize) - 6];
        over_mib.extend_from_slice(b"\nneedle");
        assert_eq!(over_mib.len(), (MAX_FILE_BYTES as usize) + 1);
        fs::write(root.join("over_mib.txt"), &over_mib).unwrap();

        // NUL bytes before or after match are skipped.
        fs::write(root.join("nul_early.bin"), b"\0needle\n").unwrap();
        let mut nul_late = vec![b'x'; PROBE_BYTES + 128];
        nul_late[..7].copy_from_slice(b"needle\n");
        nul_late[PROBE_BYTES + 64] = 0;
        fs::write(root.join("nul_late.bin"), &nul_late).unwrap();

        // Non-UTF-8 bytes anywhere in the file are skipped.
        fs::write(root.join("bad_utf8.txt"), b"needle\n\xff\n").unwrap();
        fs::write(
            root.join("truncated_utf8.txt"),
            [b'n', b'e', b'e', b'd', b'l', b'e', b'\n', 0xE4, 0xB8],
        )
        .unwrap();

        // Multi-byte UTF-8 straddling the 8 KiB probe boundary still succeeds.
        let mut boundary_utf8 = String::new();
        boundary_utf8.push_str(&"a".repeat(PROBE_BYTES - 2));
        boundary_utf8.push_str("🦀\nneedle\n");
        fs::write(root.join("boundary_utf8.txt"), boundary_utf8).unwrap();

        let res = search(root, "needle", true, || false).unwrap();
        let paths: Vec<&str> = res.hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(paths, vec!["boundary_utf8.txt", "exact_mib.txt"]);
    }

    #[test]
    fn content_search_caps_at_200_and_sets_truncated_accurately() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();

        let lines: String = (1..=MAX_HITS).map(|i| format!("needle {i}\n")).collect();
        fs::write(root.join("a.txt"), &lines).unwrap();

        let exact = search(root, "needle", true, || false).unwrap();
        assert_eq!(exact.hits.len(), MAX_HITS);
        assert!(!exact.truncated);

        fs::write(root.join("b.txt"), "needle 201\n").unwrap();
        let over = search(root, "needle", true, || false).unwrap();
        assert_eq!(over.hits.len(), MAX_HITS);
        assert!(over.truncated);
    }

    #[test]
    fn respects_gitignore_and_ignores_noise_and_symlinks() {
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("build");
        fs::create_dir(&root).unwrap();

        fs::write(root.join(".gitignore"), "ignored.txt\nsecret/\n").unwrap();
        fs::write(root.join("ignored.txt"), "needle\n").unwrap();
        fs::create_dir_all(root.join("secret")).unwrap();
        fs::write(root.join("secret/key.txt"), "needle\n").unwrap();

        for noise in ["node_modules", "target", "dist", "build", ".git"] {
            fs::create_dir_all(root.join(noise)).unwrap();
            fs::write(root.join(noise).join("noise.txt"), "needle\n").unwrap();
        }
        fs::write(root.join("kept.txt"), "needle\n").unwrap();

        let external = outer.path().join("external");
        fs::create_dir(&external).unwrap();
        fs::write(external.join("outside.txt"), "needle\n").unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(root.join("kept.txt"), root.join("link_file.txt")).unwrap();
            symlink(&external, root.join("link_dir")).unwrap();
            symlink(&root, root.join("link_cycle")).unwrap();
            symlink(root.join("missing_target"), root.join("dangling.txt")).unwrap();
        }

        let files = search(&root, "", false, || false).unwrap();
        let file_paths: Vec<&str> = files.hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(file_paths, vec![".gitignore", "kept.txt"]);

        let tree = search_tree(&root, "/", || false).unwrap();
        assert!(tree.hits.is_empty());
        assert_eq!(
            search_tree(&root, ".txt", || false).unwrap().hits,
            vec![file_hit("kept.txt".into())]
        );

        let contents = search(&root, "needle", true, || false).unwrap();
        let content_paths: Vec<&str> = contents.hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(content_paths, vec!["kept.txt"]);
    }

    #[test]
    fn supports_single_file_root_and_rejects_missing_root() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.md");
        fs::write(&file, "first line\nsecond needle\n").unwrap();

        let listed = search(&file, "", false, || false).unwrap();
        assert_eq!(
            listed.hits,
            vec![Hit {
                path: "notes.md".into(),
                line: None,
                text: String::new(),
                matches: Vec::new(),
            }]
        );

        let fuzzy = search(&file, "note", false, || false).unwrap();
        assert_eq!(fuzzy.hits.len(), 1);
        assert_eq!(fuzzy.hits[0].path, "notes.md");

        let matched = search(&file, "NEEDLE", true, || false).unwrap();
        assert_eq!(
            matched.hits,
            vec![Hit {
                path: "notes.md".into(),
                line: Some(2),
                text: "second needle".into(),
                matches: vec![[7, 13]],
            }]
        );

        assert!(search(&dir.path().join("missing"), "", false, || false).is_err());
    }

    #[test]
    fn parallel_results_are_stable_across_cutoffs_and_cancel_mid_walk() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for i in (0..32).rev() {
            let folder = root.join(format!("dir_{i:02}"));
            fs::create_dir(&folder).unwrap();
            for j in (0..8).rev() {
                let text = if j == 0 {
                    "rare\nneedle\nrare"
                } else {
                    "needle"
                };
                fs::write(folder.join(format!("file_{j}.txt")), text).unwrap();
            }
        }
        for (query, content) in [
            ("", false),
            ("file", false),
            ("needle", true),
            ("rare", true),
        ] {
            let expected = search(root, query, content, || false).unwrap();
            assert_eq!(expected.truncated, query != "rare");
            assert_eq!(
                expected.hits.len(),
                if query == "rare" { 64 } else { MAX_HITS }
            );
            assert_eq!(expected.hits[0].path, "dir_00/file_0.txt");
            if expected.truncated {
                assert_eq!(expected.hits.last().unwrap().path, "dir_24/file_7.txt");
            } else {
                assert_eq!(expected.hits[0].line, Some(1));
                assert_eq!(expected.hits[1].line, Some(3));
            }
            for _ in 0..4 {
                assert_eq!(search(root, query, content, || false).unwrap(), expected);
            }
            let caller = std::thread::current().id();
            let on_worker = || std::thread::current().id() != caller;
            assert_eq!(
                search(root, query, content, on_worker),
                Err("cancelled".into())
            );
        }
    }

    #[test]
    fn cancels_promptly() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..10 {
            fs::write(dir.path().join(format!("file_{i}.txt")), "needle\n").unwrap();
        }

        assert!(search(dir.path(), "file", false, || true).is_err());
        assert!(search(dir.path(), "needle", true, || true).is_err());

        let checks = AtomicUsize::new(0);
        let delayed = || checks.fetch_add(1, Relaxed) >= 2;
        assert!(search(dir.path(), "needle", true, delayed).is_err());
    }
}
