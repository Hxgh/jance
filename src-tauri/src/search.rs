use std::{cmp::Ordering, collections::BinaryHeap, fs, io::Read, path::Path};

use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::{sinks::UTF8, BinaryDetection, Searcher, SearcherBuilder};
use ignore::WalkBuilder;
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Hit {
    pub path: String,
    pub line: Option<u64>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Results {
    pub hits: Vec<Hit>,
    pub truncated: bool,
}

pub fn search(
    root: &Path,
    query: &str,
    content: bool,
    cancelled: impl Fn() -> bool,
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

    let single_file = meta.is_file();
    if !single_file && !meta.is_dir() {
        return Err("read".into());
    }

    if content {
        if query.is_empty() {
            return Ok(Results {
                hits: Vec::new(),
                truncated: false,
            });
        }
        return search_contents(root, query, single_file, &cancelled);
    }

    let trimmed = query.trim();
    if trimmed.is_empty() {
        list_files(root, single_file, &cancelled)
    } else {
        search_filenames(root, trimmed, single_file, &cancelled)
    }
}

struct CancelGate<'a> {
    cancelled: &'a dyn Fn() -> bool,
    interval: usize,
    remaining: usize,
}

impl<'a> CancelGate<'a> {
    fn new(cancelled: &'a dyn Fn() -> bool, interval: usize) -> Self {
        Self {
            cancelled,
            interval: interval.max(1),
            remaining: 1,
        }
    }

    fn tick(&mut self) -> Result<(), String> {
        self.remaining -= 1;
        if self.remaining == 0 {
            self.remaining = self.interval;
            if (self.cancelled)() {
                return Err("cancelled".into());
            }
        }
        Ok(())
    }
}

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

fn build_walker(root: &Path) -> ignore::Walk {
    let mut builder = WalkBuilder::new(root);
    builder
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
    builder.build()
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

fn list_files(
    root: &Path,
    single_file: bool,
    cancelled: &dyn Fn() -> bool,
) -> Result<Results, String> {
    if single_file {
        let hits = single_file_name(root)
            .map(|path| Hit {
                path,
                line: None,
                text: String::new(),
            })
            .into_iter()
            .collect();
        return Ok(Results {
            hits,
            truncated: false,
        });
    }

    let mut gate = CancelGate::new(cancelled, 1);
    let mut hits = Vec::new();
    let mut truncated = false;

    for entry in build_walker(root) {
        gate.tick()?;
        let Ok(entry) = entry else {
            continue;
        };
        if entry.path_is_symlink() || !entry.file_type().is_some_and(|ft| ft.is_file()) {
            continue;
        }
        let Some(path) = relative_path(root, entry.path()) else {
            continue;
        };
        if hits.len() >= MAX_HITS {
            truncated = true;
            break;
        }
        hits.push(Hit {
            path,
            line: None,
            text: String::new(),
        });
    }

    Ok(Results { hits, truncated })
}

fn search_filenames(
    root: &Path,
    query: &str,
    single_file: bool,
    cancelled: &dyn Fn() -> bool,
) -> Result<Results, String> {
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let pattern = Pattern::parse(query, CaseMatching::Smart, Normalization::Smart);
    let mut char_buf = Vec::new();
    let mut heap = BinaryHeap::with_capacity(MAX_HITS);
    let mut truncated = false;

    let mut consider = |path: String| {
        char_buf.clear();
        let haystack = Utf32Str::new(&path, &mut char_buf);
        let Some(score) = pattern.score(haystack, &mut matcher) else {
            return;
        };
        let candidate = ScoredPath { score, path };
        if heap.len() < MAX_HITS {
            heap.push(candidate);
        } else {
            truncated = true;
            if heap.peek().is_some_and(|worst| candidate < *worst) {
                heap.pop();
                heap.push(candidate);
            }
        }
    };

    if single_file {
        if let Some(path) = single_file_name(root) {
            consider(path);
        }
    } else {
        let mut gate = CancelGate::new(cancelled, 1);
        for entry in build_walker(root) {
            gate.tick()?;
            let Ok(entry) = entry else {
                continue;
            };
            if entry.path_is_symlink() || !entry.file_type().is_some_and(|ft| ft.is_file()) {
                continue;
            }
            if let Some(path) = relative_path(root, entry.path()) {
                consider(path);
            }
        }
    }

    let mut ranked = heap.into_vec();
    ranked.sort();
    let hits = ranked
        .into_iter()
        .map(|item| Hit {
            path: item.path,
            line: None,
            text: String::new(),
        })
        .collect();

    Ok(Results { hits, truncated })
}

struct ContentSearch<'a> {
    matcher: &'a RegexMatcher,
    preview_re: Option<&'a regex::Regex>,
    searcher: Searcher,
    buf: Vec<u8>,
    hits: Vec<Hit>,
    truncated: bool,
    gate: CancelGate<'a>,
}

