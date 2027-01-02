param(
  [string]$Version = ''
)
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if (-not $Version) {
  $VerFile = Join-Path $Root 'VERSION'
  $Version = if (Test-Path $VerFile) { (Get-Content $VerFile -Raw -Encoding UTF8).Trim() } else { '3.5.0' }
}
$LinuxOut = Join-Path $Root 'dist\linux'
$StageRoot = Join-Path $Root 'build\linux-stage'

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
function Write-LfFile([string]$Path, [string]$Text) {
  $dir = Split-Path -Parent $Path
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $lf = ($Text -replace "`r`n", "`n") -replace "`r", "`n"
  [System.IO.File]::WriteAllText($Path, $lf, $Utf8NoBom)
}

if (Test-Path $StageRoot) { Remove-Item -Recurse -Force $StageRoot }
New-Item -ItemType Directory -Force -Path $LinuxOut | Out-Null
Get-ChildItem $LinuxOut -Filter '*.tar.gz' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

# ==========================================================
# 1) Pacote Server Linux (parksnm-server-linux-$Version.tar.gz)
# ==========================================================
$SrvName = "parksnm-server-linux-$Version"
$SrvDir = Join-Path $StageRoot $SrvName
New-Item -ItemType Directory -Force -Path (Join-Path $SrvDir 'build') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $SrvDir 'web\dist') | Out-Null

Copy-Item -Force (Join-Path $Root 'build\server.cjs') (Join-Path $SrvDir 'build\server.cjs')
if (Test-Path (Join-Path $Root 'build\parksnm-ctl.cjs')) { Copy-Item -Force (Join-Path $Root 'build\parksnm-ctl.cjs') (Join-Path $SrvDir 'build\parksnm-ctl.cjs') }
if (Test-Path (Join-Path $Root 'server\releasePublicKey.json')) { Copy-Item -Force (Join-Path $Root 'server\releasePublicKey.json') (Join-Path $SrvDir 'build\releasePublicKey.json') }
if (Test-Path (Join-Path $Root 'build\BUILD_ID')) { Copy-Item -Force (Join-Path $Root 'build\BUILD_ID') (Join-Path $SrvDir 'BUILD_ID') }
if (Test-Path (Join-Path $Root 'VERSION')) { Copy-Item -Force (Join-Path $Root 'VERSION') (Join-Path $SrvDir 'VERSION') }
Copy-Item -Recurse -Force (Join-Path $Root 'web\dist\*') (Join-Path $SrvDir 'web\dist')

$PubKeyJsonPath = Join-Path $Root 'server\releasePublicKey.json'
$ReleasePubKeyPem = ''
if (Test-Path $PubKeyJsonPath) {
  $ReleasePubKeyPem = [string]((Get-Content $PubKeyJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json).publicKeyPem).Trim()
}

$StartServerSh = @'
#!/usr/bin/env bash
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${UNM_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/parksnm/data}"
mkdir -p "$DATA_DIR"
NODE_BIN=""
for cand in "$APP_DIR/node/bin/node" "/opt/parksnm-server/node/bin/node" "/usr/local/bin/node" "/usr/bin/node" "$(command -v node 2>/dev/null || true)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then
    if "$cand" -e 'const { DatabaseSync } = require("node:sqlite"); if (typeof DatabaseSync !== "function") process.exit(1);' >/dev/null 2>&1; then
      NODE_BIN="$cand"
      break
    fi
  fi
done
if [ -z "$NODE_BIN" ]; then
  echo "[ERRO] Node.js >= 22.13 (recomendado Node 24 LTS) com suporte a node:sqlite nao encontrado." >&2
  exit 1
fi
export UNM_ROLE="${UNM_ROLE:-server}"
export UNM_HOST="${UNM_HOST:-0.0.0.0}"
export UNM_PORT="${UNM_PORT:-18200}"
export UNM_DISCOVERY_PORT="${UNM_DISCOVERY_PORT:-18201}"
export UNM_REQUIRE_SQLITE="${UNM_REQUIRE_SQLITE:-1}"
export UNM_DATA_DIR="$DATA_DIR"
export UNM_DIST_DIR="$APP_DIR/web/dist"
exec "$NODE_BIN" "$APP_DIR/build/server.cjs"
'@
Write-LfFile (Join-Path $SrvDir 'start-server.sh') $StartServerSh

$InstallSystemdSh = @'
#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Execute como root: sudo bash install-systemd.sh"
  exit 1
fi

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ ! -f "$SRC_DIR/VERSION" ]; then
  echo "[ERRO] Arquivo $SRC_DIR/VERSION nao encontrado no pacote." >&2
  exit 1
fi
Version="$(tr -d '[:space:]' < "$SRC_DIR/VERSION")"
if [ -z "$Version" ]; then
  echo "[ERRO] Arquivo $SRC_DIR/VERSION vazio." >&2
  exit 1
fi

APP_DIR="/opt/parksnm-server"
DATA_DIR="${UNM_DATA_DIR:-/var/lib/parksnm}"
BACKUP_ROOT="/var/backups/parksnm-updates"
PORT="${UNM_PORT:-18200}"
DISCOVERY_PORT="${UNM_DISCOVERY_PORT:-18201}"
SERVICE_USER="parksnm"
SERVICE_GROUP="parksnm"
NODE_BIN=""

write_atomic_file() {
  local target="$1"
  local mode="$2"
  local tmp
  tmp="$(mktemp "${target}.XXXXXX")"
  cat > "$tmp"
  if [ ! -s "$tmp" ]; then
    rm -f "$tmp"
    echo "[ERRO] Falha ao gerar conteudo de $target (arquivo vazio)." >&2
    exit 1
  fi
  chmod "$mode" "$tmp"
  mv -f "$tmp" "$target"
}

