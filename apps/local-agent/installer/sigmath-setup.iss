; RELEASE-01B / RELEASE-01B-R1 — Sigmath Notebook Windows x64 Per-User Installer (Inno Setup 6.7.3)
;
; Product & safety invariants:
; - Per-user installation without administrator privileges (`PrivilegesRequired=lowest`).
; - Installs ONLY verified core application payload into `{localappdata}\Programs\Sigmath`.
; - Keeps application files, runtimes (`%LOCALAPPDATA%\Sigmath\runtimes`), work (`%LOCALAPPDATA%\Sigmath\work`),
;   and browser IndexedDB notebook data strictly separated.
; - Does NOT embed Python or Lean archives, developer tools, N01 artifacts, or credentials.
; - Does NOT register global PATH entries, system services, firewall rules, or auto-start entries.
; - P0-C: Acquires ordered shared Windows `LockFileEx` exclusive locks (`AppLock` -> `RuntimeLock`)
;   matching Rust `lifecycle_lock.rs` bit-for-bit across Setup and Uninstall, plus secondary Toolhelp
;   process checks (NEVER kills running processes).
; - P1-A: Pre-install destination ownership & reparse-point validation rejects symlinks/junctions,
;   system/runtime paths, conflicting unmanaged directories, and accidental silent downgrades while
;   preserving safe repair/repeat install and unrelated user files.
; - Post-install verification runs `sigmath-runtime-provisioner.exe --verify-app-bundle` which
;   cross-checks all sibling artifacts against its compile-time build-bound payload inventory.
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
WizardSmallImageFile=..\..\web\public\brand\sigmath-icon-48.png
CloseApplications=no
RestartApplications=no
ChangesEnvironment=no
ChangesAssociations=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
WelcomeLabel1=Welcome to Sigmath Notebook
WelcomeLabel2=Set up the local-first notebook workspace and Host Manager for your Windows account.%n%nPython and core Lean are optional downloads available later in Runtime Provisioner. This is an unsigned preview.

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
  SIG_TH32CS_SNAPPROCESS = $00000002;
  SIG_INVALID_HANDLE_VALUE = -1;
  SIG_INVALID_FILE_ATTRIBUTES = $FFFFFFFF;
  SIG_FILE_ATTRIBUTE_DIRECTORY = $00000010;
  SIG_FILE_ATTRIBUTE_NORMAL = $00000080;
  SIG_FILE_ATTRIBUTE_REPARSE_POINT = $00000400;
  SIG_DRIVE_FIXED = 3;
  SIG_GENERIC_READ = $80000000;
  SIG_GENERIC_WRITE = $40000000;
  SIG_FILE_SHARE_READ = $00000001;
  SIG_FILE_SHARE_WRITE = $00000002;
  SIG_FILE_SHARE_DELETE = $00000004;
  SIG_OPEN_ALWAYS = 4;
  SIG_LOCKFILE_FAIL_IMMEDIATELY = $00000001;
  SIG_LOCKFILE_EXCLUSIVE_LOCK = $00000002;
  SIG_CP_UTF8 = 65001;
  UNINSTALL_SUBKEY = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{A3F6E9C4-4D2B-4F8A-9B1E-8C2D6E7F01B0}_is1';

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

  TFileInfo = record
    Attributes, CreatedLow, CreatedHigh, AccessLow, AccessHigh: DWORD;
    WrittenLow, WrittenHigh, Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow: DWORD;
  end;

  TOverlapped = record
    Internal: DWORD;
    InternalHigh: DWORD;
    Offset: DWORD;
    OffsetHigh: DWORD;
    hEvent: THandle;
  end;

var
  GAppLockHandle: THandle;
  GRuntimeLockHandle: THandle;

function CreateToolhelp32Snapshot(dwFlags, th32ProcessID: DWORD): THandle;
  external 'CreateToolhelp32Snapshot@kernel32.dll stdcall';
function Process32FirstW(hSnapshot: THandle; var lppe: TProcessEntry32W): BOOL;
  external 'Process32FirstW@kernel32.dll stdcall';
