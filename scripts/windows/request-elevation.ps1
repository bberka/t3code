# Asks the user to approve running a PowerShell script as administrator, then runs it through the
# \T3Elevated\Run task (see register-elevated-task.ps1). Works from any agent or terminal that can
# run PowerShell, with or without T3 Code. The prompt is a native Windows dialog showing the reason
# and the full script; No is the default and it denies after the timeout.
#   request-elevation.ps1 -Reason "Stop the elevated Auth service" -Script 'Stop-Service Auth'
#   request-elevation.ps1 -Reason "..." -ScriptFile C:\path\fix.ps1
# Prints the script's output and exits with its exit code. Exit 3: denied. Exit 4: not set up.
param(
  [Parameter(Mandatory)][string]$Reason,
  [string]$Script,
  [string]$ScriptFile,
  [string]$Cwd = '',
  [int]$TimeoutSeconds = 300,
  [int]$WaitSeconds = 120
)
$ErrorActionPreference = 'Stop'
if ($ScriptFile) { $Script = Get-Content -LiteralPath $ScriptFile -Raw }
if (-not $Script) { throw 'Give -Script or -ScriptFile.' }

$dir = Join-Path $env:LOCALAPPDATA 'T3Elevated'
& schtasks.exe /Query /TN '\T3Elevated\Run' *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Error 'Elevation is not set up. Ask the user to run register-elevated-task.ps1 once in an elevated PowerShell.'
  exit 4
}

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = [System.Windows.Forms.Form]@{
  Text = 'An agent wants to run a script as administrator'
  Width = 760; Height = 560; StartPosition = 'CenterScreen'; TopMost = $true
  FormBorderStyle = 'FixedDialog'; MaximizeBox = $false; MinimizeBox = $false
}
$label = [System.Windows.Forms.Label]@{
  Text = "Reason: $Reason`r`n`r`nScript (read it before allowing):"
  Left = 12; Top = 10; Width = 720; Height = 70
}
$box = [System.Windows.Forms.TextBox]@{
  Text = $Script -replace "(?<!`r)`n", "`r`n"
  Multiline = $true; ReadOnly = $true; ScrollBars = 'Both'; WordWrap = $false
  Font = [System.Drawing.Font]::new('Consolas', 10)
  Left = 12; Top = 85; Width = 720; Height = 360
}
$yes = [System.Windows.Forms.Button]@{ Text = 'Run as administrator'; Left = 440; Top = 465; Width = 170; Height = 32; DialogResult = 'Yes' }
$no = [System.Windows.Forms.Button]@{ Text = 'Deny'; Left = 622; Top = 465; Width = 110; Height = 32; DialogResult = 'No' }
$form.Controls.AddRange(@($label, $box, $yes, $no))
$form.AcceptButton = $no
$form.CancelButton = $no
$timer = [System.Windows.Forms.Timer]@{ Interval = $TimeoutSeconds * 1000 }
$timer.Add_Tick({ $form.DialogResult = 'No'; $form.Close() })
$timer.Start()
$answer = $form.ShowDialog()
$timer.Dispose(); $form.Dispose()
if ($answer -ne 'Yes') {
  Write-Output 'The user denied the request. Do not retry or work around it.'
  exit 3
}

New-Item -ItemType Directory -Force $dir | Out-Null
$resultPath = Join-Path $dir 'result.json'
Remove-Item $resultPath -Force -ErrorAction SilentlyContinue
$id = [guid]::NewGuid().ToString()
@{ id = $id; command = $Script; cwd = $Cwd } | ConvertTo-Json | Set-Content (Join-Path $dir 'request.json') -Encoding utf8
& schtasks.exe /Run /TN '\T3Elevated\Run' | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Error 'Could not start the elevated task.'; exit 4 }

for ($i = 0; $i -lt $WaitSeconds; $i++) {
  Start-Sleep -Seconds 1
  if (-not (Test-Path $resultPath)) { continue }
  try { $r = Get-Content $resultPath -Raw | ConvertFrom-Json } catch { continue }
  if ($r.id -ne $id) { continue }
  if ($r.output) { Write-Output $r.output }
  exit [int]$r.exitCode
}
Write-Output "Still running after $WaitSeconds s. Result will appear in $resultPath."
exit 5
