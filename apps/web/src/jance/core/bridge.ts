import { Channel, invoke } from "@tauri-apps/api/core";
import { Updates, type Batch } from "./updates.ts";
import { isExternal, type Comparison } from "./tabs.ts";
import type { ExternalFileOpenMode } from "./workspace";
export type { ExternalFileOpenMode } from "./workspace";

export type Project = { id: number; name: string; root: string; file: boolean; vscode: boolean; updates: Updates; openExtensions: string[] };
export type FileVersion = {
  revision: string; size: number;
  encoding: "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "gb18030" | "euc-kr";
  eol: "lf" | "crlf" | "mixed" | "none";
};
export type Preview = FileVersion & {
  text: string; nextOffset: number | null; plain: boolean; readonly: boolean; editable: boolean;
};
export type Change = { path: string; status: string; staged: boolean };
export type DiffFile = Change & {
  additions: number;
  deletions: number;
  patch: string | null;
  error: string | null;
};

type Opened = { project: Omit<Project, "updates"> | null; paths: string[]; position: [number, number] | null; skipped: boolean; more: boolean; line?: number | null };
function openChannel() {
  const updates = new Updates();
  const channel = new Channel<Batch>(batch => {
    if (!document.hidden) updates.publish(batch);
  });
  return { updates, channel };
}
function resolveOpened(result: Opened | null, previous: Project | undefined, updates: Updates) {
  if (!result) return;
  const project = result.project ? { ...result.project, updates } : previous;
  return project && { ...result, project };
}
export async function chooseProject(previous: Project | undefined, file: boolean, source?: "startup" | "incoming" | "current", separate = false) {
  const { updates, channel } = openChannel();
  const result = await invoke<Opened | null>("choose_project", { file, source, active:previous?.id, separate, updates:channel });
  return resolveOpened(result, previous, result?.project ? updates : previous?.updates ?? updates);
}
export async function openPath(previous: Project | undefined, raw: string) {
  const { updates, channel } = openChannel();
  const result = await invoke<Opened | null>("open_path", { raw, active:previous?.id, updates:channel });
  return resolveOpened(result, previous, result?.project ? updates : previous?.updates ?? updates);
}
export const syncSnapButton = (rect: { visible:boolean; x:number; y:number; width:number; height:number }) =>
  invoke<void>("sync_snap_button", { rect });
export const getQuitOnLastWindow = () => invoke<boolean>("get_quit_on_last_window");
export const setQuitOnLastWindow = (quit: boolean) => invoke<void>("set_quit_on_last_window", { quit });
export const closeProject = (id: number) => invoke("close_project", { id });
export const windowEdited = (edited: boolean, resumeQuit = false) => invoke("window_edited", { edited, resumeQuit });
export const updateDock = (id: number, paths: string[], active: string | null, zh: boolean) =>
  invoke("update_dock", { id, paths, active, zh });
export type HistoryEntry = {
  name: string;
  path: string;
  folder: boolean;
  window: string | null;
  currentWindow: boolean;
  projectId: number | null;
  key: string | null;
};
export type HistorySnapshot = { opened: HistoryEntry[]; recent: HistoryEntry[] };
export const historyList = () => invoke<HistorySnapshot>("history_list");
export const historyActivate = (request: {
  kind: "opened" | "recent";
  path?: string;
  window?: string | null;
  projectId?: number | null;
  key?: string | null;
  separate?: boolean;
}) => invoke("history_activate", { request });
export const historyClear = () => invoke("history_clear");
export const historyRemove = (path: string) => invoke("history_remove", { path });
export type MediaSource = { token: string; revision: string };
export const openMedia = (id: number, path: string) => invoke<MediaSource>("open_media", { id, path });
export const closeMedia = (id: number, token: string) => invoke("close_media", { id, token });
export const activateProject = (id: number) => invoke("activate_project", { id });
export const newWindow = (id?: number, path?: string) => invoke("new_window", { id, path })
  .catch(detail => window.dispatchEvent(new CustomEvent("file-error", { detail })));
export const getExternalFileOpenMode = () => invoke<ExternalFileOpenMode>("get_external_file_open_mode");
export const setExternalFileOpenMode = (mode: ExternalFileOpenMode) => invoke("set_external_file_open_mode", { mode });
export const openDefaultAppsSettings = () => invoke<void>("open_default_apps_settings");

export type DocumentInfo = { size: number; revision: string };
export const inspectDocument = (id: number, path: string) => invoke<DocumentInfo>("inspect_document", { id, path });
export const readDocument = (id: number, path: string, revision: string, offset: number, length: number) =>
  invoke<ArrayBuffer>("read_document", { id, path, revision, offset, length });

export const readImage = (id: number, path: string) => invoke<ArrayBuffer>("read_image", { id, path });
export const listDirectory = (id: number, directory: string) => invoke<string[]>("list_directory", { id, directory });
export type RenamedEntry = { oldPath: string; newPath: string; isDir: boolean };
export type TrashedEntry = { path: string; isDir: boolean };
export const createFile = (id: number, directory: string, name: string) =>
  invoke<string>("create_file", { id, directory, name });
export const createDirectory = (id: number, directory: string, name: string) =>
  invoke<string>("create_directory", { id, directory, name });
export const renameEntry = (id: number, path: string, newName: string) =>
  invoke<RenamedEntry>("rename_entry", { id, path, newName });
export const trashEntry = (id: number, path: string) =>
  invoke<TrashedEntry | null>("trash_entry", { id, path, zh:document.documentElement.lang === "zh-CN" });
