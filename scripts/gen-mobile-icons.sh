#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
command -v magick >/dev/null 2>&1 || { echo "Missing ImageMagick (magick)" >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

cat > "$tmp/ios.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <rect x="0" y="0" width="1024" height="1024" fill="#111315"/>
  <g transform="translate(154.1 154.1) scale(11.184)" fill="#f8fafc">
    <polygon points="8,14.5 21,9.5 21,49.5 8,54.5" fill-opacity="1"/>
    <polygon points="25.5,9.5 38.5,14.5 38.5,54.5 25.5,49.5" fill-opacity="0.65"/>
    <polygon points="43,14.5 56,9.5 56,49.5 43,54.5" fill-opacity="0.34"/>
  </g>
</svg>
SVG

cat > "$tmp/android-fg.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="432" height="432">
  <g transform="translate(24.56 24.56) scale(0.92)" fill="#f8fafc">
    <polygon points="8,14.5 21,9.5 21,49.5 8,54.5" fill-opacity="1"/>
    <polygon points="25.5,9.5 38.5,14.5 38.5,54.5 25.5,49.5" fill-opacity="0.65"/>
    <polygon points="43,14.5 56,9.5 56,49.5 43,54.5" fill-opacity="0.34"/>
  </g>
</svg>
SVG

cat > "$tmp/android-round.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <circle cx="512" cy="512" r="512" fill="#111315"/>
  <g transform="translate(178 178) scale(10.4375)" fill="#f8fafc">
    <polygon points="8,14.5 21,9.5 21,49.5 8,54.5" fill-opacity="1"/>
    <polygon points="25.5,9.5 38.5,14.5 38.5,54.5 25.5,49.5" fill-opacity="0.65"/>
    <polygon points="43,14.5 56,9.5 56,49.5 43,54.5" fill-opacity="0.34"/>
  </g>
</svg>
SVG

mkdir -p src-tauri/icons/ios src-tauri/icons/android/values src-tauri/icons/android/mipmap-anydpi-v26

ios_specs=(
  "AppIcon-20x20@1x.png:20"
  "AppIcon-20x20@2x-1.png:40"
  "AppIcon-20x20@2x.png:40"
  "AppIcon-20x20@3x.png:60"
  "AppIcon-29x29@1x.png:29"
  "AppIcon-29x29@2x-1.png:58"
  "AppIcon-29x29@2x.png:58"
  "AppIcon-29x29@3x.png:87"
  "AppIcon-40x40@1x.png:40"
  "AppIcon-40x40@2x-1.png:80"
  "AppIcon-40x40@2x.png:80"
  "AppIcon-40x40@3x.png:120"
  "AppIcon-512@2x.png:1024"
  "AppIcon-60x60@2x.png:120"
  "AppIcon-60x60@3x.png:180"
  "AppIcon-76x76@1x.png:76"
  "AppIcon-76x76@2x.png:152"
  "AppIcon-83.5x83.5@2x.png:167"
)
for spec in "${ios_specs[@]}"; do
  IFS=: read -r name sz <<< "$spec"
  magick -background "#111315" "$tmp/ios.svg" -resize "${sz}x${sz}!" -alpha remove -alpha off -depth 8 -define png:exclude-chunks=date,time "PNG24:src-tauri/icons/ios/$name"
done

cat > src-tauri/icons/android/values/ic_launcher_background.xml <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="ic_launcher_background">#111315</color>
</resources>
XML

cat > src-tauri/icons/android/mipmap-anydpi-v26/ic_launcher.xml <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
  <background android:drawable="@color/ic_launcher_background"/>
</adaptive-icon>
XML

for spec in "mdpi:48:108" "hdpi:72:162" "xhdpi:96:216" "xxhdpi:144:324" "xxxhdpi:192:432"; do
  IFS=: read -r density sz fg_sz <<< "$spec"
  dir="src-tauri/icons/android/mipmap-${density}"
  mkdir -p "$dir"
  magick -background none src-tauri/app-icon-win.svg -resize "${sz}x${sz}" -depth 8 -define png:exclude-chunks=date,time "PNG32:$dir/ic_launcher.png"
  magick -background none "$tmp/android-round.svg" -resize "${sz}x${sz}" -depth 8 -define png:exclude-chunks=date,time "PNG32:$dir/ic_launcher_round.png"
  magick -background none "$tmp/android-fg.svg" -resize "${fg_sz}x${fg_sz}" -depth 8 -define png:exclude-chunks=date,time "PNG32:$dir/ic_launcher_foreground.png"
done

checker="../tauri-kit/.agents/skills/tauri-kit/scripts/check-icon.mjs"
if [[ -f "$checker" ]]; then
  node "$checker" --ios src-tauri/icons/ios/AppIcon-512@2x.png --ios src-tauri/icons/ios/AppIcon-60x60@3x.png
fi
echo "Mobile icons generated under src-tauri/icons/{ios,android}"
