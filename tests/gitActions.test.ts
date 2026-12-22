import test from "node:test";
import assert from "node:assert/strict";
import { resolveGitQuickAction } from "../apps/web/src/jance/git/gitActions.logic.ts";

const baseInfo = {
  atRoot: true,
  upstream: "origin/main",
  ahead: 0,
  behind: 0,
  operation: "",
};

test("resolveGitQuickAction blocks on error, conflict, busy, loading, and non-root", () => {
  assert.equal(resolveGitQuickAction({
    info: baseInfo, stagedCount: 1, unstagedCount: 0, conflictCount: 0,
    preference: "commitPush", message: "fix", hasError: true,
  }).reason, "gitErrorAction");

  const conflicted = resolveGitQuickAction({
    info: baseInfo, stagedCount: 1, unstagedCount: 1, conflictCount: 2,
    preference: "commitPush", message: "fix",
  });
  assert.equal(conflicted.op, null);
  assert.equal(conflicted.enabled, false);
  assert.equal(conflicted.reason, "gitConflict");

  assert.equal(resolveGitQuickAction({
    info: { ...baseInfo, operation: "rebase" }, stagedCount: 1, unstagedCount: 0, conflictCount: 0,
    preference: "commitPush", message: "fix",
  }).reason, "gitBusy");

  assert.equal(resolveGitQuickAction({
    info: baseInfo, stagedCount: 0, unstagedCount: 0, conflictCount: 0,
    preference: "commitPush", busy: true,
  }).reason, "gitBusy");

  assert.equal(resolveGitQuickAction({
    info: undefined, stagedCount: 0, unstagedCount: 1, conflictCount: 0,
    preference: "commitPush", message: "fix",
  }).reason, "loading");

  const subDir = resolveGitQuickAction({
    info: { ...baseInfo, atRoot: false }, stagedCount: 1, unstagedCount: 0, conflictCount: 0,
    preference: "commitPush", message: "fix",
  });
  assert.equal(subDir.reason, "gitRoot");
  assert.equal(subDir.showTextarea, false);
});

test("resolveGitQuickAction resolves commit and commit_and_push modes with selective staging", () => {
  // Empty index + unstaged changes auto-stages all visible unstaged files.
  const autoPush = resolveGitQuickAction({
    info: baseInfo, stagedCount: 0, unstagedCount: 3, conflictCount: 0,
    preference: "commitPush", message: "  ",
  });
  assert.equal(autoPush.op, "commit_and_push");
  assert.equal(autoPush.tone, "primary");
  assert.equal(autoPush.willStageAll, true);
  assert.equal(autoPush.targetCount, 3);
  assert.equal(autoPush.showTextarea, true);
  assert.equal(autoPush.enabled, false);
  assert.equal(autoPush.canCommitAndPush, true);

  // Manual selective staging commits ONLY staged files.
  const stagedOnly = resolveGitQuickAction({
    info: baseInfo, stagedCount: 1, unstagedCount: 4, conflictCount: 0,
    preference: "commitPush", message: "feat: partial",
  });
  assert.equal(stagedOnly.op, "commit_and_push");
  assert.equal(stagedOnly.willStageAll, false);
  assert.equal(stagedOnly.targetCount, 1);
  assert.equal(stagedOnly.enabled, true);

  // Preference "commit" keeps primary action local-only.
  const commitPref = resolveGitQuickAction({
    info: baseInfo, stagedCount: 2, unstagedCount: 0, conflictCount: 0,
    preference: "commit", message: "chore: local",
  });
  assert.equal(commitPref.op, "commit");
  assert.equal(commitPref.canCommitAndPush, true);
  assert.equal(commitPref.enabled, true);

  // Behind upstream or no upstream falls back primary to local commit.
  const behind = resolveGitQuickAction({
    info: { ...baseInfo, behind: 2 }, stagedCount: 0, unstagedCount: 1, conflictCount: 0,
    preference: "commitPush", message: "wip",
  });
  assert.equal(behind.op, "commit");
  assert.equal(behind.canCommitAndPush, false);
  assert.equal(behind.canCommit, true);
  assert.equal(behind.canFetch, true);

  const noUpstream = resolveGitQuickAction({
    info: { ...baseInfo, upstream: "" }, stagedCount: 1, unstagedCount: 0, conflictCount: 0,
    preference: "commitPush", message: "init",
  });
  assert.equal(noUpstream.op, "commit");
  assert.equal(noUpstream.canCommitAndPush, false);
  assert.equal(noUpstream.canFetch, false);
});

test("resolveGitQuickAction resolves clean working tree sync states", () => {
  const push = resolveGitQuickAction({
    info: { ...baseInfo, ahead: 2 }, stagedCount: 0, unstagedCount: 0, conflictCount: 0,
    preference: "commitPush",
  });
  assert.equal(push.op, "push");
  assert.equal(push.tone, "primary");
  assert.equal(push.showTextarea, false);
  assert.equal(push.enabled, true);
  assert.equal(push.canPush, true);
  assert.equal(push.canPull, false);

  const pull = resolveGitQuickAction({
    info: { ...baseInfo, behind: 3 }, stagedCount: 0, unstagedCount: 0, conflictCount: 0,
    preference: "commitPush",
  });
  assert.equal(pull.op, "pull");
  assert.equal(pull.tone, "primary");
  assert.equal(pull.enabled, true);
  assert.equal(pull.canPull, true);

  const diverged = resolveGitQuickAction({
    info: { ...baseInfo, ahead: 1, behind: 2 }, stagedCount: 0, unstagedCount: 0, conflictCount: 0,
    preference: "commitPush",
  });
  assert.equal(diverged.op, null);
  assert.equal(diverged.enabled, false);
  assert.equal(diverged.reason, "gitDiverged");
  assert.equal(diverged.canFetch, true);
  assert.equal(diverged.canPush, false);
  assert.equal(diverged.canPull, false);

  const synced = resolveGitQuickAction({
    info: baseInfo, stagedCount: 0, unstagedCount: 0, conflictCount: 0,
    preference: "commitPush",
  });
  assert.equal(synced.op, "fetch");
  assert.equal(synced.tone, "secondary");
  assert.equal(synced.enabled, true);

  const localOnly = resolveGitQuickAction({
    info: { ...baseInfo, upstream: "" }, stagedCount: 0, unstagedCount: 0, conflictCount: 0,
    preference: "commitPush",
  });
  assert.equal(localOnly.op, null);
  assert.equal(localOnly.enabled, false);
  assert.equal(localOnly.reason, "noUpstream");
  assert.equal(localOnly.canFetch, false);
});
