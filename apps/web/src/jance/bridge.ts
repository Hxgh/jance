import { Channel, invoke } from "@tauri-apps/api/core";
import { Updates, type Batch } from "./updates";
import { isExternal, type Comparison } from "./tabs";

export type Project = { id: number; name: string; root: string; file: boolean; vscode: boolean; updates: Updates; openExtensions: string[] };
export type Preview = { text: string; nextOffset: number | null; size: number; plain: boolean };
export type Change = { path: string; status: string; staged: boolean };

type Opened = { project: Omit<Project, "updates"> | null; paths: string[]; position: [number, number] | null; skipped: boolean; more: boolean };
export async function chooseProject(previous: Project | undefined, file: boolean, source?: "startup" | "incoming", separate = false) {
  let updates = new Updates();
  const channel = new Channel<Batch>(batch => {
    if (!document.hidden) updates.publish(batch);
  });
  const result = await invoke<Opened | null>("choose_project", { file, source, active:previous?.id, separate, updates:channel });
  if (!result) return;
  if (!result.project && previous) updates = previous.updates;
  const project = result.project ? { ...result.project, updates } : previous;
  return project && { ...result, project };
}
export const closeProject = (id: number) => invoke("close_project", { id });
export type MediaSource = { token: string; revision: string };
export const openMedia = (id: number, path: string) => invoke<MediaSource>("open_media", { id, path });
export const closeMedia = (id: number, token: string) => invoke("close_media", { id, token });
export const activateProject = (id: number) => invoke("activate_project", { id });
export const newWindow = (id?: number, path?: string) => invoke("new_window", { id, path })
  .catch(detail => window.dispatchEvent(new CustomEvent("file-error", { detail })));

export type DocumentInfo = { size: number; revision: string };
export const inspectDocument = (id: number, path: string) => invoke<DocumentInfo>("inspect_document", { id, path });
export const readDocument = (id: number, path: string, revision: string, offset: number, length: number) =>
  invoke<ArrayBuffer>("read_document", { id, path, revision, offset, length });

export const readImage = (id: number, path: string) => invoke<ArrayBuffer>("read_image", { id, path });
export const listDirectory = (id: number, directory: string) => invoke<string[]>("list_directory", { id, directory });
export const readFile = (id: number, path: string, offset = 0) => invoke<Preview>("read_file", { id, path, offset });
export type History = { branch: string; branches: string[]; commits: { id: string; subject: string }[] };
export const history = (id: number) => invoke<History>("git_history", { id });
export const gitChanges = (id: number, scope?: Comparison) => invoke<Change[]>("git_changes", { id, scope });
export const gitPatch = (id: number, path: string, staged: boolean, scope?: Comparison) =>
  invoke<string>("git_patch", { id, path, staged, scope });
export type Results = { hits: { path: string; line: number | null; text: string }[]; truncated: boolean };
export const search = (id: number, query: string, content: boolean) => invoke<Results>("search_project", { id, query, content });
export const stopSearch = () => invoke("stop_search");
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