verify_node_sqlite() {
  local best_ver=""
  local cand=""
  for cand in "$APP_DIR/node/bin/node" "/usr/local/bin/node" "/usr/bin/node" "$(command -v node 2>/dev/null || true)"; do
    if [ -z "$cand" ] || [ ! -x "$cand" ]; then
      continue
    fi
    local ver_raw major minor
    ver_raw="$("$cand" -v 2>/dev/null || true)"
    major="$(printf '%s' "$ver_raw" | sed -E 's/^v([0-9]+)\.([0-9]+).*/\1/' || echo 0)"
    minor="$(printf '%s' "$ver_raw" | sed -E 's/^v([0-9]+)\.([0-9]+).*/\2/' || echo 0)"
    if [ -n "$ver_raw" ]; then
      best_ver="$ver_raw"
    fi
    if [ "${major:-0}" -lt 22 ] || { [ "${major:-0}" -eq 22 ] && [ "${minor:-0}" -lt 13 ]; }; then
      continue
    fi
    if "$cand" -e 'const { DatabaseSync } = require("node:sqlite"); if (typeof DatabaseSync !== "function") process.exit(1);' >/dev/null 2>&1; then
      NODE_BIN="$cand"
      return 0
    fi
  done

  echo "[ERRO] Node.js >= 22.13 (recomendado Node 24 LTS) com modulo embutido node:sqlite e obrigatorio." >&2
  if [ -n "$best_ver" ]; then
    echo "       Versao detectada ($best_ver) nao atende ao requisito de node:sqlite." >&2
  else
    echo "       Nenhum binario Node.js compativel encontrado no sistema." >&2
  fi
  echo "       Instale Node.js 24 LTS pelo gerenciador/repositorio homologado da sua distribuicao antes de executar este instalador." >&2
  exit 1
}

ensure_service_user() {
  if ! getent group "$SERVICE_GROUP" >/dev/null 2>&1; then
    if command -v groupadd >/dev/null 2>&1; then
      groupadd --system "$SERVICE_GROUP"
    elif command -v addgroup >/dev/null 2>&1; then
      addgroup --system "$SERVICE_GROUP"
    else
      echo "[ERRO] Nao foi possivel criar o grupo de sistema $SERVICE_GROUP." >&2
      exit 1
    fi
  fi
  if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
    local nologin_shell="/usr/sbin/nologin"
    if [ ! -x "$nologin_shell" ]; then
      nologin_shell="$(command -v nologin 2>/dev/null || echo /bin/false)"
    fi
    if command -v useradd >/dev/null 2>&1; then
      useradd --system --gid "$SERVICE_GROUP" --home-dir "$DATA_DIR" --no-create-home --shell "$nologin_shell" "$SERVICE_USER"
    elif command -v adduser >/dev/null 2>&1; then
      adduser --system --ingroup "$SERVICE_GROUP" --home "$DATA_DIR" --no-create-home --shell "$nologin_shell" "$SERVICE_USER"
    else
      echo "[ERRO] Nao foi possivel criar o usuario de sistema $SERVICE_USER." >&2
      exit 1
    fi
  fi
}

open_firewall() {
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi "Status: active"; then
    ufw allow "${PORT}/tcp" >/dev/null 2>&1 || true
    ufw allow "${DISCOVERY_PORT}/udp" >/dev/null 2>&1 || true
    echo "Firewall UFW: liberadas portas ${PORT}/tcp e ${DISCOVERY_PORT}/udp."
  elif command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
    firewall-cmd --permanent --add-port="${PORT}/tcp" >/dev/null 2>&1 || true
    firewall-cmd --permanent --add-port="${DISCOVERY_PORT}/udp" >/dev/null 2>&1 || true
    firewall-cmd --reload >/dev/null 2>&1 || true
    echo "Firewall firewalld: liberadas portas ${PORT}/tcp e ${DISCOVERY_PORT}/udp."
  elif command -v iptables >/dev/null 2>&1; then
    local policy
    policy="$(iptables -S INPUT 2>/dev/null | head -n 1 || true)"
    if echo "$policy" | grep -qE 'DROP|REJECT'; then
      iptables -C INPUT -p tcp --dport "${PORT}" -j ACCEPT >/dev/null 2>&1 || iptables -I INPUT -p tcp --dport "${PORT}" -j ACCEPT
      iptables -C INPUT -p udp --dport "${DISCOVERY_PORT}" -j ACCEPT >/dev/null 2>&1 || iptables -I INPUT -p udp --dport "${DISCOVERY_PORT}" -j ACCEPT
      if [ -d /etc/iptables ] && command -v iptables-save >/dev/null 2>&1; then
        iptables-save > /etc/iptables/rules.v4 2>/dev/null || true
      fi
      echo "Firewall iptables: liberadas portas ${PORT}/tcp e ${DISCOVERY_PORT}/udp."
    fi
  fi
}

verify_node_sqlite
ensure_service_user

if systemctl is-active --quiet parksnm-server.service 2>/dev/null; then
  systemctl stop parksnm-server.service || true
fi

mkdir -p "$APP_DIR" "$DATA_DIR" "$BACKUP_ROOT" /etc/parksnm
chmod 0755 "$APP_DIR"

rm -rf "$APP_DIR/build"
cp -r "$SRC_DIR/build" "$APP_DIR/"
cp "$SRC_DIR/VERSION" "$APP_DIR/VERSION"
if [ -f "$SRC_DIR/BUILD_ID" ]; then cp "$SRC_DIR/BUILD_ID" "$APP_DIR/BUILD_ID"; fi
mkdir -p "$APP_DIR/web"
rm -rf "$APP_DIR/web/dist"
cp -r "$SRC_DIR/web/dist" "$APP_DIR/web/"
cp "$SRC_DIR/start-server.sh" "$APP_DIR/start-server.sh"
cp "$SRC_DIR/parksnm-update.sh" "$APP_DIR/parksnm-update.sh"

if [ -f "$APP_DIR/build/parksnm-ctl.cjs" ]; then
  write_atomic_file "$APP_DIR/parksnm-ctl" 0755 <<'CTLEOF'
#!/usr/bin/env bash
set -euo pipefail
APP_DIR="/opt/parksnm-server"
NODE_BIN=""
for cand in "$APP_DIR/node/bin/node" "/usr/local/bin/node" "/usr/bin/node" "$(command -v node 2>/dev/null || true)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then
    NODE_BIN="$cand"
    break
  fi
