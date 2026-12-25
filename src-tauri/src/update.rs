use crate::updater::{self, AssetKind};
use serde::Deserialize;
use serde::Serialize;
use std::sync::Arc;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

const REPO: &str = "Hxgh/jance";
const MANIFEST_URL: &str = "https://github.com/Hxgh/jance/releases/latest/download/latest.json";
const API_URL: &str = "https://api.github.com/repos/Hxgh/jance/releases/latest";
const RELEASES_PREFIX: &str = "https://github.com/Hxgh/jance/releases/tag/";
const RELEASES_LATEST_URL: &str = "https://github.com/Hxgh/jance/releases/latest";
const MAX_RESPONSE_BYTES: usize = 1024 * 1024;
const MAX_REDIRECTS: usize = 5;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum UpdateCheckResult {
    UpToDate {
        current: String,
    },
    Available {
        version: String,
        current: String,
        notes: String,
        pub_date: Option<String>,
        asset_name: String,
        release_url: String,
    },
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
    tag: Option<String>,
    pub_date: Option<String>,
    notes: Option<String>,
    url: Option<String>,
    platforms: std::collections::BTreeMap<String, ManifestPlatform>,
}

#[derive(Deserialize)]
struct ManifestPlatform {
    url: String,
    sha256: String,
}

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    published_at: Option<String>,
    body: Option<String>,
    html_url: Option<String>,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

#[derive(Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
}

#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> Result<UpdateCheckResult, String> {
    let current = app.package_info().version.to_string();
    let client = build_client(&current)?;
    let (os, arch) = (std::env::consts::OS, std::env::consts::ARCH);
    let prefer_signed = current_bundle_is_signed();

    let last_err = match fetch_text(&client, MANIFEST_URL).await {
        Ok(body) => match resolve_from_manifest(&body, &current, os, arch, prefer_signed) {
            Ok(Some(result)) => return Ok(result),
            Ok(None) => "missing_platform_asset".to_owned(),
            Err(err) => err,
        },
        Err(err) => err,
    };

    match fetch_text(&client, API_URL).await {
        Ok(body) => match resolve_from_api(&body, &current, os, arch, prefer_signed) {
            Ok(Some(result)) => Ok(result),
            Ok(None) => Err(last_err),
            Err(err) => Err(err),
        },
        Err(_) => Err(last_err),
    }
}

#[tauri::command]
pub fn open_release_page(app: AppHandle, url: Option<String>) -> Result<(), String> {
    let target = match url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) if is_allowed_release_page_url(raw) => raw,
        Some(_) => return Err("unsupported".into()),
        None => RELEASES_LATEST_URL,
    };
    app.opener()
        .open_url(target, None::<&str>)
        .map_err(|_| "openError".into())
}

fn is_allowed_release_page_url(raw: &str) -> bool {
    if !updater::is_allowed_github_url(raw) {
        return false;
    }
    if raw == RELEASES_LATEST_URL {
        return true;
    }
    let Some(tag) = raw.strip_prefix(RELEASES_PREFIX) else {
        return false;
    };
    !tag.is_empty()
        && tag
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'+'))
}

fn cached_tls_config() -> Result<rustls::ClientConfig, String> {
    static TLS: OnceLock<Result<rustls::ClientConfig, String>> = OnceLock::new();
    TLS.get_or_init(|| {
        let mut roots = rustls::RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        let native = rustls_native_certs::load_native_certs();
        let _ = roots.add_parsable_certificates(native.certs);
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("TLS config error: {e}"))
            .map(|b| b.with_root_certificates(roots).with_no_client_auth())
    })
    .clone()
}

fn build_client(version: &str) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .use_preconfigured_tls(cached_tls_config()?)
        .user_agent(format!("jance-update-check/{version}"))
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

async fn fetch_text(client: &reqwest::Client, initial_url: &str) -> Result<String, String> {
    let mut url = initial_url.to_owned();
    for _ in 0..=MAX_REDIRECTS {
        if !updater::is_allowed_github_url(&url) {
            return Err("disallowed_url".to_owned());
        }
        let mut resp = client
            .get(&url)
            .header(
                reqwest::header::ACCEPT,
                "application/vnd.github+json, application/json",
            )
            .send()
            .await
            .map_err(|e| format!("network: {e}"))?;
        if resp.status().is_redirection() {
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "invalid_redirect".to_owned())?;
            let next = reqwest::Url::parse(&url)
                .and_then(|base| base.join(location))
                .map_err(|_| "invalid_redirect".to_owned())?;
            url = next.into();
            continue;
        }
        if !resp.status().is_success() {
            return Err(format!("http_{}", resp.status().as_u16()));
        }
        if resp
            .content_length()
            .is_some_and(|len| len > MAX_RESPONSE_BYTES as u64)
        {
            return Err("response_too_large".to_owned());
        }
        let mut buf = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(|e| format!("read: {e}"))? {
            if buf.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
                return Err("response_too_large".to_owned());
            }
            buf.extend_from_slice(&chunk);
        }
        return String::from_utf8(buf).map_err(|_| "invalid_utf8".to_owned());
    }
    Err("too_many_redirects".to_owned())
}

