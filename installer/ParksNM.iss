#ifndef Role
  #define Role "client"
#endif
#ifndef AppVersion
  #define AppVersion "3.5.0"
#endif
#ifndef RepoRoot
  #define RepoRoot ".."
#endif
#ifndef SrcDir
  #if Role == "client"
    #define SrcDir "..\dist\onedir\ParksNM-Client"
  #elif Role == "server"
    #define SrcDir "..\dist\onedir\ParksNM-Server"
  #else
    #define SrcDir "..\dist\onedir\ParksNM"
  #endif
#endif
#ifndef OutDir
  #define OutDir "..\dist\installers"
#endif
#ifndef WebView2Setup
  #define WebView2Setup "..\installer\redist\MicrosoftEdgeWebview2Setup.exe"
#endif
#ifndef DefaultPrimaryServerUrl
  #define DefaultPrimaryServerUrl ""
#endif
#ifndef DefaultAdminUrl
  #define DefaultAdminUrl ""
#endif
#ifndef DefaultAdminHost
  #define DefaultAdminHost ""
#endif
#ifndef DefaultAdminIp
  #define DefaultAdminIp ""
#endif
#ifndef DefaultAdminMac
  #define DefaultAdminMac ""
#endif

#if Role == "client"
  #define AppIdGuid "{C4A7E2D8-5B12-4A93-9C4D-1029384756A2}"
  #define AppDisplayName "ParksNM Client"
  #define ExeName "ParksNM-Client.exe"
  #define DefaultInstallDir "{localappdata}\Programs\ParksNM Client"
  #define OutputBase "ParksNM-Client-Setup-" + AppVersion
#elif Role == "server"
  #define AppIdGuid "{C4A7E2D8-5B12-4A93-9C4D-1029384756A1}"
  #define AppDisplayName "ParksNM Server"
  #define ExeName "ParksNM-Server.exe"
  #define DefaultInstallDir "{autopf}\ParksNM Server"
  #define OutputBase "ParksNM-Server-Setup-" + AppVersion
#else
  #define AppIdGuid "{C4A7E2D8-5B12-4A93-9C4D-1029384756A3}"
  #define AppDisplayName "ParksNM Admin"
  #define ExeName "ParksNM.exe"
  #define DefaultInstallDir "{autopf}\ParksNM"
  #define OutputBase "ParksNM-Admin-Setup-" + AppVersion
#endif

