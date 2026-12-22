use std::{
    fs::{File, Metadata},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use serde::Serialize;

use crate::workspace::resolve;

const PDF_MAX_BYTES: u64 = 512 * 1024 * 1024;
const OFFICE_MAX_BYTES: u64 = 32 * 1024 * 1024;
const MAX_CHUNK_BYTES: u32 = 4 * 1024 * 1024;
const PDF_HEADER_SEARCH_BYTES: usize = 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Info {
    pub size: u64,
    pub revision: String,
}

#[derive(Clone, Copy)]
enum Kind {
    Pdf,
    Office,
}

impl Kind {
    fn from_path(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?;
        if ext.eq_ignore_ascii_case("pdf") {
            Some(Self::Pdf)
        } else if ext.eq_ignore_ascii_case("docx")
            || ext.eq_ignore_ascii_case("pptx")
            || ext.eq_ignore_ascii_case("xlsx")
        {
            Some(Self::Office)
        } else {
            None
        }
    }

    fn max_bytes(self) -> u64 {
        match self {
            Self::Pdf => PDF_MAX_BYTES,
            Self::Office => OFFICE_MAX_BYTES,
        }
    }

    fn magic_limit(self) -> usize {
        match self {
            Self::Pdf => PDF_HEADER_SEARCH_BYTES,
            Self::Office => 4,
        }
    }

    fn matches_magic(self, header: &[u8]) -> bool {
        match self {
            Self::Pdf => header.windows(5).any(|window| window == b"%PDF-"),
            Self::Office => {
                header.starts_with(b"PK\x03\x04")
                    || header.starts_with(b"PK\x05\x06")
                    || header.starts_with(b"PK\x07\x08")
            }
        }
    }
}

struct Document {
    resolved: PathBuf,
    file: File,
    info: Info,
}

pub fn inspect(root: &Path, path: &str) -> Result<Info, String> {
    Ok(open_validated(root, path)?.info)
}

pub fn read(
    root: &Path,
    path: &str,
    revision: &str,
    offset: u64,
    length: u32,
) -> Result<Vec<u8>, String> {
    if length == 0 || length > MAX_CHUNK_BYTES {
        return Err("read".into());
    }
    let end = offset.checked_add(u64::from(length)).ok_or("read")?;

    let mut doc = open_validated(root, path)?;
    if doc.info.revision != revision {
        return Err("changed".into());
    }
    if end > doc.info.size {
        return Err("read".into());
    }

    doc.file.seek(SeekFrom::Start(offset)).map_err(|_| "read")?;
    let mut buf = vec![0u8; usize::try_from(length).map_err(|_| "read")?];
    if let Err(err) = doc.file.read_exact(&mut buf) {
        if err.kind() == std::io::ErrorKind::UnexpectedEof {
            verify_unchanged(root, path, &doc.resolved, &doc.file, revision)?;
        }
        return Err("read".into());
    }
    verify_unchanged(root, path, &doc.resolved, &doc.file, revision)?;
    Ok(buf)
}

fn open_validated(root: &Path, path: &str) -> Result<Document, String> {
    let resolved = resolve(root, path)?;
    if !resolved.is_file() {
        return Err("read".into());
    }
    let kind = Kind::from_path(&resolved).ok_or_else(|| "unsupported".to_string())?;
    let mut file = File::open(&resolved).map_err(|_| "read")?;
    let meta = file.metadata().map_err(|_| "read")?;
    if !meta.is_file() {
        return Err("read".into());
    }
    let size = meta.len();
    if size > kind.max_bytes() {
        return Err("documentLarge".into());
    }
    check_magic(&mut file, kind)?;
    let revision = file_revision(&file, &meta)?;
    Ok(Document {
        resolved,
        file,
        info: Info { size, revision },
    })
}

fn check_magic(file: &mut File, kind: Kind) -> Result<(), String> {
    let mut buf = [0u8; PDF_HEADER_SEARCH_BYTES];
    let limit = kind.magic_limit();
    let mut len = 0;
    while len < limit {
        match file.read(&mut buf[len..limit]) {
            Ok(0) => break,
            Ok(n) => len += n,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err("read".into()),
        }
    }
    if !kind.matches_magic(&buf[..len]) {
        return Err("unsupported".into());
    }
    Ok(())
}

pub(super) fn file_revision(_file: &File, meta: &Metadata) -> Result<String, String> {
    let modified = meta.modified().map_err(|_| "read")?;
    let (sign, dur) = match modified.duration_since(UNIX_EPOCH) {
        Ok(d) => ("", d),
        Err(e) => ("-", e.duration()),
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(format!(
            "{}:{sign}{}:{}:{}:{}",
            meta.len(),
            dur.as_secs(),
            dur.subsec_nanos(),
            meta.dev(),
            meta.ino()
        ))
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // The borrowed file keeps the handle valid while Windows fills info.
        if unsafe { GetFileInformationByHandle(_file.as_raw_handle(), &mut info) } == 0 {
            return Err("read".into());
        }
        Ok(format!(
            "{}:{sign}{}:{}:{}:{}:{}",
            meta.len(),
            dur.as_secs(),
            dur.subsec_nanos(),
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow
        ))
    }
    #[cfg(not(any(unix, windows)))]
    {
        Ok(format!(
            "{}:{sign}{}:{}",
            meta.len(),
            dur.as_secs(),
            dur.subsec_nanos()
        ))
    }
}

fn verify_unchanged(
    root: &Path,
    path: &str,
    resolved: &Path,
    file: &File,
    expected_revision: &str,
) -> Result<(), String> {
    let fd_meta = file.metadata().map_err(|_| "read")?;
    if !fd_meta.is_file() || file_revision(file, &fd_meta)? != expected_revision {
        return Err("changed".into());
    }
    let current = resolve(root, path).map_err(|_| "changed".to_string())?;
    if current != resolved {
        return Err("changed".into());
    }
    #[cfg(windows)]
    let current_file = File::open(&current).map_err(|_| "changed")?;
    #[cfg(windows)]
    let (file, path_meta) = (
        &current_file,
        current_file.metadata().map_err(|_| "changed")?,
    );
    #[cfg(not(windows))]
    let path_meta = std::fs::metadata(&current).map_err(|_| "changed")?;
    if !path_meta.is_file() || file_revision(file, &path_meta)? != expected_revision {
        return Err("changed".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs::{self, File, OpenOptions},
        io::Write,
        path::PathBuf,
        time::Duration,
    };

    fn temp_root() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        (dir, root)
    }

    #[test]
    fn inspects_and_reads_pdf_and_office_slices() {
        let (_dir, root) = temp_root();
        fs::create_dir(root.join("nested")).unwrap();

        let mut offset_pdf = vec![b' '; 1019];
        offset_pdf.extend_from_slice(b"%PDF-2.0\nhello-world");
        fs::write(root.join("nested/Report.PDF"), &offset_pdf).unwrap();

        let info = inspect(&root, "nested/Report.PDF").unwrap();
        assert_eq!(info.size, offset_pdf.len() as u64);
        assert!(!info.revision.is_empty());
        let json = serde_json::to_value(&info).unwrap();
        assert_eq!(json["size"], info.size);
        assert_eq!(json["revision"], info.revision);
        assert_eq!(
            read(&root, "nested/Report.PDF", &info.revision, 1019, 9).unwrap(),
            b"%PDF-2.0\n"
        );
        assert_eq!(
            read(
                &root,
                "nested/Report.PDF",
                &info.revision,
                0,
                offset_pdf.len() as u32,
            )
            .unwrap(),
            offset_pdf
        );

        let mut big_pdf = b"%PDF-1.7\n".to_vec();
        big_pdf.resize((MAX_CHUNK_BYTES as usize) + 16, b'a');
        fs::write(root.join("chunk.pdf"), &big_pdf).unwrap();
        let chunk_info = inspect(&root, "chunk.pdf").unwrap();
        assert_eq!(
            read(&root, "chunk.pdf", &chunk_info.revision, 0, MAX_CHUNK_BYTES).unwrap(),
            big_pdf[..MAX_CHUNK_BYTES as usize]
        );
        assert_eq!(
            read(
                &root,
                "chunk.pdf",
                &chunk_info.revision,
                MAX_CHUNK_BYTES as u64,
                16,
            )
            .unwrap(),
            big_pdf[MAX_CHUNK_BYTES as usize..]
        );

        for (name, header) in [
            ("doc.docx", b"PK\x03\x04docx-payload".as_slice()),
            ("deck.pptx", b"PK\x05\x06pptx-empty".as_slice()),
            ("sheet.XLSX", b"PK\x07\x08xlsx-span".as_slice()),
        ] {
            fs::write(root.join(name), header).unwrap();
            let office = inspect(&root, name).unwrap();
            assert_eq!(office.size, header.len() as u64);
            assert_eq!(
                read(&root, name, &office.revision, 2, (header.len() - 2) as u32).unwrap(),
                &header[2..]
            );
        }

        let single_root = root.join("nested/Report.PDF");
        let single_info = inspect(&single_root, "Report.PDF").unwrap();
        assert_eq!(single_info, info);
        assert_eq!(
            read(&single_root, "Report.PDF", &single_info.revision, 1028, 11).unwrap(),
            b"hello-world"
        );
    }

    #[test]
    fn rejects_invalid_slices_paths_and_bounds() {
        let (_dir, root) = temp_root();
        fs::create_dir(root.join("dir.pdf")).unwrap();
        fs::write(root.join("a.pdf"), b"%PDF-1.7\nabcdef").unwrap();
        let info = inspect(&root, "a.pdf").unwrap();

        assert_eq!(
            read(&root, "a.pdf", &info.revision, 0, 0).unwrap_err(),
            "read"
        );
        assert_eq!(
            read(&root, "a.pdf", &info.revision, 0, MAX_CHUNK_BYTES + 1).unwrap_err(),
            "read"
        );
        assert_eq!(
            read(&root, "a.pdf", &info.revision, u64::MAX, 1).unwrap_err(),
            "read"
        );
        assert_eq!(
            read(&root, "a.pdf", &info.revision, u64::MAX - 2, 4).unwrap_err(),
            "read"
        );
        assert_eq!(
            read(&root, "a.pdf", &info.revision, info.size, 1).unwrap_err(),
            "read"
        );
        assert_eq!(
            read(&root, "a.pdf", &info.revision, info.size - 1, 2).unwrap_err(),
            "read"
        );
        assert_eq!(
            read(&root, "a.pdf", &info.revision, 0, (info.size as u32) + 1).unwrap_err(),
            "read"
        );

        for bad_path in ["", "missing.pdf", "dir.pdf", "../a.pdf"] {
            assert_eq!(inspect(&root, bad_path).unwrap_err(), "read", "{bad_path}");
            assert_eq!(
                read(&root, bad_path, &info.revision, 0, 1).unwrap_err(),
                "read",
                "{bad_path}"
            );
        }

        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            let outside_pdf = outside.path().join("secret.pdf");
            fs::write(&outside_pdf, b"%PDF-1.7\nsecret").unwrap();
            std::os::unix::fs::symlink(&outside_pdf, root.join("escape.pdf")).unwrap();
            assert_eq!(inspect(&root, "escape.pdf").unwrap_err(), "read");
            assert_eq!(read(&root, "escape.pdf", "x", 0, 1).unwrap_err(), "read");
        }
    }

    #[test]
    fn rejects_unsupported_extensions_and_signatures() {
        let (_dir, root) = temp_root();

        let mut straddling_pdf = vec![b' '; 1020];
        straddling_pdf.extend_from_slice(b"%PDF-1.7\n");

        let cases: &[(&str, &[u8])] = &[
            ("note.txt", b"%PDF-1.7\ntext"),
            ("legacy.doc", b"PK\x03\x04old"),
            ("archive.zip", b"PK\x03\x04zip"),
            ("noext", b"%PDF-1.7\n"),
            ("empty.pdf", b""),
            ("short.pdf", b"%PDF"),
            ("plain.pdf", b"not a pdf"),
            ("zip.pdf", b"PK\x03\x04notpdf"),
            ("late.pdf", &straddling_pdf),
            ("empty.docx", b""),
            ("short.docx", b"PK\x03"),
            ("pdf.docx", b"%PDF-1.7\n"),
            ("ole.xlsx", b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1"),
            ("cd.pptx", b"PK\x01\x02central"),
        ];

        for (name, bytes) in cases {
            fs::write(root.join(name), bytes).unwrap();
            assert_eq!(inspect(&root, name).unwrap_err(), "unsupported", "{name}");
            assert_eq!(
                read(&root, name, "rev", 0, 1).unwrap_err(),
                "unsupported",
                "{name}"
            );
        }
    }

    #[test]
    fn enforces_document_size_limits() {
        let (_dir, root) = temp_root();

        let mut exact_pdf = File::create(root.join("exact.pdf")).unwrap();
        exact_pdf.write_all(b"%PDF-1.7\n").unwrap();
        exact_pdf.set_len(PDF_MAX_BYTES).unwrap();
        drop(exact_pdf);
        let pdf_info = inspect(&root, "exact.pdf").unwrap();
        assert_eq!(pdf_info.size, PDF_MAX_BYTES);
        assert_eq!(
            read(&root, "exact.pdf", &pdf_info.revision, PDF_MAX_BYTES - 4, 4).unwrap(),
            [0, 0, 0, 0]
        );

        let mut over_pdf = File::create(root.join("over.pdf")).unwrap();
        over_pdf.write_all(b"%PDF-1.7\n").unwrap();
        over_pdf.set_len(PDF_MAX_BYTES + 1).unwrap();
        drop(over_pdf);
        assert_eq!(inspect(&root, "over.pdf").unwrap_err(), "documentLarge");
        assert_eq!(
            read(&root, "over.pdf", "rev", 0, 1).unwrap_err(),
            "documentLarge"
        );

        let mut exact_office = File::create(root.join("exact.docx")).unwrap();
        exact_office.write_all(b"PK\x03\x04").unwrap();
        exact_office.set_len(OFFICE_MAX_BYTES).unwrap();
        drop(exact_office);
        let office_info = inspect(&root, "exact.docx").unwrap();
        assert_eq!(office_info.size, OFFICE_MAX_BYTES);
        assert_eq!(
            read(
                &root,
                "exact.docx",
                &office_info.revision,
                OFFICE_MAX_BYTES - 4,
                4,
            )
            .unwrap(),
            [0, 0, 0, 0]
        );

        for name in ["over.docx", "over.pptx", "over.xlsx"] {
            let mut over_office = File::create(root.join(name)).unwrap();
            over_office.write_all(b"PK\x03\x04").unwrap();
            over_office.set_len(OFFICE_MAX_BYTES + 1).unwrap();
            drop(over_office);
            assert_eq!(inspect(&root, name).unwrap_err(), "documentLarge", "{name}");
            assert_eq!(
                read(&root, name, "rev", 0, 1).unwrap_err(),
                "documentLarge",
                "{name}"
            );
        }

        let over_txt = File::create(root.join("over.txt")).unwrap();
        over_txt.set_len(PDF_MAX_BYTES + 1).unwrap();
        drop(over_txt);
        assert_eq!(inspect(&root, "over.txt").unwrap_err(), "unsupported");
    }

    #[test]
    fn rejects_stale_and_conflicting_revisions() {
        let (_dir, root) = temp_root();
        let file_path = root.join("doc.pdf");
        let t1 = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let t2 = UNIX_EPOCH + Duration::from_secs(1_700_000_001);

        fs::write(&file_path, b"%PDF-1.7\n1234567890").unwrap();
        OpenOptions::new()
            .write(true)
            .open(&file_path)
            .unwrap()
            .set_modified(t1)
            .unwrap();
        let info_v1 = inspect(&root, "doc.pdf").unwrap();

        assert_eq!(
            read(&root, "doc.pdf", "stale-rev", 0, 4).unwrap_err(),
            "changed"
        );

        fs::write(&file_path, b"%PDF-1.7\n0987654321").unwrap();
        OpenOptions::new()
            .write(true)
            .open(&file_path)
            .unwrap()
            .set_modified(t2)
            .unwrap();
        assert_eq!(
            read(&root, "doc.pdf", &info_v1.revision, 0, 4).unwrap_err(),
            "changed"
        );
        let info_v2 = inspect(&root, "doc.pdf").unwrap();
        assert_ne!(info_v2.revision, info_v1.revision);

        fs::write(&file_path, b"%PDF-1.7\n").unwrap();
        assert_eq!(
            read(&root, "doc.pdf", &info_v2.revision, 10, 4).unwrap_err(),
            "changed"
        );
        assert_eq!(inspect(&root, "doc.pdf").unwrap().size, 9);

        #[cfg(any(unix, windows))]
        {
            OpenOptions::new()
                .write(true)
                .open(&file_path)
                .unwrap()
                .set_modified(t1)
                .unwrap();
            let info_t1 = inspect(&root, "doc.pdf").unwrap();
            let replacement = root.join("replacement.pdf");
            fs::write(&replacement, b"%PDF-1.7\n").unwrap();
            OpenOptions::new()
                .write(true)
                .open(&replacement)
                .unwrap()
                .set_modified(t1)
                .unwrap();
            fs::rename(&replacement, &file_path).unwrap();
            assert_eq!(
                read(&root, "doc.pdf", &info_t1.revision, 0, 4).unwrap_err(),
                "changed"
            );
        }
    }
}