function Process32NextW(hSnapshot: THandle; var lppe: TProcessEntry32W): BOOL;
  external 'Process32NextW@kernel32.dll stdcall';
function CloseHandle(hObject: THandle): BOOL;
  external 'CloseHandle@kernel32.dll stdcall';
function GetFileAttributesW(lpFileName: string): DWORD;
  external 'GetFileAttributesW@kernel32.dll stdcall';
function GetDriveTypeW(lpRootPathName: string): UINT;
  external 'GetDriveTypeW@kernel32.dll stdcall';
function GetFullPathNameW(lpFileName: string; nBufferLength: DWORD; lpBuffer: string; lpFilePart: DWORD): DWORD;
  external 'GetFullPathNameW@kernel32.dll stdcall';
function GetLongPathNameW(lpszShortPath: string; lpszLongPath: string; cchBuffer: DWORD): DWORD;
  external 'GetLongPathNameW@kernel32.dll stdcall';
function CreateFileW(lpFileName: string; dwDesiredAccess, dwShareMode: DWORD; lpSecurityAttributes: DWORD; dwCreationDisposition, dwFlagsAndAttributes: DWORD; hTemplateFile: THandle): THandle;
  external 'CreateFileW@kernel32.dll stdcall';
function LockFileEx(hFile: THandle; dwFlags, dwReserved, nNumberOfBytesToLockLow, nNumberOfBytesToLockHigh: DWORD; var lpOverlapped: TOverlapped): BOOL;
  external 'LockFileEx@kernel32.dll stdcall';
function UnlockFileEx(hFile: THandle; dwReserved, nNumberOfBytesToUnlockLow, nNumberOfBytesToUnlockHigh: DWORD; var lpOverlapped: TOverlapped): BOOL;
  external 'UnlockFileEx@kernel32.dll stdcall';
function WideCharToMultiByte(CodePage: UINT; dwFlags: DWORD; lpWideCharStr: string; cchWideChar: Integer; lpMultiByteStr: AnsiString; cbMultiByte: Integer; lpDefaultChar: DWORD; lpUsedDefaultChar: DWORD): Integer;
  external 'WideCharToMultiByte@kernel32.dll stdcall';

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

function ResolveEffectiveLocalAppData(): string;
begin
  Result := Trim(GetEnv('LOCALAPPDATA'));
  if Result = '' then
    Result := ExpandConstant('{localappdata}');
end;

function UInt32ToHex8(V: Int64): string;
var
  Digits: string;
  I: Integer;
  Shift: Integer;
  Nibble: Integer;
begin
  Digits := '0123456789abcdef';
  Result := '';
  for I := 7 downto 0 do
  begin
    Shift := I * 4;
    Nibble := Integer((V shr Shift) and $F);
    Result := Result + Digits[Nibble + 1];
  end;
end;

function CanonicalPathString(RawPath: string): string;
var
  Buf: string;
  Len: DWORD;
  Existing: string;
  Suffix: string;
  ParentDir: string;
  LeafName: string;
  Resolved: string;
