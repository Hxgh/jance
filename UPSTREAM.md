# 同步 T3 Code

可直接交给 Agent 的一句话：

> 运行 `pnpm sync:t3`，按 UPSTREAM.md 处理 REVIEW，保留 Jance 本地功能与三区边界，验证文件树、源码、PDF、Office、表格、音视频、Mermaid、分屏和 Git Diff，报告结果。

[清单](third-party/t3code/upstream.json)里的 `revision` 是上次核对过的 [pingdotgg/t3code](https://github.com/pingdotgg/t3code) 提交。项目保持严格三区隔离：

- **上游原件区**（`packages/shared/src/` 与 `apps/web/src/` 除 `jance/` 外）：只放清单内 T3 原件与极少数声明垫片，禁止反向引用 `~/jance/*` 或 `@tauri-apps/*`（由 `tests/boundaries.test.ts` 强守卫）。
- **公共桌面基座**（`apps/web/src/jance/kit/` 与 `src-tauri/src/kit/`）：由 `tauri-kit` 的 `sync.mjs` 同步，只读不魔改。
- **Jance 业务区**（`apps/web/src/jance/{core,shell,explorer,git,viewers,styles}/` 与 `src-tauri/src/`）：桌面外壳、工作区、标签、分屏、文件导航、Git 工作流与扩展格式阅读器全部集中于此。

## 常规更新

需要 Git、curl 和 pnpm。在仓库根目录运行：

- `pnpm sync:t3 --check` 比较当前基线和上游 main，仅读取。
- `pnpm sync:t3` 执行同步。命令后也可传入完整的 40 位提交 SHA，固定目标版本。
- `files` 中上游有改动的文件，以基线、当前本地内容和上游目标做三方合并。
- `watch` 仅盯真正复用上游重型算法的核心文件与 MIT 许可。它们变化或任一文件无法自动合并时，命令输出 REVIEW 并以状态码 2 退出，不写入任何修改。
- 自动合并后执行 `pnpm test` 和 `pnpm build`，两项通过才更新基线；失败自动回滚。

## 有 REVIEW 时

1. 记录新旧 SHA，沿 compare 链接核对所有 REVIEW 和 MERGE 文件。若文件改名或下载失败，先查明上游路径变化，保留旧基线。
2. 将适用的算法改进移到本地，保留 Tauri 权限边界、单向依赖（阅读器通过 props 接收文案/快捷键/查找，不反向引入 `~/jance/*`）和只读/确认边界。
3. 运行 `pnpm test`、`pnpm build`，涉及 Rust 时运行 `cargo test --locked --manifest-path src-tauri/Cargo.toml`，并用桌面端回归阅读与 Git Diff。
4. 全部验证通过后更新清单 `revision`，保留第三方许可声明。

## 已核对的本地差异

- `packages/shared/src/` 下 7 个共享模块与 `apps/web/src/` 内 `files`（20 个）保持零 Jance 耦合，可直接三方合并。
- `PdfViewer`、`DelimitedTablePreview`、`MermaidViewer` 列入 `watch`：复用上游布局/虚拟表/Pele 清理算法，通过 props 注入 Tauri 分片读、文案、快捷键与全表单元格查找。
- Office（BetterOffice）、音视频（`jance-media` 协议）、Markdown/JSON/图片、文件树/面包屑、多文件 Diff 编排与提交同步均由 Jance 在 `apps/web/src/jance/` 独立维护，不占用 `watch`。
