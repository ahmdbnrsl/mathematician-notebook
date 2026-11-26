; RELEASE-01B — Sigmath Notebook Windows x64 Per-User Installer (Inno Setup 6.7.3)
;
; Product & safety invariants:
; - Per-user installation without administrator privileges (`PrivilegesRequired=lowest`).
; - Installs ONLY verified core application payload into `{localappdata}\Programs\Sigmath`.
; - Keeps application files, runtimes (`%LOCALAPPDATA%\Sigmath\runtimes`), work (`%LOCALAPPDATA%\Sigmath\work`),
;   and browser IndexedDB notebook data strictly separated.
; - Does NOT embed Python or Lean archives, developer tools, N01 artifacts, or credentials.
; - Does NOT register global PATH entries, system services, firewall rules, or auto-start entries.
; - Refuses install/repair/upgrade/uninstall while any Sigmath process is active (NEVER kills unrelated processes).
; - Verifies installed application payload SHA-256 integrity against `release-manifest.json` after copy.
; - Uninstall removes ONLY installer-owned application files and shortcuts, preserving browser IndexedDB
;   notebooks, user-created files, and separately provisioned runtimes by default.

#ifndef StagedDir
  #error StagedDir must be passed via /DStagedDir=<path to staged Sigmath folder>
#endif

#define MyAppName "Sigmath Notebook"
#define MyAppVersion "0.1.0-preview.1"
#define MyAppWinVersion "0.1.0.0"
#define MyAppPublisher "Sigmath Project (Unsigned Prototype)"
#define MyAppExeName "sigmath-host-manager.exe"
#define MyProvisionerExeName "sigmath-runtime-provisioner.exe"

