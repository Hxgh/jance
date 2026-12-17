import { translator } from "./kit/i18n";
import { createContext, useContext } from "react";

const zh = {
  mediaError:"当前系统无法播放此文件", diagramError:"无法预览此图，请查看源码", tableError:"无法以表格显示，请查看源码",
  documentLarge:"文件超过预览上限（PDF 512 MiB，Office 32 MiB）", changed:"文件已更改，请刷新", documentError:"无法预览此文档",
  newWindow:"新建窗口", inWindow:"在新窗口打开", folderWindow:"在新窗口打开文件夹", addProject:"添加文件夹到此窗口",
  closeProject:"关闭项目", projects:"项目", appearance:"外观", light:"浅色", dark:"深色",
  addTab:"新建标签页", browse:"浏览文件", filter:"搜索文件", openIn:"打开方式", vscode:"在 VS Code 中打开", up:"上一级", more:"显示更多",
  leftGroup:"左侧标签组", rightGroup:"右侧标签组", splitLeft:"在左侧分屏", splitRight:"在右侧分屏",
  moveLeft:"移到左侧", moveRight:"移到右侧", openLeft:"在左侧打开", swap:"交换左右两栏",
  closeRight:"关闭右边的标签", reopen:"重新打开已关闭的标签", skipped:"部分文件未能打开",
  showFile:"打开工作区文件", clearGroup:"关闭组内未固定标签",
  quick: "快速打开", search: "在项目中搜索", none: "没有匹配结果", goLine: "跳转到行", wrap: "自动换行",
  openError: "无法使用系统应用打开文件", reveal: "在文件管理器中显示", path: "复制路径", relative: "复制相对路径", external: "系统打开",
  pin: "固定标签", unpin: "取消固定", others: "关闭其他标签", closeAll: "关闭未固定标签", preview: "预览", source: "查看源码",
  commits: "最近提交", branches: "对比分支", parent: "父提交", base: "共同祖先", here: "当前分支", working: "本地变更",
  view: "阅读选项", larger: "放大", smaller: "缩小", reset: "恢复默认大小", json: "折叠视图", capped:"仅显示前 200 条",
  openFile: "打开文件", imageLarge: "图片超过 16 MiB", added: "新增", removed: "删除", keep: "保留标签", find: "查找",
  name: "简策", files: "文件", changes: "变更", open: "打开文件夹", switch: "切换文件夹",
  staged: "已暂存", unstaged: "未暂存", refresh: "刷新", clean: "没有变更",
  left: "暂存区", right: "工作区", head: "上次提交", split: "左右分屏", merge: "合并分屏",
  sidebar: "切换侧栏", close: "关闭标签", closePane: "关闭此栏", openRight: "在右侧打开",
  loading: "正在读取…", empty: "空文件夹", select: "选择文件", emptyFile: "空文件",
  binary: "不支持预览二进制或非 UTF-8 文件", read: "无法读取文件或目录", workspace: "工作区已切换",
  large: "变更超出预览限制", metadata: "仅文件属性或空文件变更", conflict: "文件存在冲突",
  noGit: "未找到 Git", noRepo: "此目录不在 Git 仓库中", gitError: "无法读取 Git 变更",
  prev: "上一页", next: "下一页", plain: "纯文本预览", resize: "调整分栏宽度",
  unsupported: "无法显示此内容", language: "语言", system: "跟随系统",
};
const en: typeof zh = {
  mediaError:"This system cannot play the file", diagramError:"Cannot preview diagram. View the source instead.", tableError:"Cannot display table. View the source instead.",
  documentLarge:"Preview limit exceeded (PDF 512 MiB, Office 32 MiB)", changed:"File changed. Refresh to reload.", documentError:"Cannot preview this document",
  newWindow:"New window", inWindow:"Open in new window", folderWindow:"Open folder in new window", addProject:"Add folder to this window",
  closeProject:"Close project", projects:"Projects", appearance:"Appearance", light:"Light", dark:"Dark",
  addTab:"New tab", browse:"Browse files", filter:"Search files", openIn:"Open in", vscode:"Open in VS Code", up:"Parent folder", more:"Show more",
  leftGroup:"Left group", rightGroup:"Right group", splitLeft:"Split left", splitRight:"Split right",
  moveLeft:"Move left", moveRight:"Move right", openLeft:"Open on the left", swap:"Swap groups",
  closeRight:"Close tabs to the right", reopen:"Reopen closed tab", skipped:"Some files could not be opened",
  showFile:"Open working file", clearGroup:"Close unpinned in group",
  quick: "Quick open", search: "Search in project", none: "No matches", goLine: "Go to line", wrap: "Word wrap",
  openError: "Could not open this file with a system app", reveal: "Show in file manager", path: "Copy path", relative: "Copy relative path", external: "Open with system app",
  pin: "Pin tab", unpin: "Unpin tab", others: "Close other tabs", closeAll: "Close unpinned tabs", preview: "Preview", source: "View source",
  commits: "Recent commits", branches: "Compare branches", parent: "Parent commit", base: "Merge base", here: "Current branch", working: "Local changes",
  view: "Reading options", larger: "Zoom in", smaller: "Zoom out", reset: "Reset zoom", json: "Tree view", capped: "First 200 matches",
  openFile: "Open file", imageLarge: "Image exceeds 16 MiB", added: "Added", removed: "Removed", keep: "Keep tab", find: "Find",
  name: "Jance", files: "Files", changes: "Changes", open: "Open folder", switch: "Switch folder",
  staged: "Staged", unstaged: "Unstaged", refresh: "Refresh", clean: "No changes",
  left: "Index", right: "Working tree", head: "Last commit", split: "Split view", merge: "Close split",
  sidebar: "Toggle sidebar", close: "Close tab", closePane: "Close pane", openRight: "Open on the right",
  loading: "Loading…", empty: "Empty folder", select: "Select a file", emptyFile: "Empty file",
  binary: "Cannot preview binary or non-UTF-8 files", read: "Cannot read file or folder", workspace: "Workspace changed",
  large: "Changes exceed the preview limit", metadata: "Only file metadata or an empty file changed", conflict: "Unresolved conflict",
  noGit: "Git not found", noRepo: "Not a Git repository", gitError: "Cannot read Git changes",
  prev: "Previous page", next: "Next page", plain: "Plain text", resize: "Resize panes",
  unsupported: "Cannot display this content", language: "Language", system: "System",
};

export function messages(choice: string) {
  return translator({ "zh-CN": zh, en }, choice, navigator.languages, "en") as (id: keyof typeof zh) => string;
}
export type Translate = ReturnType<typeof messages>;
export const Language = createContext(messages("system"));
export const useMessages = () => useContext(Language);
export function errorMessage(t: Translate, error: unknown) {
  return typeof error === "string" && Object.hasOwn(zh, error) ? t(error as keyof typeof zh) : t("unsupported");
}
