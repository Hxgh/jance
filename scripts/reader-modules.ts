import type { Plugin } from "vite";

// BetterOffice 0.6.1 ships both standalone ESM and pre-bundled worker code.
// Rewrite before Vite discovers new URL() assets, never the installed packages.
// DocxEditor still needs docx_edit for warm/openSource/commandInit even in
// viewing mode, and docx_query for selection. Neither is an optional export.
const unusedWasm = /new URL\("\.\/generated\/(?:preflight\/)?((?:docx|pptx|xlsx)_preflight|(?:pptx|xlsx)_wasm)_bg\.wasm",\s*import\.meta\.url\)/g;
const sliceManifest = /,\s*slices:\s*\{[^{}]*\/slices\.json"[^{}]*\}/g;
const decoder = 'import { decodeFontFaceOutsideEngine as janceDecode } from "@betteroffice/fonts";';

function replaceOnce(code: string, from: string, to: string) {
  if (!code.includes(from) || code.indexOf(from) !== code.lastIndexOf(from)) {
    throw new Error("BetterOffice reader integration changed; review: " + from);
  }
  return code.replace(from, () => to);
}

export function readerModules(): Plugin {
  return {
    name: "jance-reader-modules",
    apply: "build",
    enforce: "pre",
    transform(code, id) {
      // Pierre uses two distinct formats. Keep its small Highlights palettes
      // in the already lazy loader, and the two Shiki themes as lazy chunks.
      if (id.endsWith("/@pierre/highlights/dist/themes/loader.js")) {
        return [
          'import * as dark from "@pierre/highlights/themes/pierre-dark";',
          'import * as light from "@pierre/highlights/themes/pierre-light";',
          'export const themes = { "pierre-dark": async () => dark, "pierre-light": async () => light };',
        ].join("\n");
      }
      if (/\/(?:@pierre\/theming\/dist\/collections\/(?:pierre|shiki)\.js|shiki\/dist\/themes\.mjs)$/.test(id)) {
        return code.replace(/import\("@(?:shikijs\/themes|pierre\/theme)\/([^"]+)"\)/g, (load, name) =>
          name === "pierre-dark" || name === "pierre-light" ? load :
            'Promise.reject(new Error("Theme unavailable in Jance"))');
      }
      // Jance runs exclusively on @pierre/highlights (PREFERRED_HIGHLIGHTER = "highlights"),
      // whose single WASM bundle already tokenizes every bundled language natively.
      // Keep shiki/core for @pierre/theming normalizeTheme, but drop the unreachable Shiki
      // highlighter backend, Oniguruma WASM, and 244 TextMate grammar chunks.
      if (id.endsWith("/shiki/dist/langs.mjs")) {
        return "export const bundledLanguages = {}, bundledLanguagesAlias = {}, bundledLanguagesBase = {}, bundledLanguagesInfo = [];\n";
      }
      if (/\/@pierre\/diffs\/dist\/(?:highlighter\/shared_highlighter|worker\/workerHandlers-[^/]+)\.js$/.test(id)) {
        const shikiImport = /const \{ ShikiHighlighter \} = await import\("\.(?:\/backends)?\/shiki[^"]*\.js"\);/;
        if (!shikiImport.test(code)) {
          throw new Error("Pierre diffs Shiki backend import changed; review: " + id);
        }
        return code.replace(shikiImport,
          'throw new Error("Jance uses Pierre highlights; Shiki backend is unavailable");');
      }

      if (!/\/@betteroffice\/(?:fonts(?:-cjk)?|docx|xlsx|pptx)\/dist\/.*\.m?js$/.test(id)) return;
      if (id.endsWith("/fonts-cjk/dist/index.js")) {
        const whole = code.replace(/^  "[^"]+\/[^"]+":.*\n/gm, "");
        if (whole.match(/new URL\(/g)?.length !== 5 || whole.match(/\.otf\.zst":/g)?.length !== 5) {
          this.error("Expected five complete BetterOffice CJK faces");
        }
        return whole;
      }
      if (code.includes("/slices.json")) {
        // The XLSX/PPTX workers also embed their own copy of this manifest.
        if (code.match(sliceManifest)?.length !== 5) this.error("Unexpected CJK slice manifest");
        code = code.replace(sliceManifest, "");
      }
      // Both decoders already return { font: ArrayBuffer, payload?: ArrayBuffer }.
      if (code.includes(".decodePackedFontFace(")) {
        code = decoder + replaceOnce(code,
          "async(e,{codec:d,dict:t,maxOutput:a})=>{let o=await import('./wasm-edit.mjs');return await o.preloadEditWasm(),n(o.decodePackedFontFace(r(e),d,t===void 0?void 0:r(t),a))}",
          "janceDecode");
      }
      if (id.endsWith("/docx/dist/docxWorker.mjs")) {
        code = decoder + replaceOnce(code,
          "await ea();let n=Uy(Hi(ml(e.bytes),e.codec,e.dict===void 0?void 0:ml(e.dict),e.maxOutput))",
          "let n=await janceDecode(e.bytes,e)");
      }
      // XLSX eagerly registers a PNG compiler before it knows png:false.
      // Defer the disabled URL lookup until that compiler is actually called.
      if (id.endsWith("/xlsx/dist/xlsxSessionWorker.mjs")) {
        code = replaceOnce(code, "Tr(s,nt(),ze,async f=>(r=await Er(f),r))", "()=>nt()");
      }
      if (id.includes("/xlsx/dist/") && code.includes("Qe(s,c(),")) {
        code = replaceOnce(code, "Qe(s,c(),o$1,async S=>(c$1=await Je(S),c$1))", "()=>c()");
      }
      return code.replace(unusedWasm, (_, name) =>
        '(()=>{throw new Error("Jance read-only viewer: ' + name + ' is unavailable")})()');
    },
  };
}

