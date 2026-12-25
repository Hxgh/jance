#!/usr/bin/env bash
set -euo pipefail
umask 022
cd "$(dirname "$0")/.."

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

unsigned=0
skip_install=0
make_dmg=0
out_dir=""
repo="jance"
version=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --unsigned) unsigned=1; shift ;;
    --skip-install) skip_install=1; shift ;;
    --dmg) make_dmg=1; shift ;;
    --out-dir)
      [[ $# -ge 2 && -n "$2" ]] || fail "缺少 --out-dir 参数值。"
      out_dir="$2"; shift 2 ;;
    --repo)
      [[ $# -ge 2 && -n "$2" ]] || fail "缺少 --repo 参数值。"
      repo="$2"; shift 2 ;;
    --version)
      [[ $# -ge 2 && -n "$2" ]] || fail "缺少 --version 参数值。"
      version="$2"; shift 2 ;;
    *)
      fail "用法: bash scripts/build-macos.sh [--unsigned] [--skip-install] [--dmg] [--out-dir <dir>] [--repo <name>] [--version <ver>]" ;;
  esac
done

[[ "$(uname -sm)" == "Darwin arm64" ]] || fail "请在 Apple Silicon Mac 上构建。"

bundle_version="$(plutil -extract version raw src-tauri/tauri.conf.json)"
[[ -n "$version" ]] || version="$bundle_version"
repo_lower="$(printf '%s' "$repo" | tr '[:upper:]' '[:lower:]')"
suffix=""
identity="-"
notarize=0

if [[ "$unsigned" -eq 1 ]]; then
  identity="-"
else
  identity="${APPLE_SIGN_ID:--}"
  if [[ "$identity" != "-" && -n "${APPLE_ID:-}" && -n "${APPLE_APP_PASSWORD:-}" && -n "${APPLE_TEAM_ID:-}" ]]; then
    notarize=1
  fi
fi
if [[ "$identity" == "-" ]]; then
  suffix="-unsigned"
fi

export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-14.0}"
pnpm tauri build --ci --target aarch64-apple-darwin --bundles app --no-sign

built_app="src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Jance.app"
[[ -d "$built_app" ]] || fail "未找到构建产物: $built_app"

work="$(mktemp -d "${TMPDIR:-/tmp}/jance-macos.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
app="$work/image/Jance.app"
mkdir -p "$work/image"
ditto "$built_app" "$app"

plist="$app/Contents/Info.plist"
if ! grep -q '<string>public.folder</string>' "$plist"; then
  plutil -insert CFBundleDocumentTypes \
    -xml '<dict><key>CFBundleTypeName</key><string>Folder</string><key>CFBundleTypeRole</key><string>Viewer</string><key>LSHandlerRank</key><string>Alternate</string><key>LSItemContentTypes</key><array><string>public.folder</string></array></dict>' \
    -append "$plist"
fi
plutil -lint "$plist" >/dev/null
expected_id="$(plutil -extract identifier raw src-tauri/tauri.conf.json)"
expected_min="$(plutil -extract bundle.macOS.minimumSystemVersion raw src-tauri/tauri.conf.json)"
[[ "$(plutil -extract CFBundleIdentifier raw "$plist")" == "$expected_id" ]] || fail "Bundle identifier 不匹配。"
[[ "$(plutil -extract CFBundleShortVersionString raw "$plist")" == "$bundle_version" ]] || fail "Bundle version 不匹配。"
[[ "$(plutil -extract LSMinimumSystemVersion raw "$plist")" == "$expected_min" ]] || fail "LSMinimumSystemVersion 不匹配。"
[[ -f "$app/Contents/Resources/licenses/jance/LICENSE" ]] || fail "缺少打包的 MIT LICENSE。"

sign=(--force --deep --sign "$identity")
if [[ "$identity" != "-" ]]; then
  sign+=(--options runtime --timestamp)
else
  sign+=(--timestamp=none)
fi
codesign "${sign[@]}" "$app"
codesign --verify --deep --strict "$app"

if [[ "$notarize" -eq 1 ]]; then
  ditto -c -k --keepParent "$app" "$work/Jance.zip"
  xcrun notarytool submit "$work/Jance.zip" \
    --apple-id "$APPLE_ID" --password "$APPLE_APP_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait
  xcrun stapler staple "$app"
  xcrun stapler validate "$app"
fi

if [[ -n "$out_dir" ]]; then
  mkdir -p "$out_dir"
  tar_name="${repo_lower}_${version}_macos-arm64${suffix}.app.tar.gz"
  tar -C "$work/image" -czf "$out_dir/$tar_name" Jance.app
  printf 'tar=%s\n' "$out_dir/$tar_name"
  if [[ "$make_dmg" -eq 1 ]]; then
    dmg_name="${repo_lower}_${version}_macos-arm64${suffix}.dmg"
    ln -s /Applications "$work/image/Applications"
    hdiutil create -volname Jance -srcfolder "$work/image" -format UDZO "$work/$dmg_name"
    if [[ "$identity" != "-" ]]; then
      codesign --sign "$identity" --timestamp "$work/$dmg_name"
    fi
    hdiutil verify "$work/$dmg_name"
    if [[ "$notarize" -eq 1 ]]; then
      xcrun notarytool submit "$work/$dmg_name" \
        --apple-id "$APPLE_ID" --password "$APPLE_APP_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait
      xcrun stapler staple "$work/$dmg_name"
      xcrun stapler validate "$work/$dmg_name"
    fi
    mv "$work/$dmg_name" "$out_dir/$dmg_name"
    printf 'dmg=%s\n' "$out_dir/$dmg_name"
  fi
fi

if [[ "$skip_install" -eq 0 ]]; then
  if pgrep -f '/Applications/Jance.app/Contents/MacOS/jance' >/dev/null 2>&1; then
    fail "Jance.app 正在运行，已取消覆盖安装。"
  fi
  if [[ -d /Applications/Jance.app ]]; then
    old_ver="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' /Applications/Jance.app/Contents/Info.plist 2>/dev/null || echo old)"
    backup_dir="$(mktemp -d "src-tauri/target/previous-${old_ver}.XXXXXX")"
    mv /Applications/Jance.app "$backup_dir/Jance-${old_ver}.app"
    printf 'backup=%s\n' "$backup_dir/Jance-${old_ver}.app"
  fi
  ditto "$app" /Applications/Jance.app
  codesign --verify --deep --strict /Applications/Jance.app
  printf 'installed=/Applications/Jance.app (%s)\n' "$version"
fi
