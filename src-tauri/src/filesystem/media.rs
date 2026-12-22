use super::document::file_revision;
use crate::{
    windows,
    workspace::{resolve, Workspace},
};
use http_range::HttpRange;
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    sync::{Arc, Mutex},
};
use tauri::{
    http::{header::*, Method, Request, Response, StatusCode},
    Manager, UriSchemeContext, UriSchemeResponder, WebviewWindow, Wry,
};

const CHUNK: u64 = 2 * 1024 * 1024;
type Reply = Response<Vec<u8>>;

// Never expose a filesystem URL. Each player gets a fresh handle in its own
// workspace, pinned to the file opened after permission and type checks.
struct Stream {
    file: Mutex<File>,
    mime: &'static str,
    revision: String,
    size: u64,
}

#[derive(Default)]
pub struct Streams(Mutex<HashMap<String, Arc<Stream>>>);

#[derive(serde::Serialize)]
pub struct Source {
    token: String,
    revision: String,
}

impl Streams {
    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }

    fn register(&self, id: u64, stream: Stream) -> Result<Source, String> {
        let mut streams = self.0.lock().unwrap();
        if streams.len() >= 16 {
            return Err("read".into());
        }
        let token = format!("{}-{}", id, uuid::Uuid::new_v4());
        let revision = stream.revision.clone();
        streams.insert(token.clone(), Arc::new(stream));
        Ok(Source { token, revision })
    }

    fn get(&self, token: &str) -> Option<Arc<Stream>> {
        self.0.lock().unwrap().get(token).cloned()
    }

    fn remove(&self, token: &str) {
        self.0.lock().unwrap().remove(token);
    }
}

fn open(ws: &Workspace, id: u64, path: &str) -> Result<Source, String> {
    let (root, key) = ws.file_root(id, path)?;
    let resolved = resolve(&root, &key)?;
    if !resolved.is_file() {
        return Err("read".into());
    }
    let mut file = File::open(resolved).map_err(|_| "read")?;
    let meta = file.metadata().map_err(|_| "read")?;
    if !meta.is_file() {
        return Err("read".into());
    }
    let mut header = vec![0; meta.len().min(8192) as usize];
    file.read_exact(&mut header).map_err(|_| "read")?;
    let kind = infer::get(&header).ok_or("unsupported")?;
    let mime = match kind.mime_type() {
        "audio/x-wav" => "audio/wav",
        "audio/x-flac" => "audio/flac",
        "audio/m4a" => "audio/mp4",
        "audio/opus" => "audio/ogg",
        "video/x-m4v" => "video/mp4",
        "video/mp4" if path.to_ascii_lowercase().ends_with(".m4a") => "audio/mp4",
        mime if mime.starts_with("audio/") || mime.starts_with("video/") => mime,
        _ => return Err("unsupported".into()),
    };
    ws.streams.register(
        id,
        Stream {
            revision: file_revision(&file, &meta)?,
            file: Mutex::new(file),
            size: meta.len(),
            mime,
        },
    )
}

#[tauri::command]
pub async fn open_media(window: WebviewWindow, id: u64, path: String) -> Result<Source, String> {
    let ws = windows::workspace(&window, id)?;
    tauri::async_runtime::spawn_blocking(move || open(&ws, id, &path))
        .await
        .map_err(|_| "read")?
}

#[tauri::command]
pub fn close_media(window: WebviewWindow, id: u64, token: String) {
    if let Ok(ws) = windows::workspace(&window, id) {
        ws.streams.remove(&token);
    }
}

fn empty(status: StatusCode) -> Reply {
    Response::builder().status(status).body(vec![]).unwrap()
}

fn response(stream: &Stream, request: &Request<Vec<u8>>) -> Reply {
    let size = stream.size;
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        return empty(StatusCode::METHOD_NOT_ALLOWED);
    }
    let mut reply = Response::builder()
        .header(CONTENT_TYPE, stream.mime)
        .header(ACCEPT_RANGES, "bytes")
        .header(CACHE_CONTROL, "no-store")
        .header(X_CONTENT_TYPE_OPTIONS, "nosniff");
    if request.method() == Method::HEAD {
        return reply.header(CONTENT_LENGTH, size).body(vec![]).unwrap();
    }
    let header = request.headers().get(RANGE);
    let (start, len) = if let Some(range) = header {
        let parsed = HttpRange::parse_bytes(range.as_bytes(), size).unwrap_or_default();
        let [range] = parsed.as_slice() else {
            return reply
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(CONTENT_RANGE, format!("bytes */{size}"))
                .body(vec![])
                .unwrap();
        };
        (range.start, range.length.min(CHUNK))
    } else {
        (0, size.min(CHUNK))
    };
    if header.is_some() || len != size {
        let end = start + len - 1;
        reply = reply
            .status(StatusCode::PARTIAL_CONTENT)
            .header(CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    }
    let mut file = stream.file.lock().unwrap();
    if file
        .metadata()
        .ok()
        .and_then(|m| file_revision(&file, &m).ok())
        .as_ref()
        != Some(&stream.revision)
    {
        return empty(StatusCode::GONE);
    }
    let mut data = vec![0; len as usize];
    if file
        .seek(SeekFrom::Start(start))
        .and_then(|_| file.read_exact(&mut data))
        .is_err()
    {
        return empty(StatusCode::GONE);
    }
    reply.header(CONTENT_LENGTH, len).body(data).unwrap()
}

