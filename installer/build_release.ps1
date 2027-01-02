param(
  [string]$Version = '',
  [switch]$SkipWeb,
  [switch]$SkipPyInstaller,
  [switch]$SkipAutoPublish,
  [switch]$RegenerateIcon,
  [string]$Changelog = '',
  [string]$PublishServerUrl = '',
  [int]$RolloutPercent = 100,
  [string]$SignCertPfx = $env:PARKSNM_SIGN_PFX,
  [string]$SignCertPassword = $env:PARKSNM_SIGN_PASSWORD,
  [string]$SignThumbprint = $env:PARKSNM_SIGN_THUMBPRINT,
  [string]$TimestampUrl = 'http://timestamp.digicert.com'
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$VersionFile = Join-Path $Root 'VERSION'
if (-not $Version) {
  if (Test-Path $VersionFile) {
    $Version = (Get-Content $VersionFile -Raw -Encoding UTF8).Trim()
  } else {
    $Version = '3.5.0'
  }
}
if ($Version -notmatch '^\d+\.\d+\.\d+') {
  throw "Versao invalida: $Version"
}

$PkgJson = Get-Content (Join-Path $Root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$WebPkgJson = Get-Content (Join-Path $Root 'web\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($PkgJson.version -ne $Version -or $WebPkgJson.version -ne $Version) {
  throw "Divergencia de versao: VERSION=$Version, package.json=$($PkgJson.version), web/package.json=$($WebPkgJson.version)"
}

function Find-Iscc {
  $candidates = @(
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
  )
  foreach ($c in $candidates) {
    if (Test-Path $c) { return $c }
  }
  $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  throw "Inno Setup 6 (ISCC.exe) nao encontrado."
}

$Iscc = Find-Iscc
$IssPath = Join-Path $Root 'installer\ParksNM.iss'
$RedistDir = Join-Path $Root 'installer\redist'
$Wv2Path = Join-Path $RedistDir 'MicrosoftEdgeWebview2Setup.exe'
$OnedirDist = Join-Path $Root 'dist\onedir'
$InstallersOut = Join-Path $Root 'dist\installers'
$ReleaseDir = Join-Path $Root "dist\RELEASE-$Version"

New-Item -ItemType Directory -Force -Path $RedistDir | Out-Null
New-Item -ItemType Directory -Force -Path $OnedirDist | Out-Null
New-Item -ItemType Directory -Force -Path $InstallersOut | Out-Null

# 1. WebView2 Evergreen Bootstrapper
if (-not (Test-Path $Wv2Path) -or (Get-Item $Wv2Path).Length -lt 500000) {
  Write-Host "Baixando WebView2 Evergreen Bootstrapper..."
  Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $Wv2Path -UseBasicParsing -TimeoutSec 45
}

Push-Location $Root
try {
  # 1b. Preservar icone original transparente (SHA-256 fixado) salvo quando -RegenerateIcon for passado
  $ExpectedIconHash = '6ECC471471F7E75BBAED04914818CDCFF4CB09310753BA41665350577B6D52EB'
  $IconPath = Join-Path $Root 'assets\parksnm.ico'
  if ($RegenerateIcon -or -not (Test-Path $IconPath)) {
    Write-Host "Gerando icones nativos e favicons..."
    python (Join-Path $Root 'installer\generate_icon.py')
    if ($LASTEXITCODE -ne 0) { throw "Falha ao gerar icones ($LASTEXITCODE)" }
  }
  $ActualIconHash = (Get-FileHash $IconPath -Algorithm SHA256).Hash.ToUpperInvariant()
  if (-not $RegenerateIcon -and $ActualIconHash -ne $ExpectedIconHash) {
    throw "Hash do icone assets\parksnm.ico divergente: esperado $ExpectedIconHash, atual $ActualIconHash (passe -RegenerateIcon apenas se intencional)"
  }
  Write-Host "Icone verificado (SHA256=$ActualIconHash)" -ForegroundColor DarkGray

  # 1c. Gerar BUILD_ID deterministico + Win32 VSVersionInfo para as 3 edicoes (FileVersion/ProductVersion)
  $BuildOutDir = Join-Path $Root 'build'
  New-Item -ItemType Directory -Force -Path $BuildOutDir | Out-Null
  $BuildStamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
  $BuildShort = [guid]::NewGuid().ToString('N').Substring(0, 8)
  $BuildId = "$BuildStamp-$BuildShort"
  [System.IO.File]::WriteAllText((Join-Path $BuildOutDir 'BUILD_ID'), "$BuildId`n", (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "Gerando recursos de versao PE Win32 ($Version | buildId=$BuildId)..."
  python (Join-Path $Root 'installer\file_version_info.py') --version $Version --out-dir $BuildOutDir
  if ($LASTEXITCODE -ne 0) { throw "Falha ao gerar file_version_info ($LASTEXITCODE)" }

  Write-Host "Sincronizando chave publica Ed25519 para assinatura de pacotes..."
  node (Join-Path $Root 'installer\release_signer.js') ensure-key | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Falha ao preparar par de chaves Ed25519 ($LASTEXITCODE)" }

  function Invoke-OptionalAuthenticodeSign([string]$FilePath) {
    if (-not $SignCertPfx -and -not $SignThumbprint) { return $false }
    $signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if (-not $signtool) {
      $sdkHits = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending
      if ($sdkHits) { $signtool = @{ Source = $sdkHits[0].FullName } }
    }
    if (-not $signtool) {
      Write-Warning "signtool.exe nao encontrado; pulando assinatura de $FilePath"
      return $false
    }
    $stArgs = @('sign', '/fd', 'SHA256', '/td', 'SHA256', '/tr', $TimestampUrl)
    if ($SignCertPfx -and (Test-Path $SignCertPfx)) {
      $stArgs += @('/f', $SignCertPfx)
      if ($SignCertPassword) { $stArgs += @('/p', $SignCertPassword) }
    } elseif ($SignThumbprint) {
      $stArgs += @('/sha1', $SignThumbprint)
    } else {
      return $false
    }
    $stArgs += $FilePath
    & $signtool.Source @stArgs
    if ($LASTEXITCODE -ne 0) { throw "Falha ao assinar Authenticode: $FilePath ($LASTEXITCODE)" }
    return $true
  }

  # 2. Frontend & Node Backend Bundle
  $CorpPrimaryUrl = ''
  $CorpAdminUrl = ''
  $CorpAdminHost = ''
  $CorpAdminIp = ''
  $CorpAdminMac = ''
  $CorpJsonOut = Join-Path $BuildOutDir 'corporate_defaults.json'
  if (Test-Path (Join-Path $Root 'server\corporateDefaults.js')) {
    $corpRaw = node -e "const d=require('./server/corporateDefaults.js'); process.stdout.write(JSON.stringify(d||{}));"
    if ($LASTEXITCODE -eq 0 -and $corpRaw) {
      $corpObj = $corpRaw | ConvertFrom-Json
      if ($corpObj.isCorporateBuild) {
        [System.IO.File]::WriteAllText($CorpJsonOut, $corpRaw, (New-Object System.Text.UTF8Encoding($false)))
        $CorpPrimaryUrl = [string]$corpObj.primaryServerUrl
        $CorpAdminUrl = [string]$corpObj.adminUrl
        $CorpAdminHost = [string]$corpObj.adminHost
        $CorpAdminIp = [string]$corpObj.adminIp
        $CorpAdminMac = [string]$corpObj.adminMac
        Write-Host "Defaults corporativos carregados (primary=$CorpPrimaryUrl, olts=$($corpObj.seedOlts.Count))."
      } else {
        Remove-Item -Force $CorpJsonOut -ErrorAction SilentlyContinue
      }
    }
  } else {
    Remove-Item -Force $CorpJsonOut -ErrorAction SilentlyContinue
  }

  if (-not $SkipWeb) {
    Write-Host "Compilando frontend Web ($Version)..."
    npm --prefix web run build
    if ($LASTEXITCODE -ne 0) { throw "Falha no npm --prefix web run build ($LASTEXITCODE)" }

    Write-Host "Gerando bundle backend server.cjs..."
    npx --yes esbuild server/index.js --bundle --platform=node --target=node20 --outfile=build/server.cjs --external:cpu-features --external:node:sqlite --external:*.node
    if ($LASTEXITCODE -ne 0) { throw "Falha no esbuild server ($LASTEXITCODE)" }

    Write-Host "Gerando bundle CLI parksnm-ctl.cjs..."
    npx --yes esbuild server/parksnm-ctl.js --bundle --platform=node --target=node20 --outfile=build/parksnm-ctl.cjs --external:node:sqlite --external:*.node
    if ($LASTEXITCODE -ne 0) { throw "Falha no esbuild parksnm-ctl ($LASTEXITCODE)" }
  }

  # 3. PyInstaller --onedir (3 edicoes sem UPX)
  if (-not $SkipPyInstaller) {
    foreach ($spec in @('ParksNM-Client.spec', 'ParksNM.spec', 'ParksNM-Server.spec')) {
      Write-Host "Empacotando PyInstaller --onedir [$spec]..."
      python -m PyInstaller --distpath $OnedirDist --noconfirm (Join-Path $Root $spec)
      if ($LASTEXITCODE -ne 0) { throw "Falha no PyInstaller ($spec)" }
    }
    foreach ($exeRel in @('ParksNM-Client\ParksNM-Client.exe', 'ParksNM\ParksNM.exe', 'ParksNM-Server\ParksNM-Server.exe')) {
      $exeFull = Join-Path $OnedirDist $exeRel
      if (Test-Path $exeFull) { [void](Invoke-OptionalAuthenticodeSign $exeFull) }
    }
  } else {
    foreach ($d in @('ParksNM-Client', 'ParksNM', 'ParksNM-Server')) {
      $bundledVer = Join-Path (Join-Path $OnedirDist $d) '_internal\VERSION'
      if (Test-Path $bundledVer) {
        $bv = (Get-Content $bundledVer -Raw -Encoding UTF8).Trim()
        if ($bv -ne $Version) {
          throw "SkipPyInstaller ativo mas $bundledVer=$bv != $Version"
        }
      }
      Copy-Item -Force (Join-Path $BuildOutDir 'BUILD_ID') (Join-Path (Join-Path $OnedirDist $d) '_internal\BUILD_ID') -ErrorAction SilentlyContinue
    }
  }
} finally {
  Pop-Location
}

# 4. Compilar 3 instaladores Inno Setup 6
Get-ChildItem $InstallersOut -Filter 'ParksNM-*-Setup-*.exe' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

$Roles = @(
  @{ Role = 'client'; Src = (Join-Path $OnedirDist 'ParksNM-Client'); Exe = 'ParksNM-Client.exe'; OutName = "ParksNM-Client-Setup-$Version.exe" },
  @{ Role = 'admin';  Src = (Join-Path $OnedirDist 'ParksNM');        Exe = 'ParksNM.exe';        OutName = "ParksNM-Admin-Setup-$Version.exe"  },
  @{ Role = 'server'; Src = (Join-Path $OnedirDist 'ParksNM-Server'); Exe = 'ParksNM-Server.exe'; OutName = "ParksNM-Server-Setup-$Version.exe" }
)

foreach ($r in $Roles) {
  if (-not (Test-Path (Join-Path $r.Src $r.Exe))) {
    throw "Executavel onedir nao encontrado: $(Join-Path $r.Src $r.Exe)"
  }
  Write-Host "Compilando instalador Inno Setup [$($r.Role)]..."
  & $Iscc `
    "/DRole=$($r.Role)" `
    "/DAppVersion=$Version" `
    "/DRepoRoot=$Root" `
    "/DSrcDir=$($r.Src)" `
    "/DOutDir=$InstallersOut" `
    "/DWebView2Setup=$Wv2Path" `
    "/DDefaultPrimaryServerUrl=$CorpPrimaryUrl" `
    "/DDefaultAdminUrl=$CorpAdminUrl" `
    "/DDefaultAdminHost=$CorpAdminHost" `
    "/DDefaultAdminIp=$CorpAdminIp" `
    "/DDefaultAdminMac=$CorpAdminMac" `
    $IssPath
  if ($LASTEXITCODE -ne 0) { throw "Falha ao compilar Inno Setup ($($r.Role))" }
}

# 5. Pacotes Linux
Write-Host "Gerando pacotes Linux ($Version)..."
& (Join-Path $Root 'installer\build_linux.ps1') -Version $Version
if ($LASTEXITCODE -ne 0) { throw "Falha ao gerar pacotes Linux" }

# 6. Montar pasta final RELEASE-$Version
if (Test-Path $ReleaseDir) { Remove-Item -Recurse -Force $ReleaseDir }
$WinOut = Join-Path $ReleaseDir 'Windows'
$LinOut = Join-Path $ReleaseDir 'Linux'
New-Item -ItemType Directory -Force -Path $WinOut, $LinOut | Out-Null

$Artifacts = @(
  @{ Key = 'client-win';   Src = (Join-Path $InstallersOut "ParksNM-Client-Setup-$Version.exe");          Dst = (Join-Path $WinOut "ParksNM-Client-Setup-$Version.exe") },
  @{ Key = 'admin-win';    Src = (Join-Path $InstallersOut "ParksNM-Admin-Setup-$Version.exe");           Dst = (Join-Path $WinOut "ParksNM-Admin-Setup-$Version.exe") },
  @{ Key = 'server-win';   Src = (Join-Path $InstallersOut "ParksNM-Server-Setup-$Version.exe");          Dst = (Join-Path $WinOut "ParksNM-Server-Setup-$Version.exe") },
  @{ Key = 'client-linux'; Src = (Join-Path $Root "dist\linux\parksnm-client-linux-$Version.tar.gz");    Dst = (Join-Path $LinOut "parksnm-client-linux-$Version.tar.gz") },
  @{ Key = 'server-linux'; Src = (Join-Path $Root "dist\linux\parksnm-server-linux-$Version.tar.gz");    Dst = (Join-Path $LinOut "parksnm-server-linux-$Version.tar.gz") }
)

foreach ($a in $Artifacts) {
  if (-not (Test-Path $a.Src)) { throw "Artefato ausente: $($a.Src)" }
  Copy-Item -Force $a.Src $a.Dst
}

$SignedAssets = @{}
foreach ($a in $Artifacts) {
  if ($a.Dst.EndsWith('.exe') -and ($SignCertPfx -or $SignThumbprint)) {
    $signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if (-not $signtool) {
      $sdkHits = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending
      if ($sdkHits) { $signtool = @{ Source = $sdkHits[0].FullName } }
    }
    if ($signtool) {
      $stArgs = @('sign', '/fd', 'SHA256', '/td', 'SHA256', '/tr', $TimestampUrl)
      if ($SignCertPfx -and (Test-Path $SignCertPfx)) {
        $stArgs += @('/f', $SignCertPfx)
        if ($SignCertPassword) { $stArgs += @('/p', $SignCertPassword) }
      } elseif ($SignThumbprint) {
        $stArgs += @('/sha1', $SignThumbprint)
      }
      $stArgs += $a.Dst
      & $signtool.Source @stArgs
      if ($LASTEXITCODE -ne 0) { throw "Falha ao assinar instalador: $($a.Dst)" }
      $SignedAssets[$a.Key] = $true
    }
  }
}

$ShaLines = New-Object System.Collections.Generic.List[string]
$ManifestAssets = @{}

foreach ($a in $Artifacts) {
  $h = (Get-FileHash -Algorithm SHA256 $a.Dst).Hash.ToLowerInvariant()
  $len = (Get-Item $a.Dst).Length
  $rel = $a.Dst.Substring($ReleaseDir.Length + 1).Replace('\', '/')
  $ShaLines.Add("$h  $rel")
  $sigJsonRaw = node (Join-Path $Root 'installer\release_signer.js') sign-file --asset-key $a.Key --version $Version --file $a.Dst
  if ($LASTEXITCODE -ne 0) { throw "Falha ao assinar Ed25519: $($a.Dst)" }
  $sigObj = $sigJsonRaw | ConvertFrom-Json
  $ManifestAssets[$a.Key] = @{
    filename           = [System.IO.Path]::GetFileName($a.Dst)
    size               = $len
    sha256             = $h
    sigAlg             = [string]$sigObj.sigAlg
    signature          = [string]$sigObj.signature
    signed             = [bool]$sigObj.signed
    authenticodeSigned = [bool]($SignedAssets[$a.Key])
  }
}

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $ReleaseDir 'SHA256SUMS.txt'), ($ShaLines -join "`n") + "`n", $Utf8NoBom)

$Readme = @"
ParksNM $Version — VERSÃO FINAL (Projeto Encerrado • Open Source MIT)
====================================================================

AVISO IMPORTANTE:
  O projeto ParksNM foi finalizado oficialmente na versao $Version.
  Nao havera suporte tecnico posterior, correcoes nem novas versoes oficiais.
  O codigo-fonte completo e limpo (Client, Admin e Server) esta disponivel
  como open source (licenca MIT) em: https://github.com/GHMoreli/parksnm

1. INSTALACAO EM PC DO ZERO (WINDOWS):
   - Estacoes Client: execute Windows\ParksNM-Client-Setup-$Version.exe
     (nao exige senha de Administrador, verifica WebView2 automaticamente,
      conecta ao Servidor LAN ou PC Admin pareado e atualiza com assinatura Ed25519).
   - PC Admin (Failover): execute Windows\ParksNM-Admin-Setup-$Version.exe
     (abre portas TCP 18200 / UDP 18201 no Firewall e assume failover LAN).
   - Servidor Dedicado Windows: execute Windows\ParksNM-Server-Setup-$Version.exe

2. SERVIDOR LINUX (VM - requer Node >= 22.13 / Node 24 LTS com node:sqlite):
   tar -xzf parksnm-server-linux-$Version.tar.gz
   cd parksnm-server-linux-$Version && sudo bash install-systemd.sh

3. PORTAL WEB DE DOWNLOADS & REPOSITORIO:
   Acesse pelo navegador: https://<IP-SERVIDOR>:18200/downloads (ou http://<IP-SERVIDOR>:18200/downloads)
   - Download publico direto para o ParksNM Client.
   - Area tecnica protegida por senha criptografada scrypt (gera link com token temporario de 2h).
"@
[System.IO.File]::WriteAllText((Join-Path $ReleaseDir 'LEIA-ME-INSTALACAO.txt'), $Readme, $Utf8NoBom)

# 7. Popular repositorios locais (SEM tocar em config.json)
$PublishedAtUtc = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
$DefaultChangelog = if ($Changelog) { $Changelog } else { "ParksNM ${Version}: armazenamento local SQLite WAL + sync delta, correcao definitiva de timeout/VTY SSH nas estacoes Client, buildId unico + rollout canario + rollback 1-clique + pre-checagens, exportacoes CSV reais direto em Downloads, backup/diff de OLT, alarmes, janelas de manutencao e perfis de acesso." }
$HistoryEntries = @(
  [ordered]@{ version = $Version; buildId = $BuildId; mandatory = $true; publishedAt = $PublishedAtUtc; changelog = $DefaultChangelog },
  [ordered]@{ version = '3.4.0'; mandatory = $true; publishedAt = '2026-11-26T18:35:49.041Z'; changelog = 'Ciclo de atualizacao idempotente com escape WMI fora de Job Object, CloseApplications=yes + espera de locks, limpeza de assets antigos, relancamento garantido, versao PE Win32 sincronizada, Splash imediato, instancia unica, sessao SSH 1:1 para Client e telemetria forense rotativa.' },
  [ordered]@{ version = '3.3.0'; mandatory = $true; publishedAt = '2026-11-26T14:00:00.000Z'; changelog = 'Login persistente entre versoes (WebView2 storage fixo + DPAPI por edicao + flush sincrono de sessions.enc), manutencao em massa de padroes para Admin/Server, auto-update desacoplado e instalador inteligente.' },
  [ordered]@{ version = '3.2.1'; mandatory = $true; publishedAt = '2026-11-26T12:34:07.157Z'; changelog = 'Correcao definitiva de timeout SSH nas estacoes Client (deteccao de prompt > sem privilegio e sequencias ANSI nas OLTs Parks, liberacao sincrona de VTY e timeouts 15-20s) e sincronia exata de nodeId.' },
  [ordered]@{ version = '3.2.0'; mandatory = $true; publishedAt = '2026-11-26T09:00:00.000Z'; changelog = 'Leituras completas nas estacoes Client usando sessao SSH pessoal, permissoes estritas sem sessoes/cluster, Admin solo sem auto-repouso, desativacao automatica do repositorio /downloads no Admin quando Servidor ativo e Setup Especializado do Servidor.' },
  [ordered]@{ version = '3.1.0'; mandatory = $true; publishedAt = '2026-11-25T12:00:00.000Z'; changelog = 'Icones nativos em todas as edicoes e atalhos, login SSH pessoal persistente criptografado por maquina (DPAPI), tema e preferencias locais, pacote UDP exclusivo do Servidor, mapa de estacoes e publicacao automatica.' },
  [ordered]@{ version = '3.0.0'; mandatory = $true; publishedAt = '2026-11-24T15:00:00.000Z'; changelog = 'Separacao da conta SSH dedicada do servidor (opcional/em branco ate criacao) liberando login SSH pessoal, leituras sob demanda via sessao do operador e sincronizacao completa Server-Admin-Client.' },
  [ordered]@{ version = '2.9.0'; mandatory = $true; publishedAt = '2026-11-24T13:30:00.000Z'; changelog = 'Portal /downloads exclusivo para download, versoes e funcionamento; comunicacao Server-Admin-Client com espelho completo, credenciais passivas cifradas no Admin e correcao de sobreposicao no topo.' },
  [ordered]@{ version = '2.8.0'; mandatory = $true; publishedAt = '2026-11-24T12:24:00.000Z'; changelog = 'Login SSH pessoal obrigatorio validado na OLT e log de auditoria individual por usuario com expiracao automatica no servidor (30 dias) e exportacao CSV.' },
  [ordered]@{ version = '2.7.0'; mandatory = $true; publishedAt = '2026-11-23T22:00:00.000Z'; changelog = 'Instaladores GUI Inno Setup 6 (Client sem UAC e WebView2 automatico), portal web /downloads e auto-update com validacao SHA-256.' },
  [ordered]@{ version = '2.6.0'; mandatory = $false; publishedAt = '2026-11-23T18:00:00.000Z'; changelog = 'Descoberta automatica LAN (UDP 18201), failover em 3 camadas (Servidor -> PC Admin pareado -> Contingencia local sob demanda) e coleta SNMP/SSH isolada.' }
)
$ClampedRollout = [Math]::Max(1, [Math]::Min(100, $RolloutPercent))
$ManifestObj = [ordered]@{
  version        = $Version
  buildId        = $BuildId
  minVersion     = $Version
  mandatory      = $true
  countdownSec   = 30
  rolloutPercent = $ClampedRollout
  pinnedVersion  = $null
  stationPins    = @{}
  publishedAt    = $PublishedAtUtc
  changelog      = $DefaultChangelog
  assets         = $ManifestAssets
  history        = $HistoryEntries
}
$ManifestJson = $ManifestObj | ConvertTo-Json -Depth 5

$RepoTargets = @(
  (Join-Path $Root 'dist\ParksNM-Data\releases'),
  (Join-Path $env:LOCALAPPDATA 'ParksNM\data\releases')
)

foreach ($repoDir in $RepoTargets) {
  New-Item -ItemType Directory -Force -Path $repoDir | Out-Null
  foreach ($a in $Artifacts) {
    $fileName = [System.IO.Path]::GetFileName($a.Dst)
    Copy-Item -Force $a.Dst (Join-Path $repoDir $fileName)
  }
  [System.IO.File]::WriteAllText((Join-Path $repoDir 'manifest.json'), $ManifestJson, $Utf8NoBom)
  Write-Host "Repositorio populado: $repoDir"
}

# 8. Upload automatico para Servidor ParksNM online (quando acessivel na LAN/localhost)
if (-not $SkipAutoPublish) {
try {
  $LocalCfgCandidates = @(
    (Join-Path $env:LOCALAPPDATA 'ParksNM\data\config.json'),
    (Join-Path $Root 'dist\ParksNM-Data\config.json')
  )
  $ClusterTok = ''
  $ServerUrlCandidates = New-Object System.Collections.Generic.List[string]
  if ($PublishServerUrl) { $ServerUrlCandidates.Add($PublishServerUrl.TrimEnd('/')) }
  if ($env:PARKSNM_SERVER_URL) { $ServerUrlCandidates.Add($env:PARKSNM_SERVER_URL.TrimEnd('/')) }

  foreach ($cfgFile in $LocalCfgCandidates) {
    if (Test-Path $cfgFile) {
      $cfgObj = Get-Content $cfgFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if (-not $ClusterTok -and $cfgObj.releaseRepo -and $cfgObj.releaseRepo.clusterUpdateToken) {
        $ClusterTok = [string]$cfgObj.releaseRepo.clusterUpdateToken
      }
      if ($cfgObj.cluster -and $cfgObj.cluster.primaryServerUrl) {
        $u = ([string]$cfgObj.cluster.primaryServerUrl).Trim().TrimEnd('/')
        if ($u -and -not $ServerUrlCandidates.Contains($u)) { $ServerUrlCandidates.Add($u) }
      }
    }
  }
  $ClientFile = Join-Path $env:LOCALAPPDATA 'ParksNM\data\client.json'
  if (Test-Path $ClientFile) {
    $cliObj = Get-Content $ClientFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $ClusterTok -and $cliObj.clusterToken) { $ClusterTok = [string]$cliObj.clusterToken }
    if ($cliObj.primaryServerUrl) {
      $u2 = ([string]$cliObj.primaryServerUrl).Trim().TrimEnd('/')
      if ($u2 -and -not $ServerUrlCandidates.Contains($u2)) { $ServerUrlCandidates.Add($u2) }
    }
  }
  if (-not $ServerUrlCandidates.Contains('http://127.0.0.1:18200')) {
    $ServerUrlCandidates.Add('http://127.0.0.1:18200')
  }

  # Descoberta UDP 18201 caso o Servidor tenha trocado de IP na LAN
  try {
    $udpDisc = python -c "import launcher_common as lc; h=lc.discover_primary_server(timeout=0.8); print((h or {}).get('url',''))" 2>$null
    if ($udpDisc -and $udpDisc.Trim() -and -not $ServerUrlCandidates.Contains($udpDisc.Trim().TrimEnd('/'))) {
      $ServerUrlCandidates.Insert(0, $udpDisc.Trim().TrimEnd('/'))
    }
  } catch {}

  $OnlineServer = $null
  foreach ($candUrl in $ServerUrlCandidates) {
    try {
      $normUrl = if ($candUrl -match '^https?://') { $candUrl } else { "http://$candUrl" }
      $health = Invoke-RestMethod -Uri "$normUrl/api/health" -Method Get -TimeoutSec 2 -ErrorAction Stop
      if ($health -and $health.ok -and ($PublishServerUrl -or $health.role -eq 'server' -or $health.role -eq 'admin')) {
        $OnlineServer = $normUrl
        break
      }
    } catch {}
  }

  if ($OnlineServer -and $ClusterTok) {
    Write-Host "Enviando automaticamente artefatos da release $Version para $OnlineServer ..."
    $Headers = @{ 'X-ParksNM-Cluster-Token' = $ClusterTok }
    foreach ($a in $Artifacts) {
      $fname = [System.IO.Path]::GetFileName($a.Dst)
      $metaA = $ManifestAssets[$a.Key]
      $upHeaders = @{
        'X-ParksNM-Cluster-Token' = $ClusterTok
        'X-Filename'              = $fname
        'X-Asset-Version'         = $Version
        'X-Signature'             = [string]$metaA.signature
        'X-Sig-Alg'               = [string]$metaA.sigAlg
        'Content-Type'            = 'application/octet-stream'
      }
      Invoke-RestMethod -Uri "$OnlineServer/api/releases/upload/$($a.Key)" -Method Put -InFile $a.Dst -Headers $upHeaders -TimeoutSec 120 | Out-Null
    }
    $pubBody = @{
      version            = $Version
      buildId            = $BuildId
      minVersion         = $Version
      mandatory          = $true
      countdownSec       = 30
      rolloutPercent     = $ClampedRollout
      changelog          = $DefaultChangelog
      keepExistingAssets = $false
    } | ConvertTo-Json -Depth 4
    Invoke-RestMethod -Uri "$OnlineServer/api/releases/publish" -Method Post -Headers $Headers -ContentType 'application/json; charset=utf-8' -Body ([System.Text.Encoding]::UTF8.GetBytes($pubBody)) -TimeoutSec 15 | Out-Null
    Write-Host "Release $Version publicada automaticamente em $OnlineServer/downloads !"
  } else {
    Write-Host "Nenhum ParksNM Server online agora para upload HTTP imediato (repositorios locais ja atualizados)."
  }
} catch {
  Write-Warning "Aviso: upload automatico para servidor pulado ($($_.Exception.Message))."
}
} else {
  Write-Host "Upload/Publish automatico ignorado (-SkipAutoPublish)." -ForegroundColor DarkGray
}

Write-Host "=== Artefatos finais ($Version) ==="
Get-ChildItem $ReleaseDir -Recurse -File | Select-Object @{N='Arquivo';E={$_.FullName.Substring($ReleaseDir.Length+1)}}, @{N='MB';E={[math]::Round($_.Length/1MB,1)}} | Format-Table -AutoSize
Write-Output 'RELEASE_BUILD_OK'
