import { useCallback, useMemo } from "react";
import type { Ref } from "react";
import type { CodeViewHandle } from "@pierre/diffs/react";
import type { Comparison } from "../core/tabs";
import { getSingularPatch, type CodeViewItem, type FileDiffMetadata } from "@pierre/diffs";
import { StyledDiffCodeView } from "~/components/diffs/StyledDiffCodeView";
import { useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { gitDiffFiles } from "../core/bridge";
import { useMessages } from "../core/i18n";
import { PierrePool } from "../core/pierrePool";

export default function SingleDiffPanel({ projectId, path, patch, staged, version, scope, viewerRef }: {
  projectId: number; path: string; patch: string; staged: boolean; version: number; scope?: Comparison; viewerRef: Ref<CodeViewHandle<undefined, undefined>>;
}) {
  const t = useMessages();
  const themeType = useRenderedAppearance();
  const theme = useDiffThemeName(themeType);
  const items = useMemo<CodeViewItem<undefined>[]>(() => patch ? [
    { type: "diff", id: "diff", version, fileDiff: getSingularPatch(patch) },
  ] : [], [patch, version]);
  const loadDiffFiles = useCallback(async (fileDiff: FileDiffMetadata) => {
    const { oldContents, newContents } = await gitDiffFiles(projectId, path, staged, scope);
    return {
      oldFile: { name: fileDiff.prevName ?? path, contents: oldContents },
      newFile: { name: path, contents: newContents },
    };
  }, [projectId, path, staged, scope]);
  const barLabels = `[data-indicators="bars"] [data-line][data-line-type="change-deletion"]::before { content: "" / ${JSON.stringify(t("removed"))}; }
[data-indicators="bars"] [data-line][data-line-type="change-addition"]::before { content: "" / ${JSON.stringify(t("added"))}; }`;
  if (!patch) return <div className="message">{t("clean")}</div>;
  return <PierrePool>
    <header className="diff-sides">
      <span>{scope ? t(scope.kind === "branch" ? "base" : "parent") : t(staged ? "head" : "left")}</span>
      <span>{scope ? scope.kind === "branch" ? "HEAD" : scope.reference.slice(0, 7) : t(staged ? "left" : "right")}</span>
    </header>
    <StyledDiffCodeView viewerRef={viewerRef} items={items} className="min-h-0 flex-1 overflow-auto"
      unsafeCSSExtra={`[data-diff] { transition: none; }\n${barLabels}`}
      options={{ themeType, theme, diffStyle: "split", disableFileHeader: true,
        diffIndicators: "bars", enableLineSelection: true, loadDiffFiles, preferredHighlighter: PREFERRED_HIGHLIGHTER }} />
  </PierrePool>;
}
