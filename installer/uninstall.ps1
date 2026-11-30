# NWSDB WTP Designer - uninstaller of the ZIP install (current user)
#   from Settings > Apps, or: powershell -File uninstall.ps1 [-Quiet] [-RemoveData]
# Project files (.wtpd) are never touched. Backups, crash recovery, logs and settings are removed only when asked
# (-RemoveData, or "y" at the question); a licence of the trial edition is always kept.
param([switch]$Quiet, [switch]$RemoveData)
$AppName = 'NWSDB WTP Designer'
$Dest = Join-Path $env:LOCALAPPDATA "Programs\$AppName"

function Say($text, $color = 'Gray') { if (-not $Quiet) { Write-Host $text -ForegroundColor $color } }

# close a running copy the normal way first (it asks to save unsaved work)
$running = @(Get-Process -Name $AppName -ErrorAction SilentlyContinue)
if ($running.Count -gt 0) {
  foreach ($p in $running) { [void]$p.CloseMainWindow() }
  $deadline = (Get-Date).AddSeconds(60)
  while ((Get-Process -Name $AppName -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
  if (Get-Process -Name $AppName -ErrorAction SilentlyContinue) {
    if ($Quiet) { Write-Error "$AppName is still running - close it, then uninstall again."; exit 2 }
    Read-Host "Please close $AppName (save your work first), then press Enter" | Out-Null
    Get-Process -Name $AppName -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  }
}

Remove-Item (Join-Path ([Environment]::GetFolderPath('Programs')) "$AppName.lnk") -ErrorAction SilentlyContinue
Remove-Item (Join-Path ([Environment]::GetFolderPath('Desktop')) "$AppName.lnk") -ErrorAction SilentlyContinue
Remove-Item 'HKCU:\Software\Classes\.wtpd' -Recurse -ErrorAction SilentlyContinue
Remove-Item 'HKCU:\Software\Classes\NWSDB.WTPDesigner.Project' -Recurse -ErrorAction SilentlyContinue
Remove-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\NWSDBWTPDesigner' -Recurse -ErrorAction SilentlyContinue

if (-not $RemoveData -and -not $Quiet) {
  $a = Read-Host 'Also remove backups, crash recovery, logs and settings of the program? Your .wtpd project files are kept. (y/N)'
  $RemoveData = $a -match '^(y|yes)$'
}
if ($RemoveData) {
  Remove-Item (Join-Path $env:LOCALAPPDATA $AppName) -Recurse -Force -ErrorAction SilentlyContinue
  $roaming = Join-Path $env:APPDATA $AppName
  if (Test-Path $roaming) {
    Get-ChildItem $roaming -Force | Where-Object { $_.Name -notlike 'licence.*' } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  }
  Say 'Backups, crash recovery, logs and settings removed.'
}

# remove the program folder after this script exits (this script runs from it)
Start-Process -FilePath cmd.exe -ArgumentList "/c timeout /t 2 /nobreak >nul & rmdir /s /q `"$Dest`"" -WindowStyle Hidden
Say "$AppName has been removed. Your saved .wtpd project files were not deleted." 'Green'
