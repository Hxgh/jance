import { createRoot } from "react-dom/client";
import { App } from "./jance/App";
import { TooltipProvider } from "./components/ui/tooltip";
import "./jance/kit/theme.css";
import "./index.css";
import "./jance/workbench.css";
import "./jance/navigation.css";
import "./jance/file-navigation.css";
import "./jance/collection.css";

createRoot(document.getElementById("root")!).render(<TooltipProvider delay={450}><App /></TooltipProvider>);
