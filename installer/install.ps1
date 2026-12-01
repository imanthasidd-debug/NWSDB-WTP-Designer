# NWSDB WTP Designer - per-user installer from the ZIP (no administrator rights required)
#   Install.cmd                                     normal install (asks before closing a running copy)
#   powershell -File install.ps1 -Quiet -NoLaunch   for IT scripts: no questions, nothing started afterwards
# Windows PowerShell 5.1 (Windows 10 / 11). The Setup.exe of the same version installs to the same folder.
param([switch]$Quiet, [switch]$NoLaunch, [switch]$NoDesktopIcon)
$ErrorActionPreference = 'Stop'
$AppName  = 'NWSDB WTP Designer'
$Version  = '1.13.0' # replaced by scripts/package-win.sh with the version of package.json
$Src      = Join-Path $PSScriptRoot $AppName
$Dest     = Join-Path $env:LOCALAPPDATA "Programs\$AppName"
$Exe      = Join-Path $Dest "$AppName.exe"
$Icon     = Join-Path $Dest 'resources\icon.ico'
$UnKey    = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\NWSDBWTPDesigner'
$SetupId  = '{262E430D-CF1B-4E2A-8E67-5A2799DD5854}_is1' # Inno Setup AppId of installer/wtp-designer.iss

function Say($text, $color = 'Gray') { if (-not $Quiet) { Write-Host $text -ForegroundColor $color } }

if (-not (Test-Path (Join-Path $Src "$AppName.exe"))) {
  throw "Application folder '$Src' not found. Extract the whole ZIP first, then run Install.cmd again."
}
foreach ($root in 'HKCU:', 'HKLM:') {
  if (Test-Path "$root\Software\Microsoft\Windows\CurrentVersion\Uninstall\$SetupId") {
    throw "$AppName was installed with Setup. Install this version with its Setup file, or uninstall the old one first (Settings > Apps)."
  }
}

