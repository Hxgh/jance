import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { FolderOpen } from "lucide-react";
import { getSingularPatch, type CodeViewItem, type FileDiffMetadata } from "@pierre/diffs";
import type { CodeViewHandle } from "@pierre/diffs/react";
import { StyledDiffCodeView } from "~/components/diffs/StyledDiffCodeView";
import { DiffFileStatus } from "./DiffFileStatus";
import { diffItemId } from "./diffFileTree.logic";
import { useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { gitDiffFiles, type Change, type DiffFile } from "../core/bridge";
import { useMessages } from "../core/i18n";
import { PierrePool } from "../core/pierrePool";
import { matchShortcut } from "../core/shortcuts";
import type { Comparison } from "../core/tabs";

type Props = {
  projectId:number; scope?:Comparison;
  files:readonly DiffFile[]; filtered:boolean; version:number; diffStyle:"unified" | "split"; wrap:boolean; whitespace:boolean;
  current:boolean; showScope:boolean; blocked:boolean; collapsed:ReadonlySet<string>; reveal?:{ id:string };
  toggle:(id:string) => void; onDiff:(file:Change) => void;
  onOpenFile?:(path:string) => void; onStage?:(file:DiffFile) => void; onDiscard?:(file:DiffFile) => void; onExitReview?:() => void;
};

// Only the display copy gets markers. Git headers, hunk coordinates and the
// original patch used by the single-file reader stay untouched.
const mark = (line:string) => line.replaceAll(" ", "·").replaceAll("\t", "→\t");

export function MultiFileDiffPanel({ projectId, scope, files, filtered, version, diffStyle, wrap, whitespace, current, showScope, blocked,
  collapsed, reveal, toggle, onDiff, onOpenFile, onStage, onDiscard, onExitReview }:Props) {
  const t = useMessages();
  const themeType = useRenderedAppearance();
  const theme = useDiffThemeName(themeType);
  const viewer = useRef<CodeViewHandle<undefined, undefined>>(null);
  const parsed = useMemo(() => {
    const headers = new Map<string, DiffFile>();
    const items:CodeViewItem<undefined>[] = files.map(file => {
      const id = diffItemId(file);
      headers.set(id, file);
      if (file.patch && !file.error) {
        try {
          const diff = getSingularPatch(file.patch);
          const base = whitespace ? { ...diff, additionLines:diff.additionLines.map(mark),
            deletionLines:diff.deletionLines.map(mark) } : diff;
          const fileDiff:FileDiffMetadata = { ...base, cacheKey:`${id}:${version}:${Number(whitespace)}` };
          return { id, type:"diff", fileDiff };
        } catch {
          headers.set(id, { ...file, error:"gitError" });
        }
      }
      // A collapsed file item keeps status-only rows addressable by the
      // same virtual scroll API as normal patches, in the same order.
      return { id, type:"file", file:{ name:file.path, contents:"" }, collapsed:true };
    });
    return { headers, items };
  }, [files, version, whitespace]);
  const loadDiffFiles = useCallback(async (fileDiff:FileDiffMetadata) => {
    const key = fileDiff.cacheKey?.split(":").slice(0, -2).join(":");
    const entry = (key ? parsed.headers.get(key) : undefined)
      ?? files.find(item => item.path === fileDiff.name);
    const { oldContents, newContents } = await gitDiffFiles(
      projectId,
      entry?.path ?? fileDiff.name,
      entry?.staged ?? false,
      scope,
    );
    const oldText = whitespace ? oldContents.split("\n").map(mark).join("\n") : oldContents;
    const newText = whitespace ? newContents.split("\n").map(mark).join("\n") : newContents;
    return {
      oldFile: { name:fileDiff.prevName ?? fileDiff.name, contents:oldText },
      newFile: { name:fileDiff.name, contents:newText },
    };
  }, [files, parsed.headers, projectId, scope, whitespace]);
  const items = useMemo(() => parsed.items.map(item => {
    const folded = item.type === "file" || collapsed.has(item.id);
    return { ...item, collapsed:folded, version:version * 4 + Number(whitespace) * 2 + Number(folded) };
  }), [parsed, collapsed, version, whitespace]);
  useLayoutEffect(() => {
    if (!reveal || !viewer.current) return;
    try {
      viewer.current.scrollTo({ type: "item", id: reveal.id, align: "start", behavior: "instant" });
    } catch { /* virtualized item may not yet be measured */ }
  }, [reveal]);
  useEffect(() => {
    if (!current) return;
    const find = (event:KeyboardEvent) => {
      if (matchShortcut(event, "reader") !== "find" || !viewer.current) return;
      event.preventDefault();
      viewer.current.openSearch();
    };
    window.addEventListener("keydown", find);
    return () => window.removeEventListener("keydown", find);
  }, [current]);

  const barLabels = `[data-indicators="bars"] [data-line][data-line-type="change-deletion"]::before { content: "" / ${JSON.stringify(t("removed"))}; }
[data-indicators="bars"] [data-line][data-line-type="change-addition"]::before { content: "" / ${JSON.stringify(t("added"))}; }`;
  if (!items.length) return <div className="message">
    <span>{t(filtered ? "none" : "clean")}</span>
    {onExitReview && <button type="button" className="open-folder" onClick={onExitReview}><FolderOpen />{t("browse")}</button>}
  </div>;
  return <PierrePool><StyledDiffCodeView viewerRef={viewer} items={items} className="multi-file-diff min-h-0 flex-1 overflow-auto"
    renderCustomHeader={item => {
      const file = parsed.headers.get(item.id);
      if (!file) return null;
      return <DiffFileStatus file={file} collapsed={!!item.collapsed} blocked={blocked} showScope={showScope}
        toggle={item.type === "diff" ? () => toggle(item.id) : undefined}
        onDiff={() => onDiff(file)}
        onOpen={onOpenFile && file.status !== "D" ? () => onOpenFile(file.path) : undefined}
        onDiscard={onDiscard && !file.staged && file.status !== "U" ? () => onDiscard(file) : undefined}
        onToggleStage={onStage && (() => onStage(file))} />;
    }}
    unsafeCSSExtra={`[data-diff] { transition: none; } [data-diffs-header] { padding-inline: 0 !important; }\n${barLabels}`}
    options={{ themeType, theme, diffStyle, overflow:wrap ? "wrap" : "scroll", disableFileHeader:false,
      diffIndicators:"bars", enableLineSelection:true, loadDiffFiles, preferredHighlighter:PREFERRED_HIGHLIGHTER }} /></PierrePool>;
}

