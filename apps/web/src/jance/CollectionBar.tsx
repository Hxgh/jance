import { Files, Folder, Plus, X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { absolutePath, type Project } from "./bridge";
import { useMessages } from "./i18n";

export type Collection = {
  items: Project[];
  active?: Project;
  select: (project: Project) => void;
  close: (project: Project) => void;
  add: () => void;
};

export function CollectionBar({ items, active, select, close, add }: Collection) {
  const t = useMessages();
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline:"nearest", block:"nearest" });
  }, [active]);
  return <header className="collection-bar" data-tauri-drag-region>
    <div ref={list} className="collection-items" role="tablist" aria-label={t("projects")} data-tauri-drag-region
      onWheel={e => { if (!e.deltaX && !e.ctrlKey) e.currentTarget.scrollLeft += e.deltaY; }}>
      {items.map((item, index) => <button key={item.id} role="tab" className="collection-tab"
        aria-selected={active === item} title={item.file ? t("files") : absolutePath(item, "")}
        onClick={() => select(item)} onAuxClick={e => { if (e.button === 1) close(item); }}
        onKeyDown={e => {
          if (e.key === "Delete" || e.key === "Backspace") close(item);
          else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            const next = (index + (e.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
            select(items[next]);
            (list.current?.children[next] as HTMLElement)?.focus();
          } else return;
          e.preventDefault();
        }}>
        {item.file ? <Files /> : <Folder />}<span>{item.file ? t("files") : item.name}</span>
        <X className="close-project" aria-label={t("closeProject")} onClick={e => { e.stopPropagation(); close(item); }} />
      </button>)}
    </div>
    <button className="add-project" aria-label={t("addProject")} title={t("addProject")} onClick={add}><Plus /></button>
  </header>;
}
