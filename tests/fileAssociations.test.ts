import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

type FileAssocGroup = {
  name: string;
  description: string;
  ext: string[];
  contentTypes?: string[];
  role?: string;
  rank?: string;
};

type WinAssocConfig = {
  legacyVersion: string;
  brokenRegistrationVersion: string;
  legacyGroups: { id: string; name: string; description: string; ext: string[] }[];
  candidates: string[];
  progIdPrefix: string;
  capabilitiesKey: string;
};

const EXPECTED_LEGACY_GROUPS: Record<string, { name: string; ext: string[] }> = {
  g0: {
    name: "Text and markup",
    ext: ["txt", "log", "md", "markdown", "json", "yaml", "yml", "xml", "html", "htm", "csv", "tsv", "svg"],
  },
  g1: {
    name: "Source code and config",
    ext: [
      "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs",
      "css", "scss", "sass", "less", "vue", "svelte", "astro", "mdx",
      "rs", "go", "py", "pyi", "java", "kt", "kts", "swift",
      "c", "h", "cc", "cpp", "cxx", "hpp", "hxx", "cs",
      "rb", "php", "lua", "dart", "scala", "zig", "ex", "exs", "m", "mm", "r", "pl",
      "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd",
      "toml", "ini", "conf", "cfg", "env", "properties", "jsonc", "json5", "jsonl",
      "sql", "graphql", "gql", "proto", "prisma", "tf", "tfvars", "hcl", "nix",
      "cmake", "gradle", "dockerfile", "diff", "patch", "mmd", "mermaid",
    ],
  },
  g2: { name: "PDF", ext: ["pdf"] },
  g3: { name: "Word document", ext: ["docx"] },
  g4: { name: "Excel workbook", ext: ["xlsx"] },
  g5: { name: "PowerPoint presentation", ext: ["pptx"] },
  g6: { name: "Audio", ext: ["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "aiff"] },
  g7: { name: "Video", ext: ["mp4", "mov", "webm", "m4v"] },
  g8: { name: "Images", ext: ["png", "jpg", "jpeg", "webp", "gif"] },
};

const EXPECTED_CANDIDATES = [
  "txt", "log", "md", "markdown", "json", "yaml", "yml",
  "xml", "html", "htm", "csv", "tsv", "svg",
  "css", "scss", "sass", "less", "vue", "svelte", "astro", "mdx",
  "rs", "go", "pyi", "java", "kt", "swift",
  "c", "h", "cc", "cpp", "cxx", "hpp", "hxx", "cs",
  "dart", "scala", "zig", "ex",
  "toml", "ini", "conf", "cfg", "properties",
  "jsonc", "json5", "jsonl", "sql", "graphql", "gql",
  "proto", "prisma", "tf", "tfvars", "hcl", "nix",
  "cmake", "diff", "patch", "mmd", "mermaid",
  "pdf", "docx", "xlsx", "pptx",
  "mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "aiff",
  "mp4", "mov", "webm", "m4v",
  "png", "jpg", "jpeg", "webp", "gif",
];

const EXCLUDED_WINDOWS_EXTENSIONS = [
  "cmd", "bat", "ps1", "sh", "bash", "zsh", "fish",
  "js", "mjs", "cjs", "jsx", "ts", "tsx", "mts", "cts",
  "py", "pl", "rb", "php", "lua", "r", "m", "mm",
  "kts", "exs", "gradle", "env", "dockerfile",
  "exe", "com", "msi", "msix", "reg", "scr", "lnk", "url", "dll", "vbs", "wsf",
];

test("Windows file-associations.json matches exact 9 legacy groups, 110 legacy extensions, and 82 candidates", () => {
  const cfg = JSON.parse(read("src-tauri/windows/file-associations.json")) as WinAssocConfig;
  assert.equal(cfg.legacyVersion, "0.6.2");
  assert.equal(cfg.brokenRegistrationVersion, "0.6.2");
  assert.equal(cfg.legacyGroups.length, 9);

  for (const g of cfg.legacyGroups) {
    const expected = EXPECTED_LEGACY_GROUPS[g.id];
    assert.ok(expected, `unexpected group id ${g.id}`);
    assert.equal(g.name, expected.name, `group name mismatch for ${g.id}`);
    assert.deepEqual([...g.ext].sort(), [...expected.ext].sort(), `extensions mismatch for ${g.id}`);
  }

  const legacyAll = cfg.legacyGroups.flatMap(g => g.ext);
  assert.equal(legacyAll.length, 110);
  assert.equal(new Set(legacyAll).size, 110, "duplicate extension in legacyGroups");

  assert.equal(cfg.candidates.length, 82);
  assert.equal(new Set(cfg.candidates).size, 82, "duplicate extension in candidates");
  assert.deepEqual([...cfg.candidates].sort(), [...EXPECTED_CANDIDATES].sort());

  const candidateSet = new Set(cfg.candidates);
  for (const blocked of EXCLUDED_WINDOWS_EXTENSIONS) {
    assert.ok(!candidateSet.has(blocked), `excluded extension ${blocked} must not be registered on Windows`);
  }
});

test("generated Windows NSIS and WiX artifacts stay in sync with template and config", () => {
  execFileSync(process.execPath, [join(root, "scripts/gen-win-file-assoc.mjs"), "--check"], { stdio: "pipe" });
  const generated = read("src-tauri/windows/nsis/file-associations.nsh");
  assert.ok(generated.startsWith("\uFEFF"), "generated NSIS file must start with a single UTF-8 BOM");
  assert.ok(!generated.slice(1).includes("\uFEFF"), "generated NSIS file must contain only one BOM");
  assert.ok(!generated.includes("\r"), "generated NSIS file must use LF line endings");
  assert.ok(!generated.includes("@@"), "generated NSIS file must have no unreplaced placeholders");
});

test("Windows NSIS generated paths, macro counts, and safety invariants prevent v0.6.2 regressions", () => {
  const installer = read("src-tauri/windows/nsis/installer.nsi");
  const reinstall = read("src-tauri/windows/nsis/reinstall.nsh");
  const generated = read("src-tauri/windows/nsis/file-associations.nsh");

  // Exact macro coverage matching the 82 candidates and 110 legacy extensions.
  const regCalls = [...generated.matchAll(/^\s*!insertmacro JanceRegisterExt "([a-z0-9]+)"/gm)].map(m => m[1]);
  const unregCalls = [...generated.matchAll(/^\s*!insertmacro un\.JanceUnregisterExt "([a-z0-9]+)"/gm)].map(m => m[1]);
  const clean062Calls = [...generated.matchAll(/^\s*!insertmacro JanceCleanBroken062Ext "([a-z0-9]+)"/gm)].map(m => m[1]);
  const migrateCalls = [...generated.matchAll(/^\s*!insertmacro JanceMigrateLegacyExt "[^"]+" "([a-z0-9]+)"/gm)].map(m => m[1]);
  assert.deepEqual([...regCalls].sort(), [...EXPECTED_CANDIDATES].sort());
  assert.deepEqual([...unregCalls].sort(), [...EXPECTED_CANDIDATES].sort());
  assert.deepEqual([...clean062Calls].sort(), [...EXPECTED_CANDIDATES].sort());
  assert.equal(migrateCalls.length, 110);

  // Isolate the intentionally broken v0.6.2 repair macro: read/delete only, never write.
  const clean062Macro = generated.match(/!macro JanceCleanBroken062Ext[\s\S]*?!macroend/)?.[0] ?? "";
  assert.ok(clean062Macro.length > 0);
  assert.doesNotMatch(clean062Macro, /WriteReg(?:Str|DWORD|Bin|ExpandStr)/);

  // Strip ONLY the explicit v0.6.2 broken-path repair code before asserting strict path separators.
  const codeOnly = generated
    .split("\n")
    .filter(line => !line.trimStart().startsWith(";"))
    .join("\n");
  const withoutBroken062 = codeOnly
    .replace(/!macro JanceCleanBroken062Ext[\s\S]*?!macroend/g, "")
    .replace(/Function JanceDeriveBrokenExeFromCaps[\s\S]*?FunctionEnd/g, "")
    .replace('StrCpy $JanceBrokenExe "$JanceOldDir${MAINBINARYNAME}.exe"', "");

  assert.doesNotMatch(withoutBroken062, /Software\\Classes(?!\\|")/, "missing backslash after Software\\Classes");
  assert.doesNotMatch(withoutBroken062, /Software\\ClassesJance/i, "broken ClassesJance path leaked outside v0.6.2 cleanup");
  assert.doesNotMatch(withoutBroken062, /\$INSTDIR(?:\$\{|\$|jance)/i, "missing backslash after $INSTDIR");
  assert.doesNotMatch(withoutBroken062, /\$JanceOldDir(?:\$\{|\$|jance)/i, "missing backslash after $JanceOldDir");

  // Exact command & icon format in candidate registration.
  const regMacro = generated.match(/!macro JanceRegisterExt[\s\S]*?!macroend/)?.[0] ?? "";
  assert.ok(regMacro.includes('WriteRegStr HKCU "Software\\Classes\\${JANCE_PROGID_PREFIX}${EXT}\\DefaultIcon" "" "$\\"$INSTDIR\\${MAINBINARYNAME}.exe$\\",0"'));
  assert.ok(regMacro.includes('WriteRegStr HKCU "Software\\Classes\\${JANCE_PROGID_PREFIX}${EXT}\\shell\\open\\command" "" "$\\"$INSTDIR\\${MAINBINARYNAME}.exe$\\" $\\"%1$\\""'));
  assert.doesNotMatch(regMacro, /WriteRegStr\s+HKCU\s+"Software\\Classes\\\.\$\{EXT\}"\s+""/);

  // Global safety invariants across installer, reinstall, and generated association script.
  for (const [name, src] of [
    ["installer.nsi", installer],
    ["reinstall.nsh", reinstall],
    ["file-associations.nsh", generated],
  ] as const) {
    assert.doesNotMatch(src, /(?:WriteRegStr|WriteRegDWORD|DeleteRegKey|DeleteRegValue).*UserChoice(?:Latest)?/i, `${name} must never mutate UserChoice/UserChoiceLatest`);
    assert.doesNotMatch(src, /WriteRegStr\s+HKCU\s+"Software\\Classes\\\.\$\{EXT\}"\s+""\s+""/, `${name} must never write empty default`);
    assert.doesNotMatch(src, /WriteINIStr\b/, `${name} must not use lossy WriteINIStr snapshots`);
    assert.doesNotMatch(src, /DeleteRegKey\s+(?!`\/ifempty`|\/ifempty)HKCU\s+"Software\\Classes\\(?:\.\$\{EXT\}|\$\{GNAME\}|\$\{JANCE_PROGID_PREFIX\}\$\{EXT\})"/, `${name} must not recursively delete shared or ProgID keys`);
  }

  // 4-state registry helpers and ordering checks.
  assert.match(generated, /advapi32::RegGetValueW/);
  assert.match(generated, /advapi32::RegQueryInfoKeyW/);
  assert.match(generated, /DeleteRegKey `\/ifempty` HKCU "Software\\Classes\\\.\$\{EXT\}\\OpenWithProgids"\n\s*DeleteRegKey `\/ifempty` HKCU "Software\\Classes\\\.\$\{EXT\}"/);
  assert.doesNotMatch(installer, /!insertmacro\s+APP_ASSOCIATE/);
  assert.doesNotMatch(installer, /!insertmacro\s+APP_UNASSOCIATE/);
  assert.doesNotMatch(installer, /DeleteRegKey SHCTX "\$\{MANUPRODUCTKEY\}"/);
  assert.match(installer, /DeleteRegValue SHCTX "\$\{MANUPRODUCTKEY\}" ""\n\s*DeleteRegKey `\/ifempty` SHCTX "\$\{MANUPRODUCTKEY\}"/);
  assert.match(installer, /Function GetPreviousInstallLocation[\s\S]*?Call JanceInitOldInstall/);

  const installSection = installer.slice(installer.indexOf("Section Install"), installer.indexOf("SectionEnd"));
  const idxInit = installSection.indexOf("Call JanceInitOldInstall");
  const idxRunCheck = installSection.indexOf("!insertmacro CheckIfAppIsRunning");
  const idxCopy = installSection.indexOf('File "${MAINBINARYSRCPATH}"');
  const idxUninst = installSection.indexOf('WriteUninstaller "$INSTDIR\\uninstall.exe"');
  const idxMigrate = installSection.indexOf("Call JanceMigrateAssociations");
  const idxWriteVer = installSection.indexOf('WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion"');
  const idxReg = installSection.indexOf("Call JanceRegisterAssociations");
  assert.ok(
    idxInit > 0 && idxRunCheck > idxInit && idxCopy > idxRunCheck && idxUninst > idxCopy &&
    idxMigrate > idxUninst && idxWriteVer > idxMigrate && idxReg > idxWriteVer,
    "Section Install ordering violated",
  );

  // reinstall.nsh: PassiveMode before NSD_GetState; legacy/unknown skipped before HideWindow; unquoted _?=.
  const leaveFn = reinstall.slice(reinstall.indexOf("Function PageLeaveReinstall"));
  const idxPassive = leaveFn.indexOf("${If} $PassiveMode = 1");
  const idxGetState = leaveFn.indexOf("${NSD_GetState}");
  assert.ok(idxPassive > 0 && idxGetState > idxPassive, "PassiveMode must run before NSD_GetState");

  const nsisBranch = leaveFn.slice(leaveFn.indexOf("Call JanceInitOldInstall"));
  const idxAllowCheck = nsisBranch.indexOf('$JanceOldVersionKind != "broken062"');
  const idxHide = nsisBranch.indexOf("HideWindow");
  const idxExec = nsisBranch.indexOf("ExecWait '$UninstallCommand'");
  assert.ok(idxAllowCheck > 0 && idxHide > idxAllowCheck && idxExec > idxHide, "legacy/unknown guard must precede HideWindow");
  assert.match(nsisBranch, /_?=\$JanceOldDir"/);
  assert.match(nsisBranch, /\$\{FileExists\} "\$JanceOldDir\\\$JanceOldBinary"/);
});

test("CI and Release workflows gate Windows builds with scripts/test-win-file-assoc.ps1", () => {
  const ci = read(".github/workflows/ci.yml");
  const release = read(".github/workflows/release.yml");
  assert.match(ci, /run:\s*\.\/scripts\/test-win-file-assoc\.ps1/);
  assert.doesNotMatch(ci, /test-win-file-assoc[\s\S]{0,120}continue-on-error:\s*true/);
  const relTestIdx = release.indexOf("./scripts/test-win-file-assoc.ps1");
  const relCollectIdx = release.indexOf("Collect Windows release artifacts");
  assert.ok(relTestIdx > 0 && relCollectIdx > relTestIdx, "Release E2E test must run before collecting artifacts");
  assert.doesNotMatch(release, /test-win-file-assoc[\s\S]{0,120}continue-on-error:\s*true/);
});

test("Windows WiX fragment uses non-advertised HKLM candidates with [INSTALLDIR]jance.exe and independent Win64 variable", () => {
  const wxs = read("src-tauri/windows/wix/file-associations.wxs");
  assert.match(wxs, /<\?define JanceWin64=/);
  assert.doesNotMatch(wxs, /\$\(var\.Win64\)/);
  assert.doesNotMatch(wxs, /\[!Path\]/);
  // Cross-feature [#Path] fails WiX ICE69 because componentGroupRefs are attached to Feature External.
  assert.doesNotMatch(wxs, /\[#Path\]/);
  assert.match(wxs, /\[INSTALLDIR\]jance\.exe/);
  assert.doesNotMatch(wxs, /Advertise\s*=/);
  assert.doesNotMatch(wxs, /<Extension\b/);
  assert.doesNotMatch(wxs, /ForceDeleteOnUninstall|RemoveRegistryKey/);
  assert.doesNotMatch(wxs, /UserChoice/i);
  assert.doesNotMatch(wxs, /\$\{|\{\{/);
  assert.doesNotMatch(wxs, /Key="Software\\Classes\\\.[a-z0-9]+"\s+Type=/);
  assert.match(wxs, /Id="JanceAssocApp"/);
  assert.match(wxs, /Key="Software\\RegisteredApplications"\s+Name="Jance"/);
});

test("Tauri platform configs isolate fileAssociations to macOS and narrow broad UTIs", () => {
  const base = JSON.parse(read("src-tauri/tauri.conf.json")) as { bundle: { fileAssociations?: FileAssocGroup[] } };
  const mac = JSON.parse(read("src-tauri/tauri.macos.conf.json")) as { bundle: { fileAssociations?: FileAssocGroup[] } };
  const win = JSON.parse(read("src-tauri/tauri.windows.conf.json")) as {
    bundle: {
      windows: {
        nsis?: { template?: string; installMode?: string };
        wix?: { fragmentPaths?: string[]; componentGroupRefs?: string[] };
      };
    };
  };

  assert.equal(base.bundle.fileAssociations, undefined);
  assert.ok(mac.bundle.fileAssociations && mac.bundle.fileAssociations.length === 9);
  for (const group of mac.bundle.fileAssociations) {
    assert.equal(group.role, "Viewer", group.name);
    assert.equal(group.rank, "Alternate", group.name);
    for (const uti of group.contentTypes ?? []) {
      assert.notEqual(uti, "public.script", "public.script should be excluded from macOS contentTypes");
      assert.notEqual(uti, "public.text", "public.text should be excluded from macOS contentTypes");
    }
  }

  assert.equal(win.bundle.windows.nsis?.installMode, "currentUser");
  assert.equal(win.bundle.windows.nsis?.template, "windows/nsis/installer.nsi");
  assert.deepEqual(win.bundle.windows.wix?.fragmentPaths, ["windows/wix/file-associations.wxs"]);
  assert.deepEqual(win.bundle.windows.wix?.componentGroupRefs, ["JanceFileAssociations"]);
});
