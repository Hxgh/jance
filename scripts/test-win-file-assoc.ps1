Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
  throw 'scripts/test-win-file-assoc.ps1 only runs on disposable GitHub-hosted Windows runners.'
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$cfg = Get-Content -LiteralPath (Join-Path $repoRoot 'src-tauri/windows/file-associations.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$tauriCfg = Get-Content -LiteralPath (Join-Path $repoRoot 'src-tauri/tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$expectedVersion = [string]$tauriCfg.version
$progIdPrefix = [string]$cfg.progIdPrefix
$capKey = [string]$cfg.capabilitiesKey
$compatKey = [string]$cfg.legacyCompatKey
$appDesc = [string]$cfg.appDescription
$uninstKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\Jance'
$regAppsKey = 'Software\RegisteredApplications'
$manuProductKey = 'Software\Hxgh\Jance'
$excludedExts = @('cmd', 'bat', 'ps1', 'sh', 'js', 'ts', 'py')

$legacyExtToGroup = @{}
foreach ($g in $cfg.legacyGroups) {
  foreach ($ext in $g.ext) {
    $legacyExtToGroup[$ext] = $g
  }
}
$allLegacyExts = @($legacyExtToGroup.Keys | Sort-Object)
$candidates = @($cfg.candidates)

function Get-CandidateDesc([string]$ext) {
  $g = $legacyExtToGroup[$ext]
  if ($g.id -eq 'g0' -or $g.id -eq 'g1') {
    return "$($ext.ToUpperInvariant()) file"
  }
  return [string]$g.description
}

$nsisFiles = @(Get-ChildItem -LiteralPath (Join-Path $repoRoot 'src-tauri/target/release/bundle/nsis') -Filter '*.exe' -File)
if ($nsisFiles.Count -ne 1) {
  throw "Expected exactly 1 NSIS installer artifact, found $($nsisFiles.Count)."
}
$installerExe = $nsisFiles[0].FullName

$hkcuRoot = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryView]::Registry64)
$hklmRoot = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Registry64)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class JanceWinAssocNative {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern int AssocQueryStringW(
    uint flags,
    int str,
    string pszAssoc,
    string pszExtra,
    StringBuilder pszOut,
    ref uint pcchOut
  );

  public static string QueryProgId(string dotExt) {
    uint len = 0;
    int hr = AssocQueryStringW(0, 20, dotExt, null, null, ref len);
    if (len == 0) return null;
    var sb = new StringBuilder((int)len);
    hr = AssocQueryStringW(0, 20, dotExt, null, sb, ref len);
    if (hr != 0) return null;
    return sb.ToString();
  }
}
'@

function Notify-Shell {
  [JanceWinAssocNative]::SHChangeNotify(0x08000000, 0x1000, [IntPtr]::Zero, [IntPtr]::Zero)
}

function Assert-True([bool]$cond, [string]$msg) {
  if (-not $cond) { throw "ASSERTION FAILED: $msg" }
}

function Assert-Eq($actual, $expected, [string]$msg) {
  if ($actual -cne $expected) {
    throw "ASSERTION FAILED: $msg (expected=<$expected>, actual=<$actual>)"
  }
}

function Test-RegKeyExists([Microsoft.Win32.RegistryKey]$root, [string]$subKey) {
  $k = $root.OpenSubKey($subKey, $false)
  if ($null -eq $k) { return $false }
  $k.Dispose()
  return $true
}

function Get-RegValInfo([Microsoft.Win32.RegistryKey]$root, [string]$subKey, [string]$name) {
  $k = $root.OpenSubKey($subKey, $false)
  if ($null -eq $k) { return @{ Exists = $false; Kind = $null; Value = $null } }
  try {
    $names = $k.GetValueNames()
    if (-not ($names -contains $name)) {
      return @{ Exists = $false; Kind = $null; Value = $null }
    }
    $kind = $k.GetValueKind($name)
    $val = $k.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    return @{ Exists = $true; Kind = $kind; Value = $val }
  } finally {
    $k.Dispose()
  }
}

function Set-HkcuVal([string]$subKey, [string]$name, $value, [Microsoft.Win32.RegistryValueKind]$kind = [Microsoft.Win32.RegistryValueKind]::String) {
  $k = $hkcuRoot.CreateSubKey($subKey, $true)
  try {
    $k.SetValue($name, $value, $kind)
  } finally {
    $k.Dispose()
  }
}