export const readFile = (id: number, path: string, offset = 0) => invoke<Preview>("read_file", { id, path, offset });
export const writeFile = (id: number, path: string, text: string, expectedRevision: string,
  encoding: FileVersion["encoding"], eol: FileVersion["eol"]) =>
  invoke<FileVersion>("write_file", { id, path, text, expectedRevision, encoding, eol });
export type History = { branch: string; branches: string[]; commits: { id: string; subject: string; author:string; time:number }[] };
export type CheckoutInfo = { branch:string; head:string; branches:string[]; atRoot:boolean;
  worktrees: { path:string; branch:string; current:boolean }[] };
export const currentBranch = (id:number) => invoke<string>("current_branch", { id });
export type GitAction = "stage" | "unstage" | "discard" | "commit" | "commit_and_push" | "fetch" | "pull" | "push";
export type ActionInfo = { branch:string; token:string; atRoot:boolean; upstream:string; ahead:number; behind:number; operation:string };
export const gitActionInfo = (id:number) => invoke<ActionInfo>("git_action_info", { id });
export const gitAction = (id:number, expected:string, op:GitAction, paths:string[], message:string) =>
  invoke<boolean>("git_action", { id, request:{ op, paths, message, expected }, zh:document.documentElement.lang === "zh-CN" });
export const checkoutInfo = (id:number) => invoke<CheckoutInfo>("checkout_info", { id });
export const switchBranch = (id:number, info:CheckoutInfo, target:string) =>
  invoke<boolean>("switch_branch", { id, branch:info.branch, head:info.head, target, zh:document.documentElement.lang === "zh-CN" });
export const openWorktree = (id:number, path:string) =>
  invoke("open_worktree", { id, path, zh:document.documentElement.lang === "zh-CN" });
export const history = (id: number) => invoke<History>("git_history", { id });
export const gitChanges = (id: number, scope?: Comparison) => invoke<Change[]>("git_changes", { id, scope });
export const gitPatch = (id: number, path: string, staged: boolean, scope?: Comparison) =>
  invoke<string>("git_patch", { id, path, staged, scope });
export type DiffFileContents = { oldContents: string; newContents: string };
export const gitDiffFiles = (id: number, path: string, staged: boolean, scope?: Comparison) =>
  invoke<DiffFileContents>("git_diff_files", { id, path, staged, scope });
export type DiffScope = "all" | "staged" | "unstaged" | Comparison;
export const gitBatchPatches = (id: number, scope: DiffScope = "all") =>
  invoke<DiffFile[]>("git_batch_patches", { id, scope: typeof scope !== "string" ? scope :
    scope === "all" ? undefined : { kind:scope, reference:"" } });
export type SearchOptions = { caseSensitive?: boolean; wholeWord?: boolean; regex?: boolean };
export type Results = {
  hits: { path: string; line: number | null; text: string; matches?: [number, number][] }[];
  truncated: boolean;
};
export const search = (id: number, query: string, content: boolean, options?: SearchOptions) =>
  invoke<Results>("search_project", { id, query, content, options });
export const searchTree = (id: number, query: string) =>
  invoke<Results>("search_project", { id, query, content:false, tree:true });
export const stopSearch = (tree = false) => invoke("stop_search", { tree });
export function canOpen(project: Project, path: string) {
  const extension = /[^/]+\.([^./]+)$/.exec(path)?.[1];
  return !!extension && project.openExtensions.includes(extension.toLowerCase());
}

export function absolutePath(project: Project, path: string) {
  const root = project.root;
  const sep = root.startsWith("/") ? "/" : "\\";
  const full = isExternal(path) ? path : project.file || !path ? root :
    root + (root.endsWith(sep) ? "" : sep) + path.replaceAll("/", sep);
  return full.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
}

export async function fileAction(project: Project, path: string, action: "path" | "relative" | "open" | "reveal" | "vscode") {
  try {
    if (action === "open" || action === "reveal" || action === "vscode") {
      await invoke("file_action", { id: project.id, path, action });
      return;
    }
    // WebKit requires clipboard writes during the original click, before any IPC.
    await navigator.clipboard.writeText(action === "relative" ? path : absolutePath(project, path));
  } catch (e) { window.dispatchEvent(new CustomEvent("file-error", { detail: e })); }
}

export type UpdateErrorStage = "check" | "download" | "install";
export type UpdateState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "up_to_date"; current: string; checked_at: number }
  | {
    status: "available";
    version: string;
    current: string;
    notes: string;
    pub_date: string | null;
    asset_name: string;
    total: number | null;
    sha256: string;
    release_url: string;
  }
  | { status: "downloading"; version: string; downloaded: number; total: number | null; speed_bps: number }
  | { status: "paused"; version: string; downloaded: number; total: number | null; asset_name: string }
  | {
    status: "ready";
    version: string;
    size: number;
    notes: string;
    pub_date: string | null;
    asset_name: string;
    release_url: string;
  }
  | { status: "installing"; version: string }
  | { status: "restart_required"; version: string }
  | {
    status: "error";
    stage: UpdateErrorStage;
    message: string;
    version: string | null;
    downloaded: number | null;
    total: number | null;
    asset_name: string | null;
  };

export const setUnsavedState = (dirty: boolean) => invoke<void>("set_unsaved_state", { dirty });
export const getUpdateState = () => invoke<UpdateState>("update_state");
export const checkUpdate = (silent = false) => invoke<UpdateState>("check_update", { silent });
export const downloadUpdate = () => invoke<UpdateState>("download_update");
export const pauseUpdate = () => invoke<UpdateState>("pause_update");
export const cancelUpdate = () => invoke<UpdateState>("cancel_update");
export const installUpdate = () => invoke<UpdateState>("install_update");
export const openReleasePage = (url?: string) => invoke<void>("open_release_page", { url: url ?? null });
