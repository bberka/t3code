<#
Builds this fork and installs it over the Windows T3 Code install, without closing the running app.

  .\scripts\fork-install-local.ps1                 # build, stage next to the install, swap if T3 Code is closed
  .\scripts\fork-install-local.ps1 -ApplyOnExit    # build, stage, then swap automatically after T3 Code quits
  .\scripts\fork-install-local.ps1 -Apply          # only swap an already staged build (T3 Code must be closed)
  .\scripts\fork-install-local.ps1 -SkipBuild      # reuse the last build output
  .\scripts\fork-install-local.ps1 -BuildOnly      # build and stage in .fork-dist, never touch the install

The running app is never stopped. Windows keeps its asar files locked, so the new build is staged
as *.new files and swapped in only once no T3 Code process is running from the install folder.
Relaunch T3 Code yourself afterwards.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\t3code"),
  [switch]$SkipBuild,
  [switch]$BuildOnly,
  [switch]$Apply,
  [switch]$ApplyOnExit,
  [int]$KeepBackups = 2
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$resources = Join-Path $InstallDir "resources"
$out = Join-Path $repo ".fork-dist"
# Lives in scripts/ only while packing so it resolves @electron/asar like the other scripts do.
$helper = Join-Path $PSScriptRoot ".fork-pack-asar.tmp.mjs"
$helperSource = @'
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createPackageWithOptions, extractAll } from "@electron/asar";

const [baseAsar, overlaySrc, overlayDest, stageDir, outAsar] = process.argv.slice(2);
rmSync(stageDir, { recursive: true, force: true });
mkdirSync(stageDir, { recursive: true });
extractAll(baseAsar, stageDir);
const dest = join(stageDir, overlayDest);
rmSync(dest, { recursive: true, force: true });
cpSync(overlaySrc, dest, { recursive: true, filter: (src) => !src.endsWith(".map") });
await createPackageWithOptions(stageDir, outAsar, { unpackDir: "{*.node,*.dll,*.so,*.so.*}" });
rmSync(stageDir, { recursive: true, force: true });
'@

# Each asar is rebuilt from the installed one, so everything outside the fork's own bundles is kept.
$targets = @(
  @{ Name = "app.asar"; Src = "apps\desktop\dist-electron"; InAsar = "apps\desktop\dist-electron" },
  @{ Name = "server.asar"; Src = "apps\server\dist"; InAsar = "apps\server\dist" }
)

function Get-RunningFromInstall {
  Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path -like (Join-Path $InstallDir "*") }
}

function Install-Staged {
  $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  foreach ($t in $targets) {
    $live = Join-Path $resources $t.Name
    $new = Join-Path $resources "$($t.Name).new"
    if (-not (Test-Path $new)) { throw "Nothing staged for $($t.Name). Run without -Apply first." }
    Copy-Item $live "$live.bak-$stamp"
    Move-Item $new $live -Force
    $newUnpacked = "$new.unpacked"
    if (Test-Path $newUnpacked) {
      robocopy $newUnpacked "$live.unpacked" /E /NFL /NDL /NJH /NJS /NP | Out-Null
      if ($LASTEXITCODE -ge 8) { throw "Copying $newUnpacked failed (robocopy $LASTEXITCODE)." }
      Remove-Item $newUnpacked -Recurse -Force
    }
    Get-ChildItem $resources -Filter "$($t.Name).bak-*" |
      Sort-Object LastWriteTime -Descending | Select-Object -Skip $KeepBackups |
      Remove-Item -Force
  }
  Write-Host "Installed the fork build. Quit and relaunch T3 Code if you opened it since." -ForegroundColor Green
}

if ($Apply) {
  if (Get-RunningFromInstall) { throw "T3 Code is still running from $InstallDir. Quit it first, or use -ApplyOnExit." }
  Install-Staged
  return
}

if (-not (Test-Path (Join-Path $resources "app.asar"))) { throw "No T3 Code install at $InstallDir (pass -InstallDir)." }

Set-Location $repo
if (-not $SkipBuild) {
  Write-Host "==> Building web, server and desktop bundles..."
  pnpm run build:desktop
  if ($LASTEXITCODE -ne 0) { throw "Build failed." }
}

Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $out | Out-Null

Set-Content -Path $helper -Value $helperSource -Encoding utf8
try {
foreach ($t in $targets) {
  Write-Host "==> Packing $($t.Name)..."
  $built = Join-Path $out $t.Name
  pnpm --filter "@t3tools/scripts" exec node $helper (Join-Path $resources $t.Name) (Join-Path $repo $t.Src) $t.InAsar (Join-Path $out "stage-$($t.Name)") $built
  if ($LASTEXITCODE -ne 0) { throw "Packing $($t.Name) failed." }
}
} finally { Remove-Item $helper -Force -ErrorAction SilentlyContinue }

if ($BuildOnly) {
  Write-Host "Packed builds are in $out" -ForegroundColor Green
  return
}

Write-Host "==> Staging next to the install..."
foreach ($t in $targets) {
  $built = Join-Path $out $t.Name
  $new = Join-Path $resources "$($t.Name).new"
  Copy-Item $built $new -Force
  if (Test-Path "$built.unpacked") {
    Remove-Item "$new.unpacked" -Recurse -Force -ErrorAction SilentlyContinue
    Copy-Item "$built.unpacked" "$new.unpacked" -Recurse -Force
  }
}

if (-not (Get-RunningFromInstall)) {
  Install-Staged
} elseif ($ApplyOnExit) {
  $self = $PSCommandPath
  Start-Process powershell -WindowStyle Hidden -ArgumentList @(
    "-NoProfile", "-Command",
    "while (Get-Process -ErrorAction SilentlyContinue | Where-Object { `$_.Path -and `$_.Path -like '$InstallDir\*' }) { Start-Sleep 5 }; & '$self' -Apply -InstallDir '$InstallDir'"
  )
  Write-Host "Staged. The swap runs by itself once T3 Code quits; then relaunch it." -ForegroundColor Yellow
} else {
  Write-Host "Staged, but T3 Code is running so nothing was swapped." -ForegroundColor Yellow
  Write-Host "Quit T3 Code and run:  .\scripts\fork-install-local.ps1 -Apply"
}
