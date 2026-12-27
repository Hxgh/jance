import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = join(root, "src-tauri/windows/file-associations.json");
const nsisTemplatePath = join(root, "src-tauri/windows/nsis/file-associations.template.nsh");
const nsisOutPath = join(root, "src-tauri/windows/nsis/file-associations.nsh");
const wixOutPath = join(root, "src-tauri/windows/wix/file-associations.wxs");

const checkOnly = process.argv.includes("--check");

const config = JSON.parse(readFileSync(configPath, "utf8"));

const SAFE_EXT = /^[a-z0-9]+$/;
const SAFE_GROUP_ID = /^g[0-9]+$/;
const SAFE_TEXT = /^[A-Za-z0-9 ._-]+$/;
const SAFE_REG_PATH = /^[A-Za-z0-9\\._-]+$/;
const SEMVER = /^\d+\.\d+\.\d+$/;

function assert(cond, msg) {
  if (!cond) throw new Error(`file-associations.json invalid: ${msg}`);
}

assert(config.schemaVersion === 1, "schemaVersion must be 1");
assert(SEMVER.test(config.legacyVersion), "legacyVersion must be semver x.y.z");
assert(SEMVER.test(config.brokenRegistrationVersion), "brokenRegistrationVersion must be semver x.y.z");
assert(SAFE_TEXT.test(config.progIdPrefix), "progIdPrefix contains unsafe chars");
assert(SAFE_REG_PATH.test(config.capabilitiesKey), "capabilitiesKey contains unsafe chars");
assert(SAFE_REG_PATH.test(config.legacyCompatKey), "legacyCompatKey contains unsafe chars");
assert(SAFE_TEXT.test(config.appDescription), "appDescription contains unsafe chars");
assert(Array.isArray(config.legacyGroups) && config.legacyGroups.length > 0, "legacyGroups must be non-empty");
assert(Array.isArray(config.candidates) && config.candidates.length > 0, "candidates must be non-empty");

const groupIds = new Set();
const groupNames = new Set();
const legacyExtToGroup = new Map();

for (const group of config.legacyGroups) {
  assert(SAFE_GROUP_ID.test(group.id), `invalid group id: ${group.id}`);
  assert(!groupIds.has(group.id), `duplicate group id: ${group.id}`);
  groupIds.add(group.id);

  assert(SAFE_TEXT.test(group.name), `unsafe group name: ${group.name}`);
  assert(!groupNames.has(group.name), `duplicate group name: ${group.name}`);
  groupNames.add(group.name);

  assert(SAFE_TEXT.test(group.description), `unsafe group description: ${group.description}`);
  assert(Array.isArray(group.ext) && group.ext.length > 0, `empty group: ${group.id}`);

  for (const ext of group.ext) {
    assert(SAFE_EXT.test(ext), `invalid extension: ${ext}`);
    assert(!legacyExtToGroup.has(ext), `duplicate legacy extension: ${ext}`);
    legacyExtToGroup.set(ext, group);
  }
}

const candidateSet = new Set();
for (const ext of config.candidates) {
  assert(SAFE_EXT.test(ext), `invalid candidate extension: ${ext}`);
  assert(!candidateSet.has(ext), `duplicate candidate extension: ${ext}`);
  assert(legacyExtToGroup.has(ext), `candidate not in legacyGroups: ${ext}`);
  candidateSet.add(ext);
}

function escapeXml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function candidateDescription(ext) {
  const group = legacyExtToGroup.get(ext);
  if (group.id === "g0" || group.id === "g1") {
    return `${ext.toUpperCase()} file`;
  }
  return group.description;
}

function replaceOnce(text, token, value) {
  const first = text.indexOf(token);
  if (first === -1) throw new Error(`Missing NSIS template placeholder: ${token}`);
  if (text.indexOf(token, first + token.length) !== -1) {
    throw new Error(`Duplicate NSIS template placeholder: ${token}`);
  }
  return text.slice(0, first) + value + text.slice(first + token.length);
}