[Setup]
#if Role == "client"
AppId={{#AppIdGuid}
PrivilegesRequired=lowest
DisableDirPage=yes
DisableProgramGroupPage=yes
#elif Role == "server"
AppId={{#AppIdGuid}
PrivilegesRequired=admin
#else
AppId={{#AppIdGuid}
PrivilegesRequired=admin
#endif
AppName={#AppDisplayName}
AppVersion={#AppVersion}
AppVerName={#AppDisplayName} {#AppVersion}
AppPublisher=example-isp Telecom / ParksNM
VersionInfoVersion={#AppVersion}.0
VersionInfoProductVersion={#AppVersion}.0
VersionInfoProductTextVersion={#AppVersion}
VersionInfoCompany=example-isp Telecom / ParksNM
VersionInfoDescription={#AppDisplayName} Setup
DefaultDirName={#DefaultInstallDir}
DefaultGroupName=ParksNM
AllowNoIcons=yes
OutputDir={#OutDir}
OutputBaseFilename={#OutputBase}
SetupIconFile={#RepoRoot}\assets\parksnm.ico
UninstallDisplayIcon={app}\parksnm.ico
UninstallDisplayName={#AppDisplayName}
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=force
CloseApplicationsFilter=*.exe,*.dll,node.exe
RestartApplications=no
DisableWelcomePage=no

[Languages]
Name: "brazilianportuguese"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Tasks]
Name: "desktopicon"; Description: "Criar atalho na Área de Trabalho"; GroupDescription: "Atalhos:"; Flags: checkedonce
#if Role == "server"
Name: "autostart"; Description: "Iniciar ParksNM Server automaticamente com o Windows (segundo plano)"; GroupDescription: "Inicialização:"; Flags: checkedonce
#endif

[InstallDelete]
Type: filesandordirs; Name: "{app}\_internal\web\dist"
Type: files; Name: "{app}\_internal\VERSION"
Type: files; Name: "{app}\ParksNM-Server.exe.old"
Type: files; Name: "{app}\ParksNM-Client.exe.old"
Type: files; Name: "{app}\ParksNM.exe.old"

[Files]
Source: "{#SrcDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#RepoRoot}\assets\parksnm.ico"; DestDir: "{app}"; Flags: ignoreversion
#if Role != "server"
  #ifexist WebView2Setup
Source: "{#WebView2Setup}"; DestDir: "{tmp}"; Flags: deleteafterinstall; Check: NeedsWebView2
  #endif
#endif

[Icons]
Name: "{autoprograms}\ParksNM\{#AppDisplayName}"; Filename: "{app}\{#ExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\parksnm.ico"
Name: "{autodesktop}\{#AppDisplayName}"; Filename: "{app}\{#ExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\parksnm.ico"; Tasks: desktopicon
#if Role == "server"
Name: "{autoprograms}\ParksNM\ParksNM Server (Segundo Plano)"; Filename: "{app}\{#ExeName}"; Parameters: "--headless"; WorkingDir: "{app}"; IconFilename: "{app}\parksnm.ico"
#endif

#if Role == "server"
[Registry]
Root: HKLM; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "ParksNMServer"; ValueData: """{app}\{#ExeName}"" --headless"; Tasks: autostart; Flags: uninsdeletevalue
#endif

[Run]
#if Role != "server"
  #ifexist WebView2Setup
Filename: "{tmp}\MicrosoftEdgeWebview2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "Instalando Microsoft Edge WebView2 Runtime..."; Flags: waituntilterminated runhidden; Check: NeedsWebView2
  #endif
#endif
#if Role != "client"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""ParksNM {#Role} LAN (TCP 18200)"""; Flags: runhidden waituntilterminated
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""ParksNM {#Role} Discovery (UDP 18201)"""; Flags: runhidden waituntilterminated
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""ParksNM {#Role} LAN (TCP 18200)"" dir=in action=allow protocol=TCP localport=18200 profile=any"; Flags: runhidden waituntilterminated
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""ParksNM {#Role} Discovery (UDP 18201)"" dir=in action=allow protocol=UDP localport=18201 profile=any"; Flags: runhidden waituntilterminated
#endif
#if Role == "client"
Filename: "{app}\{#ExeName}"; Description: "Abrir {#AppDisplayName} agora"; Flags: nowait postinstall skipifsilent
Filename: "{app}\{#ExeName}"; Flags: nowait; Check: ShouldLaunchAfterSilent
#elif Role == "server"
Filename: "{app}\{#ExeName}"; Description: "Abrir {#AppDisplayName} agora"; Flags: nowait postinstall skipifsilent runasoriginaluser
Filename: "{app}\{#ExeName}"; Parameters: "--headless"; Flags: nowait; Check: ShouldLaunchAfterSilentHeadless
Filename: "{app}\{#ExeName}"; Flags: nowait runasoriginaluser; Check: ShouldLaunchAfterSilentGui
#else
Filename: "{app}\{#ExeName}"; Description: "Abrir {#AppDisplayName} agora"; Flags: nowait postinstall skipifsilent runasoriginaluser
Filename: "{app}\{#ExeName}"; Flags: nowait runasoriginaluser; Check: ShouldLaunchAfterSilent
#endif

[UninstallDelete]
Type: files; Name: "{app}\role.txt"
Type: files; Name: "{app}\cluster.json"
Type: files; Name: "{app}\parksnm.ico"

[Code]
procedure SHChangeNotify(wEventId: Integer; uFlags: Cardinal; dwItem1, dwItem2: Integer);
  external 'SHChangeNotify@shell32.dll stdcall';

#if Role == "client"
var
  ServerPage: TInputQueryWizardPage;
#endif

function HasWebView2Key(RootKey: Integer; const SubKey: string): Boolean;
var
  Val: string;
begin
  Result := RegQueryStringValue(RootKey, SubKey, 'pv', Val) and (Trim(Val) <> '') and (Trim(Val) <> '0.0.0.0');
end;

function IsWebView2Installed(): Boolean;
var
  GuidKey: string;
begin
  GuidKey := 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  Result :=
    HasWebView2Key(HKEY_LOCAL_MACHINE, 'SOFTWARE\WOW6432Node\' + GuidKey) or
    HasWebView2Key(HKEY_LOCAL_MACHINE, 'SOFTWARE\' + GuidKey) or
    HasWebView2Key(HKEY_CURRENT_USER, 'Software\' + GuidKey);
end;

function NeedsWebView2(): Boolean;
begin
  Result := not IsWebView2Installed();
end;

function ShouldLaunchAfterSilent(): Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do begin
    if CompareText(ParamStr(I), '/LAUNCHAFTER') = 0 then begin
      Result := True;
      Exit;
    end;
  end;
end;

function HasHeadlessParam(): Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do begin
    if CompareText(ParamStr(I), '/HEADLESS') = 0 then begin
      Result := True;
      Exit;
    end;
  end;
end;

function ShouldLaunchAfterSilentHeadless(): Boolean;
begin
  Result := ShouldLaunchAfterSilent() and HasHeadlessParam();
end;

function ShouldLaunchAfterSilentGui(): Boolean;
begin
  Result := ShouldLaunchAfterSilent() and (not HasHeadlessParam());
end;

function IsUpgrade(): Boolean;
var
  UninstKey: string;
begin
  UninstKey := 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#AppIdGuid}_is1';
#if Role == "client"
  Result := RegKeyExists(HKEY_CURRENT_USER, UninstKey) or FileExists(ExpandConstant('{localappdata}\Programs\ParksNM Client\{#ExeName}'));
#else
  Result := RegKeyExists(HKEY_LOCAL_MACHINE, UninstKey) or FileExists(ExpandConstant('{#DefaultInstallDir}\{#ExeName}'));
#endif
end;

function ShouldSkipPage(PageID: Integer): Boolean;
#if Role == "client"
var
  TargetDir: string;
#endif
begin
  Result := False;
  if IsUpgrade() then begin
    if (PageID = wpSelectDir) or (PageID = wpSelectProgramGroup) or (PageID = wpSelectTasks) then begin
      Result := True;
      Exit;
    end;
#if Role == "client"
    TargetDir := '';
    try
      TargetDir := WizardDirValue();
    except
      TargetDir := '';
    end;
    if TargetDir = '' then
      TargetDir := ExpandConstant('{localappdata}\Programs\ParksNM Client');
    if (ServerPage <> nil) and (PageID = ServerPage.ID) and FileExists(AddBackslash(TargetDir) + 'cluster.json') then begin
      Result := True;
      Exit;
    end;
#endif
  end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = wpWelcome then begin
    if IsUpgrade() then begin
      WizardForm.WelcomeLabel1.Caption := 'Atualizar {#AppDisplayName} para v{#AppVersion}';
      WizardForm.WelcomeLabel2.Caption :=
        'Uma instalação existente do {#AppDisplayName} foi detectada neste computador.'#13#10#13#10 +
        'Clique em Avançar para atualizar automaticamente para a versão {#AppVersion}, preservando seu login SSH pessoal, tema e configurações.';
    end else begin
      WizardForm.WelcomeLabel1.Caption := 'Instalar {#AppDisplayName} v{#AppVersion}';
      WizardForm.WelcomeLabel2.Caption :=
        'Assistente rápido para instalação do zero do {#AppDisplayName} {#AppVersion}.'#13#10#13#10 +
        'Clique em Avançar para concluir a instalação em poucos segundos (com descoberta automática do Servidor na rede local).';
    end;
  end;
end;

function EscapeJsonString(const S: string): string;
var
  Res: string;
begin
  Res := S;
  StringChangeEx(Res, '\', '\\', True);
  StringChangeEx(Res, '"', '\"', True);
  Result := Res;
end;

function ProbeParksServer(const BaseUrl: string): Boolean;
var
  Http: Variant;
  Url, Body: string;
begin
  Result := False;
  Url := Trim(BaseUrl);
  if Url = '' then Exit;
  if Copy(Url, Length(Url), 1) = '/' then
    Delete(Url, Length(Url), 1);
  try
    Http := CreateOleObject('WinHttp.WinHttpRequest.5.1');
    Http.SetTimeouts(1000, 1200, 1200, 1200);
    Http.Open('GET', Url + '/api/health', False);
    Http.Send();
    if Http.Status = 200 then begin
      Body := String(Http.ResponseText);
      if Pos('ParksNM', Body) > 0 then
        Result := True;
    end;
  except
    Result := False;
  end;
end;

procedure InitializeWizard();
#if Role == "client"
var
  ParamUrl, DefaultSrv, DefaultAdm, SubText: string;
#endif
begin
#if Role == "client"
  DefaultSrv := '{#DefaultPrimaryServerUrl}';
  DefaultAdm := '{#DefaultAdminUrl}';
  ParamUrl := Trim(ExpandConstant('{param:SERVERURL|}'));
  if ParamUrl = '' then begin
    if (DefaultSrv <> '') and ProbeParksServer(DefaultSrv) then begin
      ParamUrl := DefaultSrv;
      SubText := 'Servidor Central ONLINE detectado automaticamente (' + DefaultSrv + '). Clique em Avançar para concluir com todas as OLTs sincronizadas.';
    end else if (DefaultAdm <> '') and ProbeParksServer(DefaultAdm) then begin
      ParamUrl := DefaultAdm;
      SubText := 'Servidor principal indisponível; PC Admin Failover ONLINE detectado (' + DefaultAdm + ').';
    end else if DefaultSrv <> '' then begin
      ParamUrl := DefaultSrv;
      SubText := 'Pré-configurado com o Servidor Central (' + DefaultSrv + ') e failover Admin (' + DefaultAdm + ').';
    end else begin
      SubText := 'Deixe em branco para descobrir automaticamente o ParksNM Server na rede local.';
    end;
  end else begin
    SubText := 'Servidor informado por parâmetro de instalação: ' + ParamUrl;
  end;
  ServerPage := CreateInputQueryPage(
    wpWelcome,
    'Conexão com o Servidor ParksNM',
    'Descoberta automática de servidor e OLTs configurada',
    SubText
  );
  ServerPage.Add('Endereço IP ou URL do Servidor Principal:', False);
  ServerPage.Values[0] := ParamUrl;
#endif
end;

procedure CleanupLegacyMsiInRoot(RootKey: Integer; const BaseSubKey: string; const DisplayNameMatch: string);
var
  Names: TArrayOfString;
  I, ResultCode: Integer;
  SubKey, DispName, UninstStr, ProdCode: string;
  P1, P2: Integer;
begin
  if not RegGetSubkeyNames(RootKey, BaseSubKey, Names) then
    Exit;
  for I := 0 to GetArrayLength(Names) - 1 do begin
    SubKey := BaseSubKey + '\' + Names[I];
    if RegQueryStringValue(RootKey, SubKey, 'DisplayName', DispName) and
       RegQueryStringValue(RootKey, SubKey, 'UninstallString', UninstStr) then begin
      if (CompareText(Trim(DispName), DisplayNameMatch) = 0) and
         (Pos('msiexec', Lowercase(UninstStr)) > 0) then begin
        P1 := Pos('{', Names[I]);
        P2 := Pos('}', Names[I]);
        if (P1 > 0) and (P2 > P1) then begin
          ProdCode := Copy(Names[I], P1, P2 - P1 + 1);
          Exec(ExpandConstant('{sys}\msiexec.exe'), '/x ' + ProdCode + ' /qn /norestart', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
        end;
      end;
    end;
  end;
end;

procedure CleanupLegacyMsiIfAny(const DisplayNameMatch: string);
begin
  CleanupLegacyMsiInRoot(HKEY_LOCAL_MACHINE, 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', DisplayNameMatch);
  CleanupLegacyMsiInRoot(HKEY_LOCAL_MACHINE, 'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall', DisplayNameMatch);
  CleanupLegacyMsiInRoot(HKEY_CURRENT_USER, 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', DisplayNameMatch);
end;

function PrepareToInstall(var NeedsRestart: Boolean): string;
var
  ResultCode: Integer;
  AppDirEscaped, RoleEscaped, PsCmd: string;
begin
  Result := '';
  AppDirEscaped := ExpandConstant('{app}');
  StringChangeEx(AppDirEscaped, '''', '''''', True);
  RoleEscaped := 'webview2-{#Role}';
  PsCmd := '-NoProfile -NonInteractive -WindowStyle Hidden -Command "' +
    '$p=''' + AppDirEscaped + '''; $pSlash=$p.TrimEnd(''\'',''/'')+''\''; $w=''' + RoleEscaped + '''; $anc=@{}; $cur=$PID; ' +
    'for($i=0;$i -lt 12 -and $cur;$i++){ $anc[$cur]=$true; $pr=Get-CimInstance Win32_Process -Filter ''ProcessId=''+$cur -ErrorAction SilentlyContinue; $cur=if($pr){$pr.ParentProcessId}else{$null} }; ' +
    'function Get-Locks { Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { ' +
      '-not $anc.ContainsKey([int]$_.ProcessId) -and ( ' +
        '(($_.Name -ieq ''{#ExeName}'' -or $_.Name -ieq ''node.exe'') -and $_.ExecutablePath -and $_.ExecutablePath.StartsWith($pSlash,[System.StringComparison]::OrdinalIgnoreCase)) -or ' +
        '($_.Name -ieq ''msedgewebview2.exe'' -and $_.CommandLine -and $_.CommandLine.IndexOf($w,[System.StringComparison]::OrdinalIgnoreCase) -ge 0) ' +
      ') } }; ' +
    '$hits = @(Get-Locks); ' +
    'foreach($h in $hits){ try{ Stop-Process -Id $h.ProcessId -Force -ErrorAction SilentlyContinue }catch{} }; ' +
    'for($step=0; $step -lt 40; $step++){ if(@(Get-Locks).Count -eq 0){ break }; Start-Sleep -Milliseconds 200; if(($step % 10) -eq 9){ foreach($h in @(Get-Locks)){ try{ Stop-Process -Id $h.ProcessId -Force -ErrorAction SilentlyContinue }catch{} } } }"';
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), PsCmd, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

#if Role == "client"
  CleanupLegacyMsiIfAny('ParksNM Client');
#elif Role == "admin"
  CleanupLegacyMsiIfAny('ParksNM');
#elif Role == "server"
  CleanupLegacyMsiIfAny('ParksNM Server');
#endif
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  AppDir, RolePath, ClusterPath, ServerUrl, JsonStr: string;
begin
  if CurStep <> ssPostInstall then
    Exit;

  AppDir := ExpandConstant('{app}');
  RolePath := AppDir + '\role.txt';
  SaveStringToFile(RolePath, '{#Role}', False);

  if FileExists(AppDir + '\role-server.txt') then DeleteFile(AppDir + '\role-server.txt');
  if FileExists(AppDir + '\role-client.txt') then DeleteFile(AppDir + '\role-client.txt');
  if FileExists(AppDir + '\role-admin.txt') then DeleteFile(AppDir + '\role-admin.txt');

  ServerUrl := Trim(ExpandConstant('{param:SERVERURL|}'));
#if Role == "client"
  if (ServerUrl = '') and (ServerPage <> nil) then
    ServerUrl := Trim(ServerPage.Values[0]);
#endif
  if ServerUrl = '' then
    ServerUrl := '{#DefaultPrimaryServerUrl}';

  ClusterPath := AppDir + '\cluster.json';
  if (not FileExists(ClusterPath)) or (ServerUrl <> '') then begin
    JsonStr :=
      '{'#13#10 +
      '  "primaryServerUrl": "' + EscapeJsonString(ServerUrl) + '",'#13#10 +
      '  "adminUrl": "' + EscapeJsonString('{#DefaultAdminUrl}') + '",'#13#10 +
      '  "adminHost": "' + EscapeJsonString('{#DefaultAdminHost}') + '",'#13#10 +
      '  "adminIp": "' + EscapeJsonString('{#DefaultAdminIp}') + '",'#13#10 +
      '  "adminMac": "' + EscapeJsonString('{#DefaultAdminMac}') + '"'#13#10 +
      '}'#13#10;
    SaveStringToFile(ClusterPath, JsonStr, False);
  end;

  if FileExists(ExpandConstant('{commondesktop}\ParksNM Server.lnk')) and
     FileExists('C:\Program Files\ParksNM Server\role-server.txt') then begin
    DeleteFile(ExpandConstant('{commondesktop}\ParksNM Server.lnk'));
  end;

  SHChangeNotify($08000000, $0000, 0, 0);
end;
