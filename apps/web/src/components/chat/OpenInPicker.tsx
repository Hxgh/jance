import { ChevronDown, ExternalLink, FolderOpen } from "lucide-react";
import { hasSource } from "~/components/files/filePreviewMode";
import { VisualStudioCode } from "~/components/Icons";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { canOpen, fileAction, type Project } from "~/jance/bridge";
import { useMessages } from "~/jance/i18n";

export function OpenInPicker({ project, path, folder }: { project: Project; path: string; folder: boolean }) {
  const t = useMessages();
  const options = [
    ...(project.vscode && hasSource(path) ? [{ action: "vscode" as const, label: t("vscode"), icon: VisualStudioCode }] : []),
    { action: "reveal" as const, label: t("reveal"), icon: FolderOpen },
    ...(!folder && canOpen(project, path) ? [{ action: "open" as const, label: t("external"), icon: ExternalLink }] : []),
  ];
  const primary = options[0];
  return <div className="open-in">
    <button className="open-primary" title={primary.label} aria-label={primary.label}
      onClick={() => void fileAction(project, path, primary.action)}><primary.icon /></button>
    {options.length > 1 && <Menu>
      <MenuTrigger className="open-options" aria-label={t("openIn")} title={t("openIn")}><ChevronDown /></MenuTrigger>
      <MenuPopup align="end" className="crumb-menu">
        {options.map(({ action, label, icon: Icon }) =>
          <MenuItem key={action} onClick={() => void fileAction(project, path, action)}><Icon /><span>{label}</span></MenuItem>)}
      </MenuPopup>
    </Menu>}
  </div>;
}
