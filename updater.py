import base64
import ctypes
import ctypes.wintypes
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from launcher_common import (
    APP_VERSION,
    DEFAULT_ADMIN_URL,
    _normalize_base_url,
    build_ssl_context,
    discover_primary_server,
    get_exe_dir,
    get_resource_base,
    load_client_settings,
    probe_server_health,
    save_client_settings,
)

EMBEDDED_RELEASE_PUBKEY_HEX = '50f81c2d872a3bf8e86c6f79f442ad56f6964603ad7dd80fcfcdfe5f7454c2ec'

_ED_Q = 2**255 - 19
_ED_L = 2**252 + 27742317777372353535851937790883648493
_ED_D = (-121665 * pow(121666, _ED_Q - 2, _ED_Q)) % _ED_Q
_ED_I = pow(2, (_ED_Q - 1) // 4, _ED_Q)


def _ed_recover_x(y: int, sign: int) -> int | None:
    if y >= _ED_Q:
        return None
    x2 = (y * y - 1) * pow((_ED_D * y * y + 1) % _ED_Q, _ED_Q - 2, _ED_Q) % _ED_Q
    if x2 == 0:
        return None if sign else 0
    x = pow(x2, (_ED_Q + 3) // 8, _ED_Q)
    if (x * x - x2) % _ED_Q != 0:
        x = (x * _ED_I) % _ED_Q
    if (x * x - x2) % _ED_Q != 0:
        return None
    if (x & 1) != sign:
        x = _ED_Q - x
    return x


def _ed_decode_point(raw32: bytes):
    if len(raw32) != 32:
        return None
    val = int.from_bytes(raw32, 'little')
    y = val & ((1 << 255) - 1)
    sign = (val >> 255) & 1
    x = _ed_recover_x(y, sign)
    if x is None:
        return None
    return (x, y, 1, (x * y) % _ED_Q)


def _ed_add(P, Q):
    X1, Y1, Z1, T1 = P
    X2, Y2, Z2, T2 = Q
    A = ((Y1 - X1) * (Y2 - X2)) % _ED_Q
    B = ((Y1 + X1) * (Y2 + X2)) % _ED_Q
    C = (2 * _ED_D * T1 * T2) % _ED_Q
    D = (2 * Z1 * Z2) % _ED_Q
    E = (B - A) % _ED_Q
    F = (D - C) % _ED_Q
    G = (D + C) % _ED_Q
    H = (B + A) % _ED_Q
    return ((E * F) % _ED_Q, (G * H) % _ED_Q, (F * G) % _ED_Q, (E * H) % _ED_Q)


def _ed_scalarmult(P, e: int):
    R = (0, 1, 1, 0)
    cur = P
    k = e
    while k > 0:
        if k & 1:
            R = _ed_add(R, cur)
        cur = _ed_add(cur, cur)
        k >>= 1
    return R


_ED_BY = (4 * pow(5, _ED_Q - 2, _ED_Q)) % _ED_Q
_ED_BX = _ed_recover_x(_ED_BY, 0)
_ED_B = (_ED_BX, _ED_BY, 1, (_ED_BX * _ED_BY) % _ED_Q)


def _get_release_pubkey_bytes() -> bytes:
    env_hex = str(os.environ.get('PARKSNM_RELEASE_PUBKEY_HEX') or '').strip().lower()
    if re.fullmatch(r'[0-9a-f]{64}', env_hex):
        return bytes.fromhex(env_hex)
    for base in (get_resource_base(), get_exe_dir(), os.path.dirname(os.path.abspath(__file__))):
        cand = os.path.join(base, 'server', 'releasePublicKey.json')
        if os.path.isfile(cand):
            try:
                raw = json.loads(Path(cand).read_text(encoding='utf-8'))
                hx = str(raw.get('publicKeyHex') or '').strip().lower()
                if re.fullmatch(r'[0-9a-f]{64}', hx):
                    return bytes.fromhex(hx)
            except Exception:
                pass
    return bytes.fromhex(EMBEDDED_RELEASE_PUBKEY_HEX)


def verify_release_ed25519_signature(
    asset_key: str,
    version: str,
    filename: str,
    size: int,
    sha256_hex: str,
    signature_b64: str,
) -> tuple[bool, str]:
    if not signature_b64:
        return False, 'Assinatura Ed25519 ausente.'
    try:
        sig = base64.b64decode(signature_b64.strip(), validate=True)
    except Exception:
        return False, 'Assinatura Ed25519 malformada.'
    if len(sig) != 64:
        return False, 'Tamanho de assinatura Ed25519 inválido.'
    pub = _get_release_pubkey_bytes()
    A = _ed_decode_point(pub)
    R = _ed_decode_point(sig[:32])
    if A is None or R is None:
        return False, 'Chave pública ou ponto Ed25519 inválido.'
    S = int.from_bytes(sig[32:64], 'little')
    if S < 0 or S >= _ED_L:
        return False, 'Escalar S da assinatura Ed25519 fora do intervalo.'
    clean_ver = re.sub(r'^v', '', str(version or '').strip(), flags=re.IGNORECASE)
    msg = f"parksnm-release-v1\n{asset_key}\n{clean_ver}\n{os.path.basename(filename)}\n{int(size)}\n{sha256_hex.strip().lower()}\n".encode('utf-8')
    k = int.from_bytes(hashlib.sha512(sig[:32] + pub + msg).digest(), 'little') % _ED_L
    left = _ed_scalarmult(_ED_B, S)
    right = _ed_add(R, _ed_scalarmult(A, k))
    X1, Y1, Z1, _ = left
    X2, Y2, Z2, _ = right
    if (X1 * Z2 - X2 * Z1) % _ED_Q == 0 and (Y1 * Z2 - Y2 * Z1) % _ED_Q == 0:
        return True, 'ok'
    return False, 'Assinatura Ed25519 inválida para este artefato.'


def parse_semver(version_str: str) -> tuple[int, int, int]:
    clean = re.sub(r'^v', '', str(version_str or '').strip(), flags=re.IGNORECASE)
    core = clean.split('-', 1)[0]
    parts = core.split('.')
    nums = []
    for i in range(3):
        try:
            nums.append(int(re.sub(r'[^0-9].*$', '', parts[i])) if i < len(parts) and parts[i] else 0)
        except ValueError:
            nums.append(0)
    return (nums[0], nums[1], nums[2])


def is_newer(remote_ver: str, local_ver: str) -> bool:
    if not remote_ver:
        return False
    return parse_semver(remote_ver) > parse_semver(local_ver)


def is_below(local_ver: str, min_ver: str) -> bool:
    if not min_ver:
        return False
    return parse_semver(local_ver) < parse_semver(min_ver)


def asset_key_for_role(role: str) -> str:
    r = str(role or 'client').strip().lower()
    if os.name == 'nt':
        if r == 'admin':
            return 'admin-win'
        if r == 'server':
            return 'server-win'
        return 'client-win'
    if r == 'server':
        return 'server-linux'
    return 'client-linux'


def _emit_update_telemetry(data_dir: str, role: str, event_type: str, level: str = 'info', **fields):
    try:
        from telemetry import emit_event
        emit_event(data_dir=data_dir, role=role, component='updater', event_type=event_type, level=level, data=fields)
    except Exception:
        pass


def _is_win_admin() -> bool:
    if os.name != 'nt':
        return hasattr(os, 'geteuid') and os.geteuid() == 0
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def _is_dir_writable(path: str) -> bool:
    clean = str(path or '').strip().rstrip('\\/')
    if not clean:
        return False
    probe_dir = clean
    while probe_dir and not os.path.isdir(probe_dir):
        parent = os.path.dirname(probe_dir)
        if not parent or parent == probe_dir:
            return False
        probe_dir = parent
    test_file = os.path.join(probe_dir, f'.write-probe-{os.getpid()}-{uuid.uuid4().hex[:6]}')
    try:
        with open(test_file, 'wb') as fh:
            fh.write(b'ok')
        return True
    except OSError:
        return False
    finally:
        try:
            if os.path.exists(test_file):
                os.remove(test_file)
        except OSError:
            pass


def _prune_old_update_files(upd_dir: str, keep_paths: set[str] | None = None, max_age_sec: int = 7 * 86400) -> None:
    if not upd_dir or not os.path.isdir(upd_dir):
        return
    now = time.time()
    keep_norm = {os.path.normcase(os.path.abspath(p)) for p in (keep_paths or set()) if p}
    try:
        with os.scandir(upd_dir) as it:
            for entry in it:
                try:
                    full = os.path.abspath(entry.path)
                    if os.path.normcase(full) in keep_norm:
                        continue
                    st = entry.stat(follow_symlinks=False)
                    if now - st.st_mtime > max_age_sec:
                        if entry.is_dir(follow_symlinks=False):
                            shutil.rmtree(full, ignore_errors=True)
                        else:
                            os.remove(full)
                except Exception:
                    pass
    except Exception:
        pass


def _read_recent_update_failure(data_dir: str, role: str, expected_filename: str = '', expected_sha: str = '') -> str:
    if not data_dir:
        return ''
    res_file = os.path.join(data_dir, 'telemetry', f'update-result-{role}.json')
    if not os.path.isfile(res_file):
        return ''
    try:
        with open(res_file, 'r', encoding='utf-8') as fh:
            rec = json.load(fh)
        if not isinstance(rec, dict):
            return ''
        if int(rec.get('exitCode') or 0) == 0:
            return ''
        ts = float(rec.get('ts') or 0)
        if ts and (time.time() - ts > 600):
            return ''
        rec_file = os.path.basename(str(rec.get('installerPath') or ''))
        rec_sha = str(rec.get('sha256') or '').lower()
        same_pkg = (
            (expected_filename and rec_file == expected_filename)
            or (expected_sha and rec_sha and rec_sha == expected_sha.lower())
        )
        if not same_pkg:
            return ''
        tail = str(rec.get('errorTail') or '').strip()
        return f"Última instalação falhou (ExitCode={rec.get('exitCode')}){(': ' + tail) if tail else '.'}"
    except Exception:
        return ''


def _is_loopback_url(url: str) -> bool:
    low = str(url or '').lower()
    return '://127.0.0.1' in low or '://localhost' in low or '://[::1]' in low


def resolve_repo_candidates(
    settings: dict,
    active_url: str | None = None,
    preferred_url: str | None = None,
    role: str = 'client',
    discover_timeout: float = 0.7,
) -> list[str]:
    out: list[str] = []
    clean_role = str(role or 'client').strip().lower()

    def add(raw: str | None, allow_loopback: bool = False):
        if not raw:
            return
        norm = _normalize_base_url(str(raw))
        if not norm:
            return
        if not allow_loopback and _is_loopback_url(norm):
            return
        if norm not in out:
            out.append(norm)

    custom_repo = _normalize_base_url(str(settings.get('customRepoUrl') or ''))
    add(custom_repo, allow_loopback=True)

    if preferred_url:
        pref_norm = _normalize_base_url(str(preferred_url))
        active_norm = _normalize_base_url(str(active_url or ''))
        if pref_norm and (not _is_loopback_url(pref_norm) or pref_norm != active_norm or clean_role != 'backup'):
            add(pref_norm, allow_loopback=True)

    add(settings.get('primaryServerUrl'), allow_loopback=False)

    # Descoberta rápida do Servidor Primário na LAN (prioritário quando não fixado)
    if clean_role != 'server' and not settings.get('primaryServerUrl'):
        try:
            discovered = discover_primary_server(settings, timeout=discover_timeout)
            if discovered and discovered.get('url'):
                add(discovered['url'], allow_loopback=False)
        except Exception:
            pass

    if active_url and clean_role != 'backup':
        add(active_url, allow_loopback=False)

    add(settings.get('adminUrl'), allow_loopback=False)
    add(DEFAULT_ADMIN_URL, allow_loopback=False)

    # Fallback local estritamente como último recurso para Server/Admin operando solo
    if clean_role in ('server', 'admin'):
        if active_url and _is_loopback_url(active_url):
            add(active_url, allow_loopback=True)
        add('http://127.0.0.1:18200', allow_loopback=True)

    return out


class UpdateManager:
    """Gerencia verificação, download com SHA-256 e aplicação automática de updates do repositório."""

    def __init__(
        self,
        role: str,
        data_dir: str,
        get_active_url=None,
        on_state_change=None,
        on_before_exit=None,
        current_version: str = APP_VERSION,
        install_dir: str | None = None,
        extra_launch_args: list[str] | None = None,
    ):
        self.role = role
        self.data_dir = data_dir
        self.get_active_url = get_active_url
        self.on_state_change = on_state_change
        self.on_before_exit = on_before_exit
        self.current_version = current_version
        self.install_dir = (install_dir or (get_exe_dir() if getattr(sys, 'frozen', False) else '')).rstrip('\\/')
        self.extra_launch_args = list(extra_launch_args or [])
        self.asset_key = asset_key_for_role(role)

        self._lock = threading.RLock()
        self._apply_lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._available_since_ts: float | None = None

        self.state: dict = {
            'status': 'idle',
            'role': role,
            'currentVersion': current_version,
            'latestVersion': '',
            'minVersion': '',
            'mandatory': False,
            'countdownSec': 30,
            'changelog': '',
            'repoUrl': '',
            'assetKey': self.asset_key,
            'filename': '',
            'sha256': '',
            'progressPct': 0,
            'downloadedBytes': 0,
            'totalBytes': 0,
            'needsAuth': False,
            'error': '',
        }

    def get_state(self) -> dict:
        with self._lock:
            return dict(self.state)

    def _emit(self):
        if self.on_state_change:
            try:
                self.on_state_change(self.get_state())
            except Exception:
                pass

    def _set_state(self, **patch):
        with self._lock:
            self.state.update(patch)
        self._emit()

    def _extract_redirect_repo(self, http_err: urllib.error.HTTPError) -> str | None:
        try:
            hdr_pri = http_err.headers.get('X-ParksNM-Primary-Server') if http_err.headers else None
            if hdr_pri:
                norm = _normalize_base_url(str(hdr_pri).replace('/downloads', ''))
                if norm:
                    return norm
        except Exception:
            pass
        try:
            raw = http_err.read().decode('utf-8', errors='replace')
            body = json.loads(raw)
            if isinstance(body, dict) and body.get('disabledByPrimaryServer'):
                redir = body.get('primaryServerUrl') or body.get('redirectUrl') or ''
                norm = _normalize_base_url(str(redir).replace('/downloads', ''))
                return norm or None
        except Exception:
            pass
        return None

    def _get_station_ids(self) -> tuple[str, str]:
        install_id = ''
        node_id = ''
        try:
            inst_path = os.path.join(self.data_dir, 'telemetry', 'install-id.txt')
            if os.path.isfile(inst_path):
                install_id = Path(inst_path).read_text(encoding='utf-8').strip()[:64]
        except Exception:
            pass
        try:
            cli = load_client_settings(self.data_dir)
            node_id = str(cli.get('nodeId') or '').strip()[:80]
        except Exception:
            pass
        if not install_id:
            install_id = node_id or socket.gethostname()
        return install_id, node_id

    def _is_webview2_present_win(self) -> bool:
        if os.name != 'nt':
            return True
        try:
            import winreg
            guid = r'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
            for root, sub in (
                (winreg.HKEY_LOCAL_MACHINE, rf'SOFTWARE\WOW6432Node\{guid}'),
                (winreg.HKEY_LOCAL_MACHINE, rf'SOFTWARE\{guid}'),
                (winreg.HKEY_CURRENT_USER, rf'Software\{guid}'),
            ):
                try:
                    with winreg.OpenKey(root, sub) as k:
                        pv, _ = winreg.QueryValueEx(k, 'pv')
                        if pv and str(pv).strip() and str(pv).strip() != '0.0.0.0':
                            return True
                except Exception:
                    continue
        except Exception:
            return True
        return False

    def _run_pre_apply_checks(self, expected_size: int, tmp_dir: str) -> tuple[bool, str]:
        min_free = max(int(expected_size or 0) * 3, 120 * 1024 * 1024)
        for check_path, label in ((tmp_dir, 'pasta temporária'), (self.install_dir or self.data_dir, 'disco de instalação')):
            if not check_path:
                continue
            probe = check_path if os.path.exists(check_path) else os.path.dirname(os.path.abspath(check_path))
            if probe and os.path.exists(probe):
                try:
                    free_bytes = shutil.disk_usage(probe).free
                    if free_bytes < min_free:
                        free_mb = round(free_bytes / (1024 * 1024), 1)
                        req_mb = round(min_free / (1024 * 1024), 1)
                        return False, f'Espaço em disco insuficiente na {label} ({free_mb} MB livres, mínimo {req_mb} MB).'
                except Exception:
                    pass

        if os.name == 'nt':
            if self.role == 'client' and self.install_dir and os.path.isdir(self.install_dir):
                if not _is_dir_writable(self.install_dir):
                    return False, f'Sem permissão de escrita na pasta de instalação ({self.install_dir}).'
            if self.role in ('client', 'admin') and not self._is_webview2_present_win():
                # Os instaladores Inno Setup já embutem MicrosoftEdgeWebview2Setup.exe, mas registramos diagnóstico
                _emit_update_telemetry(
                    self.data_dir,
                    self.role,
                    'UPDATE_WEBVIEW2_MISSING_NOTICE',
                    level='warn',
                    message='WebView2 ausente no registro antes do update; bootstrapper embutido será acionado.',
                )
        else:
            target_linux = self.install_dir or ('/opt/parksnm-client' if self.role == 'client' else '/opt/parksnm-server')
            if os.path.isdir(target_linux) and os.geteuid() != 0 and not _is_dir_writable(target_linux):
                if not shutil.which('sudo'):
                    return False, f'Sem permissão de escrita em {target_linux} e sudo indisponível.'
        return True, ''

    def _verify_authenticode_if_signed(self, file_path: str, require_signed: bool) -> tuple[bool, str]:
        if os.name != 'nt' or not require_signed:
            return True, ''
        try:
            esc = file_path.replace("'", "''")
            out = subprocess.check_output(
                [
                    'powershell',
                    '-NoProfile',
                    '-NonInteractive',
                    '-Command',
                    f"$s = Get-AuthenticodeSignature -LiteralPath '{esc}'; Write-Output $s.Status",
                ],
                text=True,
                encoding='utf-8',
                errors='replace',
                timeout=15,
            ).strip()
            if out.lower() != 'valid':
                return False, f'Assinatura digital Authenticode inválida ou ausente (status={out}).'
        except Exception as exc:
            return False, f'Falha ao validar assinatura digital Authenticode: {exc}'
        return True, ''

    def _fetch_manifest(
        self,
        repo_url: str,
        timeout: float = 3.0,
        cluster_token: str = '',
    ) -> tuple[dict | None, str | None, str | None]:
        install_id, node_id = self._get_station_ids()
        qs = urllib.parse.urlencode({
            'installId': install_id,
            'nodeId': node_id,
            'role': self.role,
        })
        url = f"{repo_url.rstrip('/')}/api/releases/manifest.json?{qs}"
        headers = {'Accept': 'application/json'}
        if cluster_token:
            headers['X-ParksNM-Cluster-Token'] = cluster_token
        req = urllib.request.Request(url, headers=headers)
        ssl_ctx = build_ssl_context(self.data_dir) if url.lower().startswith('https://') else None
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=ssl_ctx) as resp:
                if resp.status != 200:
                    return None, None, None
                final_url = resp.geturl() or url
                resolved_base = _normalize_base_url(final_url.split('/api/releases/', 1)[0])
                data = json.loads(resp.read().decode('utf-8'))
                if isinstance(data, dict) and data.get('version'):
                    return data, None, resolved_base or repo_url
        except urllib.error.HTTPError as err:
            if err.code == 503:
                redir = self._extract_redirect_repo(err)
                return None, redir, None
            return None, None, None
        except Exception:
            return None, None, None
        return None, None, None

    def resolve_downloads_portal_url(self) -> str:
        settings = load_client_settings(self.data_dir)
        active = self.get_active_url() if callable(self.get_active_url) else None
        candidates = resolve_repo_candidates(settings, active, None, role=self.role, discover_timeout=0.55)
        tried: set[str] = set()
        idx = 0
        while idx < len(candidates):
            repo = candidates[idx]
            idx += 1
            if repo in tried:
                continue
            tried.add(repo)
            manifest, redirect_repo, resolved_base = self._fetch_manifest(repo, timeout=1.2)
            if manifest:
                target = resolved_base or repo
                if _is_loopback_url(target):
                    try:
                        parsed_t = urllib.parse.urlparse(target)
                        health = probe_server_health(target, timeout=0.8) or {}
                        ips = health.get('ips') if isinstance(health.get('ips'), list) else []
                        port = parsed_t.port or health.get('port') or 18200
                        if ips and ips[0]:
                            target = f"http://{ips[0]}:{port}"
                    except Exception:
                        pass
                return f"{target.rstrip('/')}/downloads"
            if redirect_repo and redirect_repo not in tried and redirect_repo not in candidates:
                candidates.insert(idx, redirect_repo)
        fallback = (
            settings.get('customRepoUrl')
            or settings.get('primaryServerUrl')
            or settings.get('adminUrl')
            or DEFAULT_ADMIN_URL
        ).rstrip('/')
        return f"{fallback}/downloads"

    def check_now(self, preferred_repo_url: str | None = None) -> dict:
        with self._lock:
            if self.state.get('status') in ('downloading', 'verifying', 'installing'):
                return self.get_state()

        self._set_state(status='checking', error='')
        settings = load_client_settings(self.data_dir)
        cluster_tok = str(settings.get('clusterUpdateToken') or '').strip()
        active = self.get_active_url() if callable(self.get_active_url) else None
        candidates = resolve_repo_candidates(settings, active, preferred_repo_url, role=self.role)
        tried: set[str] = set()
        idx = 0

        while idx < len(candidates):
            repo = candidates[idx]
            idx += 1
            if repo in tried:
                continue
            tried.add(repo)
            manifest, redirect_repo, resolved_base = self._fetch_manifest(repo, timeout=3.0, cluster_token=cluster_tok)
            if not manifest:
                if redirect_repo and redirect_repo not in tried and redirect_repo not in candidates:
                    candidates.insert(idx, redirect_repo)
                    try:
                        hit = probe_server_health(redirect_repo, timeout=1.0, allowed_roles=('server',))
                        if hit and hit.get('url'):
                            save_client_settings(self.data_dir, {'primaryServerUrl': hit['url']})
                    except Exception:
                        pass
                continue
            auth_repo = resolved_base or repo
            remote_ver = str(manifest.get('version') or '').strip()
            min_ver = str(manifest.get('minVersion') or remote_ver).strip()
            raw_rollout = manifest.get('rolloutPercent')
            rollout_pct = max(0, min(100, int(100 if raw_rollout is None else raw_rollout)))
            pinned_ver = str(manifest.get('pinnedVersion') or '').strip()
            station_pins = manifest.get('stationPins') if isinstance(manifest.get('stationPins'), dict) else {}
            install_id, node_id = self._get_station_ids()
            station_pin_ver = str(station_pins.get(install_id) or station_pins.get(node_id) or '').strip()
            effective_pin = station_pin_ver or pinned_ver

            assets = manifest.get('assets') if isinstance(manifest.get('assets'), dict) else {}
            target_ver = effective_pin or remote_ver
            asset = assets.get(self.asset_key) if isinstance(assets.get(self.asset_key), dict) else None
            is_rollback = False

            if effective_pin and effective_pin != self.current_version:
                is_rollback = is_below(effective_pin, self.current_version)
                if effective_pin != remote_ver:
                    hist = manifest.get('history') if isinstance(manifest.get('history'), list) else []
                    h_hit = next((h for h in hist if isinstance(h, dict) and str(h.get('version') or '') == effective_pin), None)
                    h_asset = (h_hit.get('assets') or {}).get(self.asset_key) if isinstance(h_hit, dict) and isinstance(h_hit.get('assets'), dict) else None
                    if isinstance(h_asset, dict) and h_asset.get('filename'):
                        asset = {
                            **(asset or {}),
                            **h_asset,
                            'available': True,
                        }

            newer = is_newer(target_ver, self.current_version)
            below_min = is_below(self.current_version, min_ver)
            pin_mismatch = bool(effective_pin and effective_pin != self.current_version)

            if (newer or below_min or pin_mismatch) and asset and asset.get('available') and asset.get('filename'):
                if not below_min and not pin_mismatch and rollout_pct < 100:
                    bucket_hash = hashlib.sha256(f'{target_ver}:{install_id}'.encode('utf-8')).hexdigest()
                    bucket = int(bucket_hash[:8], 16) % 100
                    if bucket >= rollout_pct:
                        with self._lock:
                            self._available_since_ts = None
                        self._set_state(
                            status='up_to_date',
                            latestVersion=self.current_version,
                            minVersion=min_ver,
                            mandatory=False,
                            repoUrl=auth_repo,
                            deferredByCanary=True,
                            rolloutPercent=rollout_pct,
                            error='',
                        )
                        return self.get_state()

                mandatory = bool(manifest.get('mandatory')) or below_min or pin_mismatch
                countdown = max(5, min(300, int(manifest.get('countdownSec') or 30)))
                needs_auth = (not bool(asset.get('public'))) and (not bool(manifest.get('authorized')))
                prev_err = _read_recent_update_failure(
                    self.data_dir,
                    self.role,
                    str(asset.get('filename') or ''),
                    str(asset.get('sha256') or ''),
                )
                with self._lock:
                    if self._available_since_ts is None:
                        self._available_since_ts = time.time()
                self._set_state(
                    status='available',
                    latestVersion=target_ver,
                    buildId=str(manifest.get('buildId') or ''),
                    minVersion=min_ver,
                    mandatory=mandatory,
                    isRollback=is_rollback,
                    rolloutPercent=rollout_pct,
                    deferredByCanary=False,
                    countdownSec=countdown,
                    changelog=str(manifest.get('changelog') or ''),
                    repoUrl=auth_repo,
                    filename=str(asset.get('filename') or ''),
                    sha256=str(asset.get('sha256') or ''),
                    signed=bool(asset.get('signed')),
                    signature=str(asset.get('signature') or ''),
                    sigAlg=str(asset.get('sigAlg') or ''),
                    totalBytes=int(asset.get('size') or 0),
                    progressPct=0,
                    downloadedBytes=0,
                    needsAuth=needs_auth,
                    error=prev_err,
                )
                _emit_update_telemetry(
                    self.data_dir,
                    self.role,
                    'UPDATE_AVAILABLE',
                    latestVersion=remote_ver,
                    currentVersion=self.current_version,
                    mandatory=mandatory,
                    needsAuth=needs_auth,
                    repoUrl=auth_repo,
                )
                return self.get_state()

            with self._lock:
                self._available_since_ts = None
            self._set_state(
                status='up_to_date',
                latestVersion=remote_ver or self.current_version,
                minVersion=min_ver,
                mandatory=False,
                repoUrl=auth_repo,
                error='',
            )
            return self.get_state()

        self._set_state(status='idle', error='')
        return self.get_state()

    def _unlock_with_password(self, repo_url: str, password: str) -> tuple[str, str]:
        cur_repo = repo_url.rstrip('/')
        for _ in range(3):
            url = f"{cur_repo}/api/releases/unlock"
            body = json.dumps({'password': password}).encode('utf-8')
            req = urllib.request.Request(
                url,
                data=body,
                headers={'Content-Type': 'application/json'},
                method='POST',
            )
            try:
                ssl_ctx = build_ssl_context(self.data_dir) if url.lower().startswith('https://') else None
                with urllib.request.urlopen(req, timeout=5.0, context=ssl_ctx) as resp:
                    data = json.loads(resp.read().decode('utf-8'))
                    if resp.status == 200 and data.get('ok') and data.get('token'):
                        return str(data['token']), cur_repo
            except urllib.error.HTTPError as err:
                if err.code == 503:
                    redir = self._extract_redirect_repo(err)
                    if redir and redir.rstrip('/') != cur_repo:
                        cur_repo = redir.rstrip('/')
                        continue
                raise RuntimeError('Senha do repositório inválida.')
        raise RuntimeError('Senha do repositório inválida.')

    def download_and_apply(
        self,
        download_token: str = '',
        repo_password: str = '',
        spawn_exit: bool = True,
        apply_installer: bool = True,
    ) -> dict:
        if not self._apply_lock.acquire(blocking=False):
            return {'ok': False, 'error': 'Atualização já está em andamento.'}

        part_path = ''
        final_path = ''
        try:
            st = self.get_state()
            if st.get('status') not in ('available', 'error') or not st.get('repoUrl'):
                st = self.check_now()
            if st.get('status') not in ('available', 'error') or not st.get('repoUrl') or not st.get('filename'):
                return {'ok': False, 'error': 'Nenhuma atualização pendente disponível no momento.'}

            repo_url = st['repoUrl'].rstrip('/')
            safe_name = os.path.basename(re.sub(r'[^A-Za-z0-9._-]', '_', st['filename']))
            if not safe_name:
                return {'ok': False, 'error': 'Nome de arquivo inválido no manifesto.'}

            tok = str(download_token or '').strip()
            if repo_password and not tok:
                try:
                    tok, repo_url = self._unlock_with_password(repo_url, repo_password)
                    self._set_state(repoUrl=repo_url)
                except Exception as exc:
                    self._set_state(status='available', needsAuth=True, error=str(exc))
                    return {'ok': False, 'needsAuth': True, 'error': str(exc)}

            settings = load_client_settings(self.data_dir)
            tmp_dir = os.path.join(tempfile.gettempdir(), 'ParksNM-Update')
            os.makedirs(tmp_dir, exist_ok=True)
            pre_ok, pre_err = self._run_pre_apply_checks(int(st.get('totalBytes') or 0), tmp_dir)
            if not pre_ok:
                _emit_update_telemetry(
                    self.data_dir,
                    self.role,
                    'UPDATE_PRECHECK_FAILED',
                    level='error',
                    message=pre_err,
                    latestVersion=str(st.get('latestVersion') or ''),
                )
                self._set_state(status='error', error=pre_err)
                return {'ok': False, 'error': pre_err}

            part_path = os.path.join(tmp_dir, f'{safe_name}.part')
            final_path = os.path.join(tmp_dir, safe_name)

            hasher = hashlib.sha256()
            downloaded = 0
            target_dl_ver = str(st.get('latestVersion') or '').strip()
            _emit_update_telemetry(
                self.data_dir,
                self.role,
                'UPDATE_DOWNLOAD_STARTED',
                latestVersion=target_dl_ver,
                filename=safe_name,
            )

            for hop in range(3):
                headers: dict[str, str] = {}
                if tok:
                    headers['Authorization'] = f'Bearer {tok}'
                if settings.get('clusterUpdateToken'):
                    headers['X-ParksNM-Cluster-Token'] = settings['clusterUpdateToken']

                ver_qs = f"?version={urllib.parse.quote(target_dl_ver)}" if target_dl_ver else ''
                dl_url = f"{repo_url}/api/releases/download/{self.asset_key}{ver_qs}"
                req = urllib.request.Request(dl_url, headers=headers)
                self._set_state(status='downloading', repoUrl=repo_url, progressPct=0, downloadedBytes=0, needsAuth=False, error='')

                hasher = hashlib.sha256()
                downloaded = 0
                last_emit = time.time()

                try:
                    ssl_dl = build_ssl_context(self.data_dir) if dl_url.lower().startswith('https://') else None
                    with urllib.request.urlopen(req, timeout=30.0, context=ssl_dl) as resp:
                        final_dl_url = resp.geturl() or dl_url
                        if '/api/releases/' in final_dl_url:
                            repo_url = final_dl_url.split('/api/releases/', 1)[0].rstrip('/')
                        content_len = int(resp.headers.get('Content-Length') or st.get('totalBytes') or 0)
                        with open(part_path, 'wb') as fh:
                            while True:
                                chunk = resp.read(65536)
                                if not chunk:
                                    break
                                fh.write(chunk)
                                hasher.update(chunk)
                                downloaded += len(chunk)
                                now = time.time()
                                if now - last_emit >= 0.2:
                                    pct = int((downloaded * 100) / content_len) if content_len > 0 else 0
                                    self._set_state(
                                        status='downloading',
                                        downloadedBytes=downloaded,
                                        totalBytes=content_len,
                                        progressPct=min(99, pct),
                                    )
                                    last_emit = now
                    break
                except urllib.error.HTTPError as http_err:
                    if os.path.exists(part_path):
                        try:
                            os.remove(part_path)
                        except Exception:
                            pass
                    if http_err.code == 503 and hop < 2:
                        redir = self._extract_redirect_repo(http_err)
                        if redir and redir.rstrip('/') != repo_url:
                            repo_url = redir.rstrip('/')
                            if repo_password:
                                try:
                                    tok, repo_url = self._unlock_with_password(repo_url, repo_password)
                                except Exception:
                                    pass
                            continue
                    if http_err.code == 401:
                        msg = 'Senha do portal necessária para baixar esta atualização.'
                        self._set_state(status='available', repoUrl=repo_url, needsAuth=True, error=msg)
                        return {'ok': False, 'needsAuth': True, 'error': msg}
                    msg = f'Erro HTTP {http_err.code} ao baixar atualização.'
                    self._set_state(status='error', repoUrl=repo_url, error=msg)
                    return {'ok': False, 'error': msg}

            self._set_state(status='verifying', downloadedBytes=downloaded, progressPct=100)
            actual_sha = hasher.hexdigest().lower()
            expected_sha = str(st.get('sha256') or '').strip().lower()
            if expected_sha and actual_sha != expected_sha:
                if os.path.exists(part_path):
                    try:
                        os.remove(part_path)
                    except Exception:
                        pass
                msg = f'Integridade SHA-256 inválida ({actual_sha[:12]} != {expected_sha[:12]}).'
                _emit_update_telemetry(self.data_dir, self.role, 'UPDATE_VERIFY_FAILED', level='error', message=msg)
                self._set_state(status='error', error=msg)
                return {'ok': False, 'error': msg}

            os.replace(part_path, final_path)
            part_path = ''

            allow_unsigned = str(os.environ.get('PARKSNM_ALLOW_UNSIGNED_UPDATE_DEV') or '').strip() == '1'
            sig_val = str(st.get('signature') or '').strip()
            if not allow_unsigned:
                if not bool(st.get('signed')) or not sig_val:
                    try:
                        os.remove(final_path)
                    except Exception:
                        pass
                    msg = 'Pacote sem assinatura criptográfica Ed25519 válida (UPDATE_SIGNATURE_MISSING).'
                    _emit_update_telemetry(self.data_dir, self.role, 'UPDATE_SIGNATURE_INVALID', level='error', message=msg)
                    self._set_state(status='error', error=msg)
                    return {'ok': False, 'error': msg}
                ed_ok, ed_err = verify_release_ed25519_signature(
                    self.asset_key,
                    target_dl_ver,
                    safe_name,
                    downloaded,
                    actual_sha,
                    sig_val,
                )
                if not ed_ok:
                    try:
                        os.remove(final_path)
                    except Exception:
                        pass
                    msg = f'{ed_err} (UPDATE_SIGNATURE_INVALID)'
                    _emit_update_telemetry(self.data_dir, self.role, 'UPDATE_SIGNATURE_INVALID', level='error', message=msg)
                    self._set_state(status='error', error=msg)
                    return {'ok': False, 'error': msg}

            sig_ok, sig_err = self._verify_authenticode_if_signed(final_path, bool(st.get('authenticodeSigned')))
            if not sig_ok:
                try:
                    os.remove(final_path)
                except Exception:
                    pass
                _emit_update_telemetry(self.data_dir, self.role, 'UPDATE_VERIFY_FAILED', level='error', message=sig_err)
                self._set_state(status='error', error=sig_err)
                return {'ok': False, 'error': sig_err}

            _emit_update_telemetry(self.data_dir, self.role, 'UPDATE_VERIFY_OK', filename=safe_name, sha256=actual_sha[:16])
            self._set_state(status='installing', progressPct=100)

            if not apply_installer:
                return {'ok': True, 'installerPath': final_path, 'sha256': actual_sha}

            if os.name == 'nt':
                res = self._apply_windows_installer(final_path, spawn_exit=spawn_exit, sha256_hex=actual_sha)
                return res

            return self._apply_linux_tarball(final_path, spawn_exit=spawn_exit)
        except Exception as exc:
            if part_path and os.path.exists(part_path):
                try:
                    os.remove(part_path)
                except Exception:
                    pass
            msg = str(exc) or 'Falha ao atualizar ParksNM.'
            self._set_state(status='error', error=msg)
            return {'ok': False, 'error': msg}
        finally:
            self._apply_lock.release()

    def _write_windows_trampoline(
        self,
        installer_path: str,
        silent_flag: str,
        clean_install_dir: str,
        target_exe: str,
        extra_launch_str: str,
        persist_log: str,
        sha256_hex: str = '',
    ) -> dict[str, str]:
        upd_dir = os.path.join(tempfile.gettempdir(), 'ParksNM-Update')
        os.makedirs(upd_dir, exist_ok=True)
        _prune_old_update_files(upd_dir, keep_paths={installer_path})

        ps_path = os.path.join(upd_dir, f'apply-{self.role}.ps1')
        params_path = os.path.join(upd_dir, f'params-{self.role}.json')
        log_path = os.path.join(upd_dir, f'install-{self.role}.log')
        tramp_log = os.path.join(upd_dir, f'trampoline-{self.role}.log')
        started_file = os.path.join(upd_dir, f'started-{self.role}.flag')
        cancel_file = os.path.join(upd_dir, f'cancel-{self.role}.flag')
        nonce = uuid.uuid4().hex

        telem_dir = os.path.join(self.data_dir, 'telemetry') if self.data_dir else upd_dir
        os.makedirs(telem_dir, exist_ok=True)
        result_file = os.path.join(telem_dir, f'update-result-{self.role}.json')

        for p in (started_file, cancel_file):
            if os.path.exists(p):
                try:
                    os.remove(p)
                except Exception:
                    pass

        params_obj = {
            'role': self.role,
            'fromVersion': self.current_version,
            'parentPid': os.getpid(),
            'installerPath': installer_path,
            'sha256': sha256_hex,
            'installDir': clean_install_dir,
            'logPath': log_path,
            'trampLogPath': tramp_log,
            'startedFile': started_file,
            'cancelFile': cancel_file,
            'nonce': nonce,
            'resultFile': result_file,
            'targetExe': target_exe,
            'silentFlag': silent_flag,
            'extraLaunchArgs': extra_launch_str,
            'persistLogPath': persist_log,
        }
        with open(params_path, 'w', encoding='utf-8') as f:
            json.dump(params_obj, f, ensure_ascii=False, indent=2)

        ps_body = r"""param(
  [Parameter(Mandatory=$true)][string]$ParamsPath
)
$ErrorActionPreference = "Continue"
$cfg = Get-Content -Path $ParamsPath -Raw -Encoding UTF8 | ConvertFrom-Json
$Role = [string]$cfg.role
$FromVersion = [string]$cfg.fromVersion
$ParentPid = [int]$cfg.parentPid
$InstallerPath = [string]$cfg.installerPath
$Sha256 = [string]$cfg.sha256
$InstallDir = [string]$cfg.installDir
$LogPath = [string]$cfg.logPath
$TrampLogPath = [string]$cfg.trampLogPath
$StartedFile = [string]$cfg.startedFile
$CancelFile = [string]$cfg.cancelFile
$Nonce = [string]$cfg.nonce
$ResultFile = [string]$cfg.resultFile
$TargetExe = [string]$cfg.targetExe
$SilentFlag = if ($cfg.silentFlag) { [string]$cfg.silentFlag } else { "/VERYSILENT" }
$ExtraLaunchArgs = [string]$cfg.extraLaunchArgs
$PersistLogPath = [string]$cfg.persistLogPath

function Write-TLog([string]$msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $msg
  if ($TrampLogPath) { try { Add-Content -Path $TrampLogPath -Value $line -Encoding UTF8 } catch {} }
  if ($PersistLogPath) { try { Add-Content -Path $PersistLogPath -Value $line -Encoding UTF8 } catch {} }
}

function Write-UpdateResult([int]$code, [string]$tail, [string]$relaunchMode) {
  if (-not $ResultFile) { return }
  try {
    $resDir = Split-Path -Parent $ResultFile
    if ($resDir) { New-Item -ItemType Directory -Force -Path $resDir | Out-Null }
    $obj = [ordered]@{
      ts = [double][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
      role = $Role
      fromVersion = $FromVersion
      sha256 = $Sha256
      installerPath = $InstallerPath
      exitCode = $code
      errorTail = $tail
      relaunchMode = $relaunchMode
    }
    $tmp = "$ResultFile.tmp.$PID"
    $json = $obj | ConvertTo-Json -Depth 4
    [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -Path $tmp -Destination $ResultFile -Force
  } catch {
    Write-TLog ("Falha ao gravar resultFile: " + $_.Exception.Message)
  }
}

try {
  if ($CancelFile -and (Test-Path $CancelFile)) {
    $cancelNonce = (Get-Content -Path $CancelFile -Raw -Encoding UTF8).Trim()
    if (-not $cancelNonce -or $cancelNonce -eq $Nonce) {
      Write-TLog "Cancelamento detectado antes da execucao (nonce=$Nonce). Abortando trampoline."
      exit 0
    }
  }
  if ($StartedFile) {
    Set-Content -Path $StartedFile -Value ("$PID|$Nonce") -Encoding UTF8
  }
  Write-TLog ("Trampoline iniciado PID=$PID role=$Role installer=$InstallerPath dir=$InstallDir nonce=$Nonce")
  if ($ParentPid -gt 0) {
    Wait-Process -Id $ParentPid -Timeout 25 -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 500
  $cleanDir = $InstallDir.TrimEnd("\", "/")
  if ($cleanDir) {
    $prefix = $cleanDir + "\"
    $wvTag = "webview2-$Role"
    function Find-LockedProcs {
      Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.ProcessId -ne $PID -and (
          ($_.ExecutablePath -and ($_.ExecutablePath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) -or ($TargetExe -and $_.ExecutablePath -ieq $TargetExe))) -or
          ($_.Name -ieq "msedgewebview2.exe" -and $_.CommandLine -and $_.CommandLine.IndexOf($wvTag, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
        )
      }
    }
    foreach ($p in @(Find-LockedProcs)) {
      try { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
    }
    foreach ($procName in @("ParksNM", "ParksNM-Client", "ParksNM-Server")) {
      Get-Process -Name $procName -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $PID } | Stop-Process -Force -ErrorAction SilentlyContinue
    }
    $pyDll = Join-Path $cleanDir "_internal\python312.dll"
    function Test-FileUnlocked([string]$FilePath) {
      if (-not $FilePath -or -not (Test-Path $FilePath)) { return $true }
      try {
        $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        $fs.Close()
        return $true
      } catch {
        return $false
      }
    }
    for ($i = 0; $i -lt 50; $i++) {
      $procsGone = (@(Find-LockedProcs).Count -eq 0)
      $exeFree = (Test-FileUnlocked $TargetExe)
      $dllFree = (Test-FileUnlocked $pyDll)
      if ($procsGone -and $exeFree -and $dllFree) { break }
      Start-Sleep -Milliseconds 300
      if (($i % 8) -eq 7) {
        foreach ($p in @(Find-LockedProcs)) {
          try { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
        }
        foreach ($procName in @("ParksNM", "ParksNM-Client", "ParksNM-Server")) {
          Get-Process -Name $procName -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $PID } | Stop-Process -Force -ErrorAction SilentlyContinue
        }
      }
    }
  }

  $parts = @($SilentFlag, "/SUPPRESSMSGBOXES", "/NORESTART", "/SP-", "/CLOSEAPPLICATIONS", "/FORCECLOSEAPPLICATIONS", "/LAUNCHAFTER")
  if ($LogPath) { $parts += ("/LOG=`"{0}`"" -f $LogPath) }
  if ($cleanDir) { $parts += ("/DIR=`"{0}`"" -f $cleanDir) }
  if ($ExtraLaunchArgs -match "--headless") { $parts += "/HEADLESS" }
  $argString = ($parts -join " ")
  Write-TLog ("Executando Inno Setup: $InstallerPath $argString")
  $proc = Start-Process -FilePath $InstallerPath -ArgumentList $argString -PassThru
  if ($proc) {
    while (-not $proc.HasExited) {
      Start-Sleep -Milliseconds 200
      try { $proc.Refresh() } catch {}
    }
    try { $code = [int]$proc.ExitCode } catch { $code = 0 }
  } else {
    $code = -1
  }
  if ($code -eq 5) {
    Write-TLog ("Inno Setup retornou ExitCode=5 (lock transitório). Encerrando locks e retentando em 3s...")
    foreach ($procName in @("ParksNM", "ParksNM-Client", "ParksNM-Server")) {
      Get-Process -Name $procName -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $PID } | Stop-Process -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 3
    $proc2 = Start-Process -FilePath $InstallerPath -ArgumentList $argString -PassThru
    if ($proc2) {
      while (-not $proc2.HasExited) {
        Start-Sleep -Milliseconds 200
        try { $proc2.Refresh() } catch {}
      }
      try { $code = [int]$proc2.ExitCode } catch { $code = 0 }
    }
  }
  Write-TLog ("Inno Setup finalizado com ExitCode=$code")

  $errTail = ""
  if ($code -ne 0 -and $LogPath -and (Test-Path $LogPath)) {
    try {
      $errTail = (Get-Content -Path $LogPath -Tail 15 -Encoding UTF8 -ErrorAction SilentlyContinue) -join " | "
    } catch {}
  }

  $relaunchMode = "skipped"
  if ($TargetExe -and (Test-Path $TargetExe)) {
    if ($code -eq 0) {
      Start-Sleep -Milliseconds 2500
    } else {
      Start-Sleep -Milliseconds 600
    }
    $alreadyRunning = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
      $_.ExecutablePath -and ($_.ExecutablePath -ieq $TargetExe)
    }
    if (-not $alreadyRunning) {
      $relaunchMode = if ($code -eq 0) { "trampoline-fallback" } else { "recovery-after-error" }
      Write-TLog ("Relancamento ($relaunchMode) de $TargetExe args=$ExtraLaunchArgs")
      $workDir = Split-Path -Parent $TargetExe
      if ($ExtraLaunchArgs) {
        Start-Process -FilePath $TargetExe -ArgumentList $ExtraLaunchArgs -WorkingDirectory $workDir | Out-Null
      } else {
        Start-Process -FilePath $TargetExe -WorkingDirectory $workDir | Out-Null
      }
    } else {
      $relaunchMode = "installer-run"
      Write-TLog "Aplicativo ja relancado pelo instalador."
    }
  } else {
    Write-TLog "AVISO: TargetExe nao encontrado para relancamento: $TargetExe"
  }
  Write-UpdateResult -code $code -tail $errTail -relaunchMode $relaunchMode
} catch {
  $errMsg = $_.Exception.Message
  Write-TLog ("ERRO no trampoline: $errMsg")
  Write-UpdateResult -code -2 -tail $errMsg -relaunchMode "exception"
  if ($TargetExe -and (Test-Path $TargetExe)) {
    try {
      $workDir = Split-Path -Parent $TargetExe
      Start-Process -FilePath $TargetExe -WorkingDirectory $workDir | Out-Null
    } catch {}
  }
}
"""
        with open(ps_path, 'w', encoding='utf-8') as f:
            f.write(ps_body)
        return {
            'psPath': ps_path,
            'paramsPath': params_path,
            'logPath': log_path,
            'trampLog': tramp_log,
            'startedFile': started_file,
            'cancelFile': cancel_file,
            'nonce': nonce,
            'resultFile': result_file,
        }

    def _wait_started_flag(self, started_file: str, nonce: str, timeout: float, proc: subprocess.Popen | None = None) -> bool:
        deadline = time.time() + timeout
        while time.time() < deadline:
            if os.path.exists(started_file):
                try:
                    raw = open(started_file, 'r', encoding='utf-8', errors='replace').read().strip()
                    if nonce in raw:
                        return True
                except Exception:
                    return True
            if proc is not None and proc.poll() is not None and not os.path.exists(started_file):
                return False
            time.sleep(0.08)
        return os.path.exists(started_file)

    def _spawn_detached_wmi(self, ps_exe: str, ps_args: list[str]) -> int | None:
        cmd_line = subprocess.list2cmdline([ps_exe, *ps_args])
        cmd_b64 = base64.b64encode(cmd_line.encode('utf-16le')).decode('ascii') if 'base64' in globals() else ''
        if not cmd_b64:
            import base64 as _b64
            cmd_b64 = _b64.b64encode(cmd_line.encode('utf-16le')).decode('ascii')
        helper = (
            "$cmd=[System.Text.Encoding]::Unicode.GetString([System.Convert]::FromBase64String('"
            + cmd_b64
            + "')); "
            "$sc=(New-CimClass -ClassName Win32_ProcessStartup -Namespace root/cimv2 -ErrorAction SilentlyContinue); "
            "$si=New-CimInstance -ClassName Win32_ProcessStartup -Namespace root/cimv2 -ClientOnly -Property @{ShowWindow=[uint16]0} -ErrorAction SilentlyContinue; "
            "$args=@{CommandLine=$cmd}; if($si){$args['ProcessStartupInformation']=$si}; "
            "$r=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments $args; "
            "if($r.ReturnValue -ne 0){exit $r.ReturnValue}; Write-Output ([int]$r.ProcessId)"
        )
        creation = (
            getattr(subprocess, 'CREATE_NO_WINDOW', 0x08000000)
            | getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0x00000200)
        )
        out = subprocess.run(
            [ps_exe, '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', helper],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=10.0,
            creationflags=creation,
        )
        if out.returncode != 0:
            raise OSError(f'WMI Win32_Process.Create rc={out.returncode}: {out.stderr.strip()}')
        val = (out.stdout or '').strip().splitlines()[-1].strip()
        return int(val) if val.isdigit() else 0

    def _apply_windows_installer(self, installer_path: str, spawn_exit: bool = True, sha256_hex: str = '') -> dict:
        ps_exe = os.path.join(os.environ.get('SystemRoot') or r'C:\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        if not os.path.isfile(ps_exe):
            ps_exe = 'powershell.exe'

        clean_install_dir = (self.install_dir or '').rstrip('\\/')
        exe_name = (
            'ParksNM-Client.exe'
            if self.role == 'client'
            else ('ParksNM-Server.exe' if self.role == 'server' else 'ParksNM.exe')
        )
        target_exe = (
            sys.executable
            if getattr(sys, 'frozen', False)
            else (os.path.join(clean_install_dir, exe_name) if clean_install_dir else '')
        )
        extra_launch_str = ' '.join(self.extra_launch_args).strip()
        persist_log = os.path.join(self.data_dir, 'update-last.log') if self.data_dir else ''

        can_silent_direct = _is_win_admin() or (
            self.role == 'client' and (not clean_install_dir or _is_dir_writable(clean_install_dir))
        )
        silent_flag = '/VERYSILENT' if can_silent_direct else '/SILENT'

        meta = self._write_windows_trampoline(
            installer_path=installer_path,
            silent_flag=silent_flag,
            clean_install_dir=clean_install_dir,
            target_exe=target_exe,
            extra_launch_str=extra_launch_str,
            persist_log=persist_log,
            sha256_hex=sha256_hex,
        )
        ps_args = [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-WindowStyle',
            'Hidden',
            '-File',
            meta['psPath'],
            '-ParamsPath',
            meta['paramsPath'],
        ]

        pid = None
        launch_mode = 'direct'
        if can_silent_direct:
            base_flags = (
                getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0x00000200)
                | getattr(subprocess, 'CREATE_NO_WINDOW', 0x08000000)
            )
            breakaway = 0x01000000
            proc = None
            try:
                proc = subprocess.Popen(
                    [ps_exe, *ps_args],
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=base_flags | breakaway,
                    close_fds=True,
                )
                pid = proc.pid
                launch_mode = 'breakaway'
            except OSError:
                try:
                    pid = self._spawn_detached_wmi(ps_exe, ps_args)
                    launch_mode = 'wmi-detached'
                except Exception:
                    proc = subprocess.Popen(
                        [ps_exe, *ps_args],
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        creationflags=base_flags,
                        close_fds=True,
                    )
                    pid = proc.pid
                    launch_mode = 'fallback-same-job'

            if not self._wait_started_flag(meta['startedFile'], meta['nonce'], 12.0, proc=proc):
                try:
                    with open(meta['cancelFile'], 'w', encoding='utf-8') as cf:
                        cf.write(meta['nonce'])
                except Exception:
                    pass
                msg = 'Instalador auxiliar não confirmou inicialização dentro de 12s.'
                _emit_update_telemetry(self.data_dir, self.role, 'UPDATE_TRAMPOLINE_TIMEOUT', level='error', launchMode=launch_mode)
                self._set_state(status='error', error=msg)
                return {'ok': False, 'error': msg}
        else:
            launch_mode = 'uac-runas'
            try:
                ctypes.windll.ole32.CoInitializeEx(None, 2)
            except Exception:
                pass
            shell32 = ctypes.windll.shell32
            shell32.ShellExecuteW.argtypes = [
                ctypes.wintypes.HWND,
                ctypes.wintypes.LPCWSTR,
                ctypes.wintypes.LPCWSTR,
                ctypes.wintypes.LPCWSTR,
                ctypes.wintypes.LPCWSTR,
                ctypes.c_int,
            ]
            shell32.ShellExecuteW.restype = ctypes.c_void_p
            arg_str = subprocess.list2cmdline(ps_args)
            rc = shell32.ShellExecuteW(None, 'runas', ps_exe, arg_str, None, 0)
            rc_val = int(rc or 0)
            if rc_val <= 32:
                msg = f'Elevação UAC cancelada ou recusada (código {rc_val}).'
                _emit_update_telemetry(self.data_dir, self.role, 'UPDATE_UAC_DENIED', level='warn', code=rc_val)
                self._set_state(status='available', error=msg)
                return {'ok': False, 'error': msg}
            if not self._wait_started_flag(meta['startedFile'], meta['nonce'], 45.0):
                try:
                    with open(meta['cancelFile'], 'w', encoding='utf-8') as cf:
                        cf.write(meta['nonce'])
                except Exception:
                    pass
                msg = 'Tempo esgotado aguardando confirmação UAC para instalar a atualização.'
                _emit_update_telemetry(self.data_dir, self.role, 'UPDATE_UAC_TIMEOUT', level='error')
                self._set_state(status='available', error=msg)
                return {'ok': False, 'error': msg}

        _emit_update_telemetry(
            self.data_dir,
            self.role,
            'UPDATE_TRAMPOLINE_STARTED',
            launchMode=launch_mode,
            pid=pid,
            spawnExit=bool(spawn_exit),
        )
        if spawn_exit:
            if callable(self.on_before_exit):
                try:
                    self.on_before_exit()
                except Exception:
                    pass
            time.sleep(1.2)
            os._exit(0)
        return {
            'ok': True,
            'installerPath': installer_path,
            'pid': pid,
            'launchMode': launch_mode,
            'trampoline': meta['psPath'],
            'trampolineLog': meta['trampLog'],
            'startedFile': meta['startedFile'],
            'resultFile': meta['resultFile'],
        }

    def _apply_linux_tarball(self, tarball_path: str, spawn_exit: bool = True) -> dict:
        import tarfile

        stage = tempfile.mkdtemp(prefix='parksnm-stage-')
        try:
            with tarfile.open(tarball_path, 'r:gz') as tf:
                try:
                    tf.extractall(stage, filter='data')
                except TypeError:
                    tf.extractall(stage)
            entries = [os.path.join(stage, name) for name in os.listdir(stage) if os.path.isdir(os.path.join(stage, name))]
            src_root = entries[0] if len(entries) == 1 else stage
            target_dir = self.install_dir or os.path.dirname(os.path.abspath(__file__))
            if not os.access(target_dir, os.W_OK):
                upd_script = os.path.join(target_dir, 'parksnm-update.sh')
                if os.path.isfile(upd_script):
                    res = subprocess.run(['sudo', '-n', 'bash', upd_script], capture_output=True, text=True, timeout=60)
                    if res.returncode == 0:
                        if spawn_exit and callable(self.on_before_exit):
                            self.on_before_exit()
                        if spawn_exit:
                            os.execv(sys.executable, [sys.executable, *sys.argv])
                        return {'ok': True, 'installerPath': tarball_path}
                msg = f'Permissão insuficiente para gravar atualização em {target_dir}. Execute com sudo.'
                self._set_state(status='error', error=msg)
                return {'ok': False, 'error': msg}

            for item in os.listdir(src_root):
                s = os.path.join(src_root, item)
                d = os.path.join(target_dir, item)
                if os.path.isdir(s):
                    shutil.copytree(s, d, dirs_exist_ok=True)
                else:
                    shutil.copy2(s, d)
            if spawn_exit and callable(self.on_before_exit):
                try:
                    self.on_before_exit()
                except Exception:
                    pass
            if spawn_exit:
                os.execv(sys.executable, [sys.executable, *sys.argv])
            return {'ok': True, 'installerPath': tarball_path}
        finally:
            shutil.rmtree(stage, ignore_errors=True)

    def start_watchdog(self, auto_apply_headless: bool = False):
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(
            target=self._loop,
            args=(auto_apply_headless,),
            daemon=True,
        )
        self._thread.start()

    def _loop(self, auto_apply_headless: bool):
        if self._stop_event.wait(8.0):
            return
        poll_sec = max(10, int(os.environ.get('UNM_UPDATE_POLL_SEC') or 300))
        while not self._stop_event.is_set():
            st = self.check_now()
            if (
                auto_apply_headless
                and st.get('status') == 'available'
                and st.get('mandatory')
                and not st.get('needsAuth')
                and not st.get('error')
            ):
                can_elevate = self.role == 'client'
                if os.name == 'nt' and not can_elevate:
                    try:
                        can_elevate = bool(ctypes.windll.shell32.IsUserAnAdmin())
                    except Exception:
                        can_elevate = False
                if can_elevate:
                    with self._lock:
                        avail_ts = self._available_since_ts or time.time()
                    if time.time() - avail_ts >= int(st.get('countdownSec') or 30) + 5:
                        self.download_and_apply(spawn_exit=True)
            if self._stop_event.wait(poll_sec):
                break

    def stop(self):
        self._stop_event.set()
