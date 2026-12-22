import { useEffect, useLayoutEffect, useRef, useState, type Dispatch } from "react";
import { File, Search, TextCursorInput, TextSearch } from "lucide-react";
import { search, stopSearch, type Results } from "../core/bridge";
import { basename, looksLikePath, other, type Action, type Group, type Tab } from "../core/tabs";
import { errorMessage, useMessages } from "../core/i18n";

export function Finder({ id, content, close, dispatch, group, tabs, onOpenPath }: {
  id: number; group: Group; tabs?: Tab[]; content: boolean; close: () => void; dispatch: Dispatch<Action>;
  onOpenPath?: (raw: string) => Promise<void>;
}) {
  const t = useMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Results>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [index, setIndex] = useState(0);
  const trimmed = query.trim();
  const directPath = !content && onOpenPath && trimmed && looksLikePath(trimmed) ? trimmed : undefined;
  const matches = tabs?.filter(item => item.page.path.toLowerCase().includes(trimmed.toLowerCase()));
  const hits = matches?.map(tab => ({ path:tab.page.path, line:null, text:"" })) ?? result?.hits ?? [];
  const total = (directPath ? 1 : 0) + hits.length;
  const activeIndex = total ? Math.min(index, total - 1) : 0;
  const title = t(content ? "search" : "quick");

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector("input")?.focus();
    return () => el.close();
  }, []);

  useEffect(() => {
    if (tabs || directPath || content && !trimmed) return;
    let active = true;
    const timer = window.setTimeout(() => {
      search(id, query, content).then(value => {
        if (active) setResult(value);
      }, reason => { if (active && reason !== "cancelled") setError(reason); });
    }, content ? 200 : 65);
    return () => { active = false; clearTimeout(timer); void stopSearch(); };
  }, [id, query, trimmed, content, tabs, directPath]);

  useLayoutEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, result, directPath]);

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
      if (e.key === "Enter") select(activeIndex, e.metaKey || e.ctrlKey);
      else if (e.key === "ArrowDown" || e.key === "ArrowUp")
        setIndex((activeIndex + (e.key === "ArrowDown" ? 1 : -1) + total) % total);
      else return;
      e.preventDefault();
    }}>
    <div className="find-input">{content ? <TextSearch /> : <Search />}
      <input aria-label={title} placeholder={title} maxLength={content ? 500 : 4096} autoComplete="off" spellCheck={false} value={query} readOnly={busy}
        onChange={e => { setQuery(e.target.value); setIndex(0); setResult(undefined); setError(undefined); }} />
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
      {hits.map(({path, line, text}, i) => {
        const row = directPath ? i + 1 : i;
        return <button key={i} type="button" role="option" tabIndex={-1}
          className={content ? "find-hit with-text" : "find-hit"} aria-selected={row === activeIndex} title={path}
          onClick={e => select(row, e.metaKey || e.ctrlKey)}>
          <File /><span className="find-name">{basename(path)}{line ? ":" + line : ""}</span>
          <span className="find-path">{path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)}</span>
          {content && <span className="find-text">{text}</span>}
        </button>;
      })}
    </div>
  </dialog>;
}
