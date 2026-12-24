import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, "third-party/t3code/upstream.json"), "utf8")) as {
  revision: string;
  originals: Record<string, string>;
  adapters: Record<string, string>;
  watch: string[];
};
const files = [...Object.keys(manifest.originals), ...Object.keys(manifest.adapters)];

const SHIMS = new Set([
  "apps/web/src/main.tsx",
  "apps/web/src/lib/utils.ts",
  "apps/web/src/hooks/useTheme.ts",
  "apps/web/src/components/ui/tooltip.tsx",
  "apps/web/src/components/files/delimitedTable.css",
]);

const JANCE_DOMAINS = new Set(["core", "shell", "explorer", "git", "viewers", "styles", "kit"]);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(relative(root, full).replaceAll("\\", "/"));
  }
  return out;
}

test("upstream manifest is valid, deduplicated, and all T3 auto-merged files exist", () => {
  assert.match(manifest.revision, /^[a-f0-9]{40}$/);
  const all = [...files, ...manifest.watch];
  assert.equal(new Set(all).size, all.length, "Duplicate upstream classification");
  for (const path of files) {
    assert.ok(existsSync(join(root, path)), `Missing upstream file: ${path}`);
  }
});

test("packages/shared/src and apps/web/src outside jance/ contain only tracked T3 files and shims", () => {
  const tracked = new Set([...files, ...manifest.watch]);
  const sharedUntracked = walk(join(root, "packages/shared/src")).filter(path => !tracked.has(path));
  assert.deepEqual(sharedUntracked, [], `Untracked files in packages/shared/src: ${sharedUntracked.join(", ")}`);

  const webFiles = walk(join(root, "apps/web/src")).filter(path => !path.startsWith("apps/web/src/jance/"));
  const unowned = webFiles.filter(path => !tracked.has(path) && !SHIMS.has(path));
  assert.deepEqual(unowned, [], `Jance-authored files belong under apps/web/src/jance/: ${unowned.join(", ")}`);
});

test("Jance business zone maintains flat 6-domain layout", () => {
  const entries = readdirSync(join(root, "apps/web/src/jance"), { withFileTypes: true });
  for (const entry of entries) {
    assert.ok(entry.isDirectory() && JANCE_DOMAINS.has(entry.name),
      `Unexpected entry in apps/web/src/jance/: ${entry.name}`);
  }

  for (const path of walk(join(root, "apps/web/src/jance/styles"))) {
    assert.ok(path.endsWith(".css"), `Non-CSS file in styles/: ${path}`);
  }
});

const web = "apps/web/src/";
const jance = web + "jance/";
const { config } = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
const { options } = ts.parseJsonConfigFileContent(config, ts.sys, root);
const cache = ts.createModuleResolutionCache(root, name => ts.sys.useCaseSensitiveFileNames ? name : name.toLowerCase(), options);

function importsOf(path: string, source: string) {
  // Stylesheet imports are not part of the TypeScript syntax tree.
  if (path.endsWith(".css")) {
    return Array.from(source.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s]+)/gi), m => m[1]);
  }
  const names: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) names.push(node.moduleSpecifier.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      names.push(node.argument.literal.text);
    } else if (ts.isExternalModuleReference(node) && ts.isStringLiteral(node.expression)) {
      names.push(node.expression.text);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      const arg = node.arguments[0];
      assert.ok(arg && ts.isStringLiteralLike(arg), `Cannot check computed module path in ${path}`);
      names.push(arg.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest));
  return names;
}

function resolveImport(path: string, name: string) {
  const specifier = name.split("?")[0].replaceAll("\\", "/");
  const resolved = ts.resolveModuleName(specifier, join(root, path), options, ts.sys, cache).resolvedModule;
  if (resolved?.isExternalLibraryImport) return specifier;
  if (resolved) return relative(root, resolved.resolvedFileName).replaceAll("\\", "/");
  // Vite also accepts local styles/assets without TS declarations.
  if (specifier.startsWith("~/")) return join(web, specifier.slice(2)).replaceAll("\\", "/");
  if (specifier.startsWith(".")) return join(dirname(path), specifier).replaceAll("\\", "/");
  if (specifier.startsWith("/")) return relative(root, join(root, specifier)).replaceAll("\\", "/");
  return specifier;
}

