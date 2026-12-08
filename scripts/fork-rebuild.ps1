<#
Rebuilds this fork and installs it over the Windows T3 Code install. Run it with T3 Code closed.

  .\scripts\fork-rebuild.ps1                 # install deps, build, install, relaunch
  .\scripts\fork-rebuild.ps1 -NoLaunch       # same, without relaunching
  .\scripts\fork-rebuild.ps1 -SkipInstall    # skip `pnpm install`
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\t3code"),
  [switch]$SkipInstall,
  [switch]$NoLaunch
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot

$running = Get-Process -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -and $_.Path -like (Join-Path $InstallDir "*") }
if ($running) { throw "T3 Code is still running from $InstallDir. Quit it first." }

Set-Location $repo
if (-not $SkipInstall) {
  Write-Host "==> pnpm install"
  pnpm install --frozen-lockfile
  if ($LASTEXITCODE -ne 0) { throw "pnpm install failed." }
}

& (Join-Path $PSScriptRoot "fork-install-local.ps1") -InstallDir $InstallDir
if ($LASTEXITCODE -ne 0) { throw "Install failed." }

if (-not $NoLaunch) {
  Start-Process (Join-Path $InstallDir "T3 Code (Beta).exe")
}