impl<'a> ContentSearch<'a> {
    fn search_file(&mut self, abs_path: &Path, rel_path: &str) -> Result<bool, String> {
        self.gate.tick()?;
        if !read_utf8_file(abs_path, &mut self.buf) {
            return Ok(true);
        }

        let mut was_cancelled = false;
        let mut match_gate = CancelGate::new(self.gate.cancelled, CANCEL_CHECK_INTERVAL);
        let hits = &mut self.hits;
        let truncated = &mut self.truncated;
        let preview_re = self.preview_re;

        let search_res = self.searcher.search_slice(
            self.matcher,
            &self.buf,
            UTF8(|line_num, line| {
                if match_gate.tick().is_err() {
                    was_cancelled = true;
                    return Ok(false);
                }
                if hits.len() >= MAX_HITS {
                    *truncated = true;
                    return Ok(false);
                }
                hits.push(Hit {
                    path: rel_path.to_owned(),
                    line: Some(line_num),
                    text: format_preview(line, preview_re),
                });
                Ok(true)
            }),
        );

        if was_cancelled {
            return Err("cancelled".into());
        }
        if search_res.is_err() {
            return Ok(true);
        }
        Ok(!self.truncated)
    }
}

fn search_contents(
    root: &Path,
    query: &str,
    single_file: bool,
    cancelled: &dyn Fn() -> bool,
) -> Result<Results, String> {
    let escaped = regex::escape(query);
    let matcher = RegexMatcherBuilder::new()
        .case_insensitive(true)
        .build(&escaped)
        .map_err(|_| "query".to_string())?;
    let preview_re = regex::RegexBuilder::new(&escaped)
        .case_insensitive(true)
        .build()
        .ok();
    let searcher = SearcherBuilder::new()
        .binary_detection(BinaryDetection::quit(b'\x00'))
        .line_number(true)
        .build();

    let mut state = ContentSearch {
        matcher: &matcher,
        preview_re: preview_re.as_ref(),
        searcher,
        buf: Vec::new(),
        hits: Vec::new(),
        truncated: false,
        gate: CancelGate::new(cancelled, 1),
    };

    if single_file {
        if let Some(rel_path) = single_file_name(root) {
            state.search_file(root, &rel_path)?;
        }
    } else {
        for entry in build_walker(root) {
            let Ok(entry) = entry else {
                state.gate.tick()?;
                continue;
            };
            if entry.path_is_symlink() || !entry.file_type().is_some_and(|ft| ft.is_file()) {
                state.gate.tick()?;
                continue;
            }
            let Some(rel_path) = relative_path(root, entry.path()) else {
                state.gate.tick()?;
                continue;
            };
            if !state.search_file(entry.path(), &rel_path)? {
                break;
            }
        }
    }

    Ok(Results {
        hits: state.hits,
        truncated: state.truncated,
    })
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
    use std::cell::Cell;

    fn assert_serialize<T: Serialize>(_: &T) {}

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
                },
                Hit {
                    path: "src/lib.rs".into(),
                    line: Some(3),
                    text: "hello[0].world and HELLO[0].WORLD".into(),
                },
            ]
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
            }]
        );

        assert!(search(&dir.path().join("missing"), "", false, || false).is_err());
    }

    #[test]
    fn cancels_promptly() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..10 {
            fs::write(dir.path().join(format!("file_{i}.txt")), "needle\n").unwrap();
        }

        assert!(search(dir.path(), "file", false, || true).is_err());
        assert!(search(dir.path(), "needle", true, || true).is_err());

        let checks = Cell::new(0usize);
        let delayed = || {
            let next = checks.get() + 1;
            checks.set(next);
            next >= 3
        };
        assert!(search(dir.path(), "needle", true, delayed).is_err());
    }
}
