# Registers a script as an administrator task that agents can run through T3 Code's
# `t3_elevated_run` tool after you approve it in the app. Run once from an elevated PowerShell:
#   .\register-elevated-task.ps1 -Name StopStack -Script D:\path\stop-stack.ps1
param(
  [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9._-]{1,64}$')][string]$Name,
  [Parameter(Mandatory)][string]$Script
)
$ErrorActionPreference = 'Stop'
$script = (Resolve-Path -LiteralPath $Script).Path
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$script`""
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskPath '\T3Elevated\' -TaskName $Name -Action $action -Principal $principal -Settings $settings -Force | Out-Null
Write-Host "Registered \T3Elevated\$Name -> $script"
Write-Host "Make sure only you can edit $script: anyone who can edit it can run code as administrator."
