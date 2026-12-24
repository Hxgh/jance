import type { ActionInfo, Change } from "../core/bridge.ts";

export function groupChanges(changes:readonly Change[]) {
  return {
    staged:changes.filter(file => file.staged && file.status !== "U"),
    unstaged:changes.filter(file => !file.staged && file.status !== "U"),
    conflicts:changes.filter(file => file.status === "U"),
  };
}

// A commit always uses the entire index, or the entire working set if the
// index is empty. The review filter can only remove rows from these groups.
export function hidesCommitTargets(all:ReturnType<typeof groupChanges>, visible:ReturnType<typeof groupChanges>) {
  return all.staged.length ? visible.staged.length < all.staged.length : visible.unstaged.length < all.unstaged.length;
}

export type GitCommitPreference = "commitPush" | "commit";
export type GitQuickOp = "commit" | "commit_and_push" | "push" | "pull" | "fetch";

export type GitQuickActionReason =
  | "gitConflict"
  | "gitRoot"
  | "gitBusy"
  | "loading"
  | "gitErrorAction"
  | "gitDiverged"
  | "noUpstream";

export type GitQuickActionInput = {
  info?: Pick<ActionInfo, "atRoot" | "upstream" | "ahead" | "behind" | "operation">;
  stagedCount: number;
  unstagedCount: number;
  conflictCount: number;
  preference: GitCommitPreference;
  message?: string;
  busy?: boolean;
  hasError?: boolean;
};

export type GitQuickAction = {
  op: GitQuickOp | null;
  kind: "commit" | "sync" | "none";
  tone: "primary" | "secondary";
  enabled: boolean;
  willStageAll: boolean;
  targetCount: number;
  reason?: GitQuickActionReason;
  showTextarea: boolean;
  canCommit: boolean;
  canCommitAndPush: boolean;
  canPush: boolean;
  canPull: boolean;
  canFetch: boolean;
};

export function resolveGitQuickAction(input: GitQuickActionInput): GitQuickAction {
  const { info, stagedCount, unstagedCount, conflictCount, preference, message = "", busy = false, hasError = false } = input;
  const hasChanges = stagedCount > 0 || unstagedCount > 0;
  const targetCount = stagedCount > 0 ? stagedCount : unstagedCount;
  const willStageAll = hasChanges && stagedCount === 0;
  const showTextarea = hasChanges && !!info?.atRoot;
  const base = {
    op: null as GitQuickOp | null,
    kind: "none" as const,
    tone: "secondary" as const,
    enabled: false,
    willStageAll,
    targetCount,
    showTextarea,
    canCommit: false,
    canCommitAndPush: false,
    canPush: false,
    canPull: false,
    canFetch: false,
  };

  if (hasError) return { ...base, reason: "gitErrorAction" };
  if (conflictCount > 0) return { ...base, reason: "gitConflict" };
  if (busy || !!info?.operation) return { ...base, reason: "gitBusy" };
  if (!info) return { ...base, reason: "loading" };
  if (!info.atRoot) return { ...base, reason: "gitRoot" };

  const hasUpstream = !!info.upstream;
  const { ahead, behind } = info;
  const canFetch = hasUpstream;
  const canPush = hasUpstream && ahead > 0 && behind === 0;

  if (hasChanges) {
    const canCommitAndPush = hasUpstream && behind === 0;
    const op: GitQuickOp = preference === "commitPush" && canCommitAndPush ? "commit_and_push" : "commit";
    return {
      ...base,
      op,
      kind: "commit",
      tone: "primary",
      enabled: message.trim().length > 0,
      canCommit: true,
      canCommitAndPush,
      canPush,
      canPull: false,
      canFetch,
    };
  }

  if (!hasUpstream) return { ...base, reason: "noUpstream" };
  if (ahead > 0 && behind === 0) {
    return { ...base, op: "push", kind: "sync", tone: "primary", enabled: true, canPush: true, canPull: false, canFetch };
  }
  if (behind > 0 && ahead === 0) {
    return { ...base, op: "pull", kind: "sync", tone: "primary", enabled: true, canPush: false, canPull: true, canFetch };
  }
  if (ahead > 0 && behind > 0) {
    return { ...base, reason: "gitDiverged", canPush: false, canPull: false, canFetch };
  }
  return { ...base, op: "fetch", kind: "sync", tone: "secondary", enabled: true, canPush: false, canPull: false, canFetch };
}
