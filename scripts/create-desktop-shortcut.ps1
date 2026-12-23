$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$desktop = [Environment]::GetFolderPath('Desktop')
$legacyShortcut = Join-Path $desktop 'Noting.lnk'
if (Test-Path $legacyShortcut) { Remove-Item $legacyShortcut -Force }
$shortcutPath = Join-Path $desktop 'NoteSketch MCP.lnk'
$vbsPath = Join-Path $root 'launch-notesketch.vbs'
$iconPath = Join-Path $root 'notesketch.ico'

if (-not (Test-Path $iconPath)) {
  node (Join-Path $PSScriptRoot 'generate-icon.js')
}

$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($shortcutPath)
$sc.TargetPath = "$env:SystemRoot\System32\wscript.exe"
$sc.Arguments = "//B `"$vbsPath`""
$sc.WorkingDirectory = $root
$sc.IconLocation = "$iconPath,0"
$sc.Description = 'Open NoteSketch MCP — Study Notes & Whiteboard'
$sc.Save()

Write-Host "Created desktop shortcut: $shortcutPath"
