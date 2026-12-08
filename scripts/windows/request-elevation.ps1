# Asks the user to approve running a PowerShell script as administrator, then runs it through the
# \T3Elevated\Run task (see register-elevated-task.ps1). Works from any agent or terminal that can
# run PowerShell, with or without T3 Code. The prompt is a native Windows dialog showing who asked,
# why, and the full script; Deny is the default and it denies after the timeout.
#   request-elevation.ps1 -Reason "Stop the elevated Auth service" -Script 'Stop-Service Auth'
#   request-elevation.ps1 -Reason "..." -ScriptFile C:\path\fix.ps1
# Prints the script's output and exits with its exit code. Exit 3: denied. Exit 4: not set up.
param(
  [Parameter(Mandatory)][string]$Reason,
  [string]$Script,
  [string]$ScriptFile,
  [string]$Cwd = '',
  [int]$TimeoutSeconds = 300,
  [int]$WaitSeconds = 120,
  [string]$PreviewPng
)
$ErrorActionPreference = 'Stop'
if ($ScriptFile) { $Script = Get-Content -LiteralPath $ScriptFile -Raw }
if (-not $Script) { throw 'Give -Script or -ScriptFile.' }

$dir = Join-Path $env:LOCALAPPDATA 'T3Elevated'
if (-not $PreviewPng) {
  & schtasks.exe /Query /TN '\T3Elevated\Run' *> $null
  if ($LASTEXITCODE -ne 0) {
    Write-Error 'Elevation is not set up. Ask the user to run register-elevated-task.ps1 once in an elevated PowerShell.'
    exit 4
  }
}

# The agent is the nearest ancestor that is not a shell, so the user sees who is asking.
function Get-Requester {
  try {
    $shells = 'powershell', 'pwsh', 'cmd', 'conhost', 'bash', 'sh', 'node', 'WindowsTerminal'
    $id = $PID
    $first = $null
    for ($i = 0; $i -lt 8; $i++) {
      $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction Stop
      if (-not $p -or -not $p.ParentProcessId) { break }
      $id = $p.ParentProcessId
      $parent = Get-Process -Id $id -ErrorAction SilentlyContinue
      if (-not $parent) { break }
      if (-not $first) { $first = $parent.ProcessName }
      if ($shells -notcontains $parent.ProcessName) { return $parent.ProcessName }
    }
    return $first
  } catch { return $null }
}

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$font = { param($size, $style) [System.Drawing.Font]::new("Segoe UI", [single]$size, [System.Drawing.FontStyle]$style) }
$ink = [System.Drawing.Color]::FromArgb(32, 33, 36)
$muted = [System.Drawing.Color]::FromArgb(95, 99, 104)
$amber = [System.Drawing.Color]::FromArgb(255, 244, 214)
$amberLine = [System.Drawing.Color]::FromArgb(240, 180, 40)
$codeBg = [System.Drawing.Color]::FromArgb(24, 26, 32)
$codeFg = [System.Drawing.Color]::FromArgb(230, 232, 238)

$requester = Get-Requester
$workDir = if ($Cwd) { $Cwd } else { (Get-Location).Path }

$form = [System.Windows.Forms.Form]@{
  Text = 'Administrator access request'
  ClientSize = [System.Drawing.Size]::new(680, 560)
  StartPosition = 'CenterScreen'; TopMost = $true; ShowInTaskbar = $true
  FormBorderStyle = 'FixedDialog'; MaximizeBox = $false; MinimizeBox = $false
  BackColor = [System.Drawing.Color]::White; Font = (& $font 9.5 'Regular')
}

# Header band with the shield and a one-line verdict of what is being asked.
$header = [System.Windows.Forms.Panel]@{ Left = 0; Top = 0; Width = 680; Height = 78; BackColor = $amber }
$line = [System.Windows.Forms.Panel]@{ Left = 0; Top = 77; Width = 680; Height = 1; BackColor = $amberLine }
$icon = [System.Windows.Forms.PictureBox]@{
  Left = 22; Top = 20; Width = 38; Height = 38; SizeMode = 'Zoom'
  Image = [System.Drawing.SystemIcons]::Shield.ToBitmap()
}
$title = [System.Windows.Forms.Label]@{
  Text = 'Run this as administrator?'; Left = 74; Top = 14; Width = 580; Height = 30
  Font = (& $font 15 'Bold'); ForeColor = $ink; BackColor = [System.Drawing.Color]::Transparent
}
$who = if ($requester) { "$requester is asking" } else { 'An agent is asking' }
$sub = [System.Windows.Forms.Label]@{
  Text = "$who for full control of this PC. Read the script before you allow it."
  Left = 74; Top = 46; Width = 590; Height = 22; ForeColor = $muted; BackColor = [System.Drawing.Color]::Transparent
}
$header.Controls.AddRange(@($icon, $title, $sub))

