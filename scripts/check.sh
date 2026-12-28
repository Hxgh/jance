#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

node scripts/check-public.mjs
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git diff --check
  git diff --cached --check
fi
pnpm test
pnpm typecheck
pnpm build
if [[ -f "../tauri-kit/.agents/skills/tauri-kit/scripts/sync.mjs" ]]; then
  node ../tauri-kit/.agents/skills/tauri-kit/scripts/sync.mjs check "$(pwd)/apps/web/src/jance/kit" --tracked --require-current
  node ../tauri-kit/.agents/skills/tauri-kit/scripts/sync.mjs check "$(pwd)/src-tauri/src/kit" --tracked --require-current
  node ../tauri-kit/.agents/skills/tauri-kit/scripts/check-icon.mjs "$(pwd)/src-tauri/icons/icon.ico"
fi
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml
