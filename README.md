# 简策 Jance

轻量的桌面文件查看器。打开文件直接阅读，打开文件夹显示文件树，检测到 Git 仓库时显示「变更」。基于 Rust、Tauri v2、React 和 Pierre，每个窗口使用一个系统 WebView。

## 使用

可以通过系统对话框、拖放或命令行打开文件和文件夹。单击文件预览，双击文件或标签将其保留。悬停标签显示完整路径，右键可固定、关闭其他标签、移到另一栏、复制路径或在文件管理器中显示。

每栏末尾的「+」可以浏览目录、快速查找文件或调出系统选择器。点击路径栏里的项目目录名打开单层目录列表，点击路径箭头切换同级文件。在列表里进入子目录时沿用当前标签，已固定的目录会保留。列表只过滤当前目录，⌘ P 可搜索整个项目。

需要编辑代码时，点击路径栏右侧的 VS Code 图标，保存后 Jance 会自动刷新。对于 PDF、Office 文档或未检测到 VS Code 的环境，主按钮用于定位文件。下拉菜单中可选择「系统打开」。

从文件树或系统文件管理器拖文件到阅读区，靠近左、右边缘松手即可分屏。拖动标签可以排序、创建分屏或跨栏移动。两栏各有独立标签，点击目标栏再从文件树、搜索结果或变更列表打开内容。双击分隔线恢复等宽，右键标签可交换两栏或合并。合并保留不同的标签，同一文件以当前栏的阅读位置为准。

多选或拖入多个文件会打开多个标签。单独打开文件不会授权访问父目录。每个项目额外打开的外部文件仅在当前会话内有效，最多 64 个。

拖入文件夹或从项目菜单选择「添加文件夹到此窗口」可以把多个项目放在一个窗口。第二个项目加入时，顶部才会出现集合栏。也可以在新窗口打开文件夹，或右键标签将文件另开到新窗口。每个项目独立保留标签、分屏、阅读位置和侧栏布局。集合和关闭历史仅在当次会话有效，重启时恢复主窗口最后使用的项目。

「变更」使用系统 Git，分开列出已暂存和未暂存内容。点击变更查看左右差异，未跟踪文件直接显示内容。下拉菜单中可选择最近 30 次提交或其他本地分支。单次提交相对第一父提交展示，首提交与空树比较。选择分支时展示从共同祖先到当前 HEAD 的变更。所有 Git 操作均为只读，没有安装 Git 也能浏览文件。

Jance 使用系统文件事件监听打开的项目。外部程序保存文件、增删目录或更新 Git 暂存区时，文件树、正在阅读的内容和差异会静默更新。连续事件合并约 300 毫秒，持续写入时最多约一秒发出一批更新。窗口隐藏时暂停界面刷新，返回时重新校准。网络盘或系统监听受限时，可切回窗口或按 ⌘ R 手动刷新。关闭项目或窗口会释放对应监听。

| 快捷键 | 操作 |
| --- | --- |
| ⌘ O / ⌘ ⇧ O | 打开一个或多个文件 / 打开或切换文件夹 |
| ⌘ N | 新建窗口 |
| ⌘ P 或 ⌘ T | 快速打开项目文件，独立文件模式下切换已打开标签 |
| ⌘ ⇧ F | 搜索项目内容 |
| ⌘ Enter | 在快速打开或搜索结果中将选中项打开到另一栏 |
| ⌘ F / ⌘ G | 在当前视图查找 / 跳转到文本行 |
| Option Z | 切换文本自动换行 |
| ⌘ + / ⌘ - / ⌘ 0 | 放大 / 缩小 / 重置阅读区域 |
| ⌘ B | 显示或隐藏侧栏 |
| ⌘ \ | 分屏或合并 |
| ⌘ 1 / ⌘ 2 | 聚焦左栏 / 右栏，右栏不存在时创建分屏 |
| Ctrl Tab / Ctrl Shift Tab | 同一栏内的下一个 / 上一个标签 |
| ⌘ W / ⌘ ⇧ T | 关闭 / 恢复最近关闭的标签 |
| ⌘ R | 刷新 |

