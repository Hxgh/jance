# 同步 T3 Code

可直接交给 Agent 的一句话：

> 运行 `pnpm sync:t3`，按 UPSTREAM.md 处理 REVIEW，保留 Jance 本地功能，验证文件树、源码、PDF、Office、表格、音视频、Mermaid、分屏和 Git Diff，报告结果。

[清单](third-party/t3code/upstream.json)里的 `revision` 是上次核对过的 [pingdotgg/t3code](https://github.com/pingdotgg/t3code) 提交。只同步清单里的文件，前端目录和上游保持相同相对路径。桌面外壳、标签和 IPC 放在 `apps/web/src/jance/`，Rust 放在 `src-tauri/`，均由 Jance 独立维护。

## 常规更新

需要 Git、curl 和 pnpm。在仓库根目录运行：

- `pnpm sync:t3 --check` 比较当前基线和上游 main，仅读取。
- `pnpm sync:t3` 执行同步。命令后也可传入完整的 40 位提交 SHA，固定目标版本。
- `files` 中上游有改动的文件，以基线、当前本地内容和上游目标做三方合并。本地直接修改过的文件也参与合并。
- `watch` 中包含需要保留本地适配的入口、关联模块及 MIT 许可。它们发生变化或任一文件无法自动合并时，命令输出 REVIEW，以状态码 2 退出，本次所有改动都不会写入。
- 自动合并后执行 `pnpm test` 和 `pnpm build`。两项通过才更新基线。失败时恢复本次写入且未被再次修改的源码。命令不会提交或推送。

## 有 REVIEW 时

1. 记录命令输出的旧、新 SHA，沿输出的 compare 链接核对所有 REVIEW 和 MERGE 文件。若文件改名或下载失败，先查明上游路径变化，保留旧基线。
2. 将适用的改动移到本地，保留 Tauri 文件访问、工作区边界、懒加载和只读 Git 接口。检查上游新增依赖和许可变更。无法确定许可兼容性时暂停引入涉及的代码。
3. 运行 `pnpm test`、`pnpm build`，用桌面端验证目录展开、预览与保留标签、分屏、已暂存和未暂存差异。涉及 Rust 时另跑 `cargo test --locked --manifest-path src-tauri/Cargo.toml`。
4. 全部文件处理并验证完毕后，再把清单里的 `revision` 改为本次目标 SHA。保留第三方版权声明，记录跳过的改动及原因。

## 已核对的本地差异

- PDF 和 Office 入口列入 `watch`。PDF.js 复用上游布局、文本层和查找逻辑，改为由 Tauri 按文件版本和范围读取。Office 使用 BetterOffice 官方 React 只读组件，保留 Jance 的权限校验与本地字体资源。更新时分别验证 PDF 翻页和查找、DOCX 排版、XLSX 工作表、PPTX 幻灯片和两栏并排阅读。

- `packages/shared/src/` 下的七个文件按上游原样引入。新增格式先看 `filePreviewKind` 和 `filePreviewDelimiter`，再由 `filePreviewMode.ts` 选择已接入的本地阅读器。文件名按字面量处理。未知文本由 Rust 限量读取，HTML 只读源码。同步时保留文件头、权限和体积检查，核对系统打开白名单、文件关联、菜单及回退路径。
- CSV、TSV 复用上游解析器，Jance 在虚拟表格中查找完整数据。Mermaid 沿用上游 Pele 懒加载与 SVG 清理，保留本地资源限制。验证带引号的换行、跨屏查找、源码切换及外部资源拦截。
- 媒体播放复用上游类型识别及卸载清理方式，由系统 WebView 解码。文件通过窗口内短期句柄和 `jance-media` 协议分片读取。验证跨分片跳转、切标签停止播放和损坏文件的系统打开入口。`841c0c39` 的音频缩略图动画未引入。导航、路径和外部编辑器组件保留 Tauri 的本地访问边界，列为 `watch`。