done
if [ -z "$NODE_BIN" ]; then
  echo "[ERRO] Node.js nao encontrado." >&2
  exit 1
fi
export UNM_DATA_DIR="${UNM_DATA_DIR:-/var/lib/parksnm}"
export PARKSNM_SYSTEMD_UNIT="${PARKSNM_SYSTEMD_UNIT:-parksnm-server.service}"
cleanup_ownership() {
  if [ "$(id -u)" -eq 0 ] && id -u parksnm >/dev/null 2>&1 && [ -d "$UNM_DATA_DIR" ]; then
    chown -R parksnm:parksnm "$UNM_DATA_DIR" 2>/dev/null || true
  fi
}
trap cleanup_ownership EXIT
"$NODE_BIN" "$APP_DIR/build/parksnm-ctl.cjs" "$@"
CTLEOF
  ln -sf "$APP_DIR/parksnm-ctl" /usr/local/bin/parksnm-ctl
fi

write_atomic_file "$APP_DIR/health-watchdog.sh" 0750 <<'WEOF'
#!/usr/bin/env bash
set -u
if [ -f /etc/parksnm/server.env ]; then
  set -a
  # shellcheck disable=SC1091
  . /etc/parksnm/server.env
  set +a
fi
PORT="${UNM_PORT:-18200}"
SCHEME="http"
if [ "${UNM_TLS_ENABLED:-0}" = "1" ]; then
  SCHEME="https"
fi
STATE_FILE="/run/parksnm-watchdog.fails"
fails=0
if [ -f "$STATE_FILE" ]; then
  fails="$(cat "$STATE_FILE" 2>/dev/null || echo 0)"
fi
ok=0
if command -v curl >/dev/null 2>&1; then
  curl -kfsS --max-time 4 "${SCHEME}://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1 && ok=1
elif command -v node >/dev/null 2>&1; then
  NODE_TLS_REJECT_UNAUTHORIZED=0 node -e "fetch('${SCHEME}://127.0.0.1:${PORT}/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1 && ok=1
fi
if [ "$ok" -eq 1 ]; then
  echo 0 > "$STATE_FILE"
  exit 0
fi
fails=$((fails + 1))
echo "$fails" > "$STATE_FILE"
if [ "$fails" -ge 3 ]; then
  echo 0 > "$STATE_FILE"
  logger -t parksnm-watchdog "ParksNM Server sem resposta em /api/health por 3 checagens; reiniciando servico."
  systemctl restart parksnm-server.service || true
fi
WEOF

chown -R "root:${SERVICE_GROUP}" "$APP_DIR"
chmod -R u=rwX,g=rX,o= "$APP_DIR"
chmod 0755 "$APP_DIR" "$APP_DIR/parksnm-ctl"
chmod 0750 "$APP_DIR/start-server.sh" "$APP_DIR/health-watchdog.sh" "$APP_DIR/parksnm-update.sh"

chown -R "${SERVICE_USER}:${SERVICE_GROUP}" "$DATA_DIR"
chmod 0750 "$DATA_DIR"
chown "root:${SERVICE_GROUP}" "$BACKUP_ROOT"
chmod 0750 "$BACKUP_ROOT"

if [ -f /etc/parksnm/server.env ]; then
  chown "root:${SERVICE_GROUP}" /etc/parksnm/server.env
  chmod 0640 /etc/parksnm/server.env
fi

write_atomic_file /etc/systemd/system/parksnm-server.service 0644 <<EOF
[Unit]
Description=ParksNM Server ${Version} (Central OLT Manager)
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_GROUP}
UMask=0027
WorkingDirectory=$APP_DIR
Environment=UNM_ROLE=server
Environment=UNM_HOST=0.0.0.0
Environment=UNM_PORT=$PORT
Environment=UNM_DISCOVERY_PORT=$DISCOVERY_PORT
Environment=UNM_DATA_DIR=$DATA_DIR
Environment=UNM_DIST_DIR=$APP_DIR/web/dist
Environment=UNM_REQUIRE_SQLITE=1
Environment=PARKSNM_JOURNALD_LOG=1
Environment=NODE_OPTIONS=--max-old-space-size=1024
EnvironmentFile=-/etc/parksnm/server.env
ExecStart=$NODE_BIN $APP_DIR/build/server.cjs
LimitNOFILE=65536
TimeoutStopSec=15
Restart=always
RestartSec=3

# Hardening systemd (V8/Node JIT compativel: NAO habilitar MemoryDenyWriteExecute)
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectKernelLogs=true
ProtectControlGroups=true
ProtectClock=true
ProtectHostname=true
ProtectProc=invisible
ProcSubset=pid
LockPersonality=true
RestrictRealtime=true
RestrictSUIDSGID=true
RestrictNamespaces=true
CapabilityBoundingSet=
AmbientCapabilities=
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallFilter=~@privileged @resources
SystemCallFilter=@chown capget capset
SystemCallErrorNumber=EPERM
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
EOF

write_atomic_file /etc/systemd/system/parksnm-watchdog.service 0644 <<EOF
[Unit]
Description=ParksNM Server Health Watchdog
After=parksnm-server.service

[Service]
Type=oneshot
Environment=UNM_PORT=$PORT
ExecStart=$APP_DIR/health-watchdog.sh
EOF

write_atomic_file /etc/systemd/system/parksnm-watchdog.timer 0644 <<EOF
[Unit]
Description=Periodic Health Check for ParksNM Server

[Timer]
OnBootSec=90s
OnUnitActiveSec=60s
Unit=parksnm-watchdog.service

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable parksnm-server.service
systemctl enable parksnm-watchdog.timer
systemctl restart parksnm-server.service
systemctl start parksnm-watchdog.timer
open_firewall

HEALTH_SCHEME="http"
if [ -f /etc/parksnm/server.env ] && grep -qE '^UNM_TLS_ENABLED=1' /etc/parksnm/server.env; then
  HEALTH_SCHEME="https"
