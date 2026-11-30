; NWSDB WTP Designer - Windows Setup (Inno Setup 6).
; Built on windows-latest by .github/workflows/release.yml from the folder that scripts/package-win.sh stages:
;   iscc /DAppVersion=1.11.0 /DSourceDir=<release\NWSDB-WTP-Designer-1.11.0-win-x64> installer\wtp-designer.iss
;   iscc ... /DEdition="trial, 30 days" /DOutputName=NWSDB-WTP-Designer-1.11.0-Trial-30days-Setup
; Installs for the current user by default - no administrator rights, into %LOCALAPPDATA%\Programs like the ZIP
; installer. IT can install for all users: Setup.exe /ALLUSERS /VERYSILENT /SUPPRESSMSGBOXES /NORESTART
; Silent per-user install: /CURRENTUSER /VERYSILENT ; silent uninstall: unins000.exe /VERYSILENT (keeps user data).
; Never change AppId: new versions (and the trial / full editions) replace each other through it.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #error Define SourceDir: the staged release folder made by scripts/package-win.sh
#endif
#ifndef OutputName
  #define OutputName "NWSDB-WTP-Designer-" + AppVersion + "-Setup"
#endif
#ifndef OutputDir
  #define OutputDir "..\release"
#endif
#define AppName "NWSDB WTP Designer"
#define AppExe "NWSDB WTP Designer.exe"
#ifdef Edition
  #define VerName AppName + " " + AppVersion + " (" + Edition + ")"
#else
  #define VerName AppName + " " + AppVersion
#endif

[Setup]
AppId={{262E430D-CF1B-4E2A-8E67-5A2799DD5854}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#VerName}
AppPublisher=National Water Supply & Drainage Board
AppComments=Conventional water treatment plant design suite
VersionInfoVersion={#AppVersion}
VersionInfoCompany=National Water Supply & Drainage Board
VersionInfoDescription={#AppName} Setup
VersionInfoProductName={#AppName}
VersionInfoProductVersion={#AppVersion}
DefaultDirName={autopf}\{#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog commandline
UsedUserAreasWarning=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern
SetupIconFile={#SourceDir}\{#AppName}\resources\icon.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
OutputDir={#OutputDir}
OutputBaseFilename={#OutputName}
Compression=lzma2/max
SolidCompression=yes
ChangesAssociations=yes
CloseApplications=yes
RestartApplications=no
SetupLogging=yes
#ifdef SignTool
SignTool={#SignTool}
SignedUninstaller=yes
#endif

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
; left by the ZIP installer of v1.10 and earlier (the program is now one app.asar file)
Type: filesandordirs; Name: "{app}\resources\app"
Type: files; Name: "{app}\uninstall.ps1"

[Files]
Source: "{#SourceDir}\{#AppName}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#SourceDir}\Samples\*"; DestDir: "{app}\Samples"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#SourceDir}\README.md"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"; Comment: "Conventional water treatment plant design suite"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Registry]
; .wtpd project files open in the program (HKA = current user, or all users with /ALLUSERS)
Root: HKA; Subkey: "Software\Classes\.wtpd"; ValueType: string; ValueName: ""; ValueData: "NWSDB.WTPDesigner.Project"; Flags: uninsdeletevalue
Root: HKA; Subkey: "Software\Classes\NWSDB.WTPDesigner.Project"; ValueType: string; ValueName: ""; ValueData: "WTP Designer project"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\NWSDB.WTPDesigner.Project\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: """{app}\resources\icon.ico"""
Root: HKA; Subkey: "Software\Classes\NWSDB.WTPDesigner.Project\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExe}"" ""%1"""

[Run]
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent

[Code]
const
  ZipUninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\NWSDBWTPDesigner';

procedure CurStepChanged(CurStep: TSetupStep);
begin
  { an earlier ZIP install in the same folder: this Setup now owns it, so its Apps & features entry goes }
  if CurStep = ssPostInstall then
    RegDeleteKeyIncludingSubkeys(HKCU, ZipUninstallKey);
end;

{ remove the program's own data on request: everything in the local data folder, and everything in the roaming
  folder except the licence of the trial edition. Project files (.wtpd) are never touched. }
procedure RemoveUserData;
var
  Roaming: String;
  F: TFindRec;
begin
  DelTree(ExpandConstant('{localappdata}\{#AppName}'), True, True, True);
  Roaming := ExpandConstant('{userappdata}\{#AppName}');
  if FindFirst(Roaming + '\*', F) then
  try
    repeat
      if (F.Name <> '.') and (F.Name <> '..') and (Pos('licence.', F.Name) <> 1) then
      begin
        if (F.Attributes and FILE_ATTRIBUTE_DIRECTORY) <> 0 then
          DelTree(Roaming + '\' + F.Name, True, True, True)
        else
          DeleteFile(Roaming + '\' + F.Name);
      end;
    until not FindNext(F);
  finally
    FindClose(F);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usPostUninstall) and not UninstallSilent then
    if MsgBox('Also remove the program''s backups, crash recovery, logs and settings?' + #13#10 +
              'Your .wtpd project files are kept.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      RemoveUserData;
end;
