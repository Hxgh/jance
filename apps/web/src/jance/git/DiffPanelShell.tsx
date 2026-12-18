import type { ReactNode } from "react";

/** The active pane portals its tree to the one window-level drawer. */
export function DiffPanelShell({ toolbar, children }: { toolbar: ReactNode; children: ReactNode }) {
  return <section className="diff-panel-shell">
    <header className="diff-panel-toolbar">{toolbar}</header>
    <div className="diff-panel-stream">{children}</div>
  </section>;
}

