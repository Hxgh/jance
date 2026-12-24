import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type ReactNode } from "react";
import { CaseSensitive, File, Regex, Search, TextCursorInput, TextSearch, WholeWord } from "lucide-react";
import { Tooltip } from "~/components/ui/tooltip";
import { search, stopSearch, type Results } from "../core/bridge";
import { basename, looksLikePath, other, type Action, type Group, type Tab } from "../core/tabs";
import { errorMessage, useMessages } from "../core/i18n";

function renderHighlightedText(text: string, matches?: [number, number][]): ReactNode {
  if (!matches?.length) return text;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < matches.length; i++) {
    const [start, end] = matches[i]!;
    if (start < cursor || end <= start || end > text.length) continue;
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(<mark key={i} className="find-match">{text.slice(start, end)}</mark>);
    cursor = end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts.length ? parts : text;
}

export function Finder({ id, content, close, dispatch, group, tabs, onOpenPath }: {
  id: number; group: Group; tabs?: Tab[]; content: boolean; close: () => void; dispatch: Dispatch<Action>;
  onOpenPath?: (raw: string) => Promise<void>;
}) {
  const t = useMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [result, setResult] = useState<Results>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [index, setIndex] = useState(0);
  const trimmed = query.trim();
  const directPath = !content && onOpenPath && trimmed && looksLikePath(trimmed) ? trimmed : undefined;
  const matches = tabs?.filter(item => item.page.path.toLowerCase().includes(trimmed.toLowerCase()));
  const hits: Results["hits"] = matches?.map(tab => ({ path:tab.page.path, line:null, text:"" })) ?? result?.hits ?? [];
  const total = (directPath ? 1 : 0) + hits.length;
  const activeIndex = total ? Math.min(index, total - 1) : 0;
  const title = t(content ? "search" : "quick");

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    inputRef.current?.focus();
    return () => el.close();
  }, []);

  useEffect(() => {
    if (tabs || directPath || content && !trimmed) return;
    let active = true;
    const timer = window.setTimeout(() => {
      search(id, query, content, content ? { caseSensitive, wholeWord, regex } : undefined).then(value => {
        if (active) setResult(value);
      }, reason => { if (active && reason !== "cancelled") setError(reason); });
    }, content ? 200 : 65);
    return () => { active = false; clearTimeout(timer); void stopSearch(); };
  }, [id, query, trimmed, content, tabs, directPath, caseSensitive, wholeWord, regex]);

  useLayoutEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, result, directPath]);

  function toggleOption(setter: (fn: (old: boolean) => boolean) => void) {
    setter(old => !old);
    setIndex(0);
    setResult(undefined);
    setError(undefined);
    inputRef.current?.focus();
  }

  function select(row: number, split = false) {
    if (busy) return;
    if (directPath && row === 0) {
      setBusy(true);
      setError(undefined);
      void onOpenPath!(directPath).then(close, reason => { setError(reason); setBusy(false); });
      return;
    }
    const hitIndex = directPath ? row - 1 : row;
    const hit = hits[hitIndex];
    if (!hit) return;
    const tab = matches?.[hitIndex];
    if (tab) dispatch({type:split ? "split" : "focus",id:tab.id});
    else dispatch({ type: "open", path: hit.path, line: hit.line ?? undefined, destination:{group:split ? other(group) : group} });
    close();
  }

  return <dialog className="finder" ref={dialog} aria-label={title} onCancel={close}
    onPointerDown={e => { if (e.target === e.currentTarget) close(); }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.keyCode === 229 || !total) return;
      if (e.key === "Enter" && e.target instanceof HTMLButtonElement) return;
      if (e.key === "Enter") select(activeIndex, e.metaKey || e.ctrlKey);
      else if (e.key === "ArrowDown" || e.key === "ArrowUp")
        setIndex((activeIndex + (e.key === "ArrowDown" ? 1 : -1) + total) % total);
      else return;
      e.preventDefault();
    }}>
    <div className="find-input">{content ? <TextSearch /> : <Search />}
      <input ref={inputRef} aria-label={title} placeholder={title} maxLength={content ? 500 : 4096} autoComplete="off" spellCheck={false} value={query} readOnly={busy}
        onChange={e => { setQuery(e.target.value); setIndex(0); setResult(undefined); setError(undefined); }} />
      {content && <div className="find-options">
        <Tooltip label={t("matchCase")}>
          <button type="button" aria-label={t("matchCase")} aria-pressed={caseSensitive}
            onClick={() => toggleOption(setCaseSensitive)}><CaseSensitive /></button>
        </Tooltip>
        <Tooltip label={t("wholeWord")}>
          <button type="button" aria-label={t("wholeWord")} aria-pressed={wholeWord}
            onClick={() => toggleOption(setWholeWord)}><WholeWord /></button>
        </Tooltip>
        <Tooltip label={t("regexSearch")}>
          <button type="button" aria-label={t("regexSearch")} aria-pressed={regex}
            onClick={() => toggleOption(setRegex)}><Regex /></button>
        </Tooltip>
      </div>}
      <kbd>{result?.truncated ? t("capped") : "Esc"}</kbd>
    </div>
    <div className="find-results" role="listbox" aria-label={title}>
      {error != null ? <div className="message error">{errorMessage(t, error)}</div>
        : !directPath && (result || tabs) && !hits.length && <div className="message">{t("none")}</div>}
      {directPath && <button key="open-path" type="button" role="option" tabIndex={-1}
        className="find-hit" aria-selected={activeIndex === 0} title={directPath}
        onClick={() => select(0)}>
        <TextCursorInput />
        <span className="find-name">{t("openPath")}</span>
        <span className="find-path">{directPath}</span>
      </button>}
      {hits.map(({ path, line, text, matches: ranges }, i) => {
        const row = directPath ? i + 1 : i;
        return <button key={i} type="button" role="option" tabIndex={-1}
          className={content ? "find-hit with-text" : "find-hit"} aria-selected={row === activeIndex} title={path}
          onClick={e => select(row, e.metaKey || e.ctrlKey)}>
          <File /><span className="find-name">{basename(path)}{line ? ":" + line : ""}</span>
          <span className="find-path">{path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)}</span>
          {content && <span className="find-text">{renderHighlightedText(text, ranges)}</span>}
        </button>;
      })}
    </div>
  </dialog>;
}