fn manifest_keys(os: &str, arch: &str, prefer_signed: Option<bool>) -> &'static [&'static str] {
    match (os, arch, prefer_signed) {
        ("macos", "aarch64", Some(true)) => &["darwin-aarch64-dmg", "darwin-aarch64"],
        ("macos", "aarch64", _) => &[
            "darwin-aarch64-unsigned-dmg",
            "darwin-aarch64-dmg",
            "darwin-aarch64-unsigned",
            "darwin-aarch64",
        ],
        ("windows", "x86_64", _) => &[
            "windows-x86_64",
            "windows-x86_64-nsis",
            "windows-x86_64-msi",
        ],
        _ => &[],
    }
}

fn asset_name_from_url(raw: &str) -> Option<String> {
    let base = raw.split(['?', '#']).next()?;
    let name = base.rsplit('/').next()?;
    (!name.is_empty()).then(|| name.to_owned())
}

fn is_kind_supported(kind: AssetKind, os: &str) -> bool {
    match os {
        "macos" => matches!(kind, AssetKind::MacDmg | AssetKind::MacAppTarGz),
        "windows" => matches!(kind, AssetKind::WindowsNsis | AssetKind::WindowsMsi),
        _ => false,
    }
}

fn kind_priority(kind: AssetKind) -> u8 {
    match kind {
        AssetKind::MacDmg | AssetKind::WindowsNsis => 2,
        AssetKind::MacAppTarGz | AssetKind::WindowsMsi => 1,
    }
}

fn release_url_for(raw: Option<&str>, tag: &str) -> String {
    if let Some(candidate) = raw.filter(|u| is_allowed_release_page_url(u)) {
        return candidate.to_owned();
    }
    let fallback = format!("https://github.com/{REPO}/releases/tag/{tag}");
    if is_allowed_release_page_url(&fallback) {
        fallback
    } else {
        RELEASES_LATEST_URL.to_owned()
    }
}

fn resolve_from_manifest(
    body: &str,
    current_str: &str,
    os: &str,
    arch: &str,
    prefer_signed: Option<bool>,
) -> Result<Option<UpdateCheckResult>, String> {
    let manifest: Manifest =
        serde_json::from_str(body).map_err(|_| "invalid_manifest".to_owned())?;
    let (current, _) = updater::parse_semver(current_str).ok_or("invalid_version")?;
    let (latest, prerelease) =
        updater::parse_semver(&manifest.version).ok_or("invalid_manifest_version")?;
    if prerelease || !updater::candidate(current, latest, prerelease, true) {
        return Ok(Some(UpdateCheckResult::UpToDate {
            current: current_str.to_owned(),
        }));
    }
    let target = manifest_keys(os, arch, prefer_signed)
        .iter()
        .find_map(|key| {
            let entry = manifest.platforms.get(*key)?;
            if !updater::is_allowed_github_url(&entry.url)
                || !updater::is_valid_sha256_hex(&entry.sha256)
            {
                return None;
            }
            let asset_name = asset_name_from_url(&entry.url)?;
            if prefer_signed == Some(true) && updater::is_unsigned_asset_name(&asset_name) {
                return None;
            }
            Some(asset_name)
        });
    let Some(asset_name) = target else {
        return Ok(None);
    };
    let tag = manifest
        .tag
        .as_deref()
        .filter(|t| !t.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("v{}", manifest.version.trim_start_matches(['v', 'V'])));
    Ok(Some(UpdateCheckResult::Available {
        version: manifest.version.trim_start_matches(['v', 'V']).to_owned(),
        current: current_str.to_owned(),
        notes: updater::clean_release_notes(manifest.notes.as_deref().unwrap_or("")),
        pub_date: manifest.pub_date,
        asset_name,
        release_url: release_url_for(manifest.url.as_deref(), &tag),
    }))
}

