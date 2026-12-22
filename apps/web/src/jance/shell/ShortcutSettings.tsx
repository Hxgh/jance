import { useState } from "react";
import { RotateCcw, Search } from "lucide-react";
import { useMessages } from "../core/i18n";
import { formatShortcutParts } from "../kit/panel";
import {
  allowed, chord, defaults, displayShortcut, resolveShortcutConflict, saveShortcuts, shortcutOwner, useBindings, type Shortcut,
} from "../core/shortcuts";

function searchable(text: string) {
  return text.toLowerCase().replace(/⌘|command|cmd/g, "meta").replace(/⌃|control/g, "ctrl")
    .replace(/⌥|option/g, "alt").replace(/⇧/g, "shift").replace(/↩|return/g, "enter")
    .replace(/⇥/g, "tab").replace(/[+\s]/g, "");
}

type Notice = {
  id: Shortcut;
  text: string;
  conflict?: { value: string; owner: Shortcut };
};

export function ShortcutSettings() {
  const t = useMessages();
  const zh = t("name") === "简策";
  const search = zh ? "搜索操作或快捷键" : "Search actions or shortcuts";
  const reset = zh ? "恢复默认" : "Restore default";
  const record = zh ? "按下快捷键，Esc 取消" : "Press keys…";
  const edit = zh ? "点击录制快捷键" : "Click to record shortcut";
  const labels: Record<Shortcut, string> = {
    openFile:t("openFile"), openFolder:t("open"), newWindow:t("newWindow"), closeWindow:t("closeWindow"),
    quick:t("quick"), switcher:t("switcher"), search:t("search"), refresh:t("refresh"), newTab:t("addTab"),
    close:t("close"), reopen:t("reopen"), nextTab:zh ? "下一个标签" : "Next tab",
    prevTab:zh ? "上一个标签" : "Previous tab", sidebar:t("sidebar"),
    split:zh ? "切换左右分屏" : "Toggle split view", leftGroup:t("leftGroup"), rightGroup:t("rightGroup"),
    git:zh ? "切换差异标签" : "Toggle Diff tab",
    commit:zh ? "提交（仅在提交信息框内）" : "Commit (in commit message field)",
    edit:t("edit"), save:t("save"),
    find:t("find"), goLine:t("goLine"), wrap:t("wrap"), larger:t("larger"), smaller:t("smaller"), reset:t("reset"),
  };
  const groups: [string, Shortcut[]][] = [
    [zh ? "文件与窗口" : "Files and windows", ["openFile","openFolder","newWindow","closeWindow","switcher","quick","search","refresh"]],
    [zh ? "标签与布局" : "Tabs and layout", ["newTab","close","reopen","prevTab","nextTab","sidebar","split","leftGroup","rightGroup"]],
    [zh ? "阅读与编辑" : "Reading and editing", ["edit","save","find","goLine","wrap","larger","smaller","reset"]],
    ["Git", ["git","commit"]],
  ];
  const bindings = useBindings();
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<Shortcut>();
  const [notice, setNotice] = useState<Notice>();
  const [confirm, setConfirm] = useState(false);
  const changed = (id: Shortcut) => bindings[id] !== defaults[id];
  const anyChanged = groups.some(([, ids]) => ids.some(changed));
  const term = searchable(query);
  const filtered = groups.map(([name, ids]) => ({
    name, ids: ids.filter(id => searchable(name + " " + labels[id] + " " + bindings[id]).includes(term)),
  })).filter(group => group.ids.length);

  function stop() {
    setRecording(undefined);
    setNotice(undefined);
  }
  function change(id: Shortcut, value: string, fromReset = false) {
    if (!allowed(value)) {
      setNotice({ id, text: zh ? "此组合不可用，请换一个快捷键" : "Unavailable. Try another shortcut." });
      return;
    }
    const owner = shortcutOwner(bindings, value);
    if (owner && owner !== id) {
      if (fromReset) setRecording(undefined);
      setNotice({
        id,
        text: zh ? "已用于「" + labels[owner] + "」" : "Already used by “" + labels[owner] + "”",
        conflict: { value, owner },
      });
      return;
    }
    saveShortcuts({ ...bindings, [id]: value });
    stop();
  }
  function resolveConflict(id: Shortcut, value: string) {
    const next = resolveShortcutConflict(bindings, id, value);
    if (!next) return;
    saveShortcuts(next);
    stop();
  }
  function conflictActionLabel(owner: Shortcut, value: string) {
    const ownerDefault = defaults[owner];
    const restoresOwner = bindings[owner] !== ownerDefault && ownerDefault !== value && !shortcutOwner(bindings, ownerDefault);
    if (restoresOwner) {
      return zh ? `恢复「${labels[owner]}」默认并应用` : `Restore “${labels[owner]}” & apply`;
    }
    return zh ? `与「${labels[owner]}」交换` : `Swap with “${labels[owner]}”`;
  }

  return <div className="shortcut-settings" data-shortcut-recording={!!recording}
    onKeyDown={event => {
      if (!recording || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") { stop(); return; }
      if (event.repeat || ["Meta","Shift","Alt","Control"].includes(event.key)) return;
      change(recording, chord(event.nativeEvent));
    }}>
    <div className="shortcut-bar">
      <div className="shortcut-search">
        <Search />
        <input aria-label={search} placeholder={search} autoComplete="off" spellCheck={false}
          value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      {anyChanged && <button type="button" className="kit-btn" onBlur={() => setConfirm(false)} onClick={e => {
        e.currentTarget.focus();
        if (!confirm) { setConfirm(true); return; }
        saveShortcuts(defaults);
        setConfirm(false);
        stop();
      }}>{confirm ? (zh ? "确认全部恢复" : "Confirm reset") : (zh ? "全部恢复" : "Reset all")}</button>}
    </div>
    {!filtered.length && <div className="kit-notice">{t("none")}</div>}
    {filtered.map(({ name, ids }) => <div className="shortcut-group" key={name}>
      <h3>{name}</h3>
      <div className="kit-group">
        {ids.map(id => {
          const active = id === recording;
          const rowNotice = notice?.id === id ? notice : undefined;
          const parts = formatShortcutParts(bindings[id]);
          const modified = changed(id);
          const restore = reset + " · " + displayShortcut(defaults[id]);
          return <div className="kit-row kit-binding" key={id}>
            <div>{labels[id]}</div>
            <div className={"kit-actions shortcut-actions" + (active ? " is-recording" : "") + (modified ? "" : " no-reset")}>
              <button type="button" className="kit-recorder" title={edit} aria-pressed={active}
                onClick={e => {
                  e.currentTarget.focus();
                  setNotice(undefined);
                  setRecording(active ? undefined : id);
                }}
                onBlur={() => {
                  if (recording === id) setRecording(undefined);
                  if (notice?.id === id && !notice.conflict) setNotice(undefined);
                }}>
                {active ? <span className="shortcut-hint">{record}</span>
                  : parts.map((part, i) => <kbd key={i}>{part}</kbd>)}
              </button>
              {modified && <button type="button" className="shortcut-reset" aria-label={labels[id] + " · " + restore} title={restore}
                onMouseDown={e => e.preventDefault()}
                onClick={() => change(id, defaults[id], true)}><RotateCcw /></button>}
            </div>
            {rowNotice && <div className="shortcut-status" role="status">
              <span className="kit-status" data-tone="error">{rowNotice.text}</span>
              {rowNotice.conflict && <button type="button" className="shortcut-resolve"
                onMouseDown={e => e.preventDefault()}
                onClick={() => resolveConflict(id, rowNotice.conflict!.value)}>
                {conflictActionLabel(rowNotice.conflict.owner, rowNotice.conflict.value)}
              </button>}
            </div>}
          </div>;
        })}
      </div>
    </div>)}
  </div>;
}
