import { defineConfig, type Plugin } from "vite";
import { createRequire } from "node:module";
import { cpSync, existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readerModules } from "./scripts/reader-modules";

// Keep PDF.js CMaps, fonts and decoder data offline. The worker resolves
// these by file name; resources in the Office workers are emitted by Vite.
function viewerAssets(): Plugin {
  const resolve = createRequire(import.meta.url).resolve;
  const pdf = dirname(resolve("pdfjs-dist/package.json"));
  const fonts = createRequire(resolve("@betteroffice/fonts/package.json"));
  const latin = dirname(fonts.resolve("@betteroffice/fonts-latin/package.json"));
  const folders = ["cmaps", "standard_fonts", "wasm"];
  return {
    name: "viewer-assets",
    configureServer(server) {
      server.middlewares.use((req, _, next) => {
        if (req.url?.startsWith("/pdfjs/")) req.url = "/node_modules/pdfjs-dist/" + req.url.slice(7);
        next();
      });
    },
    writeBundle({ dir }) {
      if (!dir) return;
      for (const folder of folders) cpSync(join(pdf, folder), join(dir, "pdfjs", folder), {
        recursive: true,
        filter: path => folder !== "wasm" || !/(?:_nowasm_fallback\.js$|^quickjs-eval\.)/.test(basename(path)),
      });
      const office = ["docx", "xlsx", "pptx", "docx-i18n", "xlsx-i18n", "pptx-i18n",
        "docx-react", "xlsx-react", "pptx-react", "fonts", "fonts-cjk", "fonts-latin"];
      const runtime = [
        "pdfjs-dist", "pele", "dompurify",
        "@pierre/diffs", "@pierre/trees", "@base-ui/react",
        "react", "react-dom", "lucide-react", "react-markdown", "remark-gfm",
        "react-json-tree", "clsx", "tailwind-merge", "class-variance-authority",
        ...office.map(n => "@betteroffice/" + n),
      ];
      for (const name of runtime) {
        const path = name === "@betteroffice/fonts-latin" ? latin : join("node_modules", name);
        for (const file of ["LICENSE", "LICENSE.md", "license", "LICENSES", "LICENSE-MPL", "NOTICE", "NOTICE.md"]) {
          if (existsSync(join(path, file))) cpSync(join(path, file), join(dir, "licenses", name, file), { recursive: true });
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), readerModules(), viewerAssets()],
  worker: { format: "es", plugins: () => [readerModules()] },
  optimizeDeps: { exclude: ["@betteroffice/docx-react", "@betteroffice/xlsx-react", "@betteroffice/pptx-react", "@betteroffice/fonts", "@betteroffice/docx", "@betteroffice/pptx", "@betteroffice/xlsx"] },
  resolve: { alias: { "~": decodeURIComponent(new URL("./apps/web/src", import.meta.url).pathname).replace(/^\/(\w:)/, "$1") } },
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  build: {
    target: ["es2022", "safari16.4"],
    // Bundled offline: BetterOffice's largest lazy reader module is ~1.67 MB.
    chunkSizeWarningLimit: 1700,
  },
});
