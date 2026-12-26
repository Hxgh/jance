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
  legacyGroups: { id: string; name: string; description: string; ext: string[] }[];
  candidates: string[];
  progIdPrefix: string;
  capabilitiesKey: string;
};

const EXCLUDED_WINDOWS_EXTENSIONS = [
  "cmd", "bat", "ps1", "sh", "bash", "zsh", "fish",
  "js", "mjs", "cjs", "jsx", "ts", "tsx", "mts", "cts",
  "py", "pl", "rb", "php", "lua", "r", "m", "mm",
  "kts", "exs", "gradle", "env", "dockerfile",
  "exe", "com", "msi", "msix", "reg", "scr", "lnk", "url", "dll", "vbs", "wsf",
];

test("Windows file-associations.json covers all 110 legacy extensions and keeps a conservative candidate whitelist", () => {
  const cfg = JSON.parse(read("src-tauri/windows/file-associations.json")) as WinAssocConfig;
  assert.equal(cfg.legacyGroups.length, 9);

  const legacyAll = cfg.legacyGroups.flatMap(g => g.ext);
  assert.equal(legacyAll.length, 110);
  assert.equal(new Set(legacyAll).size, 110, "duplicate extension in legacyGroups");
  for (const g of cfg.legacyGroups) assert.ok(g.ext.length > 0, `empty group ${g.id}`);

  assert.equal(new Set(cfg.candidates).size, cfg.candidates.length, "duplicate extension in candidates");
  const legacySet = new Set(legacyAll);
  for (const ext of cfg.candidates) {
    assert.ok(legacySet.has(ext), `candidate ${ext} not in legacyGroups`);
  }
  const candidateSet = new Set(cfg.candidates);
  for (const blocked of EXCLUDED_WINDOWS_EXTENSIONS) {
    assert.ok(!candidateSet.has(blocked), `excluded extension ${blocked} must not be registered on Windows`);
  }
});

test("generated Windows NSIS and WiX artifacts stay in sync with file-associations.json", () => {
  execFileSync(process.execPath, [join(root, "scripts/gen-win-file-assoc.mjs"), "--check"], { stdio: "pipe" });
});

test("Windows NSIS templates never hijack extension defaults, touch UserChoice, or run built-in APP_ASSOCIATE", () => {
  const installer = read("src-tauri/windows/nsis/installer.nsi");
  const reinstall = read("src-tauri/windows/nsis/reinstall.nsh");
  const generated = read("src-tauri/windows/nsis/file-associations.nsh");

  assert.doesNotMatch(installer, /!insertmacro\s+APP_ASSOCIATE/);
  assert.doesNotMatch(installer, /!insertmacro\s+APP_UNASSOCIATE/);
  assert.match(installer, /!include "\$\{TAURIDIR\}\\windows\\nsis\\file-associations\.nsh"/);
  assert.match(installer, /!include "\$\{TAURIDIR\}\\windows\\nsis\\reinstall\.nsh"/);
  assert.match(installer, /Call JanceSnapshotAssociations[\s\S]*Call JanceRepairAssociations/);
  assert.match(installer, /Call JanceRegisterAssociations/);
  assert.match(installer, /Call un\.JanceUnregisterAssociations/);

  // Reinstall must snapshot before invoking the old NSIS uninstaller and repair immediately after it finishes.
  const nsisBranch = reinstall.slice(reinstall.indexOf("Call GetPreviousInstallLocation"));
  const snapIdx = nsisBranch.indexOf("Call JanceSnapshotAssociations");
  const execIdx = nsisBranch.indexOf("ExecWait '$UninstallCommand'");
  const repairIdx = nsisBranch.indexOf("Call JanceRepairAssociations");
  assert.ok(snapIdx > 0 && execIdx > snapIdx && repairIdx > execIdx);

  // Registration macro must only write ProgID, OpenWithProgids, and Capabilities.
  const regMacro = generated.match(/!macro JanceRegisterExt[\s\S]*?!macroend/)?.[0] ?? "";
  assert.ok(regMacro.length > 0);
  assert.doesNotMatch(regMacro, /WriteRegStr\s+HKCU\s+"Software\\Classes\\\.\$\{EXT\}"\s+""/);
  assert.doesNotMatch(regMacro, /UserChoice/i);

  // Generated file must never write UserChoice or recursively delete a shared extension key.
  assert.doesNotMatch(generated, /(?:WriteRegStr|DeleteRegKey|DeleteRegValue).*UserChoice/i);
  assert.doesNotMatch(generated, /DeleteRegKey\s+HKCU\s+"Software\\Classes\\\.\$\{EXT\}"/);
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
