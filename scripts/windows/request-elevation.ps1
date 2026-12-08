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
  [int]$TimeoutSeconds = 110,
  [int]$WaitSeconds = 120,
  [string]$PreviewPng,
  [ValidateSet('auto', 'dark', 'light')][string]$Theme = 'auto'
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
# Appears without taking focus, so keys and clicks aimed at the window the user was in cannot land here.
if (-not ('ElevationPromptForm' -as [type])) {
  Add-Type -WarningAction SilentlyContinue -ReferencedAssemblies System.Windows.Forms -TypeDefinition 'public class ElevationPromptForm : System.Windows.Forms.Form { protected override bool ShowWithoutActivation { get { return true; } } }'
}
$font = { param($size, $style) [System.Drawing.Font]::new("Segoe UI", [single]$size, [System.Drawing.FontStyle]$style) }
$rgb = { param($r, $g, $b) [System.Drawing.Color]::FromArgb($r, $g, $b) }

# Follows the Windows app theme unless -Theme says otherwise.
if ($Theme -eq 'auto') {
  $light = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -ErrorAction SilentlyContinue).AppsUseLightTheme
  $Theme = if ($light -eq 0) { 'dark' } else { 'light' }
}
if ($Theme -eq 'dark') {
  $bg = & $rgb 32 33 36; $ink = & $rgb 235 236 240; $muted = & $rgb 160 164 172
  $band = & $rgb 62 49 20; $bandLine = & $rgb 170 128 30
  $codeBg = & $rgb 17 18 22; $codeFg = & $rgb 226 228 234
  $footerBg = & $rgb 40 42 47; $footerLine = & $rgb 60 63 69
  $denyBg = & $rgb 58 61 67; $denyBorder = & $rgb 90 94 102
} else {
  $bg = [System.Drawing.Color]::White; $ink = & $rgb 32 33 36; $muted = & $rgb 95 99 104
  $band = & $rgb 255 244 214; $bandLine = & $rgb 240 180 40
  $codeBg = & $rgb 24 26 32; $codeFg = & $rgb 230 232 238
  $footerBg = & $rgb 246 247 249; $footerLine = & $rgb 224 226 230
  $denyBg = [System.Drawing.Color]::White; $denyBorder = & $rgb 200 203 208
}
$clear = [System.Drawing.Color]::Transparent

$requester = Get-Requester
$workDir = if ($Cwd) { $Cwd } else { (Get-Location).Path }

$form = [ElevationPromptForm]@{
  Text = 'Administrator access request'
  ClientSize = [System.Drawing.Size]::new(680, 560)
  StartPosition = 'CenterScreen'; TopMost = $true; ShowInTaskbar = $true
  FormBorderStyle = 'FixedDialog'; MaximizeBox = $false; MinimizeBox = $false
  BackColor = $bg; ForeColor = $ink; Font = (& $font 9.5 'Regular')
}

$header = [System.Windows.Forms.Panel]@{ Left = 0; Top = 0; Width = 680; Height = 78; BackColor = $band }
$headerLine = [System.Windows.Forms.Panel]@{ Left = 0; Top = 77; Width = 680; Height = 1; BackColor = $bandLine }
$icon = [System.Windows.Forms.PictureBox]@{
  Left = 22; Top = 20; Width = 38; Height = 38; SizeMode = 'Zoom'
  Image = [System.Drawing.SystemIcons]::Shield.ToBitmap(); BackColor = $clear
}
$title = [System.Windows.Forms.Label]@{
  Text = 'Run this as administrator?'; Left = 74; Top = 14; Width = 580; Height = 30
  Font = (& $font 15 'Bold'); ForeColor = $ink; BackColor = $clear
}
$who = if ($requester) { "$requester is asking" } else { 'An agent is asking' }
$sub = [System.Windows.Forms.Label]@{
  Text = "$who for full control of this PC. Read the script before you allow it."
  Left = 74; Top = 46; Width = 590; Height = 22; ForeColor = $muted; BackColor = $clear
}
$header.Controls.AddRange(@($icon, $title, $sub))

