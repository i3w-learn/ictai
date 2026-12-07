; ICT App Windows installers (Inno Setup 6). Built by .github/workflows/windows.yml.
; This one file makes two installers:
;   ICT-Setup-x.y.z.exe          for the Server PC or the Smart board; its first page asks which.
;   ICT-Student-Setup-x.y.z.exe  for student lab PCs (built with /DStudentOnly). It asks nothing,
;                                holds no server files, and opens straight on the student screens.
; Both hold the same ict-client.exe; install-role.txt tells it which screens to show.

#ifdef StudentOnly
  #define AppName "ICT Student"
  #define SetupName "ICT-Student-Setup"
#else
  #define AppName "ICT App"
  #define SetupName "ICT-Setup"
#endif
#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif
; Folder with the staged files, laid out by the CI job:
;   stage\client\ict-client.exe
;   stage\server\{node.exe, server.cjs, node_modules\better-sqlite3\..., ict-server.exe, ict-server.xml}
;   stage\server\starter-videos\*.mp4, *.webm, *.pdf, *.html   (optional) videos, books and activities that come with
;                                        the app; the server adds them to the library the first time it runs.
#ifndef Stage
  #define Stage "..\stage"
#endif

[Setup]
#ifdef StudentOnly
AppId={{B3F1C2A4-7D5E-4A19-8F60-2C9E5D1B7A33}
#else
AppId={{6E0D5B7A-3C1F-4B8E-9C2D-1A7F4E2B9D10}
#endif
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=i3w
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputBaseFilename={#SetupName}-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\ict-client.exe
; The setup file itself shows the app's icon. The path is from this script's folder.
SetupIconFile=..\apps\client\src-tauri\icons\icon.ico

[Files]
Source: "{#Stage}\client\ict-client.exe"; DestDir: "{app}"; Flags: ignoreversion
; The guide from installing to everyday use, on every PC. The path is from this script's folder.
Source: "guide\ICT-App-Guide.html"; DestDir: "{app}"; Flags: ignoreversion
#ifndef StudentOnly
Source: "{#Stage}\server\*"; DestDir: "{app}\server"; Flags: ignoreversion recursesubdirs; Check: IsServer
#endif

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\ict-client.exe"
Name: "{group}\ICT App Guide"; Filename: "{app}\ICT-App-Guide.html"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\ict-client.exe"
; Lab PCs and boards open the app when Windows starts.
Name: "{commonstartup}\{#AppName}"; Filename: "{app}\ict-client.exe"; Check: not IsServer

[Run]
; Server only: firewall rules on Private networks (spec 7.3), then the Windows service.
; Each rule is deleted first, so installing again (an upgrade) leaves one rule, not one more each time.
; On a first install there is nothing to delete; netsh then says so and Setup carries on.
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=""ICT App API"""; Flags: runhidden; Check: IsServer
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=""ICT App Finder"""; Flags: runhidden; Check: IsServer
Filename: "netsh"; Parameters: "advfirewall firewall add rule name=""ICT App API"" dir=in action=allow protocol=TCP localport=7700 profile=private"; Flags: runhidden; Check: IsServer
Filename: "netsh"; Parameters: "advfirewall firewall add rule name=""ICT App Finder"" dir=in action=allow protocol=UDP localport=7701 profile=private"; Flags: runhidden; Check: IsServer
Filename: "{app}\server\ict-server.exe"; Parameters: "install"; Flags: runhidden waituntilterminated; Check: IsServer
Filename: "{app}\server\ict-server.exe"; Parameters: "start"; Flags: runhidden waituntilterminated; Check: IsServer
Filename: "{app}\ict-client.exe"; Description: "Open {#AppName}"; Flags: postinstall nowait skipifsilent

[UninstallRun]
Filename: "{app}\server\ict-server.exe"; Parameters: "stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopService"; Check: IsServerInstalled
Filename: "{app}\server\ict-server.exe"; Parameters: "uninstall"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveService"; Check: IsServerInstalled
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=""ICT App API"""; Flags: runhidden; RunOnceId: "FwApi"
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=""ICT App Finder"""; Flags: runhidden; RunOnceId: "FwFinder"

[Code]
#ifdef StudentOnly
function IsServer: Boolean;
begin
  Result := False;
end;

function RoleId: String;
begin
  Result := 'student';
end;
#else
var
  RolePage: TInputOptionWizardPage;
  AdminPage: TInputQueryWizardPage;

function IsServer: Boolean;
begin
  Result := RolePage.SelectedValueIndex = 0;
end;

// This PC already has a school: an upgrade, or a reinstall that kept the data folder.
// Then the Super Admin already exists, and installing must not touch the account.
function HasSchoolData: Boolean;
begin
  Result := FileExists(ExpandConstant('{commonappdata}\ICT App\server\ict.db'));
end;

// Forgotten Super Admin password: IT runs ICT-Setup again with /AdminPassword=newpass
// (and /AdminUser=name if it is not "admin"). Only then does an existing school's account change.
function ResetAdminAsked: Boolean;
begin
  Result := ExpandConstant('{param:AdminPassword|}') <> '';
end;

function WriteAdminFile: Boolean;
begin
  Result := IsServer and ((not HasSchoolData) or ResetAdminAsked);
end;

function RoleId: String;
begin
  if RolePage.SelectedValueIndex = 0 then
    Result := 'console'
  else
    Result := 'board';
end;

procedure InitializeWizard;
begin
  RolePage := CreateInputOptionPage(wpWelcome,
    'What is this PC?', 'Choose how this PC is used in the lab.',
    'Pick one. Student PCs use the other installer, ICT-Student-Setup.', True, False);
  RolePage.Add('Server PC (runs the lab; admin and teachers use the console here)');
  RolePage.Add('Smart board (a Windows PC used as the classroom board)');
  RolePage.SelectedValueIndex := 0;

  AdminPage := CreateInputQueryPage(RolePage.ID,
    'First admin account', 'Create the Super Admin for this school.',
    'You will use this to sign in to the console. The password needs at least 8 characters.');
  AdminPage.Add('Username:', False);
  AdminPage.Add('Password:', True);
  // An install with no questions (/VERYSILENT) has nobody to type these, so they may be given
  // on the command line: /AdminUser=name /AdminPassword=secret
  AdminPage.Values[0] := ExpandConstant('{param:AdminUser|admin}');
  AdminPage.Values[1] := ExpandConstant('{param:AdminPassword|}');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = AdminPage.ID) and not WriteAdminFile;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = AdminPage.ID) and (Length(AdminPage.Values[1]) < 8) then
  begin
    MsgBox('The password needs at least 8 characters.', mbError, MB_OK);
    Result := False;
  end;
end;
#endif

function IsServerInstalled: Boolean;
begin
  Result := FileExists(ExpandConstant('{app}\server\ict-server.exe'));
end;

function JsonEscape(S: String): String;
begin
  StringChangeEx(S, '\', '\\', True);
  StringChangeEx(S, '"', '\"', True);
  Result := S;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  DataDir: String;
#ifndef StudentOnly
  ResetJson: String;
#endif
  ResultCode: Integer;
begin
  // ssInstall runs before files are copied and before [Run], so the service sees these files on first start.
  if CurStep = ssInstall then
  begin
    // On upgrade, stop the running service before its files are replaced.
    if IsServer and IsServerInstalled then
      Exec(ExpandConstant('{app}\server\ict-server.exe'), 'stop', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

    // The app reads this to skip its own "What is this device?" screen.
    ForceDirectories(ExpandConstant('{app}'));
    SaveStringToFile(ExpandConstant('{app}\install-role.txt'), RoleId, False);

#ifndef StudentOnly
    // One-time file: the server acts on it at its next start and deletes it.
    // New school: it creates the first Super Admin. Existing school: only with /AdminPassword=,
    // and then "reset" tells the server to set that password on purpose.
    if WriteAdminFile then
    begin
      DataDir := ExpandConstant('{commonappdata}\ICT App\server');
      ForceDirectories(DataDir);
      if HasSchoolData then ResetJson := 'true' else ResetJson := 'false';
      SaveStringToFile(DataDir + '\bootstrap-admin.json',
        '{"username":"' + JsonEscape(AdminPage.Values[0]) + '","password":"' + JsonEscape(AdminPage.Values[1]) +
        '","reset":' + ResetJson + '}', False);
    end;
#endif
  end;
end;
