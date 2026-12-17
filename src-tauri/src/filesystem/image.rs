use std::{fs::File, io::Read, path::Path};

use crate::workspace::resolve;

const MAX_IMAGE_BYTES: usize = 16 * 1024 * 1024;

/// Reads a bounded raster image. WebView codec support varies by platform.
pub fn read(root: &Path, path: &str) -> Result<Vec<u8>, String> {
    let resolved = resolve(root, path)?;
    if !resolved.is_file() {
        return Err("read".into());
    }

    let file = File::open(&resolved).map_err(|_| "read")?;
    let metadata = file.metadata().map_err(|_| "read")?;
    if !metadata.is_file() {
        return Err("read".into());
    }
    if metadata.len() > MAX_IMAGE_BYTES as u64 {
        return Err("imageLarge".into());
    }

    let mut bytes = Vec::with_capacity((metadata.len() as usize).saturating_add(1));
    file.take((MAX_IMAGE_BYTES as u64) + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "read")?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("imageLarge".into());
    }
    if !is_supported_image(&bytes) {
        return Err("binary".into());
    }

    Ok(bytes)
}

fn is_supported_image(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(&[0xFF, 0xD8, 0xFF])
        || bytes.starts_with(b"GIF87a")
        || bytes.starts_with(b"GIF89a")
        || (bytes.get(0..4) == Some(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"))
        || (bytes.len() >= 16
            && infer::get(&bytes[..bytes.len().min(8192)]).is_some_and(|kind| {
                matches!(
                    kind.extension(),
                    "bmp" | "tif" | "tiff" | "avif" | "heic" | "heif" | "ico"
                )
            }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::io::Write;
    use std::path::PathBuf;

    fn temp_root() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        (dir, root)
    }

    #[test]
    fn reads_supported_magic_formats() {
        let (_dir, root) = temp_root();
        let samples: &[(&str, &[u8])] = &[
            ("pic.png", b"\x89PNG\r\n\x1a\npayload"),
            ("pic.jpg", &[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]),
            ("anim87.gif", b"GIF87adata"),
            ("anim89.gif", b"GIF89adata"),
            ("pic.webp", b"RIFF\x0c\x00\x00\x00WEBPVP8 "),
            ("nested/no_ext", b"\x89PNG\r\n\x1a\nraw"),
        ];

        fs::create_dir(root.join("nested")).unwrap();
        for (rel, content) in samples {
            fs::write(root.join(rel), content).unwrap();
            assert_eq!(read(&root, rel).unwrap(), *content);
        }
    }

    #[test]
    fn rejects_svg_and_unsupported_formats_as_binary() {
        let (_dir, root) = temp_root();
        let rejected: &[(&str, &[u8])] = &[
            ("icon.svg", b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>"),
            ("xml.svg", b"<?xml version=\"1.0\"?><svg></svg>"),
            ("bom.svg", b"\xEF\xBB\xBF<svg></svg>"),
            (
                "disguised.png",
                b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
            ),
            ("empty.png", b""),
            ("text.txt", b"hello"),
            ("short_png.png", b"\x89PNG\r\n\x1a"),
            ("short_jpg.jpg", &[0xFF, 0xD8]),
            ("bad_jpg.jpg", &[0xFF, 0xD8, 0x00, 0x00]),
            ("bad_gif.gif", b"GIF88a1234"),
            ("wav_riff.webp", b"RIFF\x04\x00\x00\x00WAVE"),
            ("short_webp.webp", b"RIFF\x04\x00\x00\x00WEB"),
            ("bmp.bmp", b"BM\x00\x00\x00\x00"),
        ];

        for (rel, content) in rejected {
            fs::write(root.join(rel), content).unwrap();
            assert_eq!(read(&root, rel).unwrap_err(), "binary", "case {rel}");
        }
    }

    #[test]
    fn enforces_sixteen_mib_limit() {
        let (_dir, root) = temp_root();

        let mut exact = File::create(root.join("exact.png")).unwrap();
        exact.write_all(b"\x89PNG\r\n\x1a\n").unwrap();
        exact.set_len(MAX_IMAGE_BYTES as u64).unwrap();
        drop(exact);
        let data = read(&root, "exact.png").unwrap();
        assert_eq!(data.len(), MAX_IMAGE_BYTES);
        assert!(data.starts_with(b"\x89PNG\r\n\x1a\n"));

        let mut over = File::create(root.join("over.png")).unwrap();
        over.write_all(b"\x89PNG\r\n\x1a\n").unwrap();
        over.set_len((MAX_IMAGE_BYTES as u64) + 1).unwrap();
        drop(over);
        assert_eq!(read(&root, "over.png").unwrap_err(), "imageLarge");

        let over_bin = File::create(root.join("over.bin")).unwrap();
        over_bin.set_len((MAX_IMAGE_BYTES as u64) + 1).unwrap();
        drop(over_bin);
        assert_eq!(read(&root, "over.bin").unwrap_err(), "imageLarge");
    }

    #[test]
    fn rejects_invalid_paths_directories_and_escapes() {
        let (_dir, root) = temp_root();
        fs::create_dir(root.join("dir")).unwrap();
        fs::write(root.join("valid.png"), b"\x89PNG\r\n\x1a\nok").unwrap();

        assert_eq!(read(&root, "").unwrap_err(), "read");
        assert_eq!(read(&root, "missing.png").unwrap_err(), "read");
        assert_eq!(read(&root, "dir").unwrap_err(), "read");
        assert_eq!(read(&root, "../escape.png").unwrap_err(), "read");
        assert_eq!(
            read(&root, root.join("valid.png").to_str().unwrap()).unwrap_err(),
            "read"
        );

        #[cfg(unix)]
        {
            let outside_dir = tempfile::tempdir().unwrap();
            let outside_file = outside_dir.path().join("outside.png");
            fs::write(&outside_file, b"\x89PNG\r\n\x1a\noutside").unwrap();
            std::os::unix::fs::symlink(&outside_file, root.join("escape.png")).unwrap();
            assert_eq!(read(&root, "escape.png").unwrap_err(), "read");

            std::os::unix::fs::symlink(root.join("valid.png"), root.join("link.png")).unwrap();
            assert_eq!(read(&root, "link.png").unwrap(), b"\x89PNG\r\n\x1a\nok");
        }
    }
}