$caption = { param($text, $top) [System.Windows.Forms.Label]@{ Text = $text; Left = 24; Top = $top; Width = 200; Height = 18; ForeColor = $muted; Font = (& $font 8 'Bold') } }
$reasonText = [System.Windows.Forms.Label]@{
  Text = $Reason; Left = 24; Top = 116; Width = 632; Height = 52; ForeColor = $ink; Font = (& $font 11 'Regular')
}
$whereText = [System.Windows.Forms.Label]@{ Text = $workDir; Left = 24; Top = 190; Width = 632; Height = 20; ForeColor = $ink }
$box = [System.Windows.Forms.TextBox]@{
  Text = $Script -replace "(?<!`r)`n", "`r`n"
  Multiline = $true; ReadOnly = $true; ScrollBars = 'Both'; WordWrap = $false; BorderStyle = 'None'
  BackColor = $codeBg; ForeColor = $codeFg
  Font = [System.Drawing.Font]::new('Cascadia Mono', 10)
  Left = 24; Top = 240; Width = 632; Height = 194
}
if ($box.Font.Name -ne 'Cascadia Mono') { $box.Font = [System.Drawing.Font]::new('Consolas', 10) }

$confirm = [System.Windows.Forms.CheckBox]@{
  Text = 'I have read this script and want it to run as administrator'
  Left = 24; Top = 444; Width = 632; Height = 28; ForeColor = $ink; BackColor = $bg; TabStop = $false
}
$footer = [System.Windows.Forms.Panel]@{ Left = 0; Top = 480; Width = 680; Height = 80; BackColor = $footerBg }
$footerRule = [System.Windows.Forms.Panel]@{ Left = 0; Top = 480; Width = 680; Height = 1; BackColor = $footerLine }
$countdown = [System.Windows.Forms.Label]@{ Left = 24; Top = 18; Width = 340; Height = 40; ForeColor = $muted; BackColor = $clear; TextAlign = 'MiddleLeft' }
$deny = [System.Windows.Forms.Button]@{
  Text = 'Deny'; Left = 372; Top = 16; Width = 120; Height = 42; DialogResult = 'No'; TabStop = $false
  FlatStyle = 'Flat'; BackColor = $denyBg; ForeColor = $ink; Font = (& $font 10 'Bold')
}
$deny.FlatAppearance.BorderColor = $denyBorder
$allow = [System.Windows.Forms.Button]@{
  Text = 'Run as administrator'; Left = 504; Top = 16; Width = 152; Height = 42; DialogResult = 'Yes'; TabStop = $false
  FlatStyle = 'Flat'; BackColor = & $rgb 196 49 38; ForeColor = [System.Drawing.Color]::White; Font = (& $font 10 'Bold')
}
$allow.FlatAppearance.BorderSize = 0
$footer.Controls.AddRange(@($countdown, $deny, $allow))

$form.Controls.AddRange(@($header, $headerLine, (& $caption 'WHY' 96), $reasonText, (& $caption 'RUNS IN' 172), $whereText, (& $caption 'SCRIPT' 220), $box, $confirm, $footerRule, $footer))
# No default button: a stray Enter or Space meant for another window must not answer the prompt.
$form.CancelButton = $deny
$form.ActiveControl = $box

# Both buttons ignore clicks for the first moments so a click aimed at the window underneath
# cannot answer the request, and the prompt denies itself when nobody answers.
$state = @{ Left = $TimeoutSeconds; Armed = 0 }
$deny.Enabled = $false; $allow.Enabled = $false
$confirm.Add_CheckedChanged({ $allow.Enabled = ($confirm.Checked -and $state.Armed -ge 2) }.GetNewClosure())
$countdown.Text = "Denies itself in $TimeoutSeconds s if you do nothing."
$timer = [System.Windows.Forms.Timer]@{ Interval = 1000 }
$timer.Add_Tick({
    $state.Left--
    $state.Armed++
    if ($state.Armed -ge 2) { $deny.Enabled = $true; $allow.Enabled = $confirm.Checked }
    if ($state.Left -le 0) { $form.DialogResult = 'No'; $form.Close(); return }
    $countdown.Text = "Denies itself in $($state.Left) s if you do nothing."
  }.GetNewClosure())

if ($PreviewPng) {
  $deny.Enabled = $true; $allow.Enabled = $true; $confirm.Checked = $true
  $form.Show(); $box.Select(0, 0)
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
$form.Add_Shown({ $box.Select(0, 0) })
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
