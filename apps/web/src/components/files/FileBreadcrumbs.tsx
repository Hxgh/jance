import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, File, Folder } from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { absolutePath, listDirectory, type Project } from "~/jance/bridge";
import { isExternal } from "~/jance/tabs";
import { errorMessage, useMessages } from "~/jance/i18n";
import { fileBreadcrumbChildren, fileBreadcrumbParent, workspaceBreadcrumbs, type FileBreadcrumbChild } from "./filePath";

type Navigate = (path: string, folder: boolean) => void;

function FolderContentsMenu({ project, root, navigate }: { project: Project; root: string; navigate: Navigate }) {
  const t = useMessages();
  const [directory, setDirectory] = useState<string | null>(null);
  const [items, setItems] = useState<FileBreadcrumbChild[]>();
  const [error, setError] = useState<unknown>();
  const [limit, setLimit] = useState(200);
  const parent = directory === null || directory === root ? null : fileBreadcrumbParent(directory);
  const change = (path: string | null) => {
    setDirectory(path);
    setItems(undefined);
    setError(undefined);
    setLimit(200);
  };
  useEffect(() => {
    if (directory === null) return;
    let active = true;
    listDirectory(project.id, directory).then(paths => {
      if (active) setItems(fileBreadcrumbChildren(paths.map(path => path.endsWith("/")
        ? { kind: "directory", path: path.slice(0, -1) }
        : { kind: "file", path }), directory));
    }, reason => { if (active) setError(reason); });
    return () => { active = false; };
  }, [directory, project.id]);

  return <Menu open={directory !== null} onOpenChange={open => change(open ? root : null)}>
    <MenuTrigger className="crumb-arrow" aria-label={t("browse") + " · " + absolutePath(project, root)}>
      <ChevronRight />
    </MenuTrigger>
    <MenuPopup align="start" className="crumb-menu"
      onKeyDown={event => {
        if (event.key === "ArrowLeft" && parent !== null) {
          event.preventDefault();
          change(parent);
        }
      }}>
      {parent !== null && <MenuItem closeOnClick={false} onClick={() => change(parent)}>
        <ArrowLeft /><span>{t("up")}</span>
      </MenuItem>}
      {!items?.length && <MenuItem disabled>{error ? errorMessage(t, error) : t(items ? "empty" : "loading")}</MenuItem>}
      {items?.slice(0, limit).map(({ path, kind, label }) =>
        <MenuItem key={path} title={label} closeOnClick={kind === "file"}
          onClick={() => kind === "directory" ? change(path) : navigate(path, false)}>
          {kind === "directory" ? <Folder /> : <File />}<span>{label}</span>
          {kind === "directory" && <ChevronRight className="ml-auto" />}
        </MenuItem>)}
      {items && items.length > limit && <MenuItem closeOnClick={false} onClick={() => setLimit(limit + 200)}>{t("more")}</MenuItem>}
    </MenuPopup>
  </Menu>;
}

export function FileBreadcrumbs({ project, path, navigate }: { project: Project; path: string; navigate: Navigate }) {
  const nav = useRef<HTMLElement>(null);
  const fullPath = absolutePath(project, path);
  const crumbs = workspaceBreadcrumbs(absolutePath(project, ""), isExternal(path) ? fullPath : path, project.file);
  useLayoutEffect(() => {
    const container = nav.current!;
    const reveal = () => {
      // Fold the display-only prefix before scrolling any navigable directories.
      container.removeAttribute("data-folded");
      container.toggleAttribute("data-folded", container.scrollWidth > container.clientWidth);
      container.scrollLeft = container.scrollWidth;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(container);
    return () => observer.disconnect();
  }, [path]);
  return <nav ref={nav} data-file-breadcrumbs aria-label={fullPath} title={fullPath}
    onScroll={e => e.currentTarget.toggleAttribute("data-scrolled", e.currentTarget.scrollLeft > 0)}
    onWheel={e => { if (!e.deltaX && !e.ctrlKey) e.currentTarget.scrollLeft += e.deltaY; }}>
    <ol>
      {crumbs.length > 1 && crumbs[0].relative === null && <li className="crumb-ellipsis" aria-hidden>…</li>}
      {crumbs.map(({ label, path: full, relative }, index) => {
        const current = index === crumbs.length - 1;
        return <li key={full} data-ancestor={relative === null && !current || undefined} data-file-crumb data-current-file-crumb={current}>
          {current || relative === null
            ? <span className="crumb-label" title={full} aria-current={current ? "page" : undefined}>{label}</span>
            : <button className="crumb-label" title={full} onClick={() => navigate(relative, true)}>{label}</button>}
          {!current && (relative === null
            ? <span className="crumb-arrow" aria-hidden><ChevronRight /></span>
            : <FolderContentsMenu project={project} root={relative} navigate={navigate} />)}
        </li>;
      })}
    </ol>
  </nav>;
}
