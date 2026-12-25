# 发布指南

本项目采用 [MIT 许可证](LICENSE)。发版前请确保提交作者使用公开或 GitHub noreply 邮箱，且以下检查全部通过：

```sh
pnpm install --frozen-lockfile
pnpm check:kit
bash scripts/check.sh
```

## 版本与发布流程

1. 同步修改四处版本号：`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.lock`（`jance` 包）。[Release 工作流](.github/workflows/release.yml) 会在构建前严格校验一致，不在 CI 内改写版本文件。
2. 推送到 `main`，等待 [CI 工作流](.github/workflows/ci.yml) 在 macOS 与 Windows 上全部通过。
3. 可先手动触发 Release 工作流（`publish_release` 默认 `false`）演练，下载产物核对 4 个安装包、`SHA256SUMS.txt`、`latest.json` 与发布说明。
4. 为已通过 CI 的提交创建带说明的 annotated tag（`git tag -a vX.Y.Z -m "..."`），单独推送 `git push origin refs/tags/vX.Y.Z`。标签说明会直接作为 Release 的变更内容。
5. 发布完成后从公开地址验证 `SHA256SUMS.txt`、`latest.json` 与 `/releases/latest/download/latest.json`。已公开版本出现问题时升补丁号发布新版本，不移动已公开标签，也不覆盖已发布资产。

## 平台产物与签名

- **macOS 14+ (Apple Silicon)**：`jance_<version>_macos-arm64[-unsigned].dmg` 与 `.app.tar.gz`。未配置 `APPLE_SIGN_ID`、`APPLE_CERT_P12_BASE64`、`APPLE_CERT_PASSWORD` 时自动生成 ad-hoc `-unsigned` 包；三项仅配置部分时工作流直接失败。同时配置 `APPLE_ID`、`APPLE_APP_PASSWORD`、`APPLE_TEAM_ID` 时启用公证与装订。
- **Windows 10/11 (x64)**：`jance_<version>_x64-setup.exe`（NSIS，当前用户）与 `jance_<version>_x64_en-US.msi`（MSI）。
- **清单映射**：`latest.json` 同时记录 `darwin-aarch64[-unsigned]`、`darwin-aarch64[-unsigned]-dmg`、`windows-x86_64`、`windows-x86_64-nsis` 与 `windows-x86_64-msi` 的下载 URL、SHA-256 与文件大小；预发布版本（含 `-`）标记 `prerelease: true` 且 `make_latest: false`，不会进入稳定更新。

本地打包命令（macOS）：

```sh
bash scripts/build-macos.sh --unsigned --skip-install --dmg --out-dir dist-release
```