Windows 和 Linux 使用 Ctrl 代替 ⌘，Alt 代替 Option。界面支持简体中文和英文，默认跟随系统语言和外观，右上角可以手动切换。

## 阅读与搜索范围

- 源码和文本默认按 UTF-8 读取。1 MiB 以内支持带 BOM 的 UTF-16。更大的 UTF-8 文件按最多 256 KiB 分页，单行超过 16 KiB 时使用纯文本。分页时查找与跳行作用于当前页。
- Markdown 和 SVG 可以切换预览与源码，JSON 可以切换折叠树与源码。Markdown 禁用内嵌 HTML 和远程资源。独立的 Mermaid 文件（`.mmd`、`.mermaid`）按需加载 Pele，含外部资源、配置块或超过 65,536 个 UTF-16 码元的图可查看源码。
- CSV、TSV 默认以表格打开，首行为表头。支持分号分隔的 CSV、引号和单元格内换行。⌘ F 查找表格内容，Enter 和 Shift Enter 在匹配的单元格间切换。可以切回源码。超过 1 MiB 或单行超过 16 KiB 时按纯文本读取。
- PNG、JPEG、GIF、WebP 等位图上限为 16 MiB，点击图片切换原始尺寸和适应窗口。AVIF、HEIC、TIFF 等格式的显示取决于系统解码能力。
- MP3、WAV、MP4 等音视频交给系统 WebView 播放。应用按需读取，每次最多 2 MiB，支持拖动进度条。切出标签会停止播放。实际支持的容器与编码因系统而异，无法播放时可选择「系统打开」。
- 快速打开支持模糊匹配。项目搜索按字面量匹配，忽略大小写，仅搜索不超过 1 MiB 的 UTF-8 文本。两种模式都遵守忽略规则，跳过常见构建目录，最多显示 200 条。选择正文结果直接定位到匹配行。
- PDF 使用 PDF.js 分片读取，最大 512 MiB。支持连续滚动、跳页、缩放、文本选择和查找。扫描件需要已有文本层才能查找。
- DOCX、XLSX、PPTX 使用 BetterOffice 本地只读预览，文件上限为 32 MiB，无需安装 Office 或 WPS。文档引擎按格式加载，字体和解码器随应用分发。复杂版式可能与原应用有差异。
- 旧版 DOC、XLS、PPT 等文档可通过「系统打开」交给本机应用。Jance 不提供编辑保存或内置聊天。

## 开发

安装 [Tauri v2 平台依赖](https://v2.tauri.app/start/prerequisites/)、Rust 1.90 或更新版本、Node.js 22.13+、pnpm。运行桌面端需要 Tauri 提供本地文件接口。

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

在仓库根目录验证并构建。

```sh
pnpm test
pnpm build
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
pnpm tauri build
```

macOS 只需本地应用时可执行 `pnpm tauri build --bundles app`，产物位于 `src-tauri/target/release/bundle/macos/Jance.app`。

## 代码与上游

- [apps/web/src/components](apps/web/src/components) 沿用 [T3 Code](https://github.com/pingdotgg/t3code) 的文件树、源码预览、差异以及按钮、菜单、提示与侧栏组件路径，按桌面场景裁剪与适配。
- [packages/shared/src](packages/shared/src) 直接复用 T3 Code 的格式判定和分隔文本解析。[filePreviewMode.ts](apps/web/src/components/files/filePreviewMode.ts) 决定本机阅读方式，Rust 验证文件访问范围和内容。
- [apps/web/src/jance](apps/web/src/jance) 维护 Jance 窗口、标签、分屏、国际化与 Tauri IPC。
- [src-tauri/src](src-tauri/src) 管理工作区、目录监听、分块读取、图片、搜索、系统 Git 和桌面交互。
- 执行 `pnpm sync:t3 --check` 查看上游变化，执行 `pnpm sync:t3` 同步。范围和冲突处理见 [UPSTREAM.md](UPSTREAM.md)。

移植和改写自 T3 Code 的部分保留 [T3 Code MIT 许可](third-party/t3code/LICENSE)。Tauri Kit 的[前端模块](apps/web/src/jance/kit/LICENSE)和[原生模块](src-tauri/src/kit/LICENSE)保留各自的 MIT 许可。其他第三方依赖遵循各自许可。
