; TitipPC Inno Setup Installer
; Requires Inno Setup 6.2+ (https://jrsoftware.org/isdownload.php)

#define MyAppName      "TitipPC"
#define MyAppVersion   "3.0.0"
#define MyAppPublisher "TitipPC"
#define MyAppExeName   "TitipPC.Admin.exe"
#define ServiceExeName "TitipPC.Service.exe"
#define ServiceName    "TitipPC.Service"
#define AgentExeName   "TitipPC.Agent.exe"
; The web dashboard's default port. A TITIPPC_WEB_PORT override needs its own firewall rule.
#define WebPort        "5050"
#define FirewallRule   "TitipPC Web"
#define RunValue       "TitipPCAgent"
; Under C:\Windows: standard users cannot make a folder or a link there for setup to write through.
#define SetupLogDir    "{win}\Logs\TitipPC"
; The names of the 2.x install (LegacyNames.cs), only to move such a PC over.
#define OldServiceName  "ParentalControl.Service"
#define OldServiceExe   "ParentalControl.Service.exe"
#define OldAgentExe     "ParentalControl.Agent.exe"
#define OldAdminExe     "ParentalControl.Admin.exe"
#define OldDisplayName  "Parental Control"
#define OldRunValue     "ParentalControlAgent"
#define OldFirewallRule "Parental Control Web"
#define OldDataDir      "{commonappdata}\ParentalControl"
; 2.x was built with a placeholder GUID that other software could share: see OldEntryIsOurs.
#define OldUninstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\{A1B2C3D4-E5F6-7890-ABCD-EF1234567890}_is1"
#define UninstallKey    "Software\Microsoft\Windows\CurrentVersion\Uninstall\{1C83F873-B807-47C3-B6C9-BE1919CA5792}_is1"
#define RunKey          "Software\Microsoft\Windows\CurrentVersion\Run"

[Setup]
; A new, random AppId since 3.0, on purpose. With the 2.x one Inno would reuse the old program folder and overwrite the
; old uninstall entry, and a failed move could not put the old version back. Never change it again.
AppId={{1C83F873-B807-47C3-B6C9-BE1919CA5792}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={commonpf}\TitipPC
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=admin
OutputDir=Output
OutputBaseFilename=TitipPCSetup
Compression=lzma2
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayName={#MyAppName}
UninstallDisplayIcon={app}\admin\{#MyAppExeName}
SetupIconFile=..\icon.ico
CloseApplications=force
SetupLogging=yes
ShowLanguageDialog=no
LanguageDetectionMethod=uilanguage

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
; Inno Setup has no Indonesian file of its own: the standard texts stay English, ours are translated below.
Name: "indonesian"; MessagesFile: "compiler:Default.isl"

[LangOptions]
indonesian.LanguageID=$0421
indonesian.LanguageName=Bahasa Indonesia

[CustomMessages]
english.r8_space=There is not enough free disk space to move your data. Nothing was changed. Free about %1 MB and run the installer again.
indonesian.r8_space=Ruang disk kosong tidak cukup untuk memindahkan data. Tidak ada yang diubah. Kosongkan sekitar %1 MB lalu jalankan pemasang lagi.
english.r8_folder=Choose a folder that is not the folder of the old version.
indonesian.r8_folder=Pilih folder yang bukan folder versi lama.
english.r8_stop=The service that is running could not be stopped. Nothing was changed. Restart the PC and run the installer again.
indonesian.r8_stop=Layanan yang sedang berjalan tidak bisa dihentikan. Tidak ada yang diubah. Mulai ulang PC lalu jalankan pemasang lagi.
english.r8_rolledback=TitipPC could not be set up, so the previous version was put back. Your data was not changed. The admin can find the reason in the log in %1.
indonesian.r8_rolledback=TitipPC gagal disiapkan, jadi versi sebelumnya dikembalikan. Data tidak diubah. Admin bisa melihat penyebabnya di log pada %1.
english.r8_moving=Moving your data to TitipPC...
indonesian.r8_moving=Memindahkan data ke TitipPC...
english.r8_datafolder=TitipPC is installed but was not started: its data folder could not be secured. Restart the PC and run the installer again. The admin can find the reason in the log in %1.
indonesian.r8_datafolder=TitipPC terpasang tetapi tidak dijalankan: folder datanya gagal diamankan. Mulai ulang PC lalu jalankan pemasang lagi. Admin bisa melihat penyebabnya di log pada %1.

[Files]
; Service files
Source: "..\publish\service\*"; DestDir: "{app}\service"; Flags: ignoreversion recursesubdirs createallsubdirs

; Admin app files
Source: "..\publish\admin\*"; DestDir: "{app}\admin"; Flags: ignoreversion recursesubdirs createallsubdirs
; Agent files
Source: "..\publish\agent\*"; DestDir: "{app}\agent"; Flags: ignoreversion recursesubdirs createallsubdirs

; No [Registry] and no [Icons] section: the Run value and the shortcuts are made by the code once the service works, so a
; move that is cut off (power loss) leaves nothing that would start the new programs next to the old ones.

[Run]
Filename: "{app}\admin\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent runascurrentuser; Check: SetupWorked

[UninstallRun]
; Stop agent and delete the service before files are removed
Filename: "taskkill"; Parameters: "/F /IM {#AgentExeName}"; \
    RunOnceId: "StopAgent"; Flags: runhidden waituntilterminated
Filename: "sc"; Parameters: "stop {#ServiceName}"; \
    RunOnceId: "StopService"; Flags: runhidden waituntilterminated
Filename: "sc"; Parameters: "delete {#ServiceName}"; \
    RunOnceId: "DeleteService"; Flags: runhidden waituntilterminated
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#FirewallRule}"""; \
    RunOnceId: "DeleteFirewallRule"; Flags: runhidden waituntilterminated

[UninstallDelete]
; Remove the shortcuts
Type: files; Name: "{commondesktop}\{#MyAppName}.lnk"
Type: files; Name: "{commonprograms}\{#MyAppName}\{#MyAppName}.lnk"
Type: dirifempty; Name: "{commonprograms}\{#MyAppName}"
; Remove ProgramData folder on uninstall (logs, database). Only TitipPC folders: the data of a 2.x install stays.
Type: filesandordirs; Name: "{commonappdata}\TitipPC"
Type: filesandordirs; Name: "{commonappdata}\TitipPC.partial"
Type: filesandordirs; Name: "{#SetupLogDir}"
; Remove entire install directory (Program Files\TitipPC)
Type: filesandordirs; Name: "{app}"

[Code]
// Moving a 2.x PC (docs/superpowers/plans/2026-12-22-titippc-rebrand.md, "Moving an installed PC"):
//   1. check            PrepareToInstall
//   2. stop the old one PrepareToInstall (its start type stays automatic until step 6)
//   3. new files        Inno
//   4. copy the data    MoveData: TitipPC.Service.exe migrate-from-2x
//   5. start and check  MoveData: wait-healthy
//   6. finish           MoveData: only now the old install is removed
// Any failure after step 2 runs RollBack. The old data folder is never written to or deleted here, and the old
// uninstaller is never run (it deletes that folder).
const
    FileAttributeDirectory = $10;
    FileAttributeReparsePoint = $400;
    RolledBackExitCode = 10;

var
    MoveMode: Boolean;      // a 2.x install is to be moved
    Leftovers: Boolean;     // TitipPC is already set up, pieces of 2.x are still there
    OldService: Boolean;
    OldEntryOk: Boolean;
    OldDir: String;
    NewDir: String;
    Touched: Boolean;       // a running service was asked to stop
    Succeeded: Boolean;
    RolledBack: Boolean;
    DataRefused: Boolean;   // the data folder could not be secured, so the service was not started

function SetupWorked(): Boolean;
begin
    Result := not RolledBack and not DataRefused;
end;

function Run(const FileName, Params: String): Integer;
begin
    if not Exec(FileName, Params, ExpandConstant('{sys}'), SW_HIDE, ewWaitUntilTerminated, Result) then
        Result := -1;
    Log(Format('r8: "%s" %s -> %d', [FileName, Params, Result]));
end;

function Sc(const Params: String): Integer;
begin
    Result := Run(ExpandConstant('{sys}\sc.exe'), Params);
end;

function Netsh(const Params: String): Integer;
begin
    Result := Run(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall ' + Params);
end;

// True when the output of Command holds Text.
function Says(const Command, Text: String): Boolean;
var
    ResultCode: Integer;
begin
    Result := Exec(ExpandConstant('{cmd}'), '/C ' + Command + ' | find /I "' + Text + '" >nul', ExpandConstant('{sys}'),
                   SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0);
end;

function ServiceExists(const Name: String): Boolean;
begin
    Result := RegKeyExists(HKLM, 'SYSTEM\CurrentControlSet\Services\' + Name) and Says('sc query "' + Name + '"', Name);
end;

function ProcessRunning(const Exe: String): Boolean;
begin
    // CSV output: the table format cuts long image names short.
    Result := Says('tasklist /FI "IMAGENAME eq ' + Exe + '" /FO CSV /NH', Exe);
end;

function WaitForState(const Name, State: String; Seconds: Integer): Boolean;
var
    I: Integer;
begin
    for I := 1 to Seconds * 4 do
    begin
        Result := Says('sc query "' + Name + '"', State);
        if Result then Exit;
        Sleep(250);
    end;
end;

function WaitForExit(const Exe: String; Seconds: Integer): Boolean;
var
    I: Integer;
begin
    for I := 1 to Seconds * 4 do
    begin
        Result := not ProcessRunning(Exe);
        if Result then Exit;
        Sleep(250);
    end;
end;

// Stops a service and waits until it says STOPPED and its process is gone.
function StopAndWait(const Name: String): Boolean;
begin
    Result := True;
    if not ServiceExists(Name) then Exit;
    Sc('stop "' + Name + '"');
    Result := WaitForState(Name, 'STOPPED', 30) and WaitForExit(Name + '.exe', 30);
    if not Result then Log('r8: ' + Name + ' did not stop');
end;

// Without /T: the installer itself may be a child of one of these (an update started from the app or the service).
procedure CloseProgram(const Exe: String);
begin
    if not ProcessRunning(Exe) then Exit;
    Run(ExpandConstant('{sys}\taskkill.exe'), '/F /IM ' + Exe);
    if not WaitForExit(Exe, 15) then Log('r8: still running: ' + Exe);
end;

procedure CloseOurPrograms();
begin
    CloseProgram('{#AgentExeName}');
    CloseProgram('{#MyAppExeName}');
end;

procedure CloseOldPrograms();
begin
    CloseProgram('{#OldAgentExe}');
    CloseProgram('{#OldAdminExe}');
end;

// The old AppId is a placeholder GUID: the entry counts only when its folder holds our old service.
function OldEntryIsOurs(var Folder: String): Boolean;
begin
    Result := RegQueryStringValue(HKLM, '{#OldUninstallKey}', 'InstallLocation', Folder) and (Folder <> '')
        and FileExists(AddBackslash(Folder) + 'service\{#OldServiceExe}');
    if Result then Folder := RemoveBackslashUnlessRoot(Folder);
end;

// Where 2.x really is: from the service's image path, else from its uninstall entry. It may not be the default folder.
procedure FindOldInstall();
var
    Image, Folder, Tail: String;
begin
    OldDir := '';
    OldService := ServiceExists('{#OldServiceName}');
    OldEntryOk := OldEntryIsOurs(Folder);
    if OldEntryOk then OldDir := Folder;
    if OldService and RegQueryStringValue(HKLM, 'SYSTEM\CurrentControlSet\Services\{#OldServiceName}', 'ImagePath', Image) then
    begin
        StringChangeEx(Image, '"', '', True);
        Image := Trim(Image);
        Tail := '\service\{#OldServiceExe}';
        if CompareText(Copy(Image, Length(Image) - Length(Tail) + 1, Length(Tail)), Tail) = 0 then
            OldDir := Copy(Image, 1, Length(Image) - Length(Tail));
    end;
    Log(Format('r8: old service %d, old entry %d, old folder "%s"', [Ord(OldService), Ord(OldEntryOk), OldDir]));
end;

function FinishedInstallExists(): Boolean;
var
    Start: Cardinal;
    Marker: AnsiString;
begin
    // Demand start, or a copy still marked unverified, means a move that never finished: it is done again.
    Result := ServiceExists('{#ServiceName}')
        and RegQueryDWordValue(HKLM, 'SYSTEM\CurrentControlSet\Services\{#ServiceName}', 'Start', Start) and (Start = 2);
    if Result and LoadStringFromFile(ExpandConstant('{commonappdata}\TitipPC\migration.json'), Marker) then
        Result := Pos('"unverified"', String(Marker)) = 0;
end;

function FolderBytes(const Folder: String): Int64;
var
    Found: TFindRec;
    Size: Int64;
begin
    Result := 0;
    if not FindFirst(AddBackslash(Folder) + '*', Found) then Exit;
    try
        repeat
            if (Found.Name <> '.') and (Found.Name <> '..') and (Found.Attributes and FileAttributeReparsePoint = 0) then
            begin
                if Found.Attributes and FileAttributeDirectory <> 0 then
                    Result := Result + FolderBytes(AddBackslash(Folder) + Found.Name)
                else
                begin
                    Size := Found.SizeHigh;
                    Result := Result + Size * 65536 * 65536 + Found.SizeLow;
                end;
            end;
        until not FindNext(Found);
    finally
        FindClose(Found);
    end;
end;

function Inside(const Folder, Parent: String): Boolean;
begin
    Result := Pos(Lowercase(AddBackslash(Parent)), Lowercase(AddBackslash(Folder))) = 1;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
    Needed, Free, Total: Int64;
begin
    Result := '';
    NewDir := ExpandConstant('{app}');
    FindOldInstall();
    Leftovers := (OldService or OldEntryOk) and FinishedInstallExists();
    MoveMode := (OldService or OldEntryOk) and not Leftovers;

    if (OldDir <> '') and (Inside(NewDir, OldDir) or Inside(OldDir, NewDir)) then
    begin
        Result := CustomMessage('r8_folder');
        Exit;
    end;
    if MoveMode and DirExists(ExpandConstant('{#OldDataDir}')) then
    begin
        Needed := FolderBytes(ExpandConstant('{#OldDataDir}')) + 500 * 1024 * 1024;
        if GetSpaceOnDisk64(ExpandConstant('{commonappdata}'), Free, Total) and (Free < Needed) then
        begin
            Result := FmtMessage(CustomMessage('r8_space'), [IntToStr(Needed div (1024 * 1024))]);
            Exit;
        end;
    end;

    Touched := True;
    // Services first, so that neither starts its agent again.
    if not (StopAndWait('{#OldServiceName}') and StopAndWait('{#ServiceName}')) then
        Result := CustomMessage('r8_stop');
    CloseOldPrograms();
    CloseOurPrograms();
end;

procedure DeleteOurService();
begin
    if not ServiceExists('{#ServiceName}') then Exit;
    StopAndWait('{#ServiceName}');
    Sc('delete "{#ServiceName}"');
end;

function NewService(): String;
begin
    Result := NewDir + '\service\{#ServiceExeName}';
end;

// Puts the PC back as it was before this run. Safe to reach from any step after the old service was asked to stop.
procedure RollBack(const Reason: String);
var
    Value: String;
begin
    RolledBack := True;
    Log('r8: rolling back: ' + Reason);
    DeleteOurService();
    CloseOurPrograms();
    Netsh('delete rule name="{#FirewallRule}"');
    if FileExists(NewService()) then
        Run(NewService(), 'rollback-migration');
    RegDeleteValue(HKLM, '{#RunKey}', '{#RunValue}');
    if not OldService then Exit;
    if (OldDir <> '') and not RegQueryStringValue(HKLM, '{#RunKey}', '{#OldRunValue}', Value) then
        RegWriteStringValue(HKLM, '{#RunKey}', '{#OldRunValue}', '"' + OldDir + '\agent\{#OldAgentExe}"');
    Sc('start "{#OldServiceName}"');
    if WaitForState('{#OldServiceName}', 'RUNNING', 30) then
        Log('r8: the old service runs again')
    else
        Log('r8: the old service did not start yet; it starts automatically at the next boot');
end;

// A program folder of ours, recognised by its exe: never a whole folder someone chose, which may hold other things.
procedure RemovePart(const Folder, Exe: String);
begin
    if FileExists(Folder + '\' + Exe) and not DelTree(Folder, True, True, True) then
        Log('r8: left behind (in use?): ' + Folder);
end;

procedure RemoveUninstaller(const Folder: String);
begin
    DeleteFile(Folder + '\unins000.exe');
    DeleteFile(Folder + '\unins000.dat');
    DeleteFile(Folder + '\unins000.msg');
end;

procedure RemoveShortcuts(const Name: String);
begin
    DeleteFile(ExpandConstant('{commondesktop}\') + Name + '.lnk');
    DeleteFile(ExpandConstant('{commonprograms}\') + Name + '\' + Name + '.lnk');
    RemoveDir(ExpandConstant('{commonprograms}\') + Name);
end;

// Step 6. Nothing here can fail the upgrade: TitipPC already runs.
procedure RemoveOldInstall();
begin
    if OldService then
    begin
        StopAndWait('{#OldServiceName}');
        Sc('config "{#OldServiceName}" start= disabled');
        Sc('delete "{#OldServiceName}"');
    end;
    CloseOldPrograms();
    RegDeleteValue(HKLM, '{#RunKey}', '{#OldRunValue}');
    Netsh('delete rule name="{#OldFirewallRule}"');
    RemoveShortcuts('{#OldDisplayName}');
    if OldEntryOk then
        RegDeleteKeyIncludingSubkeys(HKLM, '{#OldUninstallKey}');
    if OldDir <> '' then
    begin
        RemovePart(OldDir + '\service', '{#OldServiceExe}');
        RemovePart(OldDir + '\agent', '{#OldAgentExe}');
        RemovePart(OldDir + '\admin', '{#OldAdminExe}');
        RemoveUninstaller(OldDir);
        if DirExists(OldDir) and not RemoveDir(OldDir) then
            Log('r8: the old program folder is not empty, left: ' + OldDir);
    end;
end;

// Creates the service or points it at these files.
function RegisterService(const Start: String): Boolean;
var
    BinPath: String;
begin
    BinPath := '"\"' + NewService() + '\""';
    if ServiceExists('{#ServiceName}') then
        Result := Sc('config "{#ServiceName}" binPath= ' + BinPath + ' start= ' + Start) = 0
    else
        Result := Sc('create "{#ServiceName}" binPath= ' + BinPath + ' start= ' + Start
            + ' obj= LocalSystem DisplayName= "TitipPC Service"') = 0;
    if Result then
        Sc('description "{#ServiceName}" "Monitors and enforces TitipPC time limits."');
end;

procedure RestartOnFailure();
begin
    Sc('failure "{#ServiceName}" reset= 86400 actions= restart/10000/restart/30000/restart/60000');
end;

// Lets a phone on the home network reach the dashboard. Private networks only, never Public.
// Delete first, so upgrades do not pile up copies of the rule.
procedure AddFirewallRule();
begin
    Netsh('delete rule name="{#FirewallRule}"');
    Netsh('add rule name="{#FirewallRule}" dir=in action=allow protocol=TCP localport={#WebPort} profile=private'
        + ' program="' + NewService() + '"');
end;

// The agent at sign-in and the shortcuts, only once the service is there for them.
procedure AddRunValueAndShortcuts();
var
    Admin: String;
begin
    RegWriteStringValue(HKLM, '{#RunKey}', '{#RunValue}', '"' + NewDir + '\agent\{#AgentExeName}"');
    Admin := NewDir + '\admin\{#MyAppExeName}';
    ForceDirectories(ExpandConstant('{commonprograms}\{#MyAppName}'));
    CreateShellLink(ExpandConstant('{commonprograms}\{#MyAppName}\{#MyAppName}.lnk'), 'TitipPC Admin', Admin, '', NewDir + '\admin', Admin, 0, SW_SHOWNORMAL);
    CreateShellLink(ExpandConstant('{commondesktop}\{#MyAppName}.lnk'), 'TitipPC Admin', Admin, '', NewDir + '\admin', Admin, 0, SW_SHOWNORMAL);
end;

// Steps 4 to 6. Returns the reason of a failure, or nothing.
function MoveData(): String;
begin
    Result := '';
    WizardForm.StatusLabel.Caption := CustomMessage('r8_moving');
    if Run(NewService(), 'migrate-from-2x') <> 0 then
        Result := 'copying the data failed'
    else if not RegisterService('demand') then
        Result := 'the new service could not be registered'
    else
    begin
        AddFirewallRule();
        if Sc('start "{#ServiceName}"') <> 0 then
            Result := 'the new service did not start'
        else if Run(NewService(), 'wait-healthy --timeout 60') <> 0 then
            Result := 'the new service did not answer'
        else if Sc('config "{#ServiceName}" start= auto') <> 0 then
            Result := 'the new service could not be set to automatic'
        // Last: anything that fails before this leaves the copy unverified, so the rollback removes it.
        else if Run(NewService(), 'complete-migration') <> 0 then
            Result := 'the move could not be marked complete'
        // At once: after a power cut two automatic services would fight for the port.
        else if OldService then
            Sc('config "{#OldServiceName}" start= disabled');
    end;
end;

// A fresh install or 3.x over 3.x: no migration.
function InstallOrUpgrade(): Boolean;
var
    I: Integer;
    Data: String;
begin
    // The data folder holds the database and the VPS secret: SYSTEM and Administrators only, and a folder a standard
    // user made there beforehand is set aside.
    Result := Run(NewService(), 'prepare-data-folder') = 0;
    if not Result then
    begin
        SuppressibleMsgBox(FmtMessage(CustomMessage('r8_datafolder'), [ExpandConstant('{#SetupLogDir}')]), mbError, MB_OK, IDOK);
        Exit;
    end;
    Data := ExpandConstant('{commonappdata}\TitipPC');
    Run(ExpandConstant('{sys}\icacls.exe'), '"' + Data + '" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F');
    RegisterService('auto');
    RestartOnFailure();
    AddFirewallRule();
    for I := 1 to 3 do
    begin
        if Sc('start "{#ServiceName}"') = 0 then Break;
        Sleep(1000 * I);
    end;
    if not WaitForState('{#ServiceName}', 'RUNNING', 15) then
        SuppressibleMsgBox('The TitipPC service could not be started automatically. It will start after the next reboot, '
            + 'or you can start it manually from the Services console (services.msc).', mbInformation, MB_OK, IDOK);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
    Failure: String;
begin
    if CurStep <> ssPostInstall then Exit;
    // An exception here would not fail setup: it is caught and treated as a failure of the move.
    try
        if MoveMode then
        begin
            Failure := MoveData();
            if Failure <> '' then
            begin
                RollBack(Failure);
                Exit;
            end;
            Succeeded := True;
            RestartOnFailure();
            AddRunValueAndShortcuts();
            RemoveOldInstall();
        end
        else
        begin
            DataRefused := not InstallOrUpgrade();
            Succeeded := True;
            AddRunValueAndShortcuts();
            if Leftovers and not DataRefused then RemoveOldInstall();
        end;
    except
        Log('r8: ' + GetExceptionMessage);
        if MoveMode and not Succeeded then RollBack('an unexpected error');
    end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
    if CurPageID <> wpFinished then Exit;
    if RolledBack then
        WizardForm.FinishedLabel.Caption := FmtMessage(CustomMessage('r8_rolledback'), [ExpandConstant('{#SetupLogDir}')]);
    if DataRefused then
        WizardForm.FinishedLabel.Caption := FmtMessage(CustomMessage('r8_datafolder'), [ExpandConstant('{#SetupLogDir}')]);
end;

// The files can only be removed once the programs are gone.
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
    if CurUninstallStep <> usUninstall then Exit;
    StopAndWait('{#ServiceName}');
    CloseOurPrograms();
    RegDeleteValue(HKLM, '{#RunKey}', '{#RunValue}');
end;

// Also reached after Cancel, an abort during file copying, and a PrepareToInstall that refused.
procedure DeinitializeSetup();
begin
    if Touched and not Succeeded then
    begin
        if MoveMode then
        begin
            if not RolledBack then RollBack('setup ended before it was finished');
            // What this run installed. The data folder is left to rollback-migration above, never to an uninstaller.
            RemovePart(NewDir + '\service', '{#ServiceExeName}');
            RemovePart(NewDir + '\agent', '{#AgentExeName}');
            RemovePart(NewDir + '\admin', '{#MyAppExeName}');
            RemoveUninstaller(NewDir);
            RemoveDir(NewDir);
            RegDeleteKeyIncludingSubkeys(HKLM, '{#UninstallKey}');
        end
        else if ServiceExists('{#ServiceName}') then
            Sc('start "{#ServiceName}"');
    end;
    // Keep the log with the other setup logs.
    if NewDir <> '' then
    begin
        ForceDirectories(ExpandConstant('{#SetupLogDir}'));
        CopyFile(ExpandConstant('{log}'), ExpandConstant('{#SetupLogDir}\setup.log'), False);
    end;
end;

function GetCustomSetupExitCode(): Integer;
begin
    Result := 0;
    if RolledBack or DataRefused then Result := RolledBackExitCode;
end;