fn resolve_from_api(
    body: &str,
    current_str: &str,
    os: &str,
    arch: &str,
    prefer_signed: Option<bool>,
) -> Result<Option<UpdateCheckResult>, String> {
    let release: GithubRelease =
        serde_json::from_str(body).map_err(|_| "invalid_api".to_owned())?;
    let (current, _) = updater::parse_semver(current_str).ok_or("invalid_version")?;
    if release.draft || release.prerelease {
        return Ok(Some(UpdateCheckResult::UpToDate {
            current: current_str.to_owned(),
        }));
    }
    let (latest, tag_prerelease) =
        updater::parse_semver(&release.tag_name).ok_or("invalid_api_version")?;
    if tag_prerelease || !updater::candidate(current, latest, tag_prerelease, true) {
        return Ok(Some(UpdateCheckResult::UpToDate {
            current: current_str.to_owned(),
        }));
    }
    let best = release
        .assets
        .iter()
        .filter_map(|asset| {
            if !updater::is_allowed_github_url(&asset.browser_download_url) {
                return None;
            }
            let kind = updater::classify_asset_name(&asset.name)?;
            if !is_kind_supported(kind, os) {
                return None;
            }
            if prefer_signed == Some(true) && updater::is_unsigned_asset_name(&asset.name) {
                return None;
            }
            let arch_score = updater::arch_match_score(&asset.name, arch)?;
            let sign_score = match prefer_signed {
                Some(true) => u8::from(!updater::is_unsigned_asset_name(&asset.name)),
                Some(false) => u8::from(updater::is_unsigned_asset_name(&asset.name)),
                None => 1,
            };
            Some(((arch_score, sign_score, kind_priority(kind)), &asset.name))
        })
        .max_by_key(|(score, _)| *score)
        .map(|(_, name)| name.to_owned());
    let Some(asset_name) = best else {
        return Ok(None);
    };
    Ok(Some(UpdateCheckResult::Available {
        version: release.tag_name.trim_start_matches(['v', 'V']).to_owned(),
        current: current_str.to_owned(),
        notes: updater::clean_release_notes(release.body.as_deref().unwrap_or("")),
        pub_date: release.published_at,
        asset_name,
        release_url: release_url_for(release.html_url.as_deref(), &release.tag_name),
    }))
}

