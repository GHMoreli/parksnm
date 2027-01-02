$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$WixExe = Join-Path $env:USERPROFILE '.dotnet\tools\wix.exe'
if (-not (Test-Path $WixExe)) {
  $cmd = Get-Command wix -ErrorAction SilentlyContinue
  if ($cmd) { $WixExe = $cmd.Source }
}
if (-not (Test-Path $WixExe)) {
  throw "WiX v5 CLI não encontrado. Instale com: dotnet tool install --global wix --add-source https://api.nuget.org/v3/index.json"
}

$WxsPath = Join-Path $Root 'installer\ParksNM.wxs'
$IconPath = Join-Path $Root 'assets\parksnm.ico'
$MsiDir = Join-Path $Root 'dist\msi'
$TmpDir = Join-Path $Root 'build\msi-tmp'
New-Item -ItemType Directory -Force -Path $MsiDir | Out-Null
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

# Remove versões antigas/wixpdb da pasta final de distribuição MSI
Get-ChildItem $MsiDir -Include '*.msi','*.wixpdb' -Recurse -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

$Version = '2.6.0'

$Targets = @(
  @{
    Role = 'server'
    ProductName = 'ParksNM Server'
    ProductDescription = 'Servidor Central LAN 2.6.0 — Poller principal com cache compartilhado e firewall automático'
    InstallDirName = 'ParksNM Server'
    UpgradeCode = '{C4A7E2D8-5B12-4A93-9C4D-1029384756A1}'
    ExeSource = Join-Path $Root 'dist\ParksNM-Server.exe'
    OutMsi = Join-Path $MsiDir "ParksNM-Server-$Version-x64.msi"
  },
  @{
    Role = 'client'
    ProductName = 'ParksNM Client'
    ProductDescription = 'Cliente Desktop 2.6.0 — Conecta ao Servidor ou Admin failover com Modo Backup sob demanda offline'
    InstallDirName = 'ParksNM Client'
    UpgradeCode = '{C4A7E2D8-5B12-4A93-9C4D-1029384756A2}'
    ExeSource = Join-Path $Root 'dist\ParksNM-Client.exe'
    OutMsi = Join-Path $MsiDir "ParksNM-Client-$Version-x64.msi"
  },
  @{
    Role = 'admin'
    ProductName = 'ParksNM'
    ProductDescription = 'ParksNM Admin 2.6.0 — Standby quando Servidor ativo; assume failover LAN automaticamente se cair'
    InstallDirName = 'ParksNM'
    UpgradeCode = '{C4A7E2D8-5B12-4A93-9C4D-1029384756A3}'
    ExeSource = Join-Path $Root 'dist\ParksNM.exe'
    OutMsi = Join-Path $MsiDir "ParksNM-Admin-$Version-x64.msi"
  }
)

foreach ($t in $Targets) {
  if (-not (Test-Path $t.ExeSource)) {
    throw "Executável não encontrado: $($t.ExeSource)"
  }
  $roleFile = Join-Path $TmpDir ("role-" + $t.Role + ".txt")
  [System.IO.File]::WriteAllText($roleFile, $t.Role, [System.Text.Encoding]::ASCII)

  Write-Host "Compilando MSI [$($t.Role)] -> $($t.OutMsi)..."
  & $WixExe build $WxsPath `
    -arch x64 `
    -pdbtype none `
    -d "Role=$($t.Role)" `
    -d "ProductName=$($t.ProductName)" `
    -d "ProductDescription=$($t.ProductDescription)" `
    -d "ProductVersion=$Version" `
    -d "InstallDirName=$($t.InstallDirName)" `
    -d "UpgradeCode=$($t.UpgradeCode)" `
    -d "ExeSource=$($t.ExeSource)" `
    -d "RoleFileSource=$roleFile" `
    -d "IconPath=$IconPath" `
    -o $t.OutMsi

  if ($LASTEXITCODE -ne 0) {
    throw "Falha ao compilar MSI $($t.Role)"
  }
}

Get-ChildItem $MsiDir -Filter '*.wixpdb' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
Get-ChildItem $MsiDir | Format-Table Name, Length, LastWriteTime -AutoSize
Write-Output 'ALL_MSI_BUILT_OK'
