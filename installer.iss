; Installs for the current user only, so no administrator rights are needed. Built by build.ps1.
#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif

#ifndef Mutex
  #define Mutex "HeartOverlay.SingleInstance"
#endif

[Setup]
AppId={{6E0B5C0D-6A53-4B7C-9C1B-2D1F7B8E4A31}
AppName=Heart Overlay
AppVersion={#AppVersion}
AppPublisher=Heart Overlay
AppComments=This product isn't affiliated with or endorsed by Grinding Gear Games in any way.
DefaultDirName={localappdata}\Programs\Heart Overlay
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19041
OutputDir=release
OutputBaseFilename=HeartOverlay-{#AppVersion}-setup
SetupIconFile=app\heart.ico
UninstallDisplayIcon={app}\HeartOverlay.exe
Compression=lzma2
SolidCompression=yes
WizardStyle=modern

[Tasks]
Name: desktopicon; Description: "Create a desktop icon"

[Files]
Source: "release\HeartOverlay\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{userprograms}\Heart Overlay"; Filename: "{app}\HeartOverlay.exe"
Name: "{userdesktop}\Heart Overlay"; Filename: "{app}\HeartOverlay.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\HeartOverlay.exe"; Description: "Start Heart Overlay"; Flags: nowait postinstall skipifsilent
Filename: "{app}\HeartOverlay.exe"; Parameters: "--updated"; Check: IsUpdate; Flags: nowait

[Code]
var
  Done: Boolean;

{ The overlay starts its own update with /UPDATE and then ends. }
function IsUpdate: Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/UPDATE') = 0 then
      Result := True;
end;

{ Files of a running overlay cannot be replaced. }
function OverlayClosed: Boolean;
var
  I: Integer;
begin
  I := 0;
  while IsUpdate and CheckForMutexes('{#Mutex}') and (I < 200) do
  begin
    Sleep(200);
    I := I + 1;
  end;
  while CheckForMutexes('{#Mutex}') do
    if SuppressibleMsgBox('Heart Overlay is running. Please close it first: right-click its icon next to the clock and choose Exit.', mbError, MB_OKCANCEL, IDCANCEL) <> IDOK then
    begin
      Result := False;
      Exit;
    end;
  if IsUpdate then
    Sleep(1000);
  Result := True;
end;

function InitializeSetup: Boolean;
begin
  Result := OverlayClosed;
end;

function InitializeUninstall: Boolean;
begin
  Result := OverlayClosed;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
    Done := True;
end;

{ After a failed update the overlay comes back as it was. }
procedure DeinitializeSetup;
var
  Code: Integer;
  Old: String;
begin
  Old := ExpandConstant('{param:DIR|}') + '\HeartOverlay.exe';
  if IsUpdate and not Done and FileExists(Old) then
    Exec(Old, '', '', SW_SHOWNORMAL, ewNoWait, Code);
end;