fn current_bundle_is_signed() -> Option<bool> {
    #[cfg(target_os = "macos")]
    {
        let raw_exe = std::env::current_exe().ok()?;
        let exe = std::fs::canonicalize(&raw_exe).unwrap_or(raw_exe);
        let app = exe.parent()?.parent()?.parent()?;
        if app.extension().and_then(|e| e.to_str()) != Some("app") {
            return None;
        }
        let output = std::process::Command::new("/usr/bin/codesign")
            .args(["-dv", "--verbose=4"])
            .arg(app)
            .output()
            .ok()?;
        let info = String::from_utf8_lossy(&output.stderr);
        let team = info.lines().find_map(|line| {
            let value = line.strip_prefix("TeamIdentifier=")?.trim();
            (!value.is_empty() && value != "not set").then_some(value)
        });
        Some(team.is_some())
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHA: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn manifest_returns_available_for_newer_stable_release() {
        let json = format!(
            r###"{{
              "version": "0.6.2",
              "tag": "v0.6.2",
              "pub_date": "2026-12-26T00:00:00Z",
              "notes": "## What's Changed\n- Fix search\n\n### Downloads\n- macOS",
              "url": "https://github.com/Hxgh/jance/releases/tag/v0.6.2",
              "platforms": {{
                "darwin-aarch64-unsigned-dmg": {{
                  "url": "https://github.com/Hxgh/jance/releases/download/v0.6.2/jance_0.6.2_macos-arm64-unsigned.dmg",
                  "sha256": "{SHA}"
                }},
                "windows-x86_64": {{
                  "url": "https://github.com/Hxgh/jance/releases/download/v0.6.2/jance_0.6.2_x64-setup.exe",
                  "sha256": "{SHA}"
                }}
              }}
            }}"###
        );
        let mac = resolve_from_manifest(&json, "0.6.1", "macos", "aarch64", Some(false))
            .unwrap()
            .unwrap();
        assert_eq!(
            mac,
            UpdateCheckResult::Available {
                version: "0.6.2".into(),
                current: "0.6.1".into(),
                notes: "- Fix search".into(),
                pub_date: Some("2026-12-26T00:00:00Z".into()),
                asset_name: "jance_0.6.2_macos-arm64-unsigned.dmg".into(),
                release_url: "https://github.com/Hxgh/jance/releases/tag/v0.6.2".into(),
            }
        );
        let win = resolve_from_manifest(&json, "0.6.1", "windows", "x86_64", None)
            .unwrap()
            .unwrap();
        assert!(matches!(
            win,
            UpdateCheckResult::Available { asset_name, .. } if asset_name == "jance_0.6.2_x64-setup.exe"
        ));
    }

    #[test]
    fn manifest_skips_unsigned_when_current_app_is_signed() {
        let json = format!(
            r#"{{
              "version": "0.6.2",
              "tag": "v0.6.2",
              "platforms": {{
                "darwin-aarch64-unsigned-dmg": {{
                  "url": "https://github.com/Hxgh/jance/releases/download/v0.6.2/jance_0.6.2_macos-arm64-unsigned.dmg",
                  "sha256": "{SHA}"
                }}
              }}
            }}"#
        );
        assert!(
            resolve_from_manifest(&json, "0.6.1", "macos", "aarch64", Some(true))
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn manifest_and_api_ignore_current_or_prerelease_versions() {
        let same = r#"{"version":"0.6.1","platforms":{}}"#;
        assert_eq!(
            resolve_from_manifest(same, "0.6.1", "macos", "aarch64", Some(false)).unwrap(),
            Some(UpdateCheckResult::UpToDate {
                current: "0.6.1".into()
            })
        );
        let pre = r#"{"version":"0.7.0-beta.1","platforms":{}}"#;
        assert_eq!(
            resolve_from_manifest(pre, "0.6.1", "macos", "aarch64", Some(false)).unwrap(),
            Some(UpdateCheckResult::UpToDate {
                current: "0.6.1".into()
            })
        );
        let api_pre = r#"{"tag_name":"v0.7.0","prerelease":true,"assets":[]}"#;
        assert_eq!(
            resolve_from_api(api_pre, "0.6.1", "macos", "aarch64", Some(false)).unwrap(),
            Some(UpdateCheckResult::UpToDate {
                current: "0.6.1".into()
            })
        );
    }

    #[test]
    fn api_picks_best_platform_asset_and_sanitizes_release_url() {
        let api = r#"{
          "tag_name": "v0.6.2",
          "published_at": "2026-12-26T00:00:00Z",
          "body": "- Better diff",
          "html_url": "https://evil.example/fake",
          "assets": [
            {"name": "jance_0.6.2_x64-setup.exe", "browser_download_url": "https://github.com/Hxgh/jance/releases/download/v0.6.2/jance_0.6.2_x64-setup.exe"},
            {"name": "jance_0.6.2_macos-arm64-unsigned.app.tar.gz", "browser_download_url": "https://github.com/Hxgh/jance/releases/download/v0.6.2/jance_0.6.2_macos-arm64-unsigned.app.tar.gz"},
            {"name": "jance_0.6.2_macos-arm64-unsigned.dmg", "browser_download_url": "https://github.com/Hxgh/jance/releases/download/v0.6.2/jance_0.6.2_macos-arm64-unsigned.dmg"}
          ]
        }"#;
        let result = resolve_from_api(api, "0.6.1", "macos", "aarch64", Some(false))
            .unwrap()
            .unwrap();
        assert_eq!(
            result,
            UpdateCheckResult::Available {
                version: "0.6.2".into(),
                current: "0.6.1".into(),
                notes: "- Better diff".into(),
                pub_date: Some("2026-12-26T00:00:00Z".into()),
                asset_name: "jance_0.6.2_macos-arm64-unsigned.dmg".into(),
                release_url: "https://github.com/Hxgh/jance/releases/tag/v0.6.2".into(),
            }
        );
    }

    #[test]
    fn release_page_allowlist_accepts_only_repo_release_pages() {
        assert!(is_allowed_release_page_url(
            "https://github.com/Hxgh/jance/releases/latest"
        ));
        assert!(is_allowed_release_page_url(
            "https://github.com/Hxgh/jance/releases/tag/v0.6.1"
        ));
        assert!(!is_allowed_release_page_url(
            "https://github.com/other/repo/releases/tag/v1.0.0"
        ));
        assert!(!is_allowed_release_page_url(
            "http://github.com/Hxgh/jance/releases/tag/v0.6.1"
        ));
        assert!(!is_allowed_release_page_url("https://example.com"));
        assert!(!is_allowed_release_page_url(
            "https://github.com/Hxgh/jance/releases/tag/v0.6.1\nfoo"
        ));
    }
}
