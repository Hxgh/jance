# 简策（Jance）工程规则

中文沟通。简策是基于 Rust + Tauri v2 + React 的轻量跨平台文件查看与代码审阅工作台（阅读优先，支持文本/代码原地轻量编辑，不做重型 IDE；单 WebView 多标签/分屏、系统 Git 审阅、本地离线阅读器）。`README.md` 仅保留面向用户的使用入口与快速上手，工程约定维护在本文件，上游同步规则维护在 `UPSTREAM.md`。

## 产品准入

- 先判断是否直接服务于「找到文件 → 阅读或审阅 → 必要时轻改、保存或提交」。T3 / Pierre 已有且适合这条流程的能力优先复用，不人为锁住；能识别格式不等于已有可用阅读器。
- 自研只补桌面权限、跨组件衔接和上述流程的缺口。新增交互先说明来源、使用场景与入口；高频操作就近放，低频操作进现有菜单或快捷键，不为单个功能新增常驻工具栏或设置项。
- 阅读默认只读，编辑、保存和写入 Git 都需用户主动操作。筛选后的列表、正文、计数和可操作范围须一致，不能静默处理隐藏项。终端、调试器、插件市场、AI 对话和完整 Office 编辑不在当前范围内。

## 三区物理隔离（由 `tests/boundaries.test.ts` 和 `tests/sync.test.ts` 守卫）

1. **T3 Code 上游区（只读优先）**：`packages/shared/src/` 与 `apps/web/src/` 除 `jance/` 外（`components/`、`lib/`、`pierre-*.ts`、`index.css` 及声明垫片）。
   - `third-party/t3code/upstream.json` 区分原件 `originals`（逐字节匹配锁定上游，离线校验 SHA-256）和适配件 `adapters`（逐项记录差异，三方合并）。严禁用本地修改重算原件摘要或绕过审查降级分类。
   - `watch` 观察需人工适配的阅读器、图标及许可；上游变化先审查，文案、快捷键与查找函数通过 props 注入。同步和复核流程见 `UPSTREAM.md`。
   - **严禁** `components/` 或任何上游文件反向 `import ~/jance/*` 或 `@tauri-apps/*`；严禁把自研组件放入上游目录。
2. **`tauri-kit` 公共基座（只同步不魔改）**：`apps/web/src/jance/kit/` 与 `src-tauri/src/kit/`。
   - 通过 `tauri-kit` 的 `sync.mjs check/apply --tracked` 维护，并由 `tests/boundaries.test.ts` 离线校验 `.tauri-kit.json` 的全部 SHA-256 摘要；窗口骨架、顶栏右上角工具组、设置面板、弹窗动画与窗口恢复直接复用 `.kit-*` 原语，仅在宿主追加业务项。
3. **Jance 自研业务区（严格单向分层 DAG）**：
   - 前端 `apps/web/src/jance/` 仅保留 6 个扁平业务域 + `kit/`：`core/`（状态/IPC/草稿/路由/快捷键/i18n）、`shell/`（顶栏/标签/搜索/切换/设置/未保存确认）、`explorer/`（左右抽屉/树/面包屑/OpenIn）、`git/`（分组变更抽屉/提交坞/多文件 Diff）、`viewers/`（文件工具栏/格式调度/原地轻编辑/非 T3 阅读器）、`styles/`（外壳样式）。
   - 分层铁律：`shell/` 为唯一顶层装配层；`explorer/`、`git/`、`viewers/` **严禁反向引用 `shell/`**；`core/` 严禁依赖 UI 域或 `~/components/`；`kit/` 保持宿主无关。按解析后的业务域检查环，包括类型、动态导入和再导出；文件类型判断等跨域纯逻辑归 `core/`。
   - 后端 `src-tauri/src/` 负责窗口与外部打开路由、精确路径授权、流式/分片读取与原子写入、`jance-media` 协议、系统 Git CLI、防抖监听、并行搜索与 macOS Dock 菜单。

## 核心铁律

1. **视觉与交互克制**：
   - 严格双层外壳：Layer 1（`40px` 紧凑顶栏：红绿灯/品牌/自适应工作区胶囊/标签/+，右上角统一为 `tauri-kit` `[侧栏 ◧/◨] [分屏] [设置]`）；Layer 2（`36px` 纯上下文栏：左仅放路径或分支范围，右仅放当前内容操作，无标签空态不占位）。
   - 抽屉默认停靠左侧、贴齐 `y = 40px`（`36px` 树栏头与内容区 Layer 2 平齐），可在设置切换左/右侧；布局控件永不混入 Layer 2。
   - Jance 中性灰、扁平 `1px` 边框与纯图标 + Tooltip 仅锁在自研外壳；严禁覆盖 T3/Pierre 阅读器、Diff 与文件树原生配色。
2. **性能与工程卫生**：
   - 预览面板、重型阅读器、文件树、Diff 工作区、设置与快速搜索均走懒加载，保持冷启动入口精简；第三方重型包（BetterOffice / Shiki / PDF.js）的构建期裁剪统一收口在 `scripts/reader-modules.ts` 与 `vite.config.ts`（零改动 `node_modules`，上游变化时 fail-fast 报错）。
   - Rust 批量 Git Diff 与项目检索使用受限并行，Release 启用 `lto = "thin"` 与符号剥离；删功能同步清理对应 CSS、测试与清单项，不留死代码或冗余微包装，第三方组件保留完整许可声明。
3. **安全与隐私边界**：
   - 单独打开文件绝不授权父目录；外部文件标签受窗口会话上限与精确路径校验；Git 切换分支、提交、拉取（仅快进）、推送均须经 Rust 校验与系统弹窗确认，绝不自动 stash/reset/强推。
   - 测试与 QA 仅操作临时目录与临时仓库，绝不改动真实仓库；私有配置不入库，代码与文档不含本机用户路径、密钥、内网 IP 或真实邮箱。
4. **诚实验收**：提交或发版前必须通过全量自动化检查与隐私门禁，桌面视觉、窗口、Dock 与安装签名变更须实机验证并清理临时进程。

## 常用验证与发布命令

- 全量门禁（隐私 + `git diff --check` + 前端单测/边界与 `tauri-kit` SHA-256 校验 + 构建 + Rust 格式/Clippy/单测）：`bash scripts/check.sh`
- 仅隐私与防泄露扫描：`node scripts/check-public.mjs`
- 上游与基座检查：`pnpm sync:t3:status` / `pnpm sync:t3 --check [--from <本地仓库>]` / `pnpm sync:t3` / `pnpm check:kit`
- macOS 本地打包（可加 `--unsigned` / `--dmg` / `--skip-install`）：`bash scripts/build-macos.sh`
- GitHub CI 与自动发版：`.github/workflows/ci.yml` 在 `push main`、`pull_request` 自动执行双平台门禁与构建；`.github/workflows/release.yml` 采用 `meta → windows + macos → package → publish` 并行流程，推送 `v*` 标签自动校验四处版本号、生成 macOS 14+（Apple Silicon `.dmg` + `.app.tar.gz`）与 Windows 10/11（x64 NSIS + MSI）、`SHA256SUMS.txt`、`latest.json` 并发布（拒绝覆盖已有版本，预发布不设为 `latest`）；手动触发默认 `publish_release: false` 用于演练。应用内更新仅复用 `kit/updater.rs` 策略做用户主动检查与跳转 Release 页，不执行静默下载或替换。