function Remove-HkcuVal([string]$subKey, [string]$name) {
  $k = $hkcuRoot.OpenSubKey($subKey, $true)
  if ($null -eq $k) { return }
  try {
    if ($k.GetValueNames() -contains $name) {
      $k.DeleteValue($name, $false)
    }
  } finally {
    $k.Dispose()
  }
}

function Remove-HkcuTree([string]$subKey) {
  if (Test-RegKeyExists $hkcuRoot $subKey) {
    $hkcuRoot.DeleteSubKeyTree($subKey, $false)
  }
}

function Remove-HkcuKeyIfEmpty([string]$subKey) {
  $k = $hkcuRoot.OpenSubKey($subKey, $false)
  if ($null -eq $k) { return }
  try {
    if ($k.SubKeyCount -ne 0 -or $k.ValueCount -ne 0) { return }
  } finally {
    $k.Dispose()
  }
  $hkcuRoot.DeleteSubKey($subKey, $false)
}

function Invoke-ProcessWait([string]$filePath, [string]$argsString, [int]$timeoutSec = 180) {
  $psi = [System.Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = $filePath
  $psi.Arguments = $argsString
  $psi.UseShellExecute = $false
  $proc = [System.Diagnostics.Process]::Start($psi)
  if ($null -eq $proc) { throw "Failed to start $filePath" }
  if (-not $proc.WaitForExit($timeoutSec * 1000)) {
    try { $proc.Kill($true) } catch {}
    throw "Timed out waiting for $filePath $argsString"
  }
  if ($proc.ExitCode -ne 0) {
    throw "Process exited with code $($proc.ExitCode): $filePath $argsString"
  }
}

function Assert-CmdBaseline([string]$label) {
  $lmCmd = Get-RegValInfo $hklmRoot 'Software\Classes\.cmd' ''
  Assert-Eq $lmCmd.Value 'cmdfile' "$label HKLM .cmd default"
  $prog = $null
  for ($i = 0; $i -lt 5; $i++) {
    $prog = [JanceWinAssocNative]::QueryProgId('.cmd')
    if ($prog -eq 'cmdfile') { break }
    Start-Sleep -Milliseconds 200
  }
  Assert-Eq $prog 'cmdfile' "$label AssocQueryStringW(.cmd, PROGID)"
}

function Assert-ValidCandidateRegistration([string]$dir, [string]$label) {
  $exe = Join-Path $dir 'jance.exe'
  $expectedCmd = "`"$exe`" `"%1`""
  $expectedIcon = "`"$exe`",0"

  Assert-Eq (Get-RegValInfo $hkcuRoot $capKey 'ApplicationName').Value 'Jance' "$label Capabilities ApplicationName"
  Assert-Eq (Get-RegValInfo $hkcuRoot $capKey 'ApplicationDescription').Value $appDesc "$label Capabilities ApplicationDescription"
  Assert-Eq (Get-RegValInfo $hkcuRoot $capKey 'ApplicationIcon').Value $expectedIcon "$label Capabilities ApplicationIcon"
  Assert-Eq (Get-RegValInfo $hkcuRoot $regAppsKey 'Jance').Value $capKey "$label RegisteredApplications\Jance"

  foreach ($ext in $candidates) {
    $progId = "$progIdPrefix$ext"
    $progKey = "Software\Classes\$progId"
    Assert-Eq (Get-RegValInfo $hkcuRoot $progKey '').Value (Get-CandidateDesc $ext) "$label $progId desc"
    Assert-Eq (Get-RegValInfo $hkcuRoot "$progKey\DefaultIcon" '').Value $expectedIcon "$label $progId icon"
    Assert-Eq (Get-RegValInfo $hkcuRoot "$progKey\shell\open\command" '').Value $expectedCmd "$label $progId cmd"

    $owp = Get-RegValInfo $hkcuRoot "Software\Classes\.$ext\OpenWithProgids" $progId
    Assert-True $owp.Exists "$label .$ext OpenWithProgids\$progId exists"
    Assert-Eq $owp.Value '' "$label .$ext OpenWithProgids\$progId empty string"

    $capMap = Get-RegValInfo $hkcuRoot "$capKey\FileAssociations" ".$ext"
    Assert-Eq $capMap.Value $progId "$label Capabilities\FileAssociations\.$ext"
  }

  foreach ($ext in $excludedExts) {
    Assert-True (-not (Test-RegKeyExists $hkcuRoot "Software\Classes\$progIdPrefix$ext")) "$label excluded $ext must not have ProgId"
    Assert-True (-not (Get-RegValInfo $hkcuRoot "Software\Classes\.$ext\OpenWithProgids" "$progIdPrefix$ext").Exists) "$label excluded $ext must not have OpenWithProgids"
    Assert-True (-not (Get-RegValInfo $hkcuRoot "$capKey\FileAssociations" ".$ext").Exists) "$label excluded $ext must not be in Capabilities"
  }
}

function Assert-NoBroken062Keys([string]$label, [string[]]$skip = @()) {
  foreach ($ext in $candidates) {
    if ($skip -contains $ext) { continue }
    $brokenKey = "Software\Classes$progIdPrefix$ext"
    Assert-True (-not (Test-RegKeyExists $hkcuRoot $brokenKey)) "$label broken key $brokenKey must not exist"
  }
}

function Reset-SyntheticTestState {
  foreach ($ext in $allLegacyExts) {
    $g = $legacyExtToGroup[$ext]
    Remove-HkcuVal "Software\Classes\.$ext" "$($g.name)_backup"
    Remove-HkcuVal "Software\Classes\.$ext" ''
    Remove-HkcuVal "Software\Classes\.$ext\OpenWithProgids" "$progIdPrefix$ext"
    Remove-HkcuVal "Software\Classes\.$ext\OpenWithProgids" 'ThirdParty.Yml'
    Remove-HkcuKeyIfEmpty "Software\Classes\.$ext\OpenWithProgids"
    Remove-HkcuKeyIfEmpty "Software\Classes\.$ext"
    Remove-HkcuVal "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.$ext\OpenWithProgids" $g.name
    Remove-HkcuKeyIfEmpty "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.$ext\OpenWithProgids"
    Remove-HkcuTree "Software\Classes\$progIdPrefix$ext"
    Remove-HkcuTree "Software\Classes$progIdPrefix$ext"
  }
  foreach ($g in $cfg.legacyGroups) {
    Remove-HkcuTree "Software\Classes\$($g.name)"
  }
  Remove-HkcuTree 'Software\Classes\JanceTest.ValidMd'
  Remove-HkcuTree 'Software\Classes\JanceTest.UserTxt'
  Remove-HkcuVal $regAppsKey 'Jance'
  Remove-HkcuTree $manuProductKey
  Remove-HkcuKeyIfEmpty 'Software\Hxgh'
  Remove-HkcuTree $uninstKey
}

function Uninstall-TestDir([string]$dir) {
  $uninst = Join-Path $dir 'uninstall.exe'
  if (Test-Path -LiteralPath $uninst) {
    Invoke-ProcessWait $uninst "/S _?=$dir"
    if (Test-Path -LiteralPath $uninst) { Remove-Item -LiteralPath $uninst -Force }
  }
  if (Test-Path -LiteralPath $dir) {
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# Preconditions: clean runner, no existing Jance install, baseline HKLM .cmd = cmdfile.
Assert-True (-not (Test-RegKeyExists $hkcuRoot $uninstKey)) 'Runner already has HKCU Uninstall\Jance.'
Assert-True (-not (Test-RegKeyExists $hkcuRoot $manuProductKey)) 'Runner already has HKCU Software\Hxgh\Jance.'
Assert-True (@(Get-Process -Name 'jance' -ErrorAction SilentlyContinue).Count -eq 0) 'Runner already has a running jance process.'
$initialCmdLm = Get-RegValInfo $hklmRoot 'Software\Classes\.cmd' ''
Assert-Eq $initialCmdLm.Value 'cmdfile' 'Runner precondition HKLM .cmd default'

$baseTemp = Join-Path $env:RUNNER_TEMP 'jance-e2e'
New-Item -ItemType Directory -Force -Path $baseTemp | Out-Null

# Snapshot any pre-existing HKCU defaults/OpenWithProgids values we might touch.
$baselineDefaults = @{}
foreach ($ext in $allLegacyExts) {
  $baselineDefaults[$ext] = Get-RegValInfo $hkcuRoot "Software\Classes\.$ext" ''
}
$baselineFeOwp = @{}
foreach ($ext in $allLegacyExts) {
  $g = $legacyExtToGroup[$ext]
  $baselineFeOwp[$ext] = Get-RegValInfo $hkcuRoot "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.$ext\OpenWithProgids" $g.name
}

$activeDirs = [System.Collections.Generic.List[string]]::new()
try {
  # --- Case 1: Fresh silent install with Chinese characters and space ---
  $dir1 = Join-Path $baseTemp '简策 Fresh'
  $activeDirs.Add($dir1)
  Invoke-ProcessWait $installerExe "/S /NS /D=$dir1"
  Assert-True (Test-Path -LiteralPath (Join-Path $dir1 'jance.exe')) 'Case 1 jance.exe missing'
  Assert-True (Test-Path -LiteralPath (Join-Path $dir1 'uninstall.exe')) 'Case 1 uninstall.exe missing'
  Assert-Eq (Get-RegValInfo $hkcuRoot $uninstKey 'DisplayVersion').Value $expectedVersion 'Case 1 DisplayVersion'
  Assert-ValidCandidateRegistration $dir1 'Case 1'
  Assert-NoBroken062Keys 'Case 1'
  foreach ($ext in $allLegacyExts) {
    $cur = Get-RegValInfo $hkcuRoot "Software\Classes\.$ext" ''
    Assert-Eq $cur.Exists $baselineDefaults[$ext].Exists "Case 1 .$ext default existence unchanged"
    Assert-Eq $cur.Value $baselineDefaults[$ext].Value "Case 1 .$ext default value unchanged"
  }
  Assert-CmdBaseline 'Case 1'
  Uninstall-TestDir $dir1
  foreach ($ext in $candidates) {
    Assert-True (-not (Test-RegKeyExists $hkcuRoot "Software\Classes\$progIdPrefix$ext")) "Case 1 uninstall removed $progIdPrefix$ext"
  }
  Assert-True (-not (Get-RegValInfo $hkcuRoot 'Software\Classes\.txt\OpenWithProgids' "${progIdPrefix}txt").Exists) 'Case 1 uninstall removed .txt OpenWithProgids\Jance.Assoc.txt'
  Assert-True (-not (Get-RegValInfo $hkcuRoot $regAppsKey 'Jance').Exists) 'Case 1 uninstall removed RegisteredApplications\Jance'
  Assert-True (-not (Test-RegKeyExists $hkcuRoot $capKey)) 'Case 1 uninstall removed Capabilities'
  Assert-CmdBaseline 'Case 1 after uninstall'
  Write-Host 'PASS: Case 1 (Fresh silent install + uninstall)'

  # --- Case 2: Synthetic 0.6.1 controlled overwrite migration ---
  Reset-SyntheticTestState
  $dir2 = Join-Path $baseTemp '简策 Legacy'
  $activeDirs.Add($dir2)
  New-Item -ItemType Directory -Force -Path $dir2 | Out-Null
  Set-HkcuVal $uninstKey 'DisplayVersion' '0.6.1'
  Set-HkcuVal $uninstKey 'InstallLocation' "`"$dir2`""
  Set-HkcuVal $uninstKey 'UninstallString' "`"$dir2\uninstall.exe`""
  Set-HkcuVal $uninstKey 'MainBinaryName' 'jance.exe'
  Set-HkcuVal 'Software\Classes\JanceTest.ValidMd\shell\open\command' '' '"C:\Md\md.exe" "%1"'

  foreach ($g in $cfg.legacyGroups) {
    $gk = "Software\Classes\$($g.name)"
    Set-HkcuVal $gk '' ([string]$g.description)
    Set-HkcuVal "$gk\DefaultIcon" '' "$dir2\jance.exe,0"
    Set-HkcuVal "$gk\shell" '' 'open'
    Set-HkcuVal "$gk\shell\open" '' 'Open with Jance'
    Set-HkcuVal "$gk\shell\open\command" '' "`"$dir2\jance.exe`" `"%1`""
  }
  # Third-party conflicts
  Set-HkcuVal 'Software\Classes\PDF\shell\open\command' '' '"C:\Sumatra\SumatraPDF.exe" "%1"'
  Remove-HkcuTree 'Software\Classes\Audio\shell'
  Set-HkcuVal 'Software\Classes\Audio' 'ThirdParty' '1'
  Set-HkcuVal 'Software\Classes\Video\shell\edit\command' '' '"C:\Edit\ed.exe" "%1"'

  foreach ($ext in $allLegacyExts) {
    $g = $legacyExtToGroup[$ext]
    Set-HkcuVal "Software\Classes\.$ext" '' $g.name
    Set-HkcuVal "Software\Classes\.$ext" "$($g.name)_backup" ''
  }
  Set-HkcuVal 'Software\Classes\.cmd' 'Source code and config_backup' ''
  Set-HkcuVal 'Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.cmd\OpenWithProgids' 'Source code and config' ''
  Set-HkcuVal 'Software\Classes\.md' 'Text and markup_backup' 'JanceTest.ValidMd'
  Set-HkcuVal 'Software\Classes\.txt' '' 'JanceTest.UserTxt'
  Set-HkcuVal 'Software\Classes\.log' 'Text and markup_backup' ('A' * 1100)
  Set-HkcuVal 'Software\Classes\.yaml' 'Text and markup_backup' 42 ([Microsoft.Win32.RegistryValueKind]::DWord)
  Set-HkcuVal 'Software\Classes\.css' 'Source code and config_backup' 'Source code and config'
  [void]$hkcuRoot.CreateSubKey('Software\Classes\.json\OpenWithProgids', $true)
  Set-HkcuVal 'Software\Classes\.yml\OpenWithProgids' 'ThirdParty.Yml' ''

  Invoke-ProcessWait $installerExe "/S /NS /D=$dir2"
  Assert-ValidCandidateRegistration $dir2 'Case 2'
  Assert-True (-not (Get-RegValInfo $hkcuRoot 'Software\Classes\.cmd' '').Exists) 'Case 2 .cmd default deleted'
  Assert-True (-not (Get-RegValInfo $hkcuRoot 'Software\Classes\.cmd' 'Source code and config_backup').Exists) 'Case 2 .cmd backup deleted'
  $cmdFeOwp = Get-RegValInfo $hkcuRoot 'Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.cmd\OpenWithProgids' 'Source code and config'
  if ($cmdFeOwp.Exists) {
    $g1HkcuExists = Test-RegKeyExists $hkcuRoot 'Software\Classes\Source code and config'
    $g1HkcuCmd = Get-RegValInfo $hkcuRoot 'Software\Classes\Source code and config\shell\open\command' ''
    $g1HklmExists = Test-RegKeyExists $hklmRoot 'Software\Classes\Source code and config'
    $g1UcHits = @()
    foreach ($g1Ext in ($cfg.legacyGroups | Where-Object { $_.id -eq 'g1' }).ext) {
      foreach ($ucSub in @('UserChoice', 'UserChoiceLatest')) {
        $ucPath = "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.$g1Ext\$ucSub"
        if (Test-RegKeyExists $hkcuRoot $ucPath) {
          $ucInfo = Get-RegValInfo $hkcuRoot $ucPath 'ProgId'
          $g1UcHits += ".$g1Ext/$ucSub(exists=$($ucInfo.Exists),kind=$($ucInfo.Kind),val=$($ucInfo.Value))"
        }
      }
    }
    Write-Host "DIAG Case 2: cmdFeOwp=(kind=$($cmdFeOwp.Kind),val=<$($cmdFeOwp.Value)>) g1HkcuExists=$g1HkcuExists g1HkcuCmd=<$($g1HkcuCmd.Value)> g1HklmExists=$g1HklmExists g1UserChoices=[$($g1UcHits -join '; ')]"
  }
  Assert-True (-not $cmdFeOwp.Exists) 'Case 2 .cmd Explorer OWP removed'
  Assert-CmdBaseline 'Case 2'
  Assert-Eq (Get-RegValInfo $hkcuRoot 'Software\Classes\.md' '').Value 'JanceTest.ValidMd' 'Case 2 .md restored'
  Assert-Eq (Get-RegValInfo $hkcuRoot 'Software\Classes\.txt' '').Value 'JanceTest.UserTxt' 'Case 2 .txt user choice kept'
  Assert-Eq (Get-RegValInfo $hkcuRoot 'Software\Classes\.pdf' '').Value 'PDF' 'Case 2 .pdf kept under group conflict'
  Assert-True (Get-RegValInfo $hkcuRoot 'Software\Classes\.pdf' 'PDF_backup').Exists 'Case 2 .pdf backup kept under conflict'
  Assert-Eq (Get-RegValInfo $hkcuRoot 'Software\Classes\PDF\shell\open\command' '').Value '"C:\Sumatra\SumatraPDF.exe" "%1"' 'Case 2 PDF third-party cmd kept'
  Assert-Eq (Get-RegValInfo $hkcuRoot 'Software\Classes\.mp3' '').Value 'Audio' 'Case 2 .mp3 kept under Audio conflict'
  Assert-Eq (Get-RegValInfo $hkcuRoot 'Software\Classes\Audio' 'ThirdParty').Value '1' 'Case 2 Audio third-party value kept'
  Assert-True (-not (Get-RegValInfo $hkcuRoot 'Software\Classes\.mp4' '').Exists) 'Case 2 .mp4 default deleted'
  Assert-True (-not (Test-RegKeyExists $hkcuRoot 'Software\Classes\Video\shell\open\command')) 'Case 2 Video Jance open cmd removed'
  Assert-Eq (Get-RegValInfo $hkcuRoot 'Software\Classes\Video\shell\edit\command' '').Value '"C:\Edit\ed.exe" "%1"' 'Case 2 Video third-party edit verb kept'
  Assert-Eq (Get-RegValInfo $hkcuRoot 'Software\Classes\.log' '').Value 'Text and markup' 'Case 2 .log >1024-char backup skipped'
  Assert-True (Get-RegValInfo $hkcuRoot 'Software\Classes\.log' 'Text and markup_backup').Exists 'Case 2 .log backup kept'
  Assert-Eq (Get-RegValInfo $hkcuRoot 'Software\Classes\.yaml' '').Value 'Text and markup' 'Case 2 .yaml REG_DWORD backup skipped'
  Assert-Eq (Get-RegValInfo $hkcuRoot 'Software\Classes\.yaml' 'Text and markup_backup').Value 42 'Case 2 .yaml DWORD backup kept'
  Assert-True (-not (Get-RegValInfo $hkcuRoot 'Software\Classes\.css' '').Exists) 'Case 2 self-polluted .css default deleted'
  Assert-True (Get-RegValInfo $hkcuRoot 'Software\Classes\.yml\OpenWithProgids' 'ThirdParty.Yml').Exists 'Case 2 .yml third-party OWP kept'
  Uninstall-TestDir $dir2
  Write-Host 'PASS: Case 2 (Synthetic 0.6.1 controlled overwrite migration)'

  # --- Case 3: Synthetic 0.6.2 broken registration + bad upgrade residue (/P and /S /UPDATE) ---
  Reset-SyntheticTestState
  $dir3 = Join-Path $baseTemp '简策 062'
  $activeDirs.Add($dir3)
  Set-HkcuVal $uninstKey 'DisplayVersion' '0.6.2'
  Set-HkcuVal $uninstKey 'InstallLocation' $dir3 # Intentionally unquoted
  Set-HkcuVal $uninstKey 'UninstallString' "`"$dir3\uninstall.exe`""
  Set-HkcuVal $regAppsKey 'Jance' $capKey
  Set-HkcuVal $capKey 'ApplicationName' 'Jance'
  Set-HkcuVal $capKey 'ApplicationDescription' $appDesc
  Set-HkcuVal $capKey 'ApplicationIcon' "`"${dir3}jance.exe`",0"

  foreach ($ext in $candidates) {
    $bk = "Software\Classes$progIdPrefix$ext"
    Set-HkcuVal $bk '' (Get-CandidateDesc $ext)
    Set-HkcuVal "$bk\DefaultIcon" '' "`"${dir3}jance.exe`",0"
    Set-HkcuVal "$bk\shell\open\command" '' "`"${dir3}jance.exe`" `"%1`""
  }
  # Counter-example: modified broken key owned by third party
  Set-HkcuVal "Software\Classes${progIdPrefix}rs\shell\open\command" '' '"C:\Other\other.exe" "%1"'

  foreach ($ext in $allLegacyExts) {
    $g = $legacyExtToGroup[$ext]
    Set-HkcuVal "Software\Classes\.$ext" "$($g.name)_backup" ''
  }
  Set-HkcuVal 'Software\Classes\.cmd' '' ''
  Set-HkcuVal 'Software\Classes\.bat' '' ''
  Set-HkcuVal 'Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.cmd\OpenWithProgids' 'Source code and config' ([byte[]]@()) ([Microsoft.Win32.RegistryValueKind]::None)
  Set-HkcuVal 'Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.bat\OpenWithProgids' 'Source code and config' ''
  # Counter-examples: empty default with NO backup, non-empty Explorer OWP, third-party default
  Remove-HkcuVal 'Software\Classes\.ts' 'Source code and config_backup'
  Set-HkcuVal 'Software\Classes\.ts' '' ''
  Set-HkcuVal 'Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.txt\OpenWithProgids' 'Text and markup' 'nonempty'
  Set-HkcuVal 'Software\Classes\.pdf' '' 'KWPS.PDF.9'

  Invoke-ProcessWait $installerExe "/P /NS /D=$dir3"
  Assert-ValidCandidateRegistration $dir3 'Case 3 (/P)'
  Assert-NoBroken062Keys 'Case 3' @('rs')
  Assert-Eq (Get-RegValInfo $hkcuRoot "Software\Classes${progIdPrefix}rs\shell\open\command" '').Value '"C:\Other\other.exe" "%1"' 'Case 3 modified broken key kept'
  Assert-True (-not (Get-RegValInfo $hkcuRoot 'Software\Classes\.cmd' '').Exists) 'Case 3 .cmd empty default deleted'
  Assert-True (-not (Get-RegValInfo $hkcuRoot 'Software\Classes\.bat' '').Exists) 'Case 3 .bat empty default deleted'
  Assert-True (-not (Get-RegValInfo $hkcuRoot 'Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.cmd\OpenWithProgids' 'Source code and config').Exists) 'Case 3 .cmd REG_NONE Explorer OWP removed'
  Assert-True (-not (Get-RegValInfo $hkcuRoot 'Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.bat\OpenWithProgids' 'Source code and config').Exists) 'Case 3 .bat empty REG_SZ Explorer OWP removed'
  Assert-True (Get-RegValInfo $hkcuRoot 'Software\Classes\.ts' '').Exists 'Case 3 .ts empty default without backup kept'
  Assert-Eq (Get-RegValInfo $hkcuRoot 'Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.txt\OpenWithProgids' 'Text and markup').Value 'nonempty' 'Case 3 non-empty Explorer OWP kept'
  Assert-Eq (Get-RegValInfo $hkcuRoot 'Software\Classes\.pdf' '').Value 'KWPS.PDF.9' 'Case 3 .pdf third-party default kept'
  Assert-CmdBaseline 'Case 3'

  Invoke-ProcessWait $installerExe "/S /UPDATE /D=$dir3"
  Assert-ValidCandidateRegistration $dir3 'Case 3 (/S /UPDATE idempotent)'
  Assert-CmdBaseline 'Case 3 after /UPDATE'
  Uninstall-TestDir $dir3
  Write-Host 'PASS: Case 3 (0.6.2 broken registration + /P + /S /UPDATE)'

  # --- Case 4a: Single generic PDF_backup without UNINSTKEY must NOT be deleted ---
  Reset-SyntheticTestState
  $dir4a = Join-Path $baseTemp '简策 OrphanSingle'
  $activeDirs.Add($dir4a)
  Set-HkcuVal 'Software\Classes\.pdf' '' ''
  Set-HkcuVal 'Software\Classes\.pdf' 'PDF_backup' ''
  Invoke-ProcessWait $installerExe "/S /NS /D=$dir4a"
  Assert-True (Get-RegValInfo $hkcuRoot 'Software\Classes\.pdf' '').Exists 'Case 4a single orphan empty default kept'
  Assert-True (Get-RegValInfo $hkcuRoot 'Software\Classes\.pdf' 'PDF_backup').Exists 'Case 4a single generic PDF_backup kept'
  Uninstall-TestDir $dir4a

  # --- Case 4b: 5 unique g0 backups without UNINSTKEY -> cleaned ---
  Reset-SyntheticTestState
  $dir4b = Join-Path $baseTemp '简策 OrphanMulti'
  $activeDirs.Add($dir4b)
  foreach ($ext in @('txt', 'log', 'md', 'markdown', 'json')) {
    Set-HkcuVal "Software\Classes\.$ext" '' ''
    Set-HkcuVal "Software\Classes\.$ext" 'Text and markup_backup' ''
  }
  Invoke-ProcessWait $installerExe "/S /NS /D=$dir4b"
  foreach ($ext in @('txt', 'log', 'md', 'markdown', 'json')) {
    Assert-True (-not (Get-RegValInfo $hkcuRoot "Software\Classes\.$ext" '').Exists) "Case 4b .$ext empty default cleaned"
    Assert-True (-not (Get-RegValInfo $hkcuRoot "Software\Classes\.$ext" 'Text and markup_backup').Exists) "Case 4b .$ext backup cleaned"
  }
  Uninstall-TestDir $dir4b

  # --- Case 4c: Invalid DisplayVersion must NOT trigger legacy cleanup ---
  Reset-SyntheticTestState
  $dir4c = Join-Path $baseTemp '简策 BadVer'
  $activeDirs.Add($dir4c)
  Set-HkcuVal $uninstKey 'DisplayVersion' 'invalid-version'
  Set-HkcuVal $uninstKey 'UninstallString' "`"$dir4c\uninstall.exe`""
  Set-HkcuVal 'Software\Classes\.pdf' '' ''
  Set-HkcuVal 'Software\Classes\.pdf' 'PDF_backup' ''
  Invoke-ProcessWait $installerExe "/S /NS /D=$dir4c"
  Assert-True (Get-RegValInfo $hkcuRoot 'Software\Classes\.pdf' '').Exists 'Case 4c invalid version empty default kept'
  Assert-True (Get-RegValInfo $hkcuRoot 'Software\Classes\.pdf' 'PDF_backup').Exists 'Case 4c invalid version PDF_backup kept'
  Uninstall-TestDir $dir4c

  # --- Case 4d: Broken 0.6.2 key without UNINSTKEY cleaned via Capabilities ---
  Reset-SyntheticTestState
  $dir4d = Join-Path $baseTemp '简策 Orphan062'
  $activeDirs.Add($dir4d)
  Set-HkcuVal $regAppsKey 'Jance' $capKey
  Set-HkcuVal $capKey 'ApplicationName' 'Jance'
  Set-HkcuVal $capKey 'ApplicationDescription' $appDesc
  Set-HkcuVal $capKey 'ApplicationIcon' "`"${dir4d}jance.exe`",0"
  Set-HkcuVal "Software\Classes${progIdPrefix}txt" '' 'TXT file'
  Set-HkcuVal "Software\Classes${progIdPrefix}txt\DefaultIcon" '' "`"${dir4d}jance.exe`",0"
  Set-HkcuVal "Software\Classes${progIdPrefix}txt\shell\open\command" '' "`"${dir4d}jance.exe`" `"%1`""
  Invoke-ProcessWait $installerExe "/S /NS /D=$dir4d"
  Assert-True (-not (Test-RegKeyExists $hkcuRoot "Software\Classes${progIdPrefix}txt")) 'Case 4d broken 0.6.2 key cleaned without UNINSTKEY'
  Uninstall-TestDir $dir4d
  Write-Host 'PASS: Case 4 (Orphan evidence & invalid DisplayVersion)'

  # --- Case 5: Real uninstall ownership protection + /DELETEAPPDATA ---
  Reset-SyntheticTestState
  $dir5 = Join-Path $baseTemp '简策 Uninstall'
  $activeDirs.Add($dir5)
  Invoke-ProcessWait $installerExe "/S /NS /D=$dir5"
  Set-HkcuVal "Software\Classes\${progIdPrefix}log\shell\open\command" '' '"C:\Other\log.exe" "%1"'
  Set-HkcuVal "$capKey\FileAssociations" '.log' 'Other.Log'
  Set-HkcuVal "Software\Classes\${progIdPrefix}txt" 'ExtraKeep' '1'

  $uninst5 = Join-Path $dir5 'uninstall.exe'
  Invoke-ProcessWait $uninst5 "/S /DELETEAPPDATA _?=$dir5"
  if (Test-Path -LiteralPath $uninst5) { Remove-Item -LiteralPath $uninst5 -Force }
  Assert-Eq (Get-RegValInfo $hkcuRoot "Software\Classes\${progIdPrefix}log\shell\open\command" '').Value '"C:\Other\log.exe" "%1"' 'Case 5 modified Jance.Assoc.log kept'
  Assert-Eq (Get-RegValInfo $hkcuRoot "Software\Classes\${progIdPrefix}txt" 'ExtraKeep').Value '1' 'Case 5 Jance.Assoc.txt extra value kept'
  Assert-True (-not (Test-RegKeyExists $hkcuRoot "Software\Classes\${progIdPrefix}txt\shell\open\command")) 'Case 5 Jance.Assoc.txt Jance command removed'
  Assert-Eq (Get-RegValInfo $hkcuRoot "$capKey\FileAssociations" '.log').Value 'Other.Log' 'Case 5 Capabilities\FileAssociations\.log kept under /DELETEAPPDATA'
  Assert-Eq (Get-RegValInfo $hkcuRoot $regAppsKey 'Jance').Value $capKey 'Case 5 RegisteredApplications kept when Capabilities non-empty'
  Assert-CmdBaseline 'Case 5'
  Write-Host 'PASS: Case 5 (Uninstall ownership protection + /DELETEAPPDATA)'
} finally {
  foreach ($d in $activeDirs) {
    try { Uninstall-TestDir $d } catch { Write-Warning "Cleanup uninstall failed for ${d}: $_" }
  }
  Reset-SyntheticTestState
  foreach ($ext in $allLegacyExts) {
    $b = $baselineDefaults[$ext]
    if ($b.Exists) { Set-HkcuVal "Software\Classes\.$ext" '' $b.Value $b.Kind }
    $fo = $baselineFeOwp[$ext]
    if ($fo.Exists) {
      $g = $legacyExtToGroup[$ext]
      Set-HkcuVal "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.$ext\OpenWithProgids" $g.name $fo.Value $fo.Kind
    }
  }
  if (Test-Path -LiteralPath $baseTemp) {
    Remove-Item -LiteralPath $baseTemp -Recurse -Force -ErrorAction SilentlyContinue
  }
  Notify-Shell
  $hkcuRoot.Dispose()
  $hklmRoot.Dispose()
}