pub fn serve(ctx: UriSchemeContext<'_, Wry>, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let token = req.uri().path().trim_start_matches('/');
    let stream = token
        .split_once('-')
        .and_then(|(id, _)| id.parse().ok())
        .and_then(|id| {
            ctx.app_handle()
                .state::<windows::Windows>()
                .get(ctx.webview_label())
                .get(id)
                .ok()
        })
        .and_then(|ws| ws.streams.get(token));
    let Some(stream) = stream else {
        responder.respond(empty(StatusCode::NOT_FOUND));
        return;
    };
    tauri::async_runtime::spawn_blocking(move || responder.respond(response(&stream, &req)));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const BYTES: &[u8] = b"RIFF....WAVEfmt ....data01234567";

    fn fixture() -> (tempfile::TempDir, Workspace, u64) {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("demo.wav"), BYTES).unwrap();
        let ws = Workspace::default();
        let id = ws.select(root.path().into()).unwrap().id;
        (root, ws, id)
    }

    fn request(stream: &Stream, method: Method, range: Option<&str>) -> Reply {
        let mut builder = Request::builder().method(method);
        if let Some(range) = range {
            builder = builder.header(RANGE, range);
        }
        response(stream, &builder.body(vec![]).unwrap())
    }

    #[test]
    fn media_ranges_support_seeking_and_reject_invalid_requests() {
        let (_root, ws, id) = fixture();
        let source = open(&ws, id, "demo.wav").unwrap();
        let stream = ws.streams.get(&source.token).unwrap();
        let head = request(&stream, Method::HEAD, None);
        assert_eq!(head.status(), StatusCode::OK);
        assert_eq!(head.headers()[CONTENT_LENGTH], BYTES.len().to_string());
        assert_eq!(head.headers()[CONTENT_TYPE], "audio/wav");
        assert_eq!(head.headers()[ACCEPT_RANGES], "bytes");
        assert!(head.body().is_empty());
        let part = request(&stream, Method::GET, Some("bytes=8-11"));
        assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            part.headers()[CONTENT_RANGE],
            format!("bytes 8-11/{}", BYTES.len())
        );
        assert_eq!(part.body(), b"WAVE");
        assert_eq!(
            request(&stream, Method::GET, Some("bytes=-4")).body(),
            b"4567"
        );
        assert_eq!(request(&stream, Method::GET, None).body(), BYTES);
        for range in [
            "bytes=999-",
            "bytes=5-1",
            "bytes=-0",
            "bytes=0-1,4-5",
            "bad",
        ] {
            let reply = request(&stream, Method::GET, Some(range));
            assert_eq!(reply.status(), StatusCode::RANGE_NOT_SATISFIABLE);
            assert_eq!(
                reply.headers()[CONTENT_RANGE],
                format!("bytes */{}", BYTES.len())
            );
            assert!(reply.body().is_empty());
        }
        assert_eq!(
            request(&stream, Method::POST, None).status(),
            StatusCode::METHOD_NOT_ALLOWED
        );
    }

    #[test]
    fn large_media_is_bounded_and_in_place_changes_stop_the_stream() {
        let (root, ws, id) = fixture();
        let file = File::options()
            .write(true)
            .open(root.path().join("demo.wav"))
            .unwrap();
        file.set_len(CHUNK + 1024).unwrap();
        let source = open(&ws, id, "demo.wav").unwrap();
        let stream = ws.streams.get(&source.token).unwrap();
        for range in [None, Some("bytes=4-")] {
            let reply = request(&stream, Method::GET, range);
            assert_eq!(reply.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(reply.body().len() as u64, CHUNK);
        }
        let tail = request(&stream, Method::GET, Some(&format!("bytes={CHUNK}-")));
        assert_eq!(tail.body().len(), 1024);
        file.set_len(0).unwrap();
        assert_eq!(
            request(&stream, Method::GET, None).status(),
            StatusCode::GONE
        );
    }

    #[test]
    fn media_handles_are_scoped_revocable_and_require_real_media() {
        let (root, ws, id) = fixture();
        fs::write(root.path().join("fake.mp4"), b"not a video").unwrap();
        assert!(open(&ws, id, "fake.mp4").is_err());
        assert!(open(&ws, id, "../demo.wav").is_err());
        assert!(open(&ws, id + 1, "demo.wav").is_err());
        let first = open(&ws, id, "demo.wav").unwrap();
        let second = open(&ws, id, "demo.wav").unwrap();
        assert_ne!(first.token, second.token);
        assert!(!first.token.contains("demo"));
        assert!(Workspace::default().streams.get(&first.token).is_none());
        ws.streams.remove(&first.token);
        assert!(ws.streams.get(&first.token).is_none());
        assert!(ws.streams.get(&second.token).is_some());
        ws.select(root.path().into()).unwrap();
        assert!(ws.streams.get(&second.token).is_none());
    }
}
