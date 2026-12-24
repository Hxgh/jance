import { prepareFileTreeInput } from "@pierre/trees";
import type { Change, DiffFile, DiffScope } from "../core/bridge";

export type DiffTreeRow = { path: string; label: string; depth: number; change?: Change };

// The same path can have both an index patch and a working-tree patch.
export const diffItemId = (file:Change) => (file.staged ? "index:" : "work:") + file.path;

const isTestFile = (path:string) => /(^|\/)(?:test|tests|__tests__)(\/|$)|(?:\.test|\.spec)\.[^/]+$/i.test(path);

export function reviewChanges<T extends Change>(changes:T[], scope:DiffScope, hideTests:boolean) {
  const staged = scope === "staged" ? true : scope === "unstaged" ? false : undefined;
  if (staged === undefined && !hideTests) return changes;
  return changes.filter(file => (staged === undefined || file.staged === staged) &&
    (!hideTests || !isTestFile(file.path)));
}

export function canOpenDiff(file:Change | DiffFile) {
  // Without a batch (e.g. >500 entries), the single-file command validates the patch.
  return file.status !== "U" && (!("patch" in file) || (!!file.patch && !file.error));
}

/** Converts git status entries to Pierre's canonical path order and rows. */
export function buildDiffFileTreeRows(changes: readonly Change[], collapsed: ReadonlySet<string> = new Set()): DiffTreeRow[] {
  const byPath = new Map(changes.map(change => [change.path, change]));
  const paths = prepareFileTreeInput([...byPath.keys()]).paths;
  const rows: DiffTreeRow[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    let start = 0;
    let depth = 0;
    let hidden = false;
    for (let end = path.indexOf("/"); end >= 0; end = path.indexOf("/", start)) {
      const directory = path.slice(0, end + 1);
      if (!seen.has(directory)) {
        rows.push({ path: directory, label: path.slice(start, end), depth });
        seen.add(directory);
      }
      if (collapsed.has(directory)) {
        hidden = true;
        break;
      }
      start = end + 1;
      depth += 1;
    }
    if (!hidden) {
      rows.push({ path, label: path.slice(start), depth, change: byPath.get(path) });
    }
  }
  return rows;
}

export function diffStats(changes: readonly { additions: number; deletions: number }[]) {
  return changes.reduce((total, value) => ({ additions: total.additions + value.additions, deletions: total.deletions + value.deletions }), { additions: 0, deletions: 0 });
}

