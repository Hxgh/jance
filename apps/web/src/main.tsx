import { createRoot } from "react-dom/client";
import { App } from "./jance/shell/App";
import { TooltipProvider } from "./components/ui/tooltip";
import { hardenDesktop } from "./jance/kit/panel";
import { applyHeaderStyle } from "./jance/kit/settings";
import { matchShortcut } from "./jance/core/shortcuts";
import "./jance/kit/theme.css";
import "./jance/kit/layout.css";
import "./index.css";
import "./jance/styles/workbench.css";
import "./jance/styles/navigation.css";
import "./jance/styles/file-navigation.css";
import "./jance/styles/git.css";
import "./jance/styles/shortcuts.css";

applyHeaderStyle("compact");
const dispose = hardenDesktop({
  allow: event => !!(matchShortcut(event, "app") || matchShortcut(event, "reader") || matchShortcut(event, "editor") ||
    matchShortcut(event, "commit") || (event.target instanceof Element && event.target.closest('[data-shortcut-recording="true"]'))),
});
if (import.meta.hot) import.meta.hot.dispose(dispose);

createRoot(document.getElementById("root")!).render(<TooltipProvider delay={450}><App /></TooltipProvider>);