function checkDependencies(sources: Iterable<[string, string]>) {
  const edges = new Map<string, Set<string>>();
  const domain = (path: string) => path.startsWith(jance) ? path.slice(jance.length).split("/")[0] : undefined;
  for (const [path, source] of sources) {
    const from = domain(path);
    for (const name of importsOf(path, source)) {
      const target = resolveImport(path, name);
      const to = domain(target);
      const edge = `${path} -> ${target}`;
      assert.notEqual(target, web + "main.tsx", `Must not import the app entry: ${edge}`);
      if (!from && path !== web + "main.tsx") {
        const themeBridge = path === web + "hooks/useTheme.ts" && target === jance + "kit/settings.ts";
        assert.ok((!to || themeBridge) && !target.startsWith("@tauri-apps/"), `Upstream must stay isolated: ${edge}`);
      }
      if (from === "kit") {
        const local = target.startsWith(web) || target.startsWith("packages/shared/src/");
        assert.ok(!name.startsWith("~/") && !name.startsWith("../") && (!local || to === "kit"),
          `tauri-kit must stay host-agnostic: ${edge}`);
      }
      if (from === "core") {
        assert.ok((!to || to === "core" || to === "kit") && !target.startsWith(web + "components/"),
          `core must not depend on UI: ${edge}`);
      }
      if (!from || !to || from === to) continue;
      assert.notEqual(to, "shell", `Only the app entry can depend on shell: ${edge}`);
      if (!edges.has(from)) edges.set(from, new Set());
      edges.get(from)!.add(to);
    }
  }
  // A domain cycle can involve different files on each edge, even if modules form a DAG.
  function visit(domain: string, stack: string[]) {
    const chain = [...stack, domain];
    assert.ok(!stack.includes(domain), `Jance domain cycle: ${chain.join(" -> ")}`);
    for (const next of edges.get(domain) ?? []) visit(next, chain);
  }
  for (const domain of edges.keys()) visit(domain, []);
}

test("resolved imports enforce upstream isolation, kit independence and the Jance domain DAG", () => {
  const paths = [...walk(join(root, web)), ...walk(join(root, "packages/shared/src"))];
  checkDependencies(paths.filter(path => /\.(?:[cm]?[jt]sx?|css)$/.test(path))
    .map(path => [path, readFileSync(join(root, path), "utf8")]));
});

test("aliases, nested relative imports, type queries, side effects and re-exports cannot bypass layering", () => {
  const reject = (path: string, source: string, reason: RegExp) =>
    assert.throws(() => checkDependencies([[web + path, source]]), reason);
  reject("components/files/test.ts", 'import "../../jance/core/tabs";', /Upstream must stay isolated/);
  reject("components/test.css", '@import url(../jance/styles/git.css);', /Upstream must stay isolated/);
  reject("lib/test.ts", 'type X = typeof import("@tauri-apps/api/core");', /Upstream must stay isolated/);
  reject("hooks/useTheme.ts", 'export * from "../jance/kit/panel";', /Upstream must stay isolated/);
  reject("jance/core/test.ts", 'export type { X } from "../../components/ui/button";', /core must not depend on UI/);
  reject("jance/kit/test.ts", 'import "~/jance/core/tabs";', /host-agnostic/);
  reject("jance/viewers/office/test.ts", 'import("../../shell/App");', /depend on shell/);
  reject("jance/git/test.ts", 'import(`~/jance/shell/App`);', /depend on shell/);
  reject("jance/git/test.ts", 'import "/apps/web/src/jance/shell/App.tsx?raw";', /depend on shell/);
  reject("jance/git/test.ts", 'import(path);', /computed module/);
  assert.throws(() => checkDependencies([
    [jance + "explorer/test.ts", 'import type { X } from "~/jance/viewers/FileToolbar";'],
    [jance + "viewers/test.ts", 'export * from "../explorer/OpenInPicker";'],
  ]), /explorer -> viewers -> explorer/);
});

test("tauri-kit frontend and Rust foundations match their tracked SHA-256 manifests", () => {
  for (const dir of ["apps/web/src/jance/kit", "src-tauri/src/kit"]) {
    const manifestFile = join(root, dir, ".tauri-kit.json");
    assert.ok(existsSync(manifestFile), `Missing tauri-kit manifest: ${dir}/.tauri-kit.json`);
    const tracked = JSON.parse(readFileSync(manifestFile, "utf8")) as Record<string, string>;
    const actual = readdirSync(join(root, dir)).filter(name => name !== ".tauri-kit.json").sort();
    assert.deepEqual(actual, Object.keys(tracked).sort(), `Unexpected or missing files in ${dir}`);
    for (const [name, expected] of Object.entries(tracked)) {
      const digest = createHash("sha256").update(readFileSync(join(root, dir, name))).digest("hex");
      assert.equal(digest, expected, `Unapproved local modification in ${dir}/${name}; sync via tauri-kit`);
    }
  }
});

test("Vite build wires readerModules into both main and worker pipelines", () => {
  assert.ok(existsSync(join(root, "scripts/reader-modules.ts")));
  const config = readFileSync(join(root, "vite.config.ts"), "utf8");
  assert.match(config, /plugins:\s*\[[^\]]*readerModules\(\)/);
  assert.match(config, /worker:\s*\{[^}]*plugins:\s*\(\)\s*=>\s*\[[^\]]*readerModules\(\)/);
});
