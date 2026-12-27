# 简策（Jance）

轻量跨平台本地文件查看与代码审阅工作台。阅读优先，支持文本和代码原地编辑、分屏实时预览。

支持 **macOS 14+ (Apple Silicon)** 与 **Windows 10/11 (x64)**，基于 Rust、Tauri v2、React、Pierre 与 `tauri-kit`。

## 核心能力

- **标签、分屏与极速切换**：单窗支持多文件夹聚合、独立文件安全隔离（绝不授权父目录）、标签固定/拖放双栏分屏；`⌘K` 极速切换已打开与最近打开记录，macOS Dock 右键同源直达。
- **离线多格式预览**：主流源码（UTF-8/UTF-16 自动识别、大文件分片）、Markdown / JSON / SVG / Mermaid、CSV / TSV 虚拟表格、PDF 分片阅读（≤ 512 MiB）、DOCX / XLSX / PPTX 离线预览（≤ 32 MiB）、图片与流式音视频；需要编辑时直达 VS Code 或系统默认应用。
- **系统 Git 审阅**：自动调用本机 `git`，支持未暂存/已暂存/全部变更、本地分支与最近 30 条提交对比、多工作树切换；切分支、提交、快进拉取与推送均经状态校验与原生确认。
- **克制的原生交互**：双层扁平外壳、左右可停靠文件树、系统文件事件实时刷新、中英文与深浅外观默认跟随系统；所有快捷键均可在「设置 → 快捷键」查看与自定义。

## 常用快捷键

macOS 关闭最后一个窗口后，简策仍在 Dock。点击图标或按 `⌘N` 新建窗口，按 `⌘Q` 退出应用。

> Windows / Linux 将 `⌘` 替换为 `Ctrl`，`⌥` 替换为 `Alt`；完整清单与改键见「设置 → 快捷键」。

| 快捷键 | 操作 |
| --- | --- |
| `⌘K` | 极速切换已打开 / 最近打开 |
| `⌘E` / `⌘S` | 进入或完成编辑 / 保存 |
| `⌘P` / `⌘⇧F` | 当前项目快速找文件 / 全文搜索 |
| `⌘O` / `⌘⇧O` / `⌘N` | 打开文件 / 打开文件夹 / 新建窗口 |
| `⌘⇧G` | 进入或退出 Git 差异视图 |
| `⌘B` / `⌘\` | 开关侧栏 / 左右分屏与合并 |
| `⌘W` / `⌘⇧W` / `⌘⇧T` | 关闭标签（空时关窗）/ 关闭窗口 / 恢复标签 |
| `⌘F` / `⌘G` / `⌥Z` | 页内查找 / 跳行 / 自动换行 |

## 下载与安装

从 [GitHub Releases](https://github.com/Hxgh/jance/releases/latest) 下载对应平台的安装包，并用同页 `SHA256SUMS.txt` 校验完整性（应用内「设置 → 关于与更新」支持手动检查新版本并跳转发布页，不后台轮询、不静默替换程序）：

- **macOS 14+ (Apple Silicon)**：`*_macos-arm64*.dmg`（拖入「应用程序」）或 `*_macos-arm64*.app.tar.gz`。当前开源版本未配置 Apple 开发者证书公证（文件名含 `-unsigned`，仅 ad-hoc 签名），首次打开如被拦截，请在「系统设置 → 隐私与安全性」点击「仍要打开」，不要全局关闭 Gatekeeper。
- **Windows 10/11 (x64)**：`*_x64-setup.exe`（NSIS，默认安装到当前用户目录，支持中英文）或 `*_x64_en-US.msi`（MSI 安装包）。安装时仅将简策注册为可选打开方式，不主动覆盖已有默认应用；尚无默认应用的格式由 Windows 决定打开方式。可在「设置 → 默认打开方式」中前往系统设置调整。当前未配置商业代码签名证书，如出现 SmartScreen 提示，核对哈希后选择「仍要运行」。

```sh
# macOS
shasum -a 256 -c SHA256SUMS.txt
# Windows PowerShell
Get-FileHash .\jance_*_x64-setup.exe -Algorithm SHA256
```

## 开发与打包

依赖：Rust 1.90+、Node.js 24（最低 22.13+）、pnpm 11、[Tauri v2 平台依赖](https://v2.tauri.app/start/prerequisites/)。

```sh
pnpm install --frozen-lockfile
pnpm tauri dev                     # 开发启动
bash scripts/check.sh              # 全量门禁（隐私 + diff + 前后端单测 + 构建 + Clippy）
bash scripts/build-macos.sh --unsigned --skip-install --dmg --out-dir dist-release
```

推送到 `main` 或发起 PR 会自动触发双平台 CI（[ci.yml](.github/workflows/ci.yml)），推送 `v*` 标签会自动触发双平台构建并发布 GitHub Release（[release.yml](.github/workflows/release.yml)）。

相关文档：[贡献指南](CONTRIBUTING.md) · [安全报告](SECURITY.md) · [发布指南](RELEASING.md) · [工程规则](AGENTS.md) · [上游同步](UPSTREAM.md)

## 许可

本项目采用 [MIT 许可](LICENSE)；移植自 T3 Code 的部分保留 [T3 Code MIT 许可](third-party/t3code/LICENSE)，`tauri-kit` 基座保留[前端](apps/web/src/jance/kit/LICENSE)与[原生](src-tauri/src/kit/LICENSE)各自 MIT 许可。
