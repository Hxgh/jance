import { isExternal as isHostPath } from "../core/tabs.ts";
import type { Results } from "../core/bridge";

// Pierre also knows about loaded entries excluded by the project's ignore
// rules. Keep those matches without passing conflicting file/directory paths
// to resetPaths when a watcher and the disk search see different revisions.
export function treeMatches(loaded: readonly string[], disk?: Results) {
  const paths = new Set(disk?.hits.map(hit => hit.path));
  const parents = new Set<string>();
  for (const path of paths) {
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) parents.add(path.slice(0, i));
  }
  for (const path of loaded) {
    if (parents.has(path)) continue;
    let i = path.indexOf("/");
    while (i >= 0 && !paths.has(path.slice(0, i))) i = path.indexOf("/", i + 1);
    if (i < 0) paths.add(path);
    if (paths.size > 200) break;
  }
  return { paths:[...paths].slice(0, 200), truncated: !!disk?.truncated || paths.size > 200 };
}

const isWindowsAbsolutePath = (path: string) => isHostPath(path) && !path.startsWith("/");
type ProjectEntry = { path: string; kind: "file" | "directory" };

export interface FileBreadcrumb {
  label: string;
  path: string;
  kind: "project" | "directory" | "file";
}

export interface FileBreadcrumbChild extends ProjectEntry {
  label: string;
}

export function fileBreadcrumbs(projectName: string, relativePath: string): FileBreadcrumb[] {
  const hostPath = isHostPath(relativePath);
  const windowsPath = isWindowsAbsolutePath(relativePath);
  const separator = windowsPath ? "\\" : "/";
  // `\` is a legal filename character outside Windows paths.
  const parts = relativePath.split(windowsPath ? /[\\/]/ : "/").filter(Boolean);
  const root = relativePath.startsWith("\\\\") ? "\\\\" : relativePath.startsWith("/") ? "/" : "";
  return [
    ...(hostPath ? [] : [{ label: projectName, path: "", kind: "project" as const }]),
    ...parts.map((part, index) => {
      const path = root + parts.slice(0, index + 1).join(separator);
      return {
        label: part,
        // A bare drive (`C:`) means the drive's current directory; its root is `C:\`.
        path: /^[A-Za-z]:$/.test(path) ? `${path}\\` : path,
        kind: index === parts.length - 1 ? ("file" as const) : ("directory" as const),
      };
    }),
  ];
}

// Only workspace-relative segments can be used as directory requests. The
// absolute prefix and standalone files are useful context, never permissions.
export function workspaceBreadcrumbs(root: string, path: string, single: boolean) {
  const external = isHostPath(path);
  const prefix = fileBreadcrumbs("", external ? path : root);
  if (!prefix.length) prefix.push({ label: root, path: root, kind: "project" });
  const last = prefix.pop()!;
  const ancestors = prefix.map(crumb => ({ ...crumb, relative: null }));
  if (single || external) return [...ancestors, { ...last, relative: null }];
  const separator = isWindowsAbsolutePath(root) ? "\\" : "/";
  const base = root.endsWith(separator) ? root : root + separator;
  return [...ancestors, ...fileBreadcrumbs(last.label, path).map(crumb => ({
    ...crumb,
    path: crumb.path ? base + crumb.path.replaceAll("/", separator) : root,
    relative: crumb.path,
  }))];
}

export function fileBreadcrumbChildren(
  entries: readonly ProjectEntry[],
  directoryPath: string,
): FileBreadcrumbChild[] {
  let collator: Intl.Collator | undefined;
  const prefix = directoryPath ? `${directoryPath}/` : "";
  return entries
    .flatMap((entry) => {
      if (!entry.path.startsWith(prefix)) return [];
      const label = entry.path.slice(prefix.length);
      if (!label || label.includes("/")) return [];
      return [{ ...entry, label }];
    })
    .sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
      collator ??= new Intl.Collator(undefined, {
        numeric: true,
        sensitivity: "base",
      });
      return collator.compare(left.label, right.label);
    });
}

export function fileBreadcrumbParent(directoryPath: string): string | null {
  if (!directoryPath) return null;
  const separatorIndex = directoryPath.lastIndexOf("/");
  return separatorIndex === -1 ? "" : directoryPath.slice(0, separatorIndex);
}
