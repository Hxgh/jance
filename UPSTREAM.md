# 同步 T3 Code

可直接交给 Agent 的一句话：

> 运行 `pnpm sync:t3`，按 UPSTREAM.md 处理 REVIEW，保留 Jance 本地功能与三区边界，验证文件树、源码、PDF、Office、表格、音视频、Mermaid、分屏和 Git Diff，报告结果。

[清单](third-party/t3code/upstream.json)里的 `revision` 是上次核对过的 [pingdotgg/t3code](https://github.com/pingdotgg/t3code) 提交。项目保持严格三区隔离：

- **上游区**（`packages/shared/src/` 与 `apps/web/src/` 除 `jance/` 外）：只放已登记的原件、适配件与少量入口和垫片。上游代码不得反向引用 Jance 或 Tauri。入口 `main.tsx` 负责装配，主题垫片 `hooks/useTheme.ts` 只桥接 `kit/settings`。
- **公共桌面基座**（`apps/web/src/jance/kit/` 与 `src-tauri/src/kit/`）：由 `tauri-kit` 的 `sync.mjs` 同步，只读不魔改。
- **Jance 业务区**（`apps/web/src/jance/{core,shell,explorer,git,viewers,styles}/` 与 `src-tauri/src/`）：桌面外壳、工作区、标签、分屏、文件导航、Git 工作流与扩展格式阅读器全部集中于此。

## 常规更新

需要 Git、curl（远程模式）和 pnpm。在仓库根目录运行：

- `pnpm sync:t3:status` 离线查看分类、缺失项和原件 SHA-256；缺失或摘要不符时失败。
- `pnpm sync:t3 --check` 比较当前基线和上游 main，仅读取；网络受限时可加 `--from <本地 t3code 仓库>`（或设 `T3_UPSTREAM_REPO`）直接走本地 Git 对象比对。
- `pnpm sync:t3` 执行同步（可附加 `--from <本地仓库>` 及 40 位 SHA / ref）。
- `originals`（UPDATE）：保留上游原件，记录锁定提交的 SHA-256。即使上游未变，同步也会核对锁定提交、摘要和工作区；有差异就停止。更新时仅从上游目标内容生成新摘要。
- `adapters`（MERGE）：每条说明本地裁剪或接口差异。以锁定版本、本地内容和上游目标三方合并；新增适配必须在评审时说明为何不能通过业务层组合实现。
- `watch`（REVIEW）：仅观察需人工适配的算法、图标和 MIT 许可。任一项变化或适配件合并冲突时，以状态码 2 退出，不写入任何修改。
- 同步时将文件与候选清单一起送入 `pnpm check:public`、`pnpm test` 和 `pnpm build`。失败一并回滚，保留期间他人所做的修改。

## 有 REVIEW 时

1. 记录新旧 SHA，沿 compare 链接核对所有 UPDATE、MERGE 和 REVIEW 文件。若文件改名或下载失败，先查明上游路径变化，保留旧基线。
2. 将适用的算法改进移到本地，保留 Tauri 权限边界、单向依赖（阅读器通过 props 接收文案/快捷键/查找，不反向引入 `~/jance/*`）、默认只读与显式保存保护。
3. 手动处理时，原件只采用目标提交的完整文件，摘要从该提交的 Git blob 内容计算（不是 Git 对象 ID，也不能直接采信工作区）。将候选摘要与 `revision` 一起更新，用 `pnpm sync:t3 --check <目标完整 SHA>` 复核原件。原件确实需要裁剪时，须显式转为适配件、记录理由并审查分类变更。
4. 运行 `bash scripts/check.sh`，并用桌面端回归阅读与 Git Diff。验证后才能接受新基线，保留第三方许可声明。

## 已核对的本地差异

- 原件包括共享格式识别、菜单按钮等基础模块；菜单、源码预览、Diff、图标和样式等裁剪项的理由逐条记录在 `adapters`。数量以清单和离线检查为准。Pierre 编辑视图、共享草稿和保存保护由 Jance 独立维护。
- `PdfViewer`、`DelimitedTablePreview`、`MermaidViewer` 列入 `watch`：复用上游布局/虚拟表/Pele 清理算法，通过 props 注入 Tauri 分片读、文案、快捷键与全表单元格查找。
- Office（BetterOffice）、音视频（`jance-media` 协议）、Markdown/JSON/图片、文件树/面包屑、多文件 Diff 编排与提交同步均由 Jance 在 `apps/web/src/jance/` 独立维护，不占用 `watch`。