elif [ "${UNM_TLS_ENABLED:-0}" = "1" ]; then
  HEALTH_SCHEME="https"
fi

READY=0
for _ in $(seq 1 30); do
  if command -v curl >/dev/null 2>&1; then
    if curl -kfsS "${HEALTH_SCHEME}://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
      READY=1
      break
    fi
  else
    if NODE_TLS_REJECT_UNAUTHORIZED=0 "$NODE_BIN" -e "fetch('${HEALTH_SCHEME}://127.0.0.1:${PORT}/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
      READY=1
      break
    fi
  fi
  sleep 0.5
done

echo "================================================================"
echo "ParksNM Server ${Version} instalado (Dados em $DATA_DIR)."
if [ "$READY" -eq 1 ]; then
  echo "Health check OK em ${HEALTH_SCHEME}://127.0.0.1:${PORT}/api/health"
  for ip in $(hostname -I 2>/dev/null || true); do
    echo "  -> Acesso LAN: ${HEALTH_SCHEME}://${ip}:${PORT}"
  done
else
  echo "Aviso: servico iniciado; verifique com: journalctl -u parksnm-server.service -n 30" >&2
fi
echo "================================================================"
systemctl status parksnm-server.service --no-pager -l || true
'@
Write-LfFile (Join-Path $SrvDir 'install-systemd.sh') $InstallSystemdSh

$Dockerfile = @'
FROM node:24-alpine
WORKDIR /opt/parksnm-server
RUN addgroup -S parksnm && adduser -S -G parksnm -s /sbin/nologin parksnm \
 && mkdir -p /var/lib/parksnm && chown -R parksnm:parksnm /var/lib/parksnm && chmod 0750 /var/lib/parksnm
COPY --chown=root:parksnm build/ ./build/
COPY --chown=root:parksnm web/ ./web/
ENV UNM_ROLE=server \
    UNM_HOST=0.0.0.0 \
    UNM_PORT=18200 \
    UNM_DISCOVERY_PORT=18201 \
    UNM_REQUIRE_SQLITE=1 \
    PARKSNM_JOURNALD_LOG=1 \
    UNM_DATA_DIR=/var/lib/parksnm \
    UNM_DIST_DIR=/opt/parksnm-server/web/dist
USER parksnm
VOLUME ["/var/lib/parksnm"]
EXPOSE 18200/tcp 18201/udp
CMD ["node", "/opt/parksnm-server/build/server.cjs"]
'@
Write-LfFile (Join-Path $SrvDir 'Dockerfile') $Dockerfile

$DockerCompose = @'
services:
  parksnm-server:
    build: .
    container_name: parksnm-server
    network_mode: host
    restart: unless-stopped
    environment:
      - UNM_ROLE=server
      - UNM_HOST=0.0.0.0
      - UNM_PORT=18200
      - UNM_DISCOVERY_PORT=18201
      - UNM_REQUIRE_SQLITE=1
      - PARKSNM_JOURNALD_LOG=1
      - UNM_DATA_DIR=/var/lib/parksnm
    volumes:
      - parksnm-data:/var/lib/parksnm

volumes:
  parksnm-data:
'@
Write-LfFile (Join-Path $SrvDir 'docker-compose.yml') $DockerCompose

$ReadmeSrv = @'
ParksNM Server __APP_VERSION__ (Linux)
======================================

1. Pre-requisito obrigatorio:
   - Node.js >= 22.13 (recomendado Node 24 LTS) com modulo embutido node:sqlite.
   - O instalador NAO executa scripts remotos via curl | bash; instale o Node 24 LTS antes de prosseguir.

2. Instalacao Turnkey como servico systemd (executa sob usuario dedicado parksnm):
   sudo bash install-systemd.sh

   Portas customizadas opcionais:
   sudo UNM_PORT=18200 UNM_DISCOVERY_PORT=18201 bash install-systemd.sh

   Hardening aplicado na unit:
   - User=parksnm / Group=parksnm (/usr/sbin/nologin), /var/lib/parksnm (0750), /opt/parksnm-server somente leitura.
   - ProtectSystem=strict, NoNewPrivileges=true, PrivateTmp=true, PrivateDevices=true, CapabilityBoundingSet=, SystemCallFilter=@system-service.

3. Seguranca de Rede & TLS (HTTPS / WSS — recomendado em producao):
   - Opcao A (TLS nativo): crie /etc/parksnm/server.env com:
       UNM_TLS_ENABLED=1
       UNM_TLS_AUTO_SELF_SIGNED=1   # ou UNM_TLS_CERT=/caminho/fullchain.pem + UNM_TLS_KEY=/caminho/privkey.pem
   - Opcao B (Proxy Reverso nginx/caddy): configure UNM_HOST=127.0.0.1 e UNM_TRUST_PROXY=1 em /etc/parksnm/server.env.

4. Auto-update assinado (Ed25519 + SHA-256) e Backup/Rollback completo:
   sudo bash parksnm-update.sh https://<IP-SERVIDOR>:18200
   - Antes do restart, faz backup consistente de state.sqlite (SQLite WAL), config.json, sessions.enc e /opt/parksnm-server em /var/backups/parksnm-updates (retenção: ultimas 5 copias) com rollback automatico se /api/health falhar.
   - Tokens sao passados via arquivo temporario restrito (0600, nunca na linha de comando).

5. Portal Web (/downloads) & Instalador Remoto com Token:
   - Desbloqueie a Area Tecnica no navegador em /downloads para gerar o comando Linux com ?token=<TOKEN> (valido por 2 horas).
   - Consultas diretas sem token valido a /downloads/install-linux.sh retornam HTTP 401 por seguranca.

6. Logs & Auditoria:
   - Systemd/Journald (eventos estruturados em tempo real): journalctl -u parksnm-server.service -f
   - Telemetria rotativa JSONL (5 MB x 5): /var/lib/parksnm/telemetry/server-events.jsonl
   - Auditoria diaria JSONL (30 dias): /var/lib/parksnm/audit-logs/audit-AAAA-MM-DD.jsonl