$reasonCaption = [System.Windows.Forms.Label]@{ Text = 'WHY'; Left = 24; Top = 96; Width = 200; Height = 18; ForeColor = $muted; Font = (& $font 8 'Bold') }
$reasonText = [System.Windows.Forms.Label]@{
  Text = $Reason; Left = 24; Top = 116; Width = 632; Height = 52; ForeColor = $ink; Font = (& $font 11 'Regular')
}
$whereCaption = [System.Windows.Forms.Label]@{ Text = 'RUNS IN'; Left = 24; Top = 172; Width = 200; Height = 18; ForeColor = $muted; Font = (& $font 8 'Bold') }
$whereText = [System.Windows.Forms.Label]@{ Text = $workDir; Left = 24; Top = 190; Width = 632; Height = 20; ForeColor = $ink }
$codeCaption = [System.Windows.Forms.Label]@{ Text = 'SCRIPT'; Left = 24; Top = 220; Width = 200; Height = 18; ForeColor = $muted; Font = (& $font 8 'Bold') }
$box = [System.Windows.Forms.TextBox]@{
  Text = $Script -replace "(?<!`r)`n", "`r`n"
  Multiline = $true; ReadOnly = $true; ScrollBars = 'Both'; WordWrap = $false; BorderStyle = 'None'
  BackColor = $codeBg; ForeColor = $codeFg
  Font = [System.Drawing.Font]::new('Cascadia Mono', 10)
  Left = 24; Top = 240; Width = 632; Height = 222
}
if ($box.Font.Name -ne 'Cascadia Mono') { $box.Font = [System.Drawing.Font]::new('Consolas', 10) }
$box.Select(0, 0)

$footer = [System.Windows.Forms.Panel]@{ Left = 0; Top = 480; Width = 680; Height = 80; BackColor = [System.Drawing.Color]::FromArgb(246, 247, 249) }
$footerLine = [System.Windows.Forms.Panel]@{ Left = 0; Top = 480; Width = 680; Height = 1; BackColor = [System.Drawing.Color]::FromArgb(224, 226, 230) }
$countdown = [System.Windows.Forms.Label]@{ Left = 24; Top = 18; Width = 330; Height = 40; ForeColor = $muted; TextAlign = 'MiddleLeft' }
$deny = [System.Windows.Forms.Button]@{
  Text = 'Deny'; Left = 372; Top = 16; Width = 120; Height = 42; DialogResult = 'No'
  FlatStyle = 'Flat'; BackColor = [System.Drawing.Color]::White; ForeColor = $ink; Font = (& $font 10 'Bold')
}
$deny.FlatAppearance.BorderColor = [System.Drawing.Color]::FromArgb(200, 203, 208)
$allow = [System.Windows.Forms.Button]@{
  Text = 'Run as administrator'; Left = 504; Top = 16; Width = 152; Height = 42; DialogResult = 'Yes'
  FlatStyle = 'Flat'; BackColor = [System.Drawing.Color]::FromArgb(196, 49, 38); ForeColor = [System.Drawing.Color]::White
  Font = (& $font 10 'Bold')
}
$allow.FlatAppearance.BorderSize = 0
$footer.Controls.AddRange(@($countdown, $deny, $allow))

$form.Controls.AddRange(@($header, $line, $reasonCaption, $reasonText, $whereCaption, $whereText, $codeCaption, $box, $footerLine, $footer))
$form.AcceptButton = $deny
$form.CancelButton = $deny

$script:left = $TimeoutSeconds
$countdown.Text = "Denies itself in $($script:left)s if you do nothing."
$timer = [System.Windows.Forms.Timer]@{ Interval = 1000 }
$timer.Add_Tick({
    $script:left--
    if ($script:left -le 0) { $form.DialogResult = 'No'; $form.Close(); return }
    $countdown.Text = "Denies itself in $($script:left)s if you do nothing."
  })

if ($PreviewPng) {
  $form.Show()
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 400
  [System.Windows.Forms.Application]::DoEvents()
  $bmp = [System.Drawing.Bitmap]::new($form.Width, $form.Height)
  $form.DrawToBitmap($bmp, [System.Drawing.Rectangle]::new(0, 0, $bmp.Width, $bmp.Height))
  $bmp.Save($PreviewPng, [System.Drawing.Imaging.ImageFormat]::Png)
  $form.Close()
  exit 0
}

$timer.Start()
$form.Add_Shown({ $form.Activate(); $deny.Focus() })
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
