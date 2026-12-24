import { normalizeLineBreaks, type FileContents } from "@pierre/diffs";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { FILE_LINK_REVEAL_UNSAFE_CSS } from "~/components/files/fileSurfaceChrome";
import { useEditableAfterHighlight } from "~/components/files/useEditableAfterHighlight";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { beginComposition, updateDraft, type Draft } from "../core/drafts";
import { PierrePool } from "../core/pierrePool";
import type { Page } from "../core/tabs";
import { preserveCompositionRow } from "./editorComposition";

const createEditor: EditorFactory<undefined, undefined> = (type, options, key) => new Editor(type, options, key);
export type EditorHandle = { goLine: (line: number) => void; find: () => void };

export default function EditableSourceView({ draft, page, wrap, ref, finish }: {
  draft: Draft; page: Page; wrap: boolean; ref: Ref<EditorHandle>; finish: () => void;
}) {
  const theme = useRenderedAppearance();
  const diffTheme = useDiffThemeName(theme);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = root.current!;
    const dispose = preserveCompositionRow(host);
    let finishComposition: (() => void) | undefined;
    const start = () => { finishComposition = beginComposition(draft.key); };
    const end = () => { finishComposition?.(); finishComposition = undefined; };
    // Bubble after Pierre commits the candidate into the shared draft.
    host.addEventListener("compositionstart", start);
    host.addEventListener("compositionend", end);
    return () => {
      host.removeEventListener("compositionstart", start);
      host.removeEventListener("compositionend", end);
      dispose();
      end();
    };
  }, [draft.key]);
  const editor = useRef<Editor<"file"> | null>(null);
  // Only replace Pierre's input for a reload or another pane's edit. Feeding
  // local keystrokes back as a new file interferes with selections and undo.
  const [externalFile, setFile] = useState<FileContents>({ name:page.path, contents:draft.text });
  const [edited, setEdited] = useState<string | null>(null);
  if (draft.text !== (edited ?? externalFile.contents)) {
    setFile({ name:page.path, contents:draft.text });
    setEdited(null);
  }
  const { ready, onPostRender } = useEditableAfterHighlight(externalFile);
  useImperativeHandle(ref, () => ({
    goLine: line => {
      const pos = { line:line - 1, character:0 };
      editor.current?.setSelections([{ start:pos, end:pos, direction:"none" }], { align:"center" });
    },
    find: () => {
      // Pierre exposes its built-in search panel via the editor keymap.
      const content = root.current?.querySelector("diffs-container")?.shadowRoot?.querySelector("[contenteditable=true]");
      const mac = /Mac/.test(navigator.platform);
      content?.dispatchEvent(new KeyboardEvent("keydown", { key:"f", code:"KeyF", metaKey:mac, ctrlKey:!mac, bubbles:true, cancelable:true }));
    },
  }), []);

  return <PierrePool><EditProvider createEditor={createEditor}>
    <div ref={root} className="flex min-h-0 flex-1" onKeyDownCapture={event => {
      // Pierre binds Escape to simplifySelection, even with a single caret.
      // Leave search, IME and real selections to the editor first.
      if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing ||
          event.keyCode === 229 || draft.dirty || draft.saving ||
          root.current?.querySelector("diffs-container")?.shadowRoot?.querySelector("[data-search-panel]")) return;
      const ranges = editor.current?.getViewState().selections;
      if (ranges && (ranges.length > 1 || ranges.some(({ start, end }) =>
        start.line !== end.line || start.character !== end.character))) return;
      event.stopPropagation();
      finish();
    }}>
      <Virtualizer className="file-preview-virtualizer min-h-0 flex-1 overflow-auto"
        config={{ overscrollSize:600, intersectionObserverMargin:1200 }}>
        <File file={externalFile} edit={ready} editStateKey={`${draft.key}:${draft.baseRevision}`} className="min-h-full"
          editorOptions={{
            searchPanel:"editor",
            onAttach: instance => {
              editor.current = instance;
              const viewport = root.current?.querySelector(".file-preview-virtualizer");
              if (viewport) viewport.scrollTop = page.position.top;
              instance.focus({ lineNumber:page.jump ?? "first-visible", preventScroll:!page.jump });
              delete page.jump;
            },
            onComplete: () => { editor.current = null; },
          }}
          onEditChange={({ editor, file }) => {
            if (!draft.dirty && edited === null && normalizeLineBreaks(file.contents) === normalizeLineBreaks(externalFile.contents)) {
              editor.getEditState()?.document?.clearHistory();
              return;
            }
            if (file.contents === draft.text) return;
            setEdited(file.contents);
            updateDraft(draft.key, file.contents);
          }}
          options={{
            disableFileHeader:true, overflow:wrap ? "wrap" : "scroll", theme:diffTheme, themeType:theme,
            preferredHighlighter:PREFERRED_HIGHLIGHTER, unsafeCSS:FILE_LINK_REVEAL_UNSAFE_CSS,
            onPostRender: (_node, instance, phase) => onPostRender(instance.file, phase),
          }} />
      </Virtualizer>
    </div>
  </EditProvider></PierrePool>;
}