7. Primeiro Acesso (First-Boot) & Docker Compose:
   - Pacote distribuido sem OLTs ou cluster pre-cadastrados: finalize o assistente web ou configure via parksnm-ctl no primeiro boot.
   - Docker (node:24-alpine, usuario parksnm, network_mode host): docker compose up -d --build
   - Execucao direta sem systemd: chmod +x start-server.sh && ./start-server.sh

Portas na LAN:
- TCP 18200: Interface Web, API REST e WebSocket (HTTPS/WSS quando TLS ativo)
- UDP 18201: Descoberta automatica LAN (desativavel com UNM_DISABLE_DISCOVERY=1)
'@
Write-LfFile (Join-Path $SrvDir 'README-LINUX.txt') ($ReadmeSrv.Replace('__APP_VERSION__', $Version))

$UpdateServerSh = @'
#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Execute como root: sudo bash parksnm-update.sh <URL-REPOSITORIO>" >&2
  exit 1
fi

if [ -f /etc/parksnm/update.env ]; then
  # shellcheck disable=SC1091
  . /etc/parksnm/update.env
fi

REPO_URL="${1:-${PARKSNM_REPO_URL:-}}"
REPO_URL="${REPO_URL%/}"
if [ -z "$REPO_URL" ]; then
  echo "[ERRO] Informe a URL do repositorio: sudo bash parksnm-update.sh https://<IP-REPOSITORIO>:18200 (ou defina PARKSNM_REPO_URL em /etc/parksnm/update.env)." >&2
  exit 1
fi

APP_DIR="${PARKSNM_APP_DIR:-/opt/parksnm-server}"
DATA_DIR="${UNM_DATA_DIR:-/var/lib/parksnm}"
BACKUP_ROOT="${PARKSNM_BACKUP_DIR:-/var/backups/parksnm-updates}"
PORT="${UNM_PORT:-18200}"
CLUSTER_TOKEN="${PARKSNM_CLUSTER_TOKEN:-}"
RELEASE_TOKEN="${PARKSNM_RELEASE_TOKEN:-}"
TLS_CA_FILE="${PARKSNM_TLS_CA_FILE:-}"
TLS_INSECURE="${PARKSNM_TLS_INSECURE:-0}"
SERVICE_USER="parksnm"
SERVICE_GROUP="parksnm"

NODE_BIN=""
for cand in "$APP_DIR/node/bin/node" "/opt/parksnm-server/node/bin/node" "/usr/local/bin/node" "/usr/bin/node" "$(command -v node 2>/dev/null || true)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then
    if "$cand" -e 'const { DatabaseSync } = require("node:sqlite"); if (typeof DatabaseSync !== "function") process.exit(1);' >/dev/null 2>&1; then
      NODE_BIN="$cand"
      break
    fi
  fi
done
if [ -z "$NODE_BIN" ]; then
  echo "[ERRO] Node.js >= 22.13 com node:sqlite nao encontrado para executar o update." >&2
  exit 1
fi

if [ -z "$CLUSTER_TOKEN" ] && [ -f "$DATA_DIR/config.json" ]; then
  CLUSTER_TOKEN="$("$NODE_BIN" -e "try{const c=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));process.stdout.write((c.releaseRepo&&c.releaseRepo.clusterUpdateToken)||'')}catch{}" "$DATA_DIR/config.json" 2>/dev/null || true)"
fi

WORK_DIR="$(mktemp -d /tmp/parksnm-srv-update-XXXXXX)"
cleanup() { rm -rf "$WORK_DIR"; }
trap cleanup EXIT

CURL_TLS_ARGS=()
if [ -n "$TLS_CA_FILE" ] && [ -f "$TLS_CA_FILE" ]; then
  CURL_TLS_ARGS+=(--cacert "$TLS_CA_FILE")
elif [ "$TLS_INSECURE" = "1" ]; then
  CURL_TLS_ARGS+=(-k)
fi

HDR_FILE="$WORK_DIR/curl.headers"
(
  umask 077
  if [ -n "$RELEASE_TOKEN" ]; then
    printf 'Authorization: Bearer %s\n' "$RELEASE_TOKEN" > "$HDR_FILE"
  elif [ -n "$CLUSTER_TOKEN" ]; then
    printf 'X-ParksNM-Cluster-Token: %s\n' "$CLUSTER_TOKEN" > "$HDR_FILE"
  else
    : > "$HDR_FILE"
  fi
)
chmod 600 "$HDR_FILE"

PUB_PEM_FILE="$WORK_DIR/release-pub.pem"
cat > "$PUB_PEM_FILE" <<'PUBKEYEOF'
__RELEASE_PUBKEY_PEM__
PUBKEYEOF

MANIFEST="$WORK_DIR/manifest.json"
curl -fsSL "${CURL_TLS_ARGS[@]}" -H "@$HDR_FILE" "$REPO_URL/api/releases/manifest.json" -o "$MANIFEST"

ASSET_META="$("$NODE_BIN" -e "
const m = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
const a = m.assets && m.assets['server-linux'];
if (!a || !a.available) { console.error('Pacote server-linux indisponivel no manifesto.'); process.exit(2); }
process.stdout.write(JSON.stringify({
  version: m.version || '',
  filename: a.filename || 'parksnm-server-linux.tar.gz',
  size: Number(a.size || 0),
  sha256: String(a.sha256 || '').toLowerCase(),
  signature: String(a.signature || ''),
  signed: Boolean(a.signed)
}));
" "$MANIFEST")"

PKG="$WORK_DIR/parksnm-server-linux.tar.gz"
curl -fsSL "${CURL_TLS_ARGS[@]}" -H "@$HDR_FILE" "$REPO_URL/api/releases/download/server-linux" -o "$PKG"

"$NODE_BIN" - "$PKG" "$PUB_PEM_FILE" "$ASSET_META" <<'VERIFYEOF'
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const [pkgPath, pubPath, metaRaw] = process.argv.slice(2);
const meta = JSON.parse(metaRaw);
const buf = fs.readFileSync(pkgPath);
const actualSha = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();