[Setup]
AppId={{A3F6E9C4-4D2B-4F8A-9B1E-8C2D6E7F01B0}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion} (Prototype)
AppPublisher={#MyAppPublisher}
VersionInfoVersion={#MyAppWinVersion}
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#MyAppWinVersion}
VersionInfoProductTextVersion={#MyAppVersion}
VersionInfoDescription=Sigmath Notebook Windows x64 Per-User Installer (Unsigned Prototype)
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DefaultDirName={localappdata}\Programs\Sigmath
DefaultGroupName=Sigmath Notebook
DisableProgramGroupPage=yes
DisableWelcomePage=no
UninstallDisplayName={#MyAppName} {#MyAppVersion} (Prototype)
UninstallDisplayIcon={app}\sigmath.ico
SetupIconFile={#StagedDir}\sigmath.ico
LicenseFile={#StagedDir}\THIRD-PARTY-NOTICES.txt
OutputBaseFilename=Sigmath-Setup
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
RestartApplications=no
ChangesEnvironment=no
ChangesAssociations=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a &Desktop shortcut for Sigmath Notebook"; GroupDescription: "Additional shortcuts:"; Flags: unchecked

[Files]
Source: "{#StagedDir}\sigmath-host-manager.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StagedDir}\sigmath-runtime-provisioner.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StagedDir}\notebook-local-agent.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StagedDir}\sigmath-python-host.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StagedDir}\release-manifest.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StagedDir}\runtime-provisioning-manifest.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StagedDir}\THIRD-PARTY-NOTICES.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StagedDir}\sigmath.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StagedDir}\notebook-web\*"; DestDir: "{app}\notebook-web"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Sigmath Notebook\Sigmath Notebook"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\sigmath.ico"; Comment: "Launch Sigmath Notebook Host Manager"
Name: "{autoprograms}\Sigmath Notebook\Sigmath Runtime Provisioner"; Filename: "{app}\{#MyProvisionerExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\sigmath.ico"; Comment: "Install or repair optional Python 3 and Lean 4 runtimes"
Name: "{autodesktop}\Sigmath Notebook"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\sigmath.ico"; Comment: "Launch Sigmath Notebook Host Manager"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyProvisionerExeName}"; Description: "Open Sigmath Runtime Provisioner (optional — choose Python and/or Lean with explicit consent)"; Flags: nowait postinstall skipifsilent unchecked
Filename: "{app}\{#MyAppExeName}"; Description: "Launch Sigmath Host Manager"; Flags: nowait postinstall skipifsilent unchecked

[Code]
const
  TH32CS_SNAPPROCESS = $00000002;
  INVALID_HANDLE_VALUE = -1;

type
  TProcessEntry32W = record
    dwSize: DWORD;
    cntUsage: DWORD;
    th32ProcessID: DWORD;
    th32DefaultHeapID: DWORD;
    th32ModuleID: DWORD;
    cntThreads: DWORD;
    th32ParentProcessID: DWORD;
    pcPriClassBase: Longint;
    dwFlags: DWORD;
    szExeFile: array[0..259] of WideChar;
  end;

function CreateToolhelp32Snapshot(dwFlags, th32ProcessID: DWORD): THandle;
  external 'CreateToolhelp32Snapshot@kernel32.dll stdcall';
function Process32FirstW(hSnapshot: THandle; var lppe: TProcessEntry32W): BOOL;
  external 'Process32FirstW@kernel32.dll stdcall';
function Process32NextW(hSnapshot: THandle; var lppe: TProcessEntry32W): BOOL;
  external 'Process32NextW@kernel32.dll stdcall';
function CloseHandle(hObject: THandle): BOOL;
  external 'CloseHandle@kernel32.dll stdcall';

function WideArrayToString(const Arr: array of WideChar): string;
var
  I: Integer;
begin
  Result := '';
  for I := 0 to GetArrayLength(Arr) - 1 do
  begin
    if Arr[I] = #0 then
      Break;
    Result := Result + Arr[I];
  end;
end;

function FindActiveSigmathProcess(): string;
var
  Snap: THandle;
  Entry: TProcessEntry32W;
  ExeLower: string;
begin
  Result := '';
  Snap := CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if Snap = INVALID_HANDLE_VALUE then
    Exit;
  try
    Entry.dwSize := SizeOf(Entry);
    if Process32FirstW(Snap, Entry) then
    begin
      repeat
        ExeLower := LowerCase(WideArrayToString(Entry.szExeFile));
        if (ExeLower = 'sigmath-host-manager.exe') or
           (ExeLower = 'notebook-local-agent.exe') or
           (ExeLower = 'sigmath-python-host.exe') or
           (ExeLower = 'sigmath-runtime-provisioner.exe') then
        begin
          Result := ExeLower;
          Exit;
        end;
      until not Process32NextW(Snap, Entry);
    end;
  finally
    CloseHandle(Snap);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): string;
var
  ActiveExe: string;
begin
  Result := '';
  ActiveExe := FindActiveSigmathProcess();
  if ActiveExe <> '' then
  begin
    Result :=
      'Cannot modify the Sigmath Notebook installation while "' + ActiveExe + '" is running.' + #13#10 +
      'Stop any running local host and close Sigmath Host Manager / Runtime Provisioner, then try again.' + #13#10 +
      '(Setup will not force-close running processes.)';
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  AppDir: string;
begin
  if CurStep = ssPostInstall then
  begin
    AppDir := ExpandConstant('{app}');
    if not Exec(
      AddBackslash(AppDir) + '{#MyProvisionerExeName}',
      '--verify-app-bundle "' + AppDir + '"',
      AppDir,
      SW_HIDE,
      ewWaitUntilTerminated,
      ResultCode
    ) or (ResultCode <> 0) then
    begin
      Log('Post-install application payload SHA-256 verification failed with code ' + IntToStr(ResultCode));
      if not WizardSilent then
      begin
        SuppressibleMsgBox(
          'Warning: Post-install integrity verification of Sigmath application files returned exit code ' +
          IntToStr(ResultCode) + '. Re-run setup or repair before launching.',
          mbError,
          MB_OK,
          IDOK
        );
      end;
      Abort;
    end;
  end;
end;

function InitializeUninstall(): Boolean;
var
  ActiveExe: string;
begin
  ActiveExe := FindActiveSigmathProcess();
  if ActiveExe <> '' then
  begin
    if not UninstallSilent then
    begin
      MsgBox(
        'Cannot uninstall Sigmath Notebook while "' + ActiveExe + '" is running.' + #13#10 +
        'Stop any running host and close Sigmath windows before uninstalling.',
        mbError,
        MB_OK
      );
    end;
    Result := False;
    Exit;
  end;
  Result := True;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usPostUninstall) and (not UninstallSilent) then
  begin
    MsgBox(
      'Sigmath Notebook application files have been removed.' + #13#10 + #13#10 +
      'Preserved by default:' + #13#10 +
      '- Your browser notebooks (IndexedDB) and exported backups.' + #13#10 +
      '- Separately provisioned Python/Lean runtimes under %LOCALAPPDATA%\Sigmath\runtimes.' + #13#10 +
      '- Any user-created files.',
      mbInformation,
      MB_OK
    );
  end;
end;
