# One-time setup for T3 Code's `t3_elevated_run` tool. Run from an elevated PowerShell:
#   .\register-elevated-task.ps1
# Registers a Highest-privilege scheduled task, \T3Elevated\Run, that runs one command T3 Code
# wrote to %LOCALAPPDATA%\T3Elevated\request.json after you approved it in the app. The runner
# itself lives under %ProgramData%, which only administrators can edit.
$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this from an elevated PowerShell (Run as administrator). Nothing was changed.'
}
$dataDir = Join-Path $env:LOCALAPPDATA 'T3Elevated'
$runnerDir = Join-Path $env:ProgramData 'T3Elevated'
New-Item -ItemType Directory -Force $dataDir, $runnerDir | Out-Null

$runner = @'
$ErrorActionPreference = 'Stop'
$dir = '__DATA_DIR__'
$req = Get-Content (Join-Path $dir 'request.json') -Raw | ConvertFrom-Json
$out = Join-Path $dir "$($req.id).out"
$err = Join-Path $dir "$($req.id).err"
$exit = 1
try {
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($req.command))
  $cwd = if ($req.cwd -and (Test-Path -LiteralPath $req.cwd)) { $req.cwd } else { $env:USERPROFILE }
  $p = Start-Process powershell.exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded) `
    -WorkingDirectory $cwd -RedirectStandardOutput $out -RedirectStandardError $err -Wait -PassThru -WindowStyle Hidden
  $exit = $p.ExitCode
} catch {
  $_ | Out-String | Set-Content $err
}
$text = (Get-Content $out -Raw -ErrorAction SilentlyContinue) + (Get-Content $err -Raw -ErrorAction SilentlyContinue)
Remove-Item $out, $err -Force -ErrorAction SilentlyContinue
@{ id = $req.id; exitCode = $exit; output = $text } | ConvertTo-Json | Set-Content (Join-Path $dir 'result.json') -Encoding utf8
'@
$runner = $runner.Replace('__DATA_DIR__', $dataDir)
$runnerPath = Join-Path $runnerDir 'runner.ps1'
Set-Content -Path $runnerPath -Value $runner -Encoding utf8
Copy-Item (Join-Path $PSScriptRoot 'request-elevation.ps1') (Join-Path $runnerDir 'request-elevation.ps1') -Force

# Only administrators and SYSTEM may change the runner.
icacls $runnerDir /inheritance:r /grant:r 'Administrators:(OI)(CI)F' 'SYSTEM:(OI)(CI)F' "${env:USERNAME}:(OI)(CI)RX" | Out-Null

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$runnerPath`""
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskPath '\T3Elevated\' -TaskName 'Run' -Action $action -Principal $principal -Settings $settings -Force | Out-Null
Write-Host "Registered \T3Elevated\Run (runner: $runnerPath, requests: $dataDir)."
Write-Host "Any agent with a shell: powershell -File `"$runnerDir\request-elevation.ps1`" -Reason '...' -Script '...'"
Write-Host "In T3 Code, agents can also call the t3_elevated_run tool. You approve each run either way."