if (!meta.sha256 || actualSha !== meta.sha256) {
  console.error(`[ERRO] SHA-256 divergente! Esperado=${meta.sha256} Atual=${actualSha}`);
  process.exit(1);
}
if (!meta.signed || !meta.signature) {
  console.error('[ERRO] Pacote sem assinatura criptografica Ed25519 valida! Update abortado.');
  process.exit(1);
}
const cleanVer = String(meta.version || '').trim().replace(/^v/i, '');
const cleanName = path.basename(String(meta.filename || 'parksnm-server-linux.tar.gz').trim());
const msg = Buffer.from(`parksnm-release-v1\nserver-linux\n${cleanVer}\n${cleanName}\n${buf.length}\n${actualSha}\n`, 'utf8');
const pubPem = fs.readFileSync(pubPath, 'utf8').trim();
const ok = crypto.verify(null, msg, crypto.createPublicKey(pubPem), Buffer.from(meta.signature, 'base64'));
if (!ok) {
  console.error('[ERRO] Assinatura Ed25519 invalida! Update abortado.');
  process.exit(1);
}
console.log(`[ParksNM] SHA-256 e assinatura Ed25519 validados (v${cleanVer}).`);
VERIFYEOF

mkdir -p "$WORK_DIR/extract"
tar -xzf "$PKG" -C "$WORK_DIR/extract"
NEW_ROOT="$(find "$WORK_DIR/extract" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
if [ -z "$NEW_ROOT" ] || [ ! -f "$NEW_ROOT/build/server.cjs" ]; then
  echo "[ERRO] Pacote extraido invalido." >&2
  exit 1
fi

mkdir -p "$BACKUP_ROOT"
chmod 0750 "$BACKUP_ROOT"
BACKUP_STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_ENTRY="$BACKUP_ROOT/backup-${BACKUP_STAMP}"
mkdir -p "$BACKUP_ENTRY/app" "$BACKUP_ENTRY/data"
chmod 0750 "$BACKUP_ENTRY"

if [ -d "$APP_DIR" ]; then
  cp -a "$APP_DIR/." "$BACKUP_ENTRY/app/"
fi

# Backup consistente dos dados (/var/lib/parksnm) inclusive SQLite WAL antes de parar/atualizar
if [ -f "$DATA_DIR/state.sqlite" ]; then
  "$NODE_BIN" -e "
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(process.argv[1]);
  try {
    db.exec(\"VACUUM INTO '\" + process.argv[2].replace(/'/g, \"''\") + \"'\");
  } finally {
    db.close();
  }
  " "$DATA_DIR/state.sqlite" "$BACKUP_ENTRY/data/state.sqlite" 2>/dev/null || cp -a "$DATA_DIR"/state.sqlite* "$BACKUP_ENTRY/data/" 2>/dev/null || true
fi
for fname in config.json sessions.enc layout.json; do
  if [ -f "$DATA_DIR/$fname" ]; then
    cp -a "$DATA_DIR/$fname" "$BACKUP_ENTRY/data/$fname"
  fi
done
if [ -d "$DATA_DIR/tls" ]; then
  cp -a "$DATA_DIR/tls" "$BACKUP_ENTRY/data/tls"
fi

# Politica de retencao: manter ultimas 5 copias
ls -1dt "$BACKUP_ROOT"/backup-* 2>/dev/null | tail -n +6 | xargs -r rm -rf

if systemctl is-active --quiet parksnm-server.service 2>/dev/null; then
  systemctl stop parksnm-server.service || true
fi

rm -rf "$APP_DIR/build" "$APP_DIR/web"
mkdir -p "$APP_DIR/build" "$APP_DIR/web"
cp -a "$NEW_ROOT/build/." "$APP_DIR/build/"
cp -a "$NEW_ROOT/web/." "$APP_DIR/web/"
[ -f "$NEW_ROOT/VERSION" ] && cp "$NEW_ROOT/VERSION" "$APP_DIR/VERSION"
[ -f "$NEW_ROOT/BUILD_ID" ] && cp "$NEW_ROOT/BUILD_ID" "$APP_DIR/BUILD_ID"
[ -f "$NEW_ROOT/start-server.sh" ] && cp "$NEW_ROOT/start-server.sh" "$APP_DIR/" && chmod 0750 "$APP_DIR/start-server.sh"
[ -f "$NEW_ROOT/parksnm-update.sh" ] && cp "$NEW_ROOT/parksnm-update.sh" "$APP_DIR/" && chmod 0750 "$APP_DIR/parksnm-update.sh"

if getent group "$SERVICE_GROUP" >/dev/null 2>&1; then
  chown -R "root:${SERVICE_GROUP}" "$APP_DIR"
  chmod -R u=rwX,g=rX,o= "$APP_DIR"
  chmod 0755 "$APP_DIR"
  [ -f "$APP_DIR/parksnm-ctl" ] && chmod 0755 "$APP_DIR/parksnm-ctl"
  chmod 0750 "$APP_DIR/start-server.sh" "$APP_DIR/parksnm-update.sh"
  [ -f "$APP_DIR/health-watchdog.sh" ] && chmod 0750 "$APP_DIR/health-watchdog.sh"
fi
if id -u "$SERVICE_USER" >/dev/null 2>&1; then
  chown -R "${SERVICE_USER}:${SERVICE_GROUP}" "$DATA_DIR"
  chmod 0750 "$DATA_DIR"
fi

systemctl restart parksnm-server.service

HEALTH_SCHEME="http"
if [ -f /etc/parksnm/server.env ] && grep -qE '^UNM_TLS_ENABLED=1' /etc/parksnm/server.env; then
  HEALTH_SCHEME="https"
fi

for _ in $(seq 1 30); do
  if curl -kfsS "${HEALTH_SCHEME}://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    echo "[ParksNM] Server atualizado e saudavel em ${HEALTH_SCHEME}://127.0.0.1:${PORT} (Backup preservado em $BACKUP_ENTRY)."
    exit 0
  fi
  sleep 0.5
done

echo "[ERRO] Servico nao respondeu ao healthcheck. Executando rollback de codigo e dados..." >&2
systemctl stop parksnm-server.service || true
if [ -d "$BACKUP_ENTRY/app" ]; then
  rm -rf "$APP_DIR"
  mkdir -p "$APP_DIR"
  cp -a "$BACKUP_ENTRY/app/." "$APP_DIR/"
fi
if [ -f "$BACKUP_ENTRY/data/state.sqlite" ]; then
  rm -f "$DATA_DIR/state.sqlite" "$DATA_DIR/state.sqlite-wal" "$DATA_DIR/state.sqlite-shm"
  cp -a "$BACKUP_ENTRY/data/state.sqlite" "$DATA_DIR/state.sqlite"
fi
for fname in config.json sessions.enc layout.json; do
  if [ -f "$BACKUP_ENTRY/data/$fname" ]; then
    cp -a "$BACKUP_ENTRY/data/$fname" "$DATA_DIR/$fname"
  fi
done
if id -u "$SERVICE_USER" >/dev/null 2>&1; then
  chown -R "${SERVICE_USER}:${SERVICE_GROUP}" "$DATA_DIR"
  chmod 0750 "$DATA_DIR"
fi
systemctl restart parksnm-server.service || true
exit 1
'@
Write-LfFile (Join-Path $SrvDir 'parksnm-update.sh') ($UpdateServerSh.Replace('__RELEASE_PUBKEY_PEM__', $ReleasePubKeyPem))

$SrvTar = Join-Path $LinuxOut "$SrvName.tar.gz"
tar -czf $SrvTar -C $StageRoot $SrvName
if ($LASTEXITCODE -ne 0) { throw "Falha ao empacotar $SrvTar" }

# ==========================================================
# 2) Pacote Client Linux (parksnm-client-linux-$Version.tar.gz)
# ==========================================================
$CliName = "parksnm-client-linux-$Version"
$CliDir = Join-Path $StageRoot $CliName
New-Item -ItemType Directory -Force -Path (Join-Path $CliDir 'build') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $CliDir 'web\dist') | Out-Null

