import { useEffect, useLayoutEffect, useRef, useState, type Dispatch } from "react";
import { File, Search, TextSearch } from "lucide-react";
import { search, stopSearch, type Results } from "../core/bridge";
import { basename, other, type Action, type Group, type Tab } from "../core/tabs";
import { errorMessage, useMessages } from "../core/i18n";

export function Finder({ id, content, close, dispatch, group, tabs }: {
  id: number; group: Group; tabs?: Tab[]; content: boolean; close: () => void; dispatch: Dispatch<Action>;
}) {
  const t = useMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Results>();
  const [error, setError] = useState<unknown>();
  const [index, setIndex] = useState(0);
  const matches = tabs?.filter(item => item.page.path.toLowerCase().includes(query.trim().toLowerCase()));
  const hits = matches?.map(tab => ({ path:tab.page.path, line:null, text:"" })) ?? result?.hits ?? [];
  const title = t(content ? "search" : "quick");

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector("input")?.focus();
    return () => el.close();
  }, []);

  useEffect(() => {
    if (tabs || content && !query.trim()) return;
    let active = true;
    const timer = window.setTimeout(() => {
      search(id, query, content).then(value => {
        if (active) setResult(value);
      }, reason => { if (active && reason !== "cancelled") setError(reason); });
    }, content ? 200 : 65);
    return () => { active = false; clearTimeout(timer); void stopSearch(); };
  }, [id, query, content, tabs]);

  useLayoutEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, result]);

  function select(row: number, split = false) {
    const hit = hits[row];
    if (!hit) return;
    const tab = matches?.[row];
    if (tab) dispatch({type:split ? "split" : "focus",id:tab.id});
    else dispatch({ type: "open", path: hit.path, line: hit.line ?? undefined, destination:{group:split ? other(group) : group} });
    close();
  }

  return <dialog className="finder" ref={dialog} aria-label={title} onCancel={close}
    onPointerDown={e => { if (e.target === e.currentTarget) close(); }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.keyCode === 229 || !hits.length) return;
      if (e.key === "Enter") select(index, e.metaKey || e.ctrlKey);
      else if (e.key === "ArrowDown" || e.key === "ArrowUp")
        setIndex((index + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length);
      else return;
      e.preventDefault();
    }}>
    <div className="find-input">{content ? <TextSearch /> : <Search />}
      <input aria-label={title} placeholder={title} maxLength={500} autoComplete="off" spellCheck={false} value={query}
        onChange={e => { setQuery(e.target.value); setIndex(0); setResult(undefined); setError(undefined); }} />
      <kbd>{result?.truncated ? t("capped") : "Esc"}</kbd>
    </div>
    <div className="find-results" role="listbox" aria-label={title}>
      {error != null ? <div className="message">{errorMessage(t, error)}</div>
        : (result || tabs) && !hits.length && <div className="message">{t("none")}</div>}
      {hits.map(({path, line, text}, i) => <button key={i} type="button" role="option" tabIndex={-1}
        className={content ? "find-hit with-text" : "find-hit"} aria-selected={i === index} title={path}
        onClick={e => select(i, e.metaKey || e.ctrlKey)}>
        <File /><span className="find-name">{basename(path)}{line ? ":" + line : ""}</span>
        <span className="find-path">{path.slice(0, path.lastIndexOf("/") + 1)}</span>
        {content && <span className="find-text">{text}</span>}
      </button>)}
    </div>
  </dialog>;
}
