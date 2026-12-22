import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { File, Folder, Search, X } from "lucide-react";
import { historyActivate, historyClear, historyList, historyRemove, type HistoryEntry, type HistorySnapshot } from "../core/bridge";
import { errorMessage, useMessages } from "../core/i18n";

type Row = { kind: "opened" | "recent"; entry: HistoryEntry };

function matchesQuery(entry: HistoryEntry, terms: string[]) {
  if (!terms.length) return true;
  const hay = (entry.name + " " + entry.path).toLowerCase();
  return terms.every(term => hay.includes(term));
}

function parentPath(path: string) {
  const clean = path.replace(/[\\/]+$/, "");
  const cut = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return cut > 0 ? clean.slice(0, cut) : "";
}

export function Switcher({ close }: { close: () => void }) {
  const t = useMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [snapshot, setSnapshot] = useState<HistorySnapshot>();
  const [error, setError] = useState<unknown>();
  const [index, setIndex] = useState(0);

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector("input")?.focus();
    return () => el.close();
  }, []);

  useEffect(() => {
    let active = true;
    void historyList().then(
      value => { if (active) setSnapshot(value); },
      reason => { if (active) setError(reason); },
    );
    return () => { active = false; };
  }, []);

  const { opened, recent, rows } = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const openedRows: Row[] = (snapshot?.opened ?? [])
      .filter(entry => matchesQuery(entry, terms))
      .map(entry => ({ kind: "opened", entry }));
    const recentRows: Row[] = (snapshot?.recent ?? [])
      .filter(entry => matchesQuery(entry, terms))
      .map(entry => ({ kind: "recent", entry }));
    return { opened: openedRows, recent: recentRows, rows: [...openedRows, ...recentRows] };
  }, [snapshot, query]);

  const activeIndex = rows.length ? Math.min(index, rows.length - 1) : 0;

  useLayoutEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, rows.length]);

  function activate(row: Row | undefined, separate = false) {
    if (!row) return;
    const { kind, entry } = row;
    void historyActivate({
      kind,
      path: entry.path,
      window: entry.window,
      projectId: entry.projectId,
      key: entry.key,
      separate,
    }).catch(detail => window.dispatchEvent(new CustomEvent("file-error", { detail })));
    close();
  }

  function clearHistory() {
    void historyClear().then(() => {
      setSnapshot(old => old ? { ...old, recent: [] } : { opened: [], recent: [] });
      setIndex(0);
    }, setError);
  }

  function removeRecent(path: string) {
    void historyRemove(path).then(() => {
      setSnapshot(old => old ? { ...old, recent: old.recent.filter(item => item.path !== path) } : old);
    }, setError);
  }

  const title = t("switcher");
  const renderRow = (row: Row, i: number) => {
    const { entry, kind } = row;
    const key = `${kind}:${entry.window ?? ""}:${entry.projectId ?? ""}:${entry.path}`;
    if (kind === "recent") {
      return <div key={key} role="option" aria-selected={i === activeIndex} className="find-hit-row">
        <button type="button" tabIndex={-1} className="find-hit" title={entry.path}
          onClick={e => activate(row, e.metaKey || e.ctrlKey)}>
          {entry.folder ? <Folder /> : <File />}
          <span className="find-name">{entry.name}</span>
          <span className="find-path">{parentPath(entry.path)}</span>
        </button>
        <button type="button" tabIndex={-1} className="find-remove" aria-label={t("removeRecent")} title={t("removeRecent")}
          onClick={() => removeRecent(entry.path)}>
          <X />
        </button>
      </div>;
    }
    const otherWin = !entry.currentWindow;
    return <button key={key} type="button" role="option" tabIndex={-1}
      className={otherWin ? "find-hit has-badge" : "find-hit"} aria-selected={i === activeIndex} title={entry.path}
      onClick={e => activate(row, e.metaKey || e.ctrlKey)}>
      {entry.folder ? <Folder /> : <File />}
      <span className="find-name">{entry.name}</span>
      <span className="find-path">{parentPath(entry.path)}</span>
      {otherWin && <span className="find-badge">{t("otherWindow")}</span>}
    </button>;
  };

  return <dialog className="finder" ref={dialog} aria-label={title} onCancel={close}
    onPointerDown={e => { if (e.target === e.currentTarget) close(); }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.keyCode === 229 || !rows.length) return;
      if (e.key === "Enter") activate(rows[activeIndex], e.metaKey || e.ctrlKey);
      else if (e.key === "ArrowDown" || e.key === "ArrowUp")
        setIndex((activeIndex + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
      else return;
      e.preventDefault();
    }}>
    <div className="find-input">
      <Search />
      <input aria-label={title} placeholder={title} maxLength={500} autoComplete="off" spellCheck={false}
        value={query} onChange={e => { setQuery(e.target.value); setIndex(0); }} />
      <kbd>Esc</kbd>
    </div>
    <div className="find-results" role="listbox" aria-label={title}>
      {error != null ? <div className="message">{errorMessage(t, error)}</div>
        : snapshot && !rows.length && <div className="message">{query.trim() ? t("none") : t("noHistory")}</div>}
      {opened.length > 0 && <>
        <div className="find-section"><span>{t("openedSection")}</span></div>
        {opened.map((row, i) => renderRow(row, i))}
      </>}
      {recent.length > 0 && <>
        <div className="find-section">
          <span>{t("recentSection")}</span>
          {!query.trim() && <button type="button" className="find-section-action" onClick={clearHistory}>{t("clearRecent")}</button>}
        </div>
        {recent.map((row, i) => renderRow(row, opened.length + i))}
      </>}
    </div>
  </dialog>;
}
