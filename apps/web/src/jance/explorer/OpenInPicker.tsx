import { ChevronDown, ExternalLink, FolderOpen } from "lucide-react";
import { hasSource } from "../viewers/filePreviewMode";
import { VisualStudioCode } from "~/components/Icons";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Tooltip } from "~/components/ui/tooltip";
import { canOpen, fileAction, type Project } from "../core/bridge";
import { useMessages } from "../core/i18n";

export function OpenInPicker({ project, path }: { project: Project; path: string }) {
  const t = useMessages();
  const options = [
    ...(project.vscode && hasSource(path) ? [{ action: "vscode" as const, label: t("vscode"), icon: VisualStudioCode }] : []),
    { action: "reveal" as const, label: t("reveal"), icon: FolderOpen },
    ...(canOpen(project, path) ? [{ action: "open" as const, label: t("external"), icon: ExternalLink }] : []),
  ];
  const primary = options[0];
  return <div className="open-in">
    <Tooltip label={primary.label}>
      <button type="button" className="open-primary" aria-label={primary.label}
        onClick={() => void fileAction(project, path, primary.action)}><primary.icon /></button>
    </Tooltip>
    {options.length > 1 && <Menu>
      <Tooltip label={t("openIn")}>
        <MenuTrigger className="open-options" aria-label={t("openIn")}><ChevronDown /></MenuTrigger>
      </Tooltip>
      <MenuPopup align="end" className="crumb-menu">
        {options.map(({ action, label, icon: Icon }) =>
          <MenuItem key={action} onClick={() => void fileAction(project, path, action)}><Icon /><span>{label}</span></MenuItem>)}
      </MenuPopup>
    </Menu>}
  </div>;
}