begin
  SetLength(Buf, 4096);
  Len := GetFullPathNameW(RawPath, 4096, Buf, 0);
  if (Len > 0) and (Len < 4096) then
    Resolved := Copy(Buf, 1, Integer(Len))
  else
    Resolved := RawPath;

  // Resolve nearest existing ancestor via GetLongPathNameW to defeat 8.3 short aliases.
  Existing := Resolved;
  Suffix := '';
  while (Length(Existing) > 3) and (GetFileAttributesW(Existing) = SIG_INVALID_FILE_ATTRIBUTES) do
  begin
    LeafName := ExtractFileName(Existing);
    ParentDir := ExtractFileDir(Existing);
    if (ParentDir = Existing) or (LeafName = '') then
      Break;
    if Suffix = '' then
      Suffix := LeafName
    else
      Suffix := LeafName + '\' + Suffix;
    Existing := ParentDir;
  end;

  if GetFileAttributesW(Existing) <> SIG_INVALID_FILE_ATTRIBUTES then
  begin
    SetLength(Buf, 4096);
    Len := GetLongPathNameW(Existing, Buf, 4096);
    if (Len > 0) and (Len < 4096) then
      Existing := Copy(Buf, 1, Integer(Len));
  end;

  if Suffix <> '' then
    Resolved := AddBackslash(Existing) + Suffix
  else
    Resolved := Existing;

  if Copy(Resolved, 1, 4) = '\\?\' then
    Delete(Resolved, 1, 4);
  StringChangeEx(Resolved, '/', '\', True);
  while (Length(Resolved) > 3) and (Resolved[Length(Resolved)] = '\') do
    Delete(Resolved, Length(Resolved), 1);
  Result := LowerCase(Resolved);
end;

// Matches Rust `lifecycle_lock::canonical_lock_key` bit-for-bit (dual 32-bit FNV-1a + SDBM).
function CanonicalLockKey(RawPath: string): string;
var
  Norm: string;
  Utf8: AnsiString;
  Utf8Len: Integer;
  I: Integer;
  B: Int64;
  H1: Int64;
  H2: Int64;
begin
  Norm := CanonicalPathString(RawPath);
  Utf8 := '';
  Utf8Len := WideCharToMultiByte(SIG_CP_UTF8, 0, Norm, Length(Norm), Utf8, 0, 0, 0);
  SetLength(Utf8, Utf8Len);
  if Utf8Len > 0 then
    WideCharToMultiByte(SIG_CP_UTF8, 0, Norm, Length(Norm), Utf8, Utf8Len, 0, 0);

  H1 := $811C9DC5 and $FFFFFFFF;
  H2 := $9E3779B9 and $FFFFFFFF;
  for I := 1 to Utf8Len do
  begin
    B := Ord(Utf8[I]) and $FF;
    H1 := ((H1 xor B) * $01000193) and $FFFFFFFF;
    H2 := (H2 * 65599 + B) and $FFFFFFFF;
  end;
  Result := UInt32ToHex8(H1) + UInt32ToHex8(H2);
end;

function IsPlainFixedDriveChain(RawPath: string; var ErrMsg: string): Boolean;
var
  Norm: string;
  Root: string;
  Rest: string;
  Cursor: string;
  SlashPos: Integer;
  Seg: string;
  Attr: DWORD;
begin
  Result := False;
  ErrMsg := '';
  if (Length(RawPath) < 3) or (RawPath[2] <> ':') or ((RawPath[3] <> '\') and (RawPath[3] <> '/')) then
  begin
    ErrMsg := 'Path must be an absolute local Windows drive path: ' + RawPath;
    Exit;
  end;
  if Copy(RawPath, 1, 2) = '\\' then
  begin
    ErrMsg := 'UNC or network paths are not supported: ' + RawPath;
    Exit;
  end;

  Norm := RawPath;
  StringChangeEx(Norm, '/', '\', True);
  while (Length(Norm) > 3) and (Norm[Length(Norm)] = '\') do
    Delete(Norm, Length(Norm), 1);

  Root := Copy(Norm, 1, 3);
  if GetDriveTypeW(Root) <> SIG_DRIVE_FIXED then
  begin
    ErrMsg := 'Sigmath requires a local fixed NTFS drive (' + Root + ' is not a fixed local drive).';
    Exit;
  end;

  Rest := Copy(Norm, 4, Length(Norm) - 3);
  Cursor := Copy(Norm, 1, 2);
  while Rest <> '' do
  begin
    SlashPos := Pos('\', Rest);
    if SlashPos > 0 then
    begin
      Seg := Copy(Rest, 1, SlashPos - 1);
      Delete(Rest, 1, SlashPos);
    end
    else
    begin
      Seg := Rest;
      Rest := '';
    end;
    if (Seg = '') or (Copy(Seg, Length(Seg), 1) = '.') or
       (Copy(Seg, Length(Seg), 1) = ' ') or (Pos(':', Seg) > 0) then
    begin
      ErrMsg := 'Path contains disallowed traversal or empty segment: ' + RawPath;
      Exit;
    end;
    Cursor := Cursor + '\' + Seg;
    Attr := GetFileAttributesW(Cursor);
    if Attr <> SIG_INVALID_FILE_ATTRIBUTES then
    begin
      if (Attr and SIG_FILE_ATTRIBUTE_REPARSE_POINT) <> 0 then
      begin
        ErrMsg := 'Refusing symlink, junction, or reparse point at: ' + Cursor;
        Exit;
      end;
    end;
  end;
  Result := True;
end;

function AcquireExclusiveFileLock(LockPath: string; var HandleOut: THandle; var ErrMsg: string): Boolean;
var
  H: THandle;
  Ov: TOverlapped;
  Attr: DWORD;
begin
  Result := False;
  HandleOut := SIG_INVALID_HANDLE_VALUE;
  if not IsPlainFixedDriveChain(LockPath, ErrMsg) then
    Exit;

  H := CreateFileW(
    LockPath,
    SIG_GENERIC_READ or SIG_GENERIC_WRITE,
    SIG_FILE_SHARE_READ or SIG_FILE_SHARE_WRITE or SIG_FILE_SHARE_DELETE,
    0,
    SIG_OPEN_ALWAYS,
    SIG_FILE_ATTRIBUTE_NORMAL,
    0
  );
  if (H = SIG_INVALID_HANDLE_VALUE) or (H = 0) then
  begin
    ErrMsg := 'Could not open lifecycle lock file: ' + LockPath;
    Exit;
  end;

  Attr := GetFileAttributesW(LockPath);
  if (Attr = SIG_INVALID_FILE_ATTRIBUTES) or ((Attr and SIG_FILE_ATTRIBUTE_REPARSE_POINT) <> 0) or ((Attr and SIG_FILE_ATTRIBUTE_DIRECTORY) <> 0) then
  begin
    CloseHandle(H);
    ErrMsg := 'Refusing non-plain lifecycle lock object: ' + LockPath;
    Exit;
  end;

  Ov.Internal := 0;
  Ov.InternalHigh := 0;
  Ov.Offset := 0;
  Ov.OffsetHigh := 0;
  Ov.hEvent := 0;
  if not LockFileEx(H, SIG_LOCKFILE_EXCLUSIVE_LOCK or SIG_LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, Ov) then
  begin
    CloseHandle(H);
    ErrMsg := 'Another Sigmath process (Host Manager, local host, Runtime Provisioner, or Setup) holds an active lifecycle lock.';
    Exit;
  end;

  HandleOut := H;
  Result := True;
end;

procedure ReleaseLifecycleLocks();
var
  Ov: TOverlapped;
begin
  Ov.Internal := 0;
  Ov.InternalHigh := 0;
  Ov.Offset := 0;
  Ov.OffsetHigh := 0;
  Ov.hEvent := 0;
  // Exact reverse of acquisition order: RuntimeLock FIRST, then AppLock.
  if (GRuntimeLockHandle <> 0) and (GRuntimeLockHandle <> SIG_INVALID_HANDLE_VALUE) then
  begin
    UnlockFileEx(GRuntimeLockHandle, 0, 1, 0, Ov);
    CloseHandle(GRuntimeLockHandle);
    GRuntimeLockHandle := SIG_INVALID_HANDLE_VALUE;
  end;
  if (GAppLockHandle <> 0) and (GAppLockHandle <> SIG_INVALID_HANDLE_VALUE) then
  begin
    UnlockFileEx(GAppLockHandle, 0, 1, 0, Ov);
    CloseHandle(GAppLockHandle);
    GAppLockHandle := SIG_INVALID_HANDLE_VALUE;
  end;
end;

function AcquireAppMutationLocks(AppDir: string; var ErrMsg: string): Boolean;
var
  LocalAppData: string;
  SigmathDir: string;
  LocksDir: string;
  AppLockPath: string;
  RtLockPath: string;
begin
  Result := False;
  ReleaseLifecycleLocks();

  LocalAppData := ResolveEffectiveLocalAppData();
  if not IsPlainFixedDriveChain(LocalAppData, ErrMsg) then
    Exit;

  SigmathDir := AddBackslash(LocalAppData) + 'Sigmath';
  LocksDir := AddBackslash(SigmathDir) + 'locks';
  if not ForceDirectories(LocksDir) then
  begin
    ErrMsg := 'Could not create lifecycle lock directory: ' + LocksDir;
    Exit;
  end;
  if not IsPlainFixedDriveChain(LocksDir, ErrMsg) then
    Exit;

  // Strict lock hierarchy: 1. AppLock(Exclusive) -> 2. RuntimeLock(Exclusive)
  AppLockPath := AddBackslash(LocksDir) + 'app-' + CanonicalLockKey(AppDir) + '.lock';
  RtLockPath := AddBackslash(LocksDir) + 'runtime-' + CanonicalLockKey(SigmathDir) + '.lock';

  if not AcquireExclusiveFileLock(AppLockPath, GAppLockHandle, ErrMsg) then
    Exit;
  if not AcquireExclusiveFileLock(RtLockPath, GRuntimeLockHandle, ErrMsg) then
  begin
    ReleaseLifecycleLocks();
    Exit;
  end;
  Result := True;
end;

function FindActiveSigmathProcess(): string;
var
  Snap: THandle;
  Entry: TProcessEntry32W;
  ExeLower: string;
begin
  Result := '';
  Snap := CreateToolhelp32Snapshot(SIG_TH32CS_SNAPPROCESS, 0);
  if Snap = SIG_INVALID_HANDLE_VALUE then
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

function HasReparsePointRecursive(DirPath: string; var BadPath: string): Boolean;
var
  FindRec: TFindRec;
  Child: string;
  Attr: DWORD;
begin
  Result := False;
  Attr := GetFileAttributesW(DirPath);
  if Attr = SIG_INVALID_FILE_ATTRIBUTES then
    Exit;
  if (Attr and SIG_FILE_ATTRIBUTE_REPARSE_POINT) <> 0 then
  begin
    BadPath := DirPath;
    Result := True;
    Exit;
  end;
  if (Attr and SIG_FILE_ATTRIBUTE_DIRECTORY) = 0 then
    Exit;

  if FindFirst(AddBackslash(DirPath) + '*', FindRec) then
  begin
    try
      repeat
        if (FindRec.Name <> '.') and (FindRec.Name <> '..') then
        begin
          Child := AddBackslash(DirPath) + FindRec.Name;
          Attr := GetFileAttributesW(Child);
          if (Attr <> SIG_INVALID_FILE_ATTRIBUTES) and ((Attr and SIG_FILE_ATTRIBUTE_REPARSE_POINT) <> 0) then
          begin
            BadPath := Child;
            Result := True;
            Exit;
          end;
          if (FindRec.Attributes and SIG_FILE_ATTRIBUTE_DIRECTORY) <> 0 then
          begin
            if HasReparsePointRecursive(Child, BadPath) then
            begin
              Result := True;
              Exit;
            end;
          end;
        end;
      until not FindNext(FindRec);
    finally
      FindClose(FindRec);
    end;
  end;
end;

function DirectoryHasAnyEntries(DirPath: string): Boolean;
var
  FindRec: TFindRec;
begin
  Result := False;
  if FindFirst(AddBackslash(DirPath) + '*', FindRec) then
  begin
    try
      repeat
        if (FindRec.Name <> '.') and (FindRec.Name <> '..') then
        begin
          Result := True;
          Exit;
        end;
      until not FindNext(FindRec);
    finally
      FindClose(FindRec);
    end;
  end else Result := DLLGetLastError <> 2;
end;

function ParseVersionTriplet(Ver: string; var Major, Minor, Patch: Integer; var HasPre: Boolean): Boolean;
var
  DashPos: Integer;
  Core: string;
  Dot1, Dot2: Integer;
begin
  Result := False;
  DashPos := Pos('-', Ver);
  if DashPos > 0 then
  begin
    HasPre := True;
    Core := Copy(Ver, 1, DashPos - 1);
  end
  else
  begin
    HasPre := False;
    Core := Ver;
  end;
  Dot1 := Pos('.', Core);
  if Dot1 <= 1 then Exit;
  Major := StrToIntDef(Copy(Core, 1, Dot1 - 1), -1);
  Delete(Core, 1, Dot1);
  Dot2 := Pos('.', Core);
  if Dot2 <= 1 then Exit;
  Minor := StrToIntDef(Copy(Core, 1, Dot2 - 1), -1);
  Patch := StrToIntDef(Copy(Core, Dot2 + 1, Length(Core) - Dot2), -1);
  Result := (Major >= 0) and (Minor >= 0) and (Patch >= 0);
end;

function IsDowngradeVersion(InstalledVer, NewVer: string): Boolean;
var
  IMaj, IMin, IPat: Integer;
  NMaj, NMin, NPat: Integer;
  IPre, NPre: Boolean;
begin
  Result := False;
  if (InstalledVer = '') or (InstalledVer = NewVer) then
    Exit;
  if not ParseVersionTriplet(InstalledVer, IMaj, IMin, IPat, IPre) then
    Exit;
  if not ParseVersionTriplet(NewVer, NMaj, NMin, NPat, NPre) then
    Exit;
  if IMaj <> NMaj then
    Result := IMaj > NMaj
  else if IMin <> NMin then
    Result := IMin > NMin
  else if IPat <> NPat then
    Result := IPat > NPat
  else
    // Same numeric triplet: stable release (HasPre=False) is newer than prerelease (HasPre=True).
    Result := (not IPre) and NPre;
end;

// Bind the verified installer inventory to individual filesystem objects. Content
// writes retain ownership; replacement files, new hard links and ambiguous legacy
// installs require manual recovery under the trusted-machine assumption.
function GetFileInformationByHandle(Handle: THandle; var Info: TFileInfo): BOOL;
  external 'GetFileInformationByHandle@kernel32.dll stdcall';

function CollectOwnership(AppDir: string; var Receipt: string): Boolean;
var
  Names: TStringList;
  I: Integer;
  P, ErrMsg: string;
  H: THandle;
  Info: TFileInfo;
begin
  Result := False;
  Receipt := CanonicalPathString(AppDir) + '|{#ManifestHash}';
  Names := TStringList.Create;
  try
#include InventoryInclude
    Names.Add('unins000.exe');
    Names.Add('unins000.dat');
    for I := 0 to Names.Count - 1 do
    begin
      P := AddBackslash(AppDir) + Names[I];
      if not IsPlainFixedDriveChain(P, ErrMsg) then Exit;
      H := CreateFileW(P, 0, SIG_FILE_SHARE_READ or SIG_FILE_SHARE_WRITE, 0, 3, 0, 0);
      if H = SIG_INVALID_HANDLE_VALUE then Exit;
      try
        if not GetFileInformationByHandle(H, Info) then Exit;
        if (Info.Links <> 1) or ((Info.Attributes and
          (SIG_FILE_ATTRIBUTE_DIRECTORY or SIG_FILE_ATTRIBUTE_REPARSE_POINT)) <> 0) then Exit;
        Receipt := Receipt + '|' + UInt32ToHex8(Info.Volume) +
          UInt32ToHex8(Info.IndexHigh) + UInt32ToHex8(Info.IndexLow) +
          UInt32ToHex8(Info.CreatedHigh) + UInt32ToHex8(Info.CreatedLow);
      finally
        CloseHandle(H);
      end;
    end;
    Result := True;
  finally
    Names.Free;
  end;
end;

function MatchesOwnership(AppDir: string): Boolean;
var
  Actual, Saved: string;
begin
  Result := RegQueryStringValue(HKCU, UNINSTALL_SUBKEY, 'SigmathOwnershipR2', Saved)
    and CollectOwnership(AppDir, Actual) and (Actual = Saved);
end;

function ValidateInstallDestination(AppDir: string): string;
var
  ErrMsg: string;
  NormApp: string;
  LocalRoot: string;
  SigmathDataRoot: string;
  Attr: DWORD;
  ManifestPath: string;
  BadPath: string;
  InstalledVer: string;
begin
  Result := '';
  if not IsPlainFixedDriveChain(AppDir, ErrMsg) then
  begin
    Result := 'Invalid installation destination: ' + ErrMsg;
    Exit;
  end;

  NormApp := CanonicalPathString(AppDir);
  if Length(NormApp) <= 3 then
  begin
    Result := 'Refusing to install Sigmath Notebook directly into a drive root (' + AppDir + ').';
    Exit;
  end;

  // Reject Windows system folders and Sigmath runtime/work data root.
  LocalRoot := CanonicalPathString(ResolveEffectiveLocalAppData());
  SigmathDataRoot := AddBackslash(LocalRoot) + 'sigmath';
  if (NormApp = LocalRoot) or
     (NormApp = SigmathDataRoot) or
     (Copy(NormApp, 1, Length(SigmathDataRoot) + 1) = SigmathDataRoot + '\') or
     (NormApp = LowerCase(ExpandConstant('{win}'))) or
     (NormApp = LowerCase(ExpandConstant('{sys}'))) then
  begin
    Result := 'Refusing unsafe or reserved installation path (' + AppDir + '). Choose a dedicated application folder such as ' + ExpandConstant('{localappdata}\Programs\Sigmath') + '.';
    Exit;
  end;

  // Prevent silent downgrade if a newer Sigmath version is already registered for this user.
  if RegQueryStringValue(HKCU, UNINSTALL_SUBKEY, 'DisplayVersion', InstalledVer) then
  begin
    if IsDowngradeVersion(InstalledVer, '{#MyAppVersion}') then
    begin
      Result := 'A newer version of Sigmath Notebook (' + InstalledVer + ') is already installed. Uninstall it first before installing {#MyAppVersion}.';
      Exit;
    end;
  end;

  Attr := GetFileAttributesW(AppDir);
  if Attr = SIG_INVALID_FILE_ATTRIBUTES then
  begin
    if ((DLLGetLastError <> 2) and (DLLGetLastError <> 3)) or RegKeyExists(HKCU, UNINSTALL_SUBKEY) then
      Result := 'Cannot establish a fresh installation destination for this user.';
    Exit;
  end;

  if (Attr and SIG_FILE_ATTRIBUTE_DIRECTORY) = 0 then
  begin
    Result := 'Cannot install into "' + AppDir + '": a regular file already exists at that path.';
    Exit;
  end;

  if not DirectoryHasAnyEntries(AppDir) then
  begin
    if RegKeyExists(HKCU, UNINSTALL_SUBKEY) then
      Result := 'Existing registered installation must be reviewed before changing destinations.';
    Exit;
  end; // Empty directory: safe!

  // Existing non-empty directory: MUST establish managed Sigmath ownership before copying.
  ManifestPath := AddBackslash(AppDir) + 'release-manifest.json';
  Attr := GetFileAttributesW(ManifestPath);
  if (Attr = SIG_INVALID_FILE_ATTRIBUTES) or ((Attr and SIG_FILE_ATTRIBUTE_REPARSE_POINT) <> 0) or ((Attr and SIG_FILE_ATTRIBUTE_DIRECTORY) <> 0) then
  begin
    Result :=
      'Refusing to install into non-empty unmanaged directory "' + AppDir + '".' + #13#10 +
      'Existing files were left untouched. Choose an empty folder or an existing verified Sigmath Notebook installation.';
    Exit;
  end;

  if HasReparsePointRecursive(AppDir, BadPath) then
  begin
    Result := 'Unsafe reparse point: ' + BadPath;
    Exit;
  end;
  if not MatchesOwnership(AppDir) then
  begin
    Result := 'Existing files could not be matched to this installation receipt. Preserve the directory and choose a fresh empty destination.';
    Exit;
  end;
  if CompareText(GetSHA256OfFile(ManifestPath), '{#ManifestHash}') <> 0 then
    Result := 'Existing inventory differs from the exact verified installer inventory.';
end;

function InitializeSetup(): Boolean;
begin
  GAppLockHandle := SIG_INVALID_HANDLE_VALUE;
  GRuntimeLockHandle := SIG_INVALID_HANDLE_VALUE;
  Result := True;
end;

procedure DeinitializeSetup();
begin
  ReleaseLifecycleLocks();
end;

function PrepareToInstall(var NeedsRestart: Boolean): string;
var
  AppDir: string;
  LockErr: string;
  ActiveExe: string;
begin
  Result := '';
  AppDir := ExpandConstant('{app}');

  // 2. P0-C primary mutual exclusion via shared Windows LockFileEx (AppLock -> RuntimeLock).
  if not AcquireAppMutationLocks(AppDir, LockErr) then
  begin
    Result :=
      'Cannot modify the Sigmath Notebook installation: ' + LockErr + #13#10 +
      'Stop any running local host and close Sigmath Host Manager / Runtime Provisioner, then try again.' + #13#10 +
      '(Setup will not force-close running processes.)';
    Exit;
  end;

  Result := ValidateInstallDestination(AppDir);
  if Result <> '' then
  begin
    ReleaseLifecycleLocks();
    Exit;
  end;

  // 3. Secondary defensive Toolhelp check.
  ActiveExe := FindActiveSigmathProcess();
  if ActiveExe <> '' then
  begin
    ReleaseLifecycleLocks();
    Result :=
      'Cannot modify the Sigmath Notebook installation while "' + ActiveExe + '" is running.' + #13#10 +
      'Stop any running local host and close Sigmath Host Manager / Runtime Provisioner, then try again.' + #13#10 +
      '(Setup will not force-close running processes.)';
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  AppDir, Receipt: string;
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
      Log('Post-install build-bound application payload verification failed with code ' + IntToStr(ResultCode));
      if not WizardSilent then
      begin
        SuppressibleMsgBox(
          'Post-install integrity verification of Sigmath application files failed (exit code ' +
          IntToStr(ResultCode) + '). Do not launch this installation; inspect or reinstall cleanly.',
          mbError,
          MB_OK,
          IDOK
        );
      end;
      Abort;
    end;
  end;
  if CurStep = ssDone then
  begin
    AppDir := ExpandConstant('{app}');
    if not CollectOwnership(AppDir, Receipt) or
       not RegWriteStringValue(HKCU, UNINSTALL_SUBKEY, 'SigmathOwnershipR2', Receipt) then
      RaiseException('Could not record verified installation file identities.');
  end;
end;

function InitializeUninstall(): Boolean;
var
  AppDir: string;
  LockErr: string;
  ActiveExe: string;
begin
  GAppLockHandle := SIG_INVALID_HANDLE_VALUE;
  GRuntimeLockHandle := SIG_INVALID_HANDLE_VALUE;
  AppDir := ExpandConstant('{app}');

  // 1. P0-C primary mutual exclusion via shared Windows LockFileEx (AppLock -> RuntimeLock).
  if not AcquireAppMutationLocks(AppDir, LockErr) then
  begin
    if not UninstallSilent then
    begin
      MsgBox(
        'Cannot uninstall Sigmath Notebook: ' + LockErr + #13#10 +
        'Stop any running host and close Sigmath windows before uninstalling.',
        mbError,
        MB_OK
      );
    end;
    Result := False;
    Exit;
  end;

  if not MatchesOwnership(AppDir) then
  begin
    ReleaseLifecycleLocks();
    Result := False;
    Exit;
  end;
  // 2. Secondary defensive Toolhelp check.
  ActiveExe := FindActiveSigmathProcess();
  if ActiveExe <> '' then
  begin
    ReleaseLifecycleLocks();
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

procedure DeinitializeUninstall();
begin
  ReleaseLifecycleLocks();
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