Copy-Item -Force (Join-Path $Root 'desktop.py') (Join-Path $CliDir 'desktop.py')
Copy-Item -Force (Join-Path $Root 'launcher_common.py') (Join-Path $CliDir 'launcher_common.py')
Copy-Item -Force (Join-Path $Root 'updater.py') (Join-Path $CliDir 'updater.py')
if (Test-Path (Join-Path $Root 'telemetry.py')) {
  Copy-Item -Force (Join-Path $Root 'telemetry.py') (Join-Path $CliDir 'telemetry.py')
}
if (Test-Path (Join-Path $Root 'VERSION')) {
  Copy-Item -Force (Join-Path $Root 'VERSION') (Join-Path $CliDir 'VERSION')
}
if (Test-Path (Join-Path $Root 'build\BUILD_ID')) {
  Copy-Item -Force (Join-Path $Root 'build\BUILD_ID') (Join-Path $CliDir 'BUILD_ID')
}
if (Test-Path (Join-Path $Root 'assets\parksnm.png')) {
  Copy-Item -Force (Join-Path $Root 'assets\parksnm.png') (Join-Path $CliDir 'parksnm.png')
}
if (Test-Path (Join-Path $Root 'build\corporate_defaults.json')) {
  Copy-Item -Force (Join-Path $Root 'build\corporate_defaults.json') (Join-Path $CliDir 'corporate_defaults.json')
}
Copy-Item -Force (Join-Path $Root 'build\server.cjs') (Join-Path $CliDir 'build\server.cjs')
Copy-Item -Recurse -Force (Join-Path $Root 'web\dist\*') (Join-Path $CliDir 'web\dist')
Write-LfFile (Join-Path $CliDir 'role.txt') "client`n"

$StartClientSh = @'
#!/usr/bin/env bash
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if command -v python3 >/dev/null 2>&1 && python3 -c "import webview" >/dev/null 2>&1; then
  exec python3 "$APP_DIR/desktop.py" --client "$@"
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 nao encontrado. Instale python3 ou acesse http://<IP-DO-SERVIDOR>:18200 pelo navegador."
  exit 1
fi

FOUND="$(python3 - "$APP_DIR" "${1:-}" <<'PY'
import sys
app_dir, arg_url = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else '').strip()
sys.path.insert(0, app_dir)
import launcher_common as lc
data_dir = lc.get_persistent_data_dir(role='client', run_migration=False)
settings = lc.load_client_settings(data_dir)
if arg_url:
    hit = lc.probe_server_health(arg_url, timeout=1.5, allowed_roles=('server', 'admin'))
    if hit:
        lc.sync_upstream_metadata(hit['url'], data_dir, sync_cache=True)
        mode = 'client' if hit.get('role') == 'server' else 'client-failover-admin'
        print(f"{hit['url']}/?clientMode={mode}&appVer={lc.APP_VERSION}")
        sys.exit(0)
hit = lc.resolve_best_upstream(settings, allow_admin=True, timeout=1.0)
if hit:
    lc.sync_upstream_metadata(hit['url'], data_dir, sync_cache=True)
    mode = 'client' if hit.get('tier', 1) == 1 else 'client-failover-admin'
    print(f"{hit['url']}/?clientMode={mode}&appVer={lc.APP_VERSION}")
PY
)"

TARGET_URL="$FOUND"

if [ -z "$TARGET_URL" ] && command -v node >/dev/null 2>&1 && [ -f "$APP_DIR/build/server.cjs" ]; then
  PORT="$(python3 -c "import sys; sys.path.insert(0, sys.argv[1]); import launcher_common as lc; print(lc.find_free_port(18200))" "$APP_DIR")"
  DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/parksnm/data"
  mkdir -p "$DATA_DIR"
  UNM_ROLE=backup UNM_HOST=127.0.0.1 UNM_PORT="$PORT" UNM_DATA_DIR="$DATA_DIR" UNM_DIST_DIR="$APP_DIR/web/dist" \
    nohup node "$APP_DIR/build/server.cjs" >/dev/null 2>&1 &
  if python3 -c "import sys; sys.path.insert(0, sys.argv[1]); import launcher_common as lc; sys.exit(0 if lc.wait_for_backend(int(sys.argv[2]), 12.0) else 1)" "$APP_DIR" "$PORT"; then
    TARGET_URL="http://127.0.0.1:${PORT}/?clientMode=backup&appVer=__APP_VERSION__"
  fi