# ---- close a running copy the normal way (it asks to save unsaved work); never kill it with work open
$running = @(Get-Process -Name $AppName -ErrorAction SilentlyContinue)
if ($running.Count -gt 0) {
  Say "Closing $AppName ..." 'Yellow'
  foreach ($p in $running) { [void]$p.CloseMainWindow() }
  $deadline = (Get-Date).AddSeconds(60)
  while ((Get-Process -Name $AppName -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
  while (Get-Process -Name $AppName -ErrorAction SilentlyContinue) {
    if ($Quiet) { throw "$AppName is still running. Close it, then run the installer again." }
    Read-Host "Please close $AppName (save your work first), then press Enter" | Out-Null
  }
}

# ---- copy next to the old version first, then swap: a failed copy never leaves a half-installed program
$New = "$Dest.new"
$Old = "$Dest.old"
Say "Installing $AppName $Version to $Dest ..." 'Cyan'
foreach ($d in $New, $Old) { if (Test-Path $d) { Remove-Item $d -Recurse -Force } }
New-Item -ItemType Directory -Path $New -Force | Out-Null
Copy-Item -Path (Join-Path $Src '*') -Destination $New -Recurse -Force
Copy-Item -Path (Join-Path $PSScriptRoot 'uninstall.ps1') -Destination $New -Force
if (Test-Path (Join-Path $PSScriptRoot 'Samples')) { Copy-Item -Path (Join-Path $PSScriptRoot 'Samples') -Destination $New -Recurse -Force }
# a file of the old version can be held open for a few seconds after the program closed (virus scanner, Windows
# Search, a helper process still exiting): keep trying for up to 30 s
function Rename-Retry([string]$path, [string]$name) {
  for ($i = 0; $i -lt 30; $i++) {
    try { Rename-Item -Path $path -NewName $name -ErrorAction Stop; return $true } catch { Start-Sleep -Seconds 1 }
  }
  return $false
}
$inPlace = $false
if (Test-Path $Dest) {
  if (-not (Rename-Retry $Dest (Split-Path $Old -Leaf))) {
    # still held: update the files of the old version in place (not all at once, but the install completes)
    Say 'The old version is still in use by another program; updating its files in place ...' 'Yellow'
    Copy-Item -Path (Join-Path $New '*') -Destination $Dest -Recurse -Force
    Remove-Item $New -Recurse -Force -ErrorAction SilentlyContinue
    $inPlace = $true
  }
}
if (-not $inPlace) {
  if (-not (Rename-Retry $New (Split-Path $Dest -Leaf))) {
    if (Test-Path $Old) { [void](Rename-Retry $Old (Split-Path $Dest -Leaf)) } # put the old version back
    throw "Could not move the new version into $Dest. Close any program using that folder and run the installer again."
  }
}
if (Test-Path $Old) { Remove-Item $Old -Recurse -Force -ErrorAction SilentlyContinue }

# ---- shortcuts (Start menu, desktop)
$Shell = New-Object -ComObject WScript.Shell
$links = @(Join-Path ([Environment]::GetFolderPath('Programs')) "$AppName.lnk")
$desktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) "$AppName.lnk"
if (-not $NoDesktopIcon) { $links += $desktopLink } elseif (Test-Path $desktopLink) { Remove-Item $desktopLink -Force }
foreach ($lnkPath in $links) {
  $lnk = $Shell.CreateShortcut($lnkPath)
  $lnk.TargetPath = $Exe
  $lnk.WorkingDirectory = $Dest
  $lnk.IconLocation = "$Icon,0"
  $lnk.Description = 'Conventional water treatment plant design suite'
  $lnk.Save()
}

# ---- .wtpd file association (current user)
$Prog = 'NWSDB.WTPDesigner.Project'
New-Item -Path 'HKCU:\Software\Classes\.wtpd' -Force | Out-Null
Set-ItemProperty -Path 'HKCU:\Software\Classes\.wtpd' -Name '(default)' -Value $Prog
New-Item -Path "HKCU:\Software\Classes\$Prog\DefaultIcon" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$Prog" -Name '(default)' -Value 'WTP Designer project'
Set-ItemProperty -Path "HKCU:\Software\Classes\$Prog\DefaultIcon" -Name '(default)' -Value "`"$Icon`""
New-Item -Path "HKCU:\Software\Classes\$Prog\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$Prog\shell\open\command" -Name '(default)' -Value "`"$Exe`" `"%1`""
try {
  # tell Explorer that file associations changed (icons of .wtpd files update without signing out)
  Add-Type -Namespace Wtp -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, int f, System.IntPtr a, System.IntPtr b);'
  [Wtp.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
} catch { }

# ---- Apps & features entry
$sizeKB = [int]((Get-ChildItem $Dest -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1KB)
$uninstall = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$Dest\uninstall.ps1`""
New-Item -Path $UnKey -Force | Out-Null
Set-ItemProperty -Path $UnKey -Name DisplayName -Value $AppName
Set-ItemProperty -Path $UnKey -Name DisplayVersion -Value $Version
Set-ItemProperty -Path $UnKey -Name Publisher -Value 'National Water Supply & Drainage Board'
Set-ItemProperty -Path $UnKey -Name DisplayIcon -Value $Icon
Set-ItemProperty -Path $UnKey -Name InstallLocation -Value $Dest
Set-ItemProperty -Path $UnKey -Name InstallDate -Value (Get-Date -Format 'yyyyMMdd')
Set-ItemProperty -Path $UnKey -Name UninstallString -Value $uninstall
Set-ItemProperty -Path $UnKey -Name QuietUninstallString -Value "$uninstall -Quiet"
Set-ItemProperty -Path $UnKey -Name EstimatedSize -Value $sizeKB -Type DWord
Set-ItemProperty -Path $UnKey -Name NoModify -Value 1 -Type DWord
Set-ItemProperty -Path $UnKey -Name NoRepair -Value 1 -Type DWord

Say "Done. Start '$AppName' from the Start menu or the desktop shortcut." 'Green'
if (-not $NoLaunch) { Start-Process -FilePath $Exe }
