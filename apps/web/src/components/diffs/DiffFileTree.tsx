import { useEffect, useState, type Dispatch } from "react";
import { gitChanges, history, type History, type Project, type Change } from "~/jance/bridge";
import { ChevronDown, ChevronRight, GitBranch } from "lucide-react";
import { basename, sameScope, type Comparison, type Action, type Tab } from "~/jance/tabs";
import { errorMessage, type Translate } from "~/jance/i18n";

export function Changes({ project, changes, tab, t, dispatch }: {
  project: Project; changes: Change[]; tab?: Tab; t: Translate; dispatch: Dispatch<Action>;
}) {
  const [folded, setFolded] = useState([false, false]);
  const [scope, setScope] = useState<Comparison | undefined>(tab?.kind === "diff" ? tab.scope : undefined);
  useEffect(() => {
    if (tab?.kind !== "diff") return;
    setScope(old => sameScope(old, tab.scope) ? old : tab.scope);
    setError(undefined);
  }, [tab?.id]);
  const [log, setLog] = useState<History>();
  const [compared, setCompared] = useState<Change[]>();
  const [error, setError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  useEffect(() => project.updates.subscribe(batch => {
    if (batch.git || batch.full) setRevision(n => n + 1);
  }), [project]);
  useEffect(() => {
    let alive = true;
    history(project.id).then(value => { if (alive) setLog(value); }, () => { if (alive) setLog(undefined); });
    return () => { alive = false; };
  }, [project, revision]);
  useEffect(() => {
    if (!scope) return;
    let alive = true;
    gitChanges(project.id, scope).then(value => {
      if (alive) { setCompared(value); setError(undefined); }
    }, e => { if (alive) setError(e); });
    return () => { alive = false; };
  }, [project, scope, revision]);
  const list = scope ? compared : changes;
  return <>
    <div className="git-scope"><GitBranch size={14} />
      <select aria-label={t("changes")} value={scope ? scope.kind + ":" + scope.reference : ""}
        onChange={e => {
          const [kind, reference] = e.target.value.split(":");
          setCompared(undefined);
          setError(undefined);
          setFolded([false, false]);
          setScope(kind === "commit" || kind === "branch" ? { kind, reference } : undefined);
        }}>
        <option value="">{log?.branch || "HEAD"} · {t("working")}</option>
        {!!log?.commits.length && <optgroup label={t("commits")}>
          {log.commits.map(c => <option value={"commit:" + c.id} key={c.id}>{c.id.slice(0,7)} · {c.subject}</option>)}
        </optgroup>}
        {!!log?.branches.length && <optgroup label={t("branches")}>
          {log.branches.map(b => <option value={"branch:" + b} key={b}>{b} … {log.branch || "HEAD"}</option>)}
        </optgroup>}
      </select><ChevronDown size={13} />
    </div>
    {error ? <div className="message">{errorMessage(t, error)}</div>
      : !list?.length ? <div className="message">{t(list ? "clean" : "loading")}</div>
      : [false, true].map((staged, i) => {
    const items = list.filter(change => change.staged === staged);
    if (!items.length) return null;
    const Icon = folded[i] ? ChevronRight : ChevronDown;
    return <section key={i}>
      <button className="change-group" aria-expanded={!folded[i]}
        onClick={() => setFolded(folded.map((value, index) => index === i ? !value : value))}>
        <Icon size={14} />{t(scope ? "changes" : staged ? "staged" : "unstaged")}<span className="count">{items.length}</span>
      </button>
      {!folded[i] && items.map(({ path, status }) => {
        const selected = tab?.page.path === path && (status === "?" ? tab.kind === "file"
          : tab.kind === "diff" && tab.staged === staged && sameScope(scope, tab.scope));
        return <button className={"change" + (selected ? " active" : "")} key={path} title={path}
          onClick={() => dispatch({ type: "open", path, staged: status === "?" ? undefined : staged, scope })}>
          <span className="status" data-status={status}>{status}</span>
          <span className="filename">{basename(path)}</span>
          <span className="dirname">{path.slice(0, path.lastIndexOf("/") + 1)}</span>
        </button>;
      })}
    </section>;
  })}
  </>;
}