function renderNsis() {
  const rawTemplate = readFileSync(nsisTemplatePath, "utf8")
    .replace(/^\uFEFF/, "")
    .replaceAll("\r\n", "\n");

  const uniqueBackupGroups = config.legacyGroups.filter((g) => g.id === "g0" || g.id === "g1");
  const legacyGroupChecks = uniqueBackupGroups
    .flatMap((g) => g.ext.map((ext) => `  !insertmacro JanceCountUniqueBackup "${g.name}" "${ext}"`))
    .join("\n");

  const legacyGroupRejections = config.legacyGroups
    .map((g) => `    \${If} $JanceBakVal == "${g.name}"\n      StrCpy $JanceValidBak "0"\n    \${EndIf}`)
    .join("\n");

  const legacyGroupMigrations = config.legacyGroups
    .flatMap((g) => [
      `  !insertmacro JanceCheckLegacyGroup "${g.id}" "${g.name}"`,
      ...g.ext.map((ext) => `  !insertmacro JanceCheckUserChoice "${g.name}" "${ext}"`),
      ...g.ext.map((ext) => `  !insertmacro JanceMigrateLegacyExt "${g.name}" "${ext}"`),
      `  !insertmacro JanceFinishLegacyGroup "${g.name}" "${g.description}"`,
    ])
    .join("\n");

  const broken062Cleanups = config.candidates
    .map((ext) => `    !insertmacro JanceCleanBroken062Ext "${ext}" "${candidateDescription(ext)}"`)
    .join("\n");

  const registerCandidates = config.candidates
    .map((ext) => `  !insertmacro JanceRegisterExt "${ext}" "${candidateDescription(ext)}"`)
    .join("\n");

  const unregisterCandidates = config.candidates
    .map((ext) => `  !insertmacro un.JanceUnregisterExt "${ext}" "${candidateDescription(ext)}"`)
    .join("\n");

  const unregisterCompatGroups = config.legacyGroups
    .map((g) => `  !insertmacro un.JanceUnregisterCompatGroup "${g.name}"`)
    .join("\n");

  let content = rawTemplate;
  const replacements = [
    ["@@LEGACY_VERSION@@", config.legacyVersion],
    ["@@BROKEN_REG_VERSION@@", config.brokenRegistrationVersion],
    ["@@PROGID_PREFIX@@", config.progIdPrefix],
    ["@@CAPABILITIES_KEY@@", config.capabilitiesKey],
    ["@@LEGACY_COMPAT_KEY@@", config.legacyCompatKey],
    ["@@APP_DESCRIPTION@@", config.appDescription],
    ["@@LEGACY_GROUP_REJECTIONS@@", legacyGroupRejections],
    ["@@BROKEN_062_CLEANUPS@@", broken062Cleanups],
    ["@@LEGACY_GROUP_CHECKS@@", legacyGroupChecks],
    ["@@LEGACY_GROUP_MIGRATIONS@@", legacyGroupMigrations],
    ["@@REGISTER_CANDIDATES@@", registerCandidates],
    ["@@UNREGISTER_CANDIDATES@@", unregisterCandidates],
    ["@@UNREGISTER_COMPAT_GROUPS@@", unregisterCompatGroups],
  ];

  for (const [token, value] of replacements) {
    content = replaceOnce(content, token, value);
  }
  if (content.includes("@@")) {
    throw new Error("Unreplaced @@ placeholder remains in generated NSIS file");
  }
  return `\uFEFF${content}`;
}

function renderWix() {
  const components = config.candidates
    .map((ext) => {
      const desc = escapeXml(candidateDescription(ext));
      const progId = `${config.progIdPrefix}${ext}`;
      // Use [INSTALLDIR]jance.exe instead of [#Path]: Path lives in MainProgram subfeatures while
      // Tauri attaches componentGroupRefs to Feature External, so [#Path] fails ICE69.
      return `      <Component Id="JanceAssoc_${ext}" Guid="*" Win64="$(var.JanceWin64)">
        <RegistryValue Root="HKLM" Key="Software\\Classes\\${progId}" Type="string" Value="${desc}" />
        <RegistryValue Root="HKLM" Key="Software\\Classes\\${progId}\\DefaultIcon" Type="string" Value="&quot;[INSTALLDIR]jance.exe&quot;,0" />
        <RegistryValue Root="HKLM" Key="Software\\Classes\\${progId}\\shell\\open\\command" Type="string" Value="&quot;[INSTALLDIR]jance.exe&quot; &quot;%1&quot;" KeyPath="yes" />
        <RegistryValue Root="HKLM" Key="Software\\Classes\\.${ext}\\OpenWithProgids" Name="${progId}" Type="string" Value="" />
        <RegistryValue Root="HKLM" Key="${escapeXml(config.capabilitiesKey)}\\FileAssociations" Name=".${ext}" Type="string" Value="${progId}" />
      </Component>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by scripts/gen-win-file-assoc.mjs from src-tauri/windows/file-associations.json. -->
<!-- Do not edit manually; update file-associations.json and rerun the generator. -->
<?if $(sys.BUILDARCH)="x86"?>
  <?define JanceWin64="no"?>
<?else?>
  <?define JanceWin64="yes"?>
<?endif?>
<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi">
  <Fragment>
    <ComponentGroup Id="JanceFileAssociations" Directory="INSTALLDIR">
      <Component Id="JanceAssocApp" Guid="*" Win64="$(var.JanceWin64)">
        <RegistryValue Root="HKLM" Key="${escapeXml(config.capabilitiesKey)}" Name="ApplicationName" Type="string" Value="Jance" />
        <RegistryValue Root="HKLM" Key="${escapeXml(config.capabilitiesKey)}" Name="ApplicationDescription" Type="string" Value="${escapeXml(config.appDescription)}" />
        <RegistryValue Root="HKLM" Key="${escapeXml(config.capabilitiesKey)}" Name="ApplicationIcon" Type="string" Value="&quot;[INSTALLDIR]jance.exe&quot;,0" />
        <RegistryValue Root="HKLM" Key="Software\\RegisteredApplications" Name="Jance" Type="string" Value="${escapeXml(config.capabilitiesKey)}" KeyPath="yes" />
      </Component>
${components}
    </ComponentGroup>
  </Fragment>
</Wix>
`;
}

const outputs = [
  [nsisOutPath, renderNsis()],
  [wixOutPath, renderWix()],
];

if (checkOnly) {
  let stale = false;
  for (const [path, expected] of outputs) {
    let actual = "";
    try {
      actual = readFileSync(path, "utf8");
    } catch {
      console.error(`Missing generated file: ${path}`);
      stale = true;
      continue;
    }
    if (actual !== expected) {
      console.error(`Out-of-date generated file: ${path}`);
      stale = true;
    }
  }
  if (stale) process.exit(1);
  console.log(`Windows file association artifacts are up to date (${config.candidates.length} candidates, ${legacyExtToGroup.size} legacy extensions).`);
} else {
  for (const [path, content] of outputs) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, "utf8");
  }
  console.log(`Generated Windows file association artifacts (${config.candidates.length} candidates, ${legacyExtToGroup.size} legacy extensions).`);
}
