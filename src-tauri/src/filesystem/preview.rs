use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use serde::Serialize;

const FULL_READ_LIMIT: u64 = 1024 * 1024;
const PAGE_READ_LIMIT: u64 = 256 * 1024;
const LONG_LINE_LIMIT: usize = 16 * 1024;

/// Text preview slice returned to the frontend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub text: String,
    pub next_offset: Option<u64>,
    pub size: u64,
    pub plain: bool,
}

/// Reads a bounded UTF-8 text preview starting at `offset` from an already-opened regular `file`.
///
/// Files up to 1 MiB are read in one shot for frontend syntax highlighting unless any line exceeds
/// 16 KiB. Larger files are forced to `plain = true` and paged in chunks of up to ~256 KiB aligned
/// on UTF-8 character boundaries.
pub fn read(mut file: File, offset: u64) -> Result<Preview, String> {
    let size = file.metadata().map_err(|_| "read".to_string())?.len();
    if offset > size || (size > 0 && offset == size) {
        return Err("read".into());
    }

    file.seek(SeekFrom::Start(offset))
        .map_err(|_| "read".to_string())?;

    if size == 0 {
        return Ok(Preview {
            text: String::new(),
            next_offset: None,
            size: 0,
            plain: false,
        });
    }

    let remaining = size - offset;
    let read_limit = if size <= FULL_READ_LIMIT {
        remaining
    } else {
        remaining.min(PAGE_READ_LIMIT)
    };

    let cap = usize::try_from(read_limit).map_err(|_| "read".to_string())?;
    // Reserve +1 so `read_to_end` hits `Take`'s zero limit without reallocating at exact `cap`.
    let mut buf = Vec::with_capacity(cap.saturating_add(1));
    file.by_ref()
        .take(read_limit)
        .read_to_end(&mut buf)
        .map_err(|_| "read".to_string())?;

    // Concurrent truncation to <= offset leaves nothing to read for a non-empty range.
    if buf.is_empty() {
        return Err("read".into());
    }

    if offset == 0 && size <= FULL_READ_LIMIT {
        if let Some((encoding, prefix)) = encoding_rs::Encoding::for_bom(&buf) {
            let (text, invalid) = encoding.decode_without_bom_handling(&buf[prefix..]);
            if invalid || text.contains('\0') {
                return Err("binary".into());
            }
            return Ok(Preview {
                plain: has_long_line(&text),
                text: text.into_owned(),
                size,
                next_offset: None,
            });
        }
    }
    if buf.contains(&0) {
        return Err("binary".into());
    }

    let hit_eof = (buf.len() as u64) < read_limit || offset + (buf.len() as u64) >= size;
    let (text, next_offset) = decode_chunk(buf, offset, hit_eof)?;
    let plain = size > FULL_READ_LIMIT || has_long_line(&text);

    Ok(Preview {
        text,
        next_offset,
        size,
        plain,
    })
}

fn decode_chunk(buf: Vec<u8>, offset: u64, hit_eof: bool) -> Result<(String, Option<u64>), String> {
    match String::from_utf8(buf) {
        Ok(text) => {
            let next_offset = if hit_eof {
                None
            } else {
                Some(offset + text.len() as u64)
            };
            Ok((text, next_offset))
        }
        Err(err) => {
            let utf8_err = err.utf8_error();
            if hit_eof || utf8_err.error_len().is_some() {
                return Err("binary".into());
            }

            let valid_len = utf8_err.valid_up_to();
            if valid_len == 0 {
                return Err("binary".into());
            }

            let mut bytes = err.into_bytes();
            bytes.truncate(valid_len);
            let text = String::from_utf8(bytes).map_err(|_| "binary".to_string())?;
            Ok((text, Some(offset + valid_len as u64)))
        }
    }
}

