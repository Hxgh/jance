import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type UIEvent } from "react";
import { ArrowUp, File, Folder, RefreshCw } from "lucide-react";
import { listDirectory, type Project } from "~/jance/bridge";
import { errorMessage, useMessages } from "~/jance/i18n";
import type { Batch } from "~/jance/updates";
import { directories } from "~/jance/updates";
import { fileBreadcrumbChildren, fileBreadcrumbParent, type FileBreadcrumbChild } from "./filePath";

const PAGE_SIZE = 200;

export type FolderSurfaceProps = {
  project: Project;
  directory: string;
  navigate: (path: string, folder: boolean) => void;
};

type ListingState = {
  items?: FileBreadcrumbChild[];
  error?: unknown;
};

export function FolderSurface({ project, directory, navigate }: FolderSurfaceProps) {
  const t = useMessages();
  const currentDir = directory.replace(/\/+$/, "");
  const base = currentDir ? `${currentDir}/` : "";
  const parent = fileBreadcrumbParent(currentDir);

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [listing, setListing] = useState<ListingState>();
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    let running = false;
    let queued = false;

    async function load() {
      if (running) {
        queued = true;
        return;
      }
      running = true;
      do {
        queued = false;
        try {
          const paths = await listDirectory(project.id, currentDir);
          if (!active) return;
          const items = fileBreadcrumbChildren(
            paths.map((path) =>
              path.endsWith("/")
                ? { kind: "directory", path: path.slice(0, -1) }
                : { kind: "file", path },
            ),
            currentDir,
          );
          setListing({ items });
        } catch (error) {
          if (active) setListing({ error });
        }
      } while (active && queued);
      running = false;
    }

    void load();
    const stop = project.updates.subscribe((batch: Batch) => {
      if (directories(batch, [], base).length > 0) {
        void load();
      }
    });
    return () => {
      active = false;
      stop();
    };
  }, [project.id, project.updates, currentDir, base]);

  const { items, error } = listing ?? {};
  const needle = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    if (!items) return [];
    if (!needle) return items;
    return items.filter((item) => item.label.toLowerCase().includes(needle));
  }, [items, needle]);

  const visibleItems = useMemo(() => filtered.slice(0, limit), [filtered, limit]);
  const clampedIndex = visibleItems.length ? Math.min(activeIndex, visibleItems.length - 1) : 0;

  useLayoutEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [clampedIndex]);

  const statusMessage =
    error != null
      ? errorMessage(t, error)
      : items === undefined
        ? t("loading")
        : items.length === 0
          ? t("empty")
          : filtered.length === 0
            ? t("none")
            : undefined;

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
    if (event.key === "Escape" && query) {
      event.preventDefault();
      setQuery("");
      setActiveIndex(0);
      setLimit(PAGE_SIZE);
      if (listRef.current) listRef.current.scrollTop = 0;
      return;
    }
    if (event.target instanceof Element && event.target.closest("button")) return;
    if (!visibleItems.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (clampedIndex + 1 >= visibleItems.length && filtered.length > visibleItems.length) {
        setLimit((count) => Math.min(filtered.length, count + PAGE_SIZE));
        setActiveIndex(clampedIndex + 1);
      } else {
        setActiveIndex((clampedIndex + 1) % visibleItems.length);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((clampedIndex - 1 + visibleItems.length) % visibleItems.length);
    } else if (event.key === "Enter") {
      const target = visibleItems[clampedIndex];
      if (!target) return;
      event.preventDefault();
      navigate(target.path, target.kind === "directory");
    }
  }

  function handleScroll(event: UIEvent<HTMLDivElement>) {
    if (filtered.length <= limit) return;
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 160) {
      setLimit((count) => Math.min(filtered.length, count + PAGE_SIZE));
    }
  }

  return (
    <div
      className="folder-surface flex min-h-0 flex-1 flex-col overflow-hidden"
      onKeyDown={handleKeyDown}
    >
      <div className="folder-filter">
        <button
          type="button"
          aria-label={t("up")}
          title={t("up")}
          disabled={parent === null}
          onClick={() => {
            if (parent !== null) navigate(parent, true);
          }}
        >
          <ArrowUp />
        </button>
        <input
          role="searchbox"
          placeholder={t("filter")}
          aria-label={t("filter")}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActiveIndex(0);
            setLimit(PAGE_SIZE);
            if (listRef.current) listRef.current.scrollTop = 0;
          }}
        />
        <button
          type="button"
          aria-label={t("refresh")}
          title={t("refresh")}
          onClick={project.updates.refresh}
        >
          <RefreshCw />
        </button>
      </div>
      {statusMessage !== undefined ? (
        <div className="message">{statusMessage}</div>
      ) : (
        <div ref={listRef} className="scroll-view folder-list" onScroll={handleScroll}>
          <div role="listbox" tabIndex={0} aria-label={t("files")}>
            {visibleItems.map((item, index) => (
              <div
                key={item.path}
                role="option"
                tabIndex={-1}
                aria-selected={index === clampedIndex}
                data-item-path={item.kind === "file" ? item.path : undefined}
                data-kind={item.kind}
                className="folder-row"
                title={item.label}
                onClick={(event) => {
                  if (
                    event.defaultPrevented ||
                    event.button !== 0 ||
                    event.ctrlKey ||
                    event.metaKey ||
                    event.shiftKey ||
                    event.altKey
                  ) {
                    return;
                  }
                  setActiveIndex(index);
                  navigate(item.path, item.kind === "directory");
                }}
              >
                {item.kind === "directory" ? <Folder /> : <File />}
                <span className="folder-name">{item.label}</span>
              </div>
            ))}
          </div>
          {filtered.length > visibleItems.length && (
            <button
              type="button"
              className="folder-more"
              onClick={() => setLimit((count) => count + PAGE_SIZE)}
            >
              {t("more")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