fi

if [ -z "$TARGET_URL" ]; then
  if command -v zenity >/dev/null 2>&1; then
    USER_URL="$(zenity --entry --title="ParksNM Client" --text="Servidor/Admin nao detectado automaticamente. Informe o IP ou URL (ex: 10.1.0.50:18200):" || true)"
  else
    read -rp "Servidor/Admin nao detectado. Informe o IP (ex: 10.1.0.50:18200): " USER_URL || true
  fi
  if [ -n "${USER_URL:-}" ]; then
    TARGET_URL="$(python3 - "$APP_DIR" "$USER_URL" <<'PY'
import sys
app_dir, raw_url = sys.argv[1], sys.argv[2]
sys.path.insert(0, app_dir)
import launcher_common as lc
data_dir = lc.get_persistent_data_dir(role='client', run_migration=False)
hit = lc.probe_server_health(raw_url, timeout=1.8, allowed_roles=('server', 'admin'))
if hit:
    lc.sync_upstream_metadata(hit['url'], data_dir, sync_cache=True)
    mode = 'client' if hit.get('role') == 'server' else 'client-failover-admin'
    print(f"{hit['url']}/?clientMode={mode}&appVer={lc.APP_VERSION}")
PY
)"
  fi
fi

if [ -z "$TARGET_URL" ]; then
  echo "Nao foi possivel conectar a um ParksNM Server/Admin nem iniciar Modo Backup."
  exit 1
fi

for br in google-chrome chromium chromium-browser brave-browser microsoft-edge; do
  if command -v "$br" >/dev/null 2>&1; then
    nohup "$br" --app="$TARGET_URL" >/dev/null 2>&1 &
    exit 0
  fi
done
nohup xdg-open "$TARGET_URL" >/dev/null 2>&1 &
'@
Write-LfFile (Join-Path $CliDir 'parksnm-client.sh') ($StartClientSh.Replace('__APP_VERSION__', $Version))

$InstallClientSh = @'
#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$HOME/.local/share/parksnm-client"
BIN_DIR="$HOME/.local/bin"
DESK_DIR="$HOME/.local/share/applications"

mkdir -p "$APP_DIR" "$BIN_DIR" "$DESK_DIR"
cp "$SRC_DIR/desktop.py" "$APP_DIR/"
cp "$SRC_DIR/launcher_common.py" "$APP_DIR/"
cp "$SRC_DIR/updater.py" "$APP_DIR/"
if [ -f "$SRC_DIR/telemetry.py" ]; then cp "$SRC_DIR/telemetry.py" "$APP_DIR/"; fi
if [ -f "$SRC_DIR/VERSION" ]; then cp "$SRC_DIR/VERSION" "$APP_DIR/"; fi
if [ -f "$SRC_DIR/BUILD_ID" ]; then cp "$SRC_DIR/BUILD_ID" "$APP_DIR/"; fi
cp "$SRC_DIR/role.txt" "$APP_DIR/"
if [ -f "$SRC_DIR/parksnm.png" ]; then cp "$SRC_DIR/parksnm.png" "$APP_DIR/parksnm.png"; fi
if [ -f "$SRC_DIR/corporate_defaults.json" ]; then cp "$SRC_DIR/corporate_defaults.json" "$APP_DIR/corporate_defaults.json"; fi
rm -rf "$APP_DIR/build" "$APP_DIR/web"
cp -r "$SRC_DIR/build" "$APP_DIR/"
cp -r "$SRC_DIR/web" "$APP_DIR/"
cp "$SRC_DIR/parksnm-client.sh" "$APP_DIR/parksnm-client.sh"
chmod +x "$APP_DIR/parksnm-client.sh"

ln -sf "$APP_DIR/parksnm-client.sh" "$BIN_DIR/parksnm-client"

cat > "$DESK_DIR/parksnm-client.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=ParksNM Client
Comment=Cliente ParksNM __APP_VERSION__ (Servidor -> Failover Admin -> Modo Backup)
Exec=$APP_DIR/parksnm-client.sh
Icon=$APP_DIR/parksnm.png
Terminal=false
Categories=Network;Utility;
EOF

echo "ParksNM Client __APP_VERSION__ instalado em $APP_DIR"
echo "Execute com: $BIN_DIR/parksnm-client (ou pelo menu de aplicativos)."
'@
Write-LfFile (Join-Path $CliDir 'install-linux-client.sh') ($InstallClientSh.Replace('__APP_VERSION__', $Version))

$ReadmeCli = @'
ParksNM Client __APP_VERSION__ (Linux)
=============================

Execucao rapida:
  chmod +x parksnm-client.sh && ./parksnm-client.sh

Instalacao no menu de aplicativos do usuario atual:
  bash install-linux-client.sh

Como funciona (failover 3 camadas):
1. Conecta ao ParksNM Server principal na LAN/URL salva.
2. Se o Server estiver offline, conecta automaticamente ao PC Admin failover pareado.
3. Se ambos estiverem offline e Node.js (>= 22.13) estiver disponivel, inicia o Modo Backup local sob demanda (1 OLT / 1 PON por vez).
- Tambem aceita IP manual: ./parksnm-client.sh 10.1.0.50:18200
'@
Write-LfFile (Join-Path $CliDir 'README-LINUX.txt') ($ReadmeCli.Replace('__APP_VERSION__', $Version))

$CliTar = Join-Path $LinuxOut "$CliName.tar.gz"
tar -czf $CliTar -C $StageRoot $CliName
if ($LASTEXITCODE -ne 0) { throw "Falha ao empacotar $CliTar" }

Get-ChildItem $LinuxOut -Filter '*.tar.gz' | Format-Table Name, Length, LastWriteTime -AutoSize
Write-Output 'ALL_LINUX_PACKAGES_BUILT_OK'