fn has_long_line(text: &str) -> bool {
    text.lines().any(|line| line.len() > LONG_LINE_LIMIT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempFile {
        path: PathBuf,
    }

    impl TempFile {
        fn new(bytes: &[u8]) -> Self {
            let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let path = std::env::temp_dir().join(format!(
                "jance_preview_test_{}_{}_{}.tmp",
                std::process::id(),
                nanos,
                seq
            ));
            let mut f = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .expect("create temp test file");
            f.write_all(bytes).expect("write temp test file");
            f.flush().expect("flush temp test file");
            Self { path }
        }

        fn open(&self) -> File {
            File::open(&self.path).expect("open temp test file")
        }
    }

    impl Drop for TempFile {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.path);
        }
    }

    #[test]
    fn reads_utf16_and_strips_utf8_bom() {
        for input in [
            b"\xff\xfeA\x00".as_slice(),
            b"\xfe\xff\x00A",
            b"\xef\xbb\xbfA",
        ] {
            let tmp = TempFile::new(input);
            assert_eq!(read(tmp.open(), 0).unwrap().text, "A");
        }
    }

    #[test]
    fn empty_file_and_out_of_bounds() {
        let empty = TempFile::new(b"");
        let p = read(empty.open(), 0).unwrap();
        assert_eq!(
            p,
            Preview {
                text: String::new(),
                next_offset: None,
                size: 0,
                plain: false,
            }
        );
        assert_eq!(read(empty.open(), 1).unwrap_err(), "read");

        let small = TempFile::new(b"hello");
        assert_eq!(read(small.open(), 5).unwrap_err(), "read");
        assert_eq!(read(small.open(), 6).unwrap_err(), "read");
        assert_eq!(read(small.open(), u64::MAX).unwrap_err(), "read");
    }

    #[test]
    fn seeks_to_requested_offset_regardless_of_file_cursor() {
        let file = TempFile::new(b"abcdef");
        let mut handle = file.open();
        handle.seek(SeekFrom::Start(3)).unwrap();
        let p = read(handle, 0).unwrap();
        assert_eq!(p.text, "abcdef");
        assert_eq!(p.next_offset, None);
        assert!(!p.plain);
    }

    #[test]
    fn exact_one_mib_utf8_reads_at_once() {
        let mut line = "a".repeat(63);
        line.push('\n');
        let content = line.repeat((FULL_READ_LIMIT as usize) / line.len());
        assert_eq!(content.len(), FULL_READ_LIMIT as usize);

        let file = TempFile::new(content.as_bytes());
        let p = read(file.open(), 0).unwrap();
        assert_eq!(p.size, FULL_READ_LIMIT);
        assert_eq!(p.next_offset, None);
        assert!(!p.plain);
        assert_eq!(p.text, content);
    }

    #[test]
    fn long_line_sets_plain() {
        let exact = format!("{}\n", "a".repeat(LONG_LINE_LIMIT));
        let exact_file = TempFile::new(exact.as_bytes());
        let p = read(exact_file.open(), 0).unwrap();
        assert!(!p.plain);
        assert_eq!(p.next_offset, None);

        let crlf_exact = format!("{}\r\n", "a".repeat(LONG_LINE_LIMIT));
        let crlf_file = TempFile::new(crlf_exact.as_bytes());
        assert!(!read(crlf_file.open(), 0).unwrap().plain);

        let over = format!("ok\n{}\n", "a".repeat(LONG_LINE_LIMIT + 1));
        let over_file = TempFile::new(over.as_bytes());
        let p = read(over_file.open(), 0).unwrap();
        assert!(p.plain);
        assert_eq!(p.next_offset, None);
    }

    #[test]
    fn paginates_over_one_mib_preserving_utf8_boundaries() {
        let mut content = String::new();
        content.push_str(&format!("{}\n", "a".repeat(255)).repeat(1023));
        content.push_str(&format!("{}\n", "a".repeat(252)));
        // 262_141..262_145 straddles the 256 KiB boundary with a 4-byte emoji.
        content.push_str("🦀\n");
        content.push_str(&format!("{}\n", "b".repeat(255)).repeat(1023));
        content.push_str(&format!("{}\n", "b".repeat(249)));
        // 524_284..524_287 straddles the next boundary with a 3-byte character.
        content.push_str("中\n");
        content.push_str(&format!("{}\n", "c".repeat(255)).repeat(2050));
        assert!(content.len() > FULL_READ_LIMIT as usize);

        let file = TempFile::new(content.as_bytes());
        let mut collected = String::new();
        let mut offset = 0;
        let mut page_offsets = Vec::new();

        loop {
            let page = read(file.open(), offset).unwrap();
            assert!(page.plain);
            assert_eq!(page.size, content.len() as u64);
            assert!(page.text.len() <= PAGE_READ_LIMIT as usize);
            collected.push_str(&page.text);
            match page.next_offset {
                Some(next) => {
                    assert!(next > offset);
                    page_offsets.push(next);
                    offset = next;
                }
                None => break,
            }
        }

        assert_eq!(page_offsets[0], 262_141);
        assert_eq!(page_offsets[1], 524_284);
        assert_eq!(collected, content);
    }

    #[test]
    fn rejects_nul_and_invalid_utf8() {
        let nul_small = TempFile::new(b"hello\0world");
        assert_eq!(read(nul_small.open(), 0).unwrap_err(), "binary");

        let bad_utf8 = TempFile::new(b"hello\xffworld");
        assert_eq!(read(bad_utf8.open(), 0).unwrap_err(), "binary");

        let truncated_eof = TempFile::new(&[b'a', 0xE4, 0xB8]);
        assert_eq!(read(truncated_eof.open(), 0).unwrap_err(), "binary");

        let mut big_with_nul = vec![b'a'; (FULL_READ_LIMIT as usize) + 16];
        big_with_nul[(PAGE_READ_LIMIT as usize) + 10] = 0;
        let big_nul_file = TempFile::new(&big_with_nul);
        let p1 = read(big_nul_file.open(), 0).unwrap();
        assert!(p1.plain);
        let next = p1.next_offset.unwrap();
        assert_eq!(next, PAGE_READ_LIMIT);
        assert_eq!(read(big_nul_file.open(), next).unwrap_err(), "binary");

        let mut big_bad_eof = vec![b'a'; (FULL_READ_LIMIT as usize) + 2];
        big_bad_eof[FULL_READ_LIMIT as usize] = 0xE4;
        big_bad_eof[(FULL_READ_LIMIT as usize) + 1] = 0xB8;
        let big_bad_file = TempFile::new(&big_bad_eof);
        let mut offset = 0;
        let mut err = None;
        loop {
            match read(big_bad_file.open(), offset) {
                Ok(p) => match p.next_offset {
                    Some(n) => offset = n,
                    None => break,
                },
                Err(e) => {
                    err = Some(e);
                    break;
                }
            }
        }
        assert_eq!(err.as_deref(), Some("binary"));
    }
}
