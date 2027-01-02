import base64
import csv
from concurrent.futures import ThreadPoolExecutor
import datetime
import getpass
import gzip
import hashlib
import hmac
import json
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

def _load_app_version(default: str = '3.5.0') -> str:
    candidates: list[str] = []
    meipass = getattr(sys, '_MEIPASS', None)
    if meipass:
        candidates.append(os.path.join(meipass, 'VERSION'))
    if getattr(sys, 'frozen', False):
        exe_dir = os.path.dirname(os.path.abspath(sys.executable))
        candidates.append(os.path.join(exe_dir, 'VERSION'))
        candidates.append(os.path.join(exe_dir, '_internal', 'VERSION'))
    candidates.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'VERSION'))
    for cand in candidates:
        try:
            if os.path.isfile(cand):
                val = Path(cand).read_text(encoding='utf-8').strip()
                if re.match(r'^\d+\.\d+\.\d+', val):
                    return val
        except Exception:
            pass
    return default


def _load_app_build_id(default: str = '') -> str:
    candidates: list[str] = []
    meipass = getattr(sys, '_MEIPASS', None)
    if meipass:
        candidates.append(os.path.join(meipass, 'BUILD_ID'))
    if getattr(sys, 'frozen', False):
        exe_dir = os.path.dirname(os.path.abspath(sys.executable))
        candidates.append(os.path.join(exe_dir, 'BUILD_ID'))
        candidates.append(os.path.join(exe_dir, '_internal', 'BUILD_ID'))
    base_dir = os.path.dirname(os.path.abspath(__file__))
    candidates.append(os.path.join(base_dir, 'BUILD_ID'))
    candidates.append(os.path.join(base_dir, 'build', 'BUILD_ID'))
    for cand in candidates:
        try:
            if os.path.isfile(cand):
                val = Path(cand).read_text(encoding='utf-8').strip()
                if val:
                    return val[:64]
        except Exception:
            pass
    return default


APP_VERSION = _load_app_version('3.5.0')
APP_BUILD_ID = _load_app_build_id('')
DISCOVERY_PORT = 18201
DISCOVERY_MAGIC = b'PARKSNM_DISCOVER_V1'
SERVER_BEACON_MAGIC = 'PARKSNM_SRV_BEACON_V1'
ADMIN_ANNOUNCE_MAGIC = 'PARKSNM_ADM_ANNOUNCE_V1'

_ROLE_MUTEX_HANDLES: list[int] = []

if os.name == 'nt':
    import ctypes as _lc_ctypes

    class _LcWinIoCounters(_lc_ctypes.Structure):
        _fields_ = [
            ('ReadOperationCount', _lc_ctypes.c_uint64),
            ('WriteOperationCount', _lc_ctypes.c_uint64),
            ('OtherOperationCount', _lc_ctypes.c_uint64),
            ('ReadTransferCount', _lc_ctypes.c_uint64),
            ('WriteTransferCount', _lc_ctypes.c_uint64),
            ('OtherTransferCount', _lc_ctypes.c_uint64),
        ]

    class _LcWinJobBasicLimitInfo(_lc_ctypes.Structure):
        _fields_ = [
            ('PerProcessUserTimeLimit', _lc_ctypes.c_int64),
            ('PerJobUserTimeLimit', _lc_ctypes.c_int64),
            ('LimitFlags', _lc_ctypes.c_uint32),
            ('MinimumWorkingSetSize', _lc_ctypes.c_size_t),
            ('MaximumWorkingSetSize', _lc_ctypes.c_size_t),
            ('ActiveProcessLimit', _lc_ctypes.c_uint32),
            ('Affinity', _lc_ctypes.c_size_t),
            ('PriorityClass', _lc_ctypes.c_uint32),
            ('SchedulingClass', _lc_ctypes.c_uint32),
        ]

    class _LcWinJobExtLimitInfo(_lc_ctypes.Structure):
        _fields_ = [
            ('BasicLimitInformation', _LcWinJobBasicLimitInfo),
            ('IoInfo', _LcWinIoCounters),
            ('ProcessMemoryLimit', _lc_ctypes.c_size_t),
            ('JobMemoryLimit', _lc_ctypes.c_size_t),
            ('PeakProcessMemoryUsed', _lc_ctypes.c_size_t),
            ('PeakJobMemoryUsed', _lc_ctypes.c_size_t),
        ]

    _lc_kernel32 = _lc_ctypes.WinDLL('kernel32')
    _lc_kernel32.CreateJobObjectW.argtypes = [_lc_ctypes.c_void_p, _lc_ctypes.c_wchar_p]
    _lc_kernel32.CreateJobObjectW.restype = _lc_ctypes.c_void_p
    _lc_kernel32.SetInformationJobObject.argtypes = [
        _lc_ctypes.c_void_p,
        _lc_ctypes.c_int,
        _lc_ctypes.c_void_p,
        _lc_ctypes.c_uint32,
    ]
    _lc_kernel32.SetInformationJobObject.restype = _lc_ctypes.c_int
    _lc_kernel32.OpenProcess.argtypes = [_lc_ctypes.c_uint32, _lc_ctypes.c_int, _lc_ctypes.c_uint32]
    _lc_kernel32.OpenProcess.restype = _lc_ctypes.c_void_p
    _lc_kernel32.AssignProcessToJobObject.argtypes = [_lc_ctypes.c_void_p, _lc_ctypes.c_void_p]
    _lc_kernel32.AssignProcessToJobObject.restype = _lc_ctypes.c_int
    _lc_kernel32.CloseHandle.argtypes = [_lc_ctypes.c_void_p]
    _lc_kernel32.CloseHandle.restype = _lc_ctypes.c_int


def create_kill_on_close_job():
    """Cria Win32 Job Object com KILL_ON_JOB_CLOSE + BREAKAWAY_OK para encerrar filhos Node sem matar o trampoline de update."""
    if os.name != 'nt':
        return None
    try:
        job = _lc_kernel32.CreateJobObjectW(None, None)
        if not job:
            return None
        info = _LcWinJobExtLimitInfo()
        # 0x2000 KILL_ON_JOB_CLOSE | 0x0800 BREAKAWAY_OK | 0x1000 SILENT_BREAKAWAY_OK
        info.BasicLimitInformation.LimitFlags = 0x2000 | 0x0800 | 0x1000
        ok = _lc_kernel32.SetInformationJobObject(job, 9, _lc_ctypes.byref(info), _lc_ctypes.sizeof(info))
        if not ok:
            _lc_kernel32.CloseHandle(job)
            return None
        return job
    except Exception:
        return None


def assign_pid_to_job(job_handle, pid: int) -> None:
    if os.name != 'nt' or not job_handle or not pid:
        return
    try:
        proc_h = _lc_kernel32.OpenProcess(0x0101, 0, int(pid))
        if proc_h:
            try:
                _lc_kernel32.AssignProcessToJobObject(job_handle, proc_h)
            finally:
                _lc_kernel32.CloseHandle(proc_h)
    except Exception:
        pass


_ROLE_POSIX_FDS: list[int] = []


def acquire_role_mutex(role: str, suffix: str = '') -> bool:
    role_norm = re.sub(r'[^a-z0-9_-]', '', str(role or 'client').strip().lower()) or 'client'
    sfx_norm = re.sub(r'[^a-z0-9_-]', '', str(suffix or '').strip().lower())
    key = f'{role_norm}_{sfx_norm}' if sfx_norm else role_norm
    if os.name == 'nt':
        try:
            k32 = _lc_ctypes.WinDLL('kernel32', use_last_error=True)
            k32.CreateMutexW.argtypes = [_lc_ctypes.c_void_p, _lc_ctypes.c_int, _lc_ctypes.c_wchar_p]
            k32.CreateMutexW.restype = _lc_ctypes.c_void_p
            k32.CloseHandle.argtypes = [_lc_ctypes.c_void_p]
            k32.CloseHandle.restype = _lc_ctypes.c_int

            name = f'Local\\ParksNM_{key}_Mutex'
            handle = k32.CreateMutexW(None, False, name)
            last_err = _lc_ctypes.get_last_error()
            if handle:
                if last_err == 183:  # ERROR_ALREADY_EXISTS
                    k32.CloseHandle(handle)
                    return False
                _ROLE_MUTEX_HANDLES.append(handle)
                return True
            return last_err != 5
        except Exception:
            return True
    try:
        import fcntl
        uid = os.getuid() if hasattr(os, 'getuid') else 0
        lock_path = os.path.join('/tmp', f'parksnm-{key}-{uid}.lock')
        fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            _ROLE_POSIX_FDS.append(fd)
            return True
        except BlockingIOError:
            os.close(fd)
            return False
    except Exception:
        return True


def release_role_mutexes() -> None:
    if os.name == 'nt':
        while _ROLE_MUTEX_HANDLES:
            h = _ROLE_MUTEX_HANDLES.pop()
            try:
                _lc_kernel32.CloseHandle(h)
            except Exception:
                pass
        return
    while _ROLE_POSIX_FDS:
        fd = _ROLE_POSIX_FDS.pop()
        try:
            os.close(fd)
        except Exception:
            pass


def ipc_descriptor_path(data_dir: str, role: str, suffix: str = '') -> str:
    r = re.sub(r'[^a-z0-9_-]', '', str(role or 'client').strip().lower()) or 'client'
    s = re.sub(r'[^a-z0-9_-]', '', str(suffix or '').strip().lower())
    fname = f'ipc-{r}-{s}.json' if s else f'ipc-{r}.json'
    return os.path.join(data_dir, fname)


class _IpcServerHandle:
    def __init__(self, srv_sock: socket.socket, stop_ev: threading.Event, desc_path: str):
        self._sock = srv_sock
        self._stop = stop_ev
        self._desc = desc_path

    def stop(self) -> None:
        self._stop.set()
        try:
            self._sock.close()
        except Exception:
            pass
        try:
            if self._desc and os.path.isfile(self._desc):
                cur = _read_json_dict(self._desc)
                if int(cur.get('pid') or 0) == os.getpid():
                    os.remove(self._desc)
        except Exception:
            pass


def start_ipc_server(
    role: str,
    data_dir: str,
    on_activate=None,
    on_shutdown=None,
    headless: bool = False,
    suffix: str = '',
) -> _IpcServerHandle | None:
    if not data_dir:
        return None
    try:
        os.makedirs(data_dir, exist_ok=True)
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(('127.0.0.1', 0))
        srv.listen(8)
        srv.settimeout(0.6)
        port = srv.getsockname()[1]
        secret = uuid.uuid4().hex
        desc_path = ipc_descriptor_path(data_dir, role, suffix=suffix)
        _write_json_atomic(
            desc_path,
            {
                'pid': os.getpid(),
                'port': port,
                'role': role,
                'suffix': suffix,
                'headless': bool(headless),
                'secret': secret,
                'startedAt': time.time(),
            },
            indent=2,
        )
        stop_ev = threading.Event()

        def _serve():
            while not stop_ev.is_set():
                try:
                    conn, _addr = srv.accept()
                except socket.timeout:
                    continue
                except Exception:
                    break
                with conn:
                    try:
                        conn.settimeout(1.5)
                        raw = conn.recv(4096).decode('utf-8', errors='replace').strip()
                        req = json.loads(raw) if raw else {}
                        if not isinstance(req, dict) or req.get('secret') != secret:
                            conn.sendall(b'{"ok":false,"error":"unauthorized"}\n')
                            continue
                        cmd = str(req.get('cmd') or '').upper()
                        if cmd == 'PING' or cmd == 'STATUS':
                            conn.sendall(
                                (json.dumps({'ok': True, 'pid': os.getpid(), 'role': role, 'headless': bool(headless)}) + '\n').encode('utf-8')
                            )
                        elif cmd == 'ACTIVATE':
                            if callable(on_activate):
                                threading.Thread(target=on_activate, daemon=True).start()
                            conn.sendall(b'{"ok":true}\n')
                        elif cmd == 'SHUTDOWN':
                            conn.sendall(b'{"ok":true}\n')
                            if callable(on_shutdown):
                                threading.Thread(target=on_shutdown, daemon=True).start()
                        else:
                            conn.sendall(b'{"ok":false,"error":"unknown_cmd"}\n')
                    except Exception:
                        pass

        threading.Thread(target=_serve, name=f'ParksIpc-{role}', daemon=True).start()
        return _IpcServerHandle(srv, stop_ev, desc_path)
    except Exception:
        return None


def send_ipc_command(role: str, data_dir: str, cmd: str, timeout: float = 1.0, suffix: str = '') -> dict | None:
    if not data_dir:
        return None
    desc = _read_json_dict(ipc_descriptor_path(data_dir, role, suffix=suffix))
    port = int(desc.get('port') or 0)
    secret = str(desc.get('secret') or '')
    pid = int(desc.get('pid') or 0)
    if port <= 0 or not secret:
        return None
    if os.name == 'nt' and str(cmd).upper() == 'ACTIVATE' and pid > 0:
        try:
            _lc_ctypes.windll.user32.AllowSetForegroundWindow(pid)
        except Exception:
            pass
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=timeout) as sock:
            sock.settimeout(timeout)
            msg = json.dumps({'secret': secret, 'cmd': str(cmd).upper()}) + '\n'
            sock.sendall(msg.encode('utf-8'))
            buf = sock.recv(4096).decode('utf-8', errors='replace').strip()
            if buf:
                data = json.loads(buf.splitlines()[0])
                if isinstance(data, dict):
                    return data
    except Exception:
        return None
    return None


def focus_existing_instance(role: str, data_dir: str, suffix: str = '') -> bool:
    for _ in range(5):
        res = send_ipc_command(role, data_dir, 'ACTIVATE', timeout=0.6, suffix=suffix)
        if res and res.get('ok'):
            return True
        time.sleep(0.16)
    return False

def _load_corporate_defaults_dict() -> dict:
    if os.environ.get('UNM_STRICT_CONFIGURED_URLS') == '1' or os.environ.get('UNM_BARE_DEFAULTS') == '1':
        return {}
    candidates: list[str] = []
    meipass = getattr(sys, '_MEIPASS', None)
    if meipass:
        candidates.append(os.path.join(meipass, 'corporate_defaults.json'))
    if getattr(sys, 'frozen', False):
        exe_dir = os.path.dirname(os.path.abspath(sys.executable))
        candidates.append(os.path.join(exe_dir, 'corporate_defaults.json'))
        candidates.append(os.path.join(exe_dir, '_internal', 'corporate_defaults.json'))
    here = os.path.dirname(os.path.abspath(__file__))
    candidates.append(os.path.join(here, 'corporate_defaults.json'))
    candidates.append(os.path.join(here, 'build', 'corporate_defaults.json'))
    for cand in candidates:
        try:
            if os.path.isfile(cand):
                obj = json.loads(Path(cand).read_text(encoding='utf-8'))
                if isinstance(obj, dict) and obj.get('isCorporateBuild'):
                    return obj
        except Exception:
            pass
    return {}


_CORP_DEFAULTS = _load_corporate_defaults_dict()

DEFAULT_PORT = 18200
DEFAULT_PRIMARY_URL = str(_CORP_DEFAULTS.get('primaryServerUrl') or '').strip()
DEFAULT_ADMIN_HOST = str(_CORP_DEFAULTS.get('adminHost') or '').strip()
DEFAULT_ADMIN_IP = str(_CORP_DEFAULTS.get('adminIp') or '').strip()
DEFAULT_ADMIN_MAC = str(_CORP_DEFAULTS.get('adminMac') or '').strip()
DEFAULT_ADMIN_URL = str(_CORP_DEFAULTS.get('adminUrl') or '').strip()

DEFAULT_CLUSTER = {
    'primaryServerUrl': DEFAULT_PRIMARY_URL,
    'adminUrl': DEFAULT_ADMIN_URL,
    'adminHost': DEFAULT_ADMIN_HOST,
    'adminIp': DEFAULT_ADMIN_IP,
    'adminMac': DEFAULT_ADMIN_MAC,
}


def get_resource_base() -> str:
    if getattr(sys, 'frozen', False) and hasattr(sys, '_MEIPASS'):
        return sys._MEIPASS
    return os.path.dirname(os.path.abspath(__file__))


def get_exe_dir() -> str:
    if getattr(sys, 'frozen', False):
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.abspath(__file__))


def set_windows_app_id(role: str = 'admin') -> None:
    """Define AppUserModelID explícito no Windows para fixar ícone na barra de tarefas."""
    if os.name != 'nt':
        return
    clean_role = str(role or 'admin').strip().lower() or 'admin'
    app_id = f'example-isp.ParksNM.{clean_role}'
    try:
        _lc_ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(app_id)
    except Exception:
        pass


def resolve_app_icon_path(res_base: str | None = None) -> str:
    """Localiza parksnm.ico no diretório instalado, bundle PyInstaller ou repositório."""
    exe_dir = get_exe_dir()
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = [
        os.path.join(exe_dir, 'parksnm.ico'),
        os.path.join(exe_dir, 'assets', 'parksnm.ico'),
    ]
    if res_base:
        candidates.extend([
            os.path.join(res_base, 'assets', 'parksnm.ico'),
            os.path.join(res_base, 'parksnm.ico'),
        ])
    candidates.append(os.path.join(here, 'assets', 'parksnm.ico'))
    for cand in candidates:
        if cand and os.path.isfile(cand):
            return cand
    return ''


def detect_installed_role(default_role: str = 'admin') -> str:
    for arg in sys.argv[1:]:
        low = arg.strip().lower()
        if low in ('--server', '--server-only'):
            return 'server'
        if low in ('--client', '--client-only'):
            return 'client'
        if low == '--admin':
            return 'admin'
        if low == '--backup':
            return 'backup'

    role_file = os.path.join(get_exe_dir(), 'role.txt')
    if os.path.isfile(role_file):
        try:
            raw = Path(role_file).read_text(encoding='utf-8').strip().lower()
            if raw in ('server', 'admin', 'client', 'backup'):
                return raw
        except Exception:
            pass

    exe_name = os.path.basename(sys.executable).lower()
    if 'client' in exe_name:
        return 'client'
    if 'server' in exe_name:
        return 'server'
    return default_role


def normalize_mac(val: str) -> str:
    clean = re.sub(r'[^0-9A-Fa-f]', '', str(val or ''))
    if len(clean) == 12:
        up = clean.upper()
        return '-'.join(up[i : i + 2] for i in range(0, 12, 2))
    return str(val or '').strip().upper()


_LAN_IP_CACHE: dict = {'ts': 0.0, 'addrs': []}
_LAN_IP_LOCK = threading.Lock()


def _call_with_timeout(fn, timeout: float, default=None):
    """Executa fn em thread daemon e abandona após timeout (evita travar boot/UI em DNS/NetBIOS lento)."""
    box: dict = {}

    def _runner():
        try:
            box['v'] = fn()
        except Exception:
            pass

    t = threading.Thread(target=_runner, name='BoundedCall', daemon=True)
    t.start()
    t.join(max(0.05, float(timeout)))
    if t.is_alive():
        return default
    return box.get('v', default)


def _is_ipv4_literal(val: str) -> bool:
    parts = str(val or '').strip().split('.')
    if len(parts) != 4:
        return False
    try:
        return all(0 <= int(p) <= 255 for p in parts)
    except Exception:
        return False


def _enumerate_local_ipv4() -> list[str]:
    ips: list[str] = []

    def _add(ip: str) -> None:
        if ip and not ip.startswith('127.') and not ip.startswith('169.254.') and ip not in ips:
            ips.append(ip)

    # 1) Roteamento local por UDP com IPs literais (sem DNS, sem tráfego real)
    for probe in ('192.0.2.1', '10.255.255.254', '172.31.255.254', '192.168.255.254'):
        s = None
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.settimeout(0.2)
            s.connect((probe, 9))
            _add(s.getsockname()[0])
        except Exception:
            pass
        finally:
            try:
                if s is not None:
                    s.close()
            except Exception:
                pass

    # 2) Resolução do hostname com limite de tempo (getaddrinfo pode bloquear por vários segundos)
    def _gai():
        return [info[4][0] for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)]

    for ip in _call_with_timeout(_gai, 0.8, []) or []:
        _add(ip)
    return ips


def get_local_ipv4_addresses() -> list[str]:
    now = time.time()
    with _LAN_IP_LOCK:
        cached = list(_LAN_IP_CACHE.get('addrs') or [])
        age = now - float(_LAN_IP_CACHE.get('ts') or 0.0)
        if cached and age < 60.0:
            return cached
        if not cached and age < 5.0 and _LAN_IP_CACHE.get('ts'):
            return []
    ips = _enumerate_local_ipv4()
    with _LAN_IP_LOCK:
        _LAN_IP_CACHE['ts'] = time.time()
        _LAN_IP_CACHE['addrs'] = list(ips)
    return ips


def _is_rfc1918_ipv4(ip: str) -> bool:
    parts = str(ip or '').strip().split('.')
    if len(parts) != 4:
        return False
    try:
        a, b, c, d = (int(x) for x in parts)
    except Exception:
        return False
    if not (0 <= a <= 255 and 0 <= b <= 255 and 0 <= c <= 255 and 0 <= d <= 255):
        return False
    return a == 10 or (a == 192 and b == 168) or (a == 172 and 16 <= b <= 31)


def get_primary_lan_ipv4(target_host: str = '') -> str:
    candidates: list[str] = []
    th = str(target_host or '').strip()
    if _is_ipv4_literal(th):
        s = None
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.settimeout(0.25)
            s.connect((th, 18200))
            ip = s.getsockname()[0]
            if ip and not ip.startswith('127.') and not ip.startswith('169.254.'):
                candidates.append(ip)
        except Exception:
            pass
        finally:
            try:
                if s is not None:
                    s.close()
            except Exception:
                pass
    for ip in get_local_ipv4_addresses():
        if ip not in candidates:
            candidates.append(ip)
    for prefix in ('192.168.', '10.', '172.'):
        for ip in candidates:
            if ip.startswith(prefix) and _is_rfc1918_ipv4(ip):
                return ip
    return candidates[0] if candidates else ''


def get_local_mac_addresses() -> list[str]:
    macs: list[str] = []
    if os.name == 'nt':
        try:
            creationflags = subprocess.CREATE_NO_WINDOW if hasattr(subprocess, 'CREATE_NO_WINDOW') else 0
            res = subprocess.run(
                ['getmac', '/fo', 'csv', '/nh'],
                capture_output=True,
                text=True,
                encoding='oem',
                errors='replace',
                timeout=1.5,
                creationflags=creationflags,
            )
            if res.returncode == 0 and res.stdout:
                for row in csv.reader(res.stdout.splitlines()):
                    if not row:
                        continue
                    mac = normalize_mac(row[0])
                    if re.fullmatch(r'([0-9A-F]{2}-){5}[0-9A-F]{2}', mac) and mac != '00-00-00-00-00-00':
                        if mac not in macs:
                            macs.append(mac)
        except Exception:
            pass
    else:
        try:
            net_dir = Path('/sys/class/net')
            if net_dir.is_dir():
                for iface in net_dir.iterdir():
                    if iface.name == 'lo':
                        continue
                    addr_file = iface / 'address'
                    if addr_file.is_file():
                        mac = normalize_mac(addr_file.read_text(encoding='utf-8').strip())
                        if re.fullmatch(r'([0-9A-F]{2}-){5}[0-9A-F]{2}', mac) and mac != '00-00-00-00-00-00':
                            if mac not in macs:
                                macs.append(mac)
        except Exception:
            pass

    if not macs:
        try:
            node = uuid.getnode()
            if (node >> 40) % 2 == 0:
                mac = normalize_mac(f'{node:012x}')
                if mac != '00-00-00-00-00-00':
                    macs.append(mac)
        except Exception:
            pass
    return macs


def is_designated_admin_host(settings: dict | None = None) -> bool:
    cfg = settings or {}
    target_host = str(cfg.get('adminHost') or DEFAULT_ADMIN_HOST).strip().lower()
    target_ip = str(cfg.get('adminIp') or DEFAULT_ADMIN_IP).strip()
    target_mac = normalize_mac(cfg.get('adminMac') or DEFAULT_ADMIN_MAC)

    local_host = socket.gethostname().strip().lower()
    if target_host and local_host == target_host:
        return True
    if target_ip and target_ip in get_local_ipv4_addresses():
        return True
    if target_mac and target_mac in get_local_mac_addresses():
        return True
    return False


def lookup_ip_by_mac(target_mac: str) -> str | None:
    norm_target = normalize_mac(target_mac)
    if not re.fullmatch(r'([0-9A-F]{2}-){5}[0-9A-F]{2}', norm_target):
        return None
    if os.name == 'nt':
        try:
            creationflags = subprocess.CREATE_NO_WINDOW if hasattr(subprocess, 'CREATE_NO_WINDOW') else 0
            res = subprocess.run(
                ['arp', '-a'],
                capture_output=True,
                text=True,
                encoding='oem',
                errors='replace',
                timeout=1.0,
                creationflags=creationflags,
            )
            if res.returncode == 0 and res.stdout:
                for line in res.stdout.splitlines():
                    m = re.search(r'(\d+\.\d+\.\d+\.\d+)\s+([0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5})', line)
                    if m and normalize_mac(m.group(2)) == norm_target:
                        return m.group(1)
        except Exception:
            pass
    else:
        try:
            arp_path = Path('/proc/net/arp')
            if arp_path.is_file():
                for line in arp_path.read_text(encoding='utf-8').splitlines()[1:]:
                    parts = line.split()
                    if len(parts) >= 4 and normalize_mac(parts[3]) == norm_target:
                        return parts[0]
        except Exception:
            pass
    return None


def _dir_is_writable(path: str) -> bool:
    try:
        os.makedirs(path, exist_ok=True)
        probe = os.path.join(path, '.write_test')
        with open(probe, 'w', encoding='utf-8') as f:
            f.write('ok')
        os.remove(probe)
        return True
    except OSError:
        return False


def _config_is_initialized(cfg_path: str) -> bool:
    if not os.path.isfile(cfg_path):
        return False
    try:
        data = json.loads(Path(cfg_path).read_text(encoding='utf-8'))
        return bool(isinstance(data, dict) and data.get('initialized'))
    except Exception:
        return False


def _copy_if_missing(src: str, dst: str):
    if os.path.isfile(src) and not os.path.isfile(dst):
        try:
            shutil.copy2(src, dst)
        except Exception:
            pass


def migrate_legacy_data(target_dir: str) -> str | None:
    """Migra dados de instalações portáteis ou versões antigas se o destino ainda não estiver inicializado."""
    target_cfg = os.path.join(target_dir, 'config.json')
    if _config_is_initialized(target_cfg):
        return None

    exe_dir = get_exe_dir()
    home = os.path.expanduser('~')
    local_app = os.environ.get('LOCALAPPDATA') or os.path.join(home, 'AppData', 'Local')
    roaming_app = os.environ.get('APPDATA') or os.path.join(home, 'AppData', 'Roaming')
    program_data = os.environ.get('PROGRAMDATA') or r'C:\ProgramData'

    candidates = [
        os.path.join(exe_dir, 'ParksNM-Data'),
        os.path.join(exe_dir, 'data'),
    ]
    if os.name == 'nt':
        candidates.extend([
            os.path.join(local_app, 'ParksNM', 'data'),
            os.path.join(local_app, 'ParksNM-Data'),
            os.path.join(roaming_app, 'ParksNM', 'data'),
            os.path.join(program_data, 'ParksNM', 'data'),
            os.path.join(home, 'Desktop', 'ParksNM-Data'),
            os.path.join(home, 'Downloads', 'ParksNM-Data'),
            os.path.join(home, '.gemini', 'antigravity', 'scratch', 'unm-olt-manager', 'dist', 'ParksNM-Data'),
            os.path.join(home, '.gemini', 'antigravity', 'scratch', 'unm-olt-manager', 'data'),
        ])
    else:
        xdg_data = os.environ.get('XDG_DATA_HOME') or os.path.join(home, '.local', 'share')
        candidates.extend([
            '/var/lib/parksnm',
            os.path.join(xdg_data, 'parksnm', 'data'),
            os.path.join(home, 'ParksNM-Data'),
        ])

    norm_target = os.path.normcase(os.path.abspath(target_dir))
    for cand in candidates:
        norm_cand = os.path.normcase(os.path.abspath(cand))
        if norm_cand == norm_target:
            continue
        if not _config_is_initialized(os.path.join(cand, 'config.json')):
            continue

        os.makedirs(target_dir, exist_ok=True)
        try:
            shutil.copy2(os.path.join(cand, 'config.json'), target_cfg)
        except Exception:
            continue
        for fname in ('layout.json', 'cache.json', 'onu-history.json', 'client.json'):
            _copy_if_missing(os.path.join(cand, fname), os.path.join(target_dir, fname))

        src_backups = os.path.join(cand, 'backups')
        dst_backups = os.path.join(target_dir, 'backups')
        if os.path.isdir(src_backups):
            os.makedirs(dst_backups, exist_ok=True)
            for item in os.listdir(src_backups):
                s_item = os.path.join(src_backups, item)
                d_item = os.path.join(dst_backups, item)
                if os.path.isfile(s_item) and not os.path.exists(d_item):
                    try:
                        shutil.copy2(s_item, d_item)
                    except Exception:
                        pass
        return cand
    return None


def get_persistent_data_dir(role: str = 'admin', run_migration: bool = True) -> str:
    if os.environ.get('UNM_DATA_DIR'):
        d = os.environ['UNM_DATA_DIR']
        os.makedirs(d, exist_ok=True)
        return d

    exe_dir = get_exe_dir()
    if os.name != 'nt':
        if role == 'server' and hasattr(os, 'geteuid') and os.geteuid() == 0 and _dir_is_writable('/var/lib/parksnm'):
            if run_migration:
                migrate_legacy_data('/var/lib/parksnm')
            return '/var/lib/parksnm'
        xdg_data = os.environ.get('XDG_DATA_HOME') or os.path.join(os.path.expanduser('~'), '.local', 'share')
        linux_dir = os.path.join(xdg_data, 'parksnm', 'data')
        os.makedirs(linux_dir, exist_ok=True)
        if run_migration and role in ('admin', 'server'):
            migrate_legacy_data(linux_dir)
        return linux_dir

    if getattr(sys, 'frozen', False):
        portable_dir = os.path.join(exe_dir, 'ParksNM-Data')
        if os.path.isdir(portable_dir) and _dir_is_writable(portable_dir):
            return portable_dir

        local_app = os.environ.get('LOCALAPPDATA') or os.path.expanduser('~')
        fallback = os.path.join(local_app, 'ParksNM', 'data')
        os.makedirs(fallback, exist_ok=True)
        if run_migration and role in ('admin', 'server'):
            migrate_legacy_data(fallback)
        return fallback

    dev_data = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data')
    os.makedirs(dev_data, exist_ok=True)
    return dev_data


def find_node_executable(res_base: str) -> str:
    bundled = os.path.join(res_base, 'node.exe' if os.name == 'nt' else 'node')
    if os.path.exists(bundled):
        return bundled
    found = shutil.which('node')
    return found or 'node'


def has_node_backend(res_base: str) -> tuple[str | None, str | None]:
    bundled_srv = os.path.join(res_base, 'build', 'server.cjs')
    dev_srv = os.path.join(res_base, 'server', 'index.js')
    server_entry = bundled_srv if os.path.isfile(bundled_srv) else (dev_srv if os.path.isfile(dev_srv) else None)
    if not server_entry:
        return None, None
    bundled_node = os.path.join(res_base, 'node.exe' if os.name == 'nt' else 'node')
    if os.path.isfile(bundled_node):
        return bundled_node, server_entry
    sys_node = shutil.which('node')
    if sys_node:
        return sys_node, server_entry
    return None, None


def find_free_port(preferred: int = 18200, bind_host: str = '127.0.0.1') -> int:
    host = str(bind_host or '127.0.0.1').strip() or '127.0.0.1'
    if preferred > 0:
        busy = False
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.settimeout(0.15)
                if probe.connect_ex(('127.0.0.1', preferred)) == 0:
                    busy = True
        except Exception:
            pass
        if not busy:
            try:
                with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                    if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
                        s.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                    s.bind((host, preferred))
                    return preferred
            except OSError:
                pass
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind((host, 0))
        return s.getsockname()[1]


def build_ssl_context(data_dir: str = '') -> ssl.SSLContext:
    """Constroi SSLContext com suporte a CA interna configurada ou autoassinado confiavel."""
    ca_file = str(os.environ.get('PARKSNM_TLS_CA_FILE') or '').strip()
    allow_insecure = str(os.environ.get('PARKSNM_TLS_INSECURE') or '').strip() == '1'
    if data_dir:
        cli = _read_json_dict(os.path.join(data_dir, 'client.json'))
        if not ca_file:
            cfg_ca = str(cli.get('tlsCaPath') or '').strip()
            if cfg_ca and os.path.isfile(cfg_ca):
                ca_file = cfg_ca
            else:
                local_ca = os.path.join(data_dir, 'tls', 'ca.pem')
                if os.path.isfile(local_ca):
                    ca_file = local_ca
        if not allow_insecure and cli.get('tlsAllowSelfSigned') is True:
            allow_insecure = True

    ctx = ssl.create_default_context(cafile=ca_file if ca_file and os.path.isfile(ca_file) else None)
    if allow_insecure:
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    return ctx


def wait_for_backend(port: int, timeout: float = 35.0, proc: subprocess.Popen | None = None) -> bool:
    use_tls = str(os.environ.get('UNM_TLS_ENABLED') or '').strip() == '1'
    scheme = 'https' if use_tls else 'http'
    url = f'{scheme}://127.0.0.1:{port}/api/health'
    ssl_ctx = build_ssl_context() if use_tls else None
    deadline = time.time() + timeout
    while time.time() < deadline:
        if proc is not None and proc.poll() is not None:
            return False
        try:
            with urllib.request.urlopen(url, timeout=1.0, context=ssl_ctx) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.2)
    return False


def _read_json_dict(path: str) -> dict:
    if not os.path.isfile(path):
        return {}
    try:
        val = json.loads(Path(path).read_text(encoding='utf-8'))
        return val if isinstance(val, dict) else {}
    except Exception:
        return {}


def _is_apipa_url(url: str) -> bool:
    try:
        host = (urllib.parse.urlparse(str(url or '')).hostname or '').strip()
        return host.startswith('169.254.')
    except Exception:
        return False


def _normalize_base_url(raw_url: str) -> str:
    u = str(raw_url or '').strip()
    if not u:
        return ''
    if not u.startswith('http://') and not u.startswith('https://'):
        u = 'http://' + u
    u = u.rstrip('/')
    host_part = u.split('://', 1)[1].split('/', 1)[0]
    if ':' not in host_part:
        u = f'{u}:18200'
    return u


def load_client_settings(data_dir: str) -> dict:
    merged = {
        **DEFAULT_CLUSTER,
        'serverUrl': '',
        'customRepoUrl': '',
        'clusterUpdateToken': '',
        'operatorProfile': '',
        'failoverEligible': True,
    }
    prog_cluster = (
        os.path.join(os.environ.get('PROGRAMDATA') or r'C:\ProgramData', 'ParksNM', 'cluster.json')
        if os.name == 'nt'
        else '/etc/parksnm/cluster.json'
    )
    exe_cluster = os.path.join(get_exe_dir(), 'cluster.json')
    cfg_data = _read_json_dict(os.path.join(data_dir, 'config.json'))
    cfg_cluster = cfg_data.get('cluster') if isinstance(cfg_data.get('cluster'), dict) else {}
    cfg_repo = cfg_data.get('releaseRepo') if isinstance(cfg_data.get('releaseRepo'), dict) else {}
    client_file = os.path.join(data_dir, 'client.json')

    for data in (
        _read_json_dict(prog_cluster),
        _read_json_dict(exe_cluster),
        cfg_cluster,
        {
            'customRepoUrl': cfg_repo.get('customRepoUrl'),
            'clusterUpdateToken': cfg_repo.get('clusterUpdateToken'),
        },
        _read_json_dict(client_file),
    ):
        for k, v in data.items():
            if v is not None:
                merged[k] = v

    strict_cfg = os.environ.get('UNM_STRICT_CONFIGURED_URLS') == '1' or os.environ.get('UNM_BARE_DEFAULTS') == '1'
    for k in ('primaryServerUrl', 'adminUrl', 'adminHost', 'adminIp', 'adminMac', 'serverUrl', 'customRepoUrl'):
        val = str(merged.get(k) or '').strip()
        if not val and not strict_cfg and k in DEFAULT_CLUSTER:
            val = DEFAULT_CLUSTER[k]
        if k in ('primaryServerUrl', 'adminUrl', 'serverUrl', 'customRepoUrl') and val:
            val = _normalize_base_url(val)
            if k in ('primaryServerUrl', 'serverUrl') and _is_apipa_url(val):
                val = ''
        elif k == 'adminMac' and val:
            val = normalize_mac(val)
        merged[k] = val
    merged['clusterUpdateToken'] = str(
        merged.get('clusterUpdateToken') or merged.get('clusterToken') or ''
    ).strip()
    return merged


def save_client_settings(data_dir: str, patch: dict) -> dict:
    os.makedirs(data_dir, exist_ok=True)
    p = os.path.join(data_dir, 'client.json')
    with _get_path_lock(p):
        cur = _read_json_dict(p)
        for k, v in (patch or {}).items():
            if v is None:
                continue
            if k in ('primaryServerUrl', 'adminUrl', 'serverUrl', 'customRepoUrl'):
                s = str(v).strip()
                cur[k] = _normalize_base_url(s) if s else ''
            elif k == 'adminMac' and str(v).strip():
                cur[k] = normalize_mac(str(v))
            else:
                cur[k] = v
        _write_json_atomic(p, cur, indent=2)
    return load_client_settings(data_dir)


def print_version_and_exit(role: str):
    msg = f'ParksNM {role} {APP_VERSION}'
    if sys.stdout is not None:
        try:
            sys.stdout.write(msg + '\n')
            sys.stdout.flush()
            return
        except Exception:
            pass
    if os.name == 'nt':
        try:
            import ctypes

            if ctypes.windll.kernel32.AttachConsole(-1):
                with open('CONOUT$', 'w', encoding='utf-8', errors='replace') as out:
                    out.write(msg + '\n')
                    out.flush()
        except Exception:
            pass


def _tcp_reachable(host: str, port: int, timeout: float = 0.25) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except Exception:
        return False


def probe_server_health(
    base_url: str,
    timeout: float = 1.0,
    require_server_role: bool = False,
    allowed_roles: tuple[str, ...] | list[str] | set[str] | None = None,
    exclude_instance_id: str | None = None,
    data_dir: str = '',
    cluster_token: str = '',
) -> dict | None:
    raw_in = str(base_url or '').strip()
    if not raw_in:
        return None
    has_explicit_scheme = raw_in.lower().startswith(('http://', 'https://'))
    base_norm = _normalize_base_url(raw_in if has_explicit_scheme else f'https://{raw_in}')
    if not base_norm:
        return None
    if require_server_role and allowed_roles is None:
        allowed_roles = ('server',)

    tok = str(cluster_token or '').strip()
    if not tok and data_dir:
        tok = str(_read_json_dict(os.path.join(data_dir, 'client.json')).get('clusterToken') or '').strip()
    ssl_ctx = build_ssl_context(data_dir)

    try:
        explicit_scheme, rest = base_norm.split('://', 1)
        host_port = rest.split('/', 1)[0]
        if ':' in host_port:
            h, p_str = host_port.rsplit(':', 1)
            p_num = int(p_str)
        else:
            h, p_num = host_port, DEFAULT_PORT
    except Exception:
        return None
    if not h:
        return None
    if not _tcp_reachable(h, p_num, timeout=min(max(timeout, 0.35), 1.2)):
        return None

    headers = {'Accept': 'application/json'}
    if tok:
        headers['X-ParksNM-Cluster-Token'] = tok

    def _probe_scheme(sch: str) -> dict | None:
        clean = f'{sch}://{h}:{p_num}'
        http_timeout = max(timeout, 3.0)
        for attempt in range(2):
            try:
                req = urllib.request.Request(f'{clean}/api/health', headers=headers)
                with urllib.request.urlopen(req, timeout=http_timeout, context=(ssl_ctx if sch == 'https' else None)) as resp:
                    if resp.status != 200:
                        return None
                    data = json.loads(resp.read().decode('utf-8'))
                    if not isinstance(data, dict) or not data.get('ok'):
                        return None
                    if exclude_instance_id and data.get('instanceId') and data.get('instanceId') == exclude_instance_id:
                        return None
                    role = str(data.get('role') or 'server').lower()
                    serving_lan = bool(data.get('servingLan'))
                    if allowed_roles is not None and data.get('role'):
                        if role not in allowed_roles:
                            return None
                        if role == 'admin' and not serving_lan:
                            return None
                    tier = int(data.get('tier') or (1 if role == 'server' else 2 if role == 'admin' else 3))
                    return {
                        'url': clean,
                        'role': role,
                        'tier': tier,
                        'servingLan': serving_lan,
                        'pollingProfile': data.get('pollingProfile', role),
                        'instanceId': data.get('instanceId', ''),
                        'hostname': data.get('hostname', h),
                        'version': data.get('version', ''),
                        'tls': bool(data.get('tls', sch == 'https')),
                        'initialized': bool(data.get('initialized', True)),
                        'oltsCount': data.get('oltsCount', 0),
                        'clientsCount': data.get('clientsCount', 0),
                        'ips': data.get('ips') or [],
                        'macs': data.get('macs') or [],
                        'cluster': data.get('cluster') or {},
                    }
            except TimeoutError:
                if attempt == 0:
                    time.sleep(0.25)
                    continue
                return None
            except Exception as exc:
                if attempt == 0 and 'timed out' in str(exc).lower():
                    time.sleep(0.25)
                    continue
                return None
        return None

    if has_explicit_scheme:
        hit = _probe_scheme(explicit_scheme)
        if hit:
            return hit
        alt_scheme = 'http' if explicit_scheme == 'https' else 'https'
        return _probe_scheme(alt_scheme)

    results: dict[str, dict | None] = {'https': None, 'http': None}

    def _run(sch: str):
        results[sch] = _probe_scheme(sch)

    t_https = threading.Thread(target=_run, args=('https',), daemon=True)
    t_http = threading.Thread(target=_run, args=('http',), daemon=True)
    t_https.start()
    t_http.start()
    deadline = time.time() + timeout + 0.15
    t_https.join(max(0.05, deadline - time.time()))
    if results['https']:
        return results['https']
    t_http.join(max(0.05, deadline - time.time()))
    return results['http']


def parse_udp_discovery_packet(raw: bytes, sender_ip: str) -> dict | None:
    try:
        msg = json.loads(raw.decode('utf-8'))
    except Exception:
        return None
    if not isinstance(msg, dict) or msg.get('app') != 'ParksNM':
        return None
    magic = str(msg.get('magic') or '').strip()
    role = str(msg.get('role') or '').lower()
    exclusive_beacon = magic == SERVER_BEACON_MAGIC and role == 'server'
    is_server = role == 'server' and magic in ('', SERVER_BEACON_MAGIC)
    is_admin_lan = role == 'admin' and bool(msg.get('servingLan')) and magic != SERVER_BEACON_MAGIC
    if not (is_server or is_admin_lan):
        return None
    port = int(msg.get('port') or 18200)
    cand_ip = str(sender_ip or '').strip()
    if (not cand_ip or cand_ip == '0.0.0.0') and msg.get('ips'):
        cand_ip = str(msg['ips'][0])
    if not cand_ip:
        return None
    scheme = 'https' if bool(msg.get('tls')) else 'http'
    url = f'{scheme}://{cand_ip}:{port}'
    tier = int(msg.get('tier') or (1 if is_server else 2))
    return {
        'url': url,
        'tier': tier,
        'role': role,
        'tls': bool(msg.get('tls')),
        'exclusiveBeacon': exclusive_beacon,
        'info': msg,
    }


def _udp_discover_lan(timeout: float = 0.55) -> list[dict]:
    found = []
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.settimeout(0.18)
        targets = {'255.255.255.255', '127.0.0.1'}
        for ip in get_local_ipv4_addresses():
            parts = ip.split('.')
            if len(parts) == 4:
                targets.add(f'{parts[0]}.{parts[1]}.{parts[2]}.255')

        for tgt in targets:
            try:
                sock.sendto(DISCOVERY_MAGIC, (tgt, DISCOVERY_PORT))
            except Exception:
                pass

        deadline = time.time() + timeout
        seen_urls = set()
        while time.time() < deadline:
            try:
                raw, addr = sock.recvfrom(2048)
                parsed = parse_udp_discovery_packet(raw, addr[0])
                if not parsed:
                    continue
                url = parsed['url']
                if url not in seen_urls:
                    seen_urls.add(url)
                    found.append(parsed)
            except socket.timeout:
                continue
            except Exception:
                continue
    finally:
        try:
            sock.close()
        except Exception:
            pass
    found.sort(key=lambda e: (0 if e.get('exclusiveBeacon') else 1, int(e.get('tier', 9))))
    return found


def _probe_udp_entry(entry: dict, allowed_roles: tuple[str, ...], timeout: float, exclude_instance_id: str | None) -> dict | None:
    hit = probe_server_health(
        entry['url'],
        timeout=timeout,
        allowed_roles=allowed_roles,
        exclude_instance_id=exclude_instance_id,
    )
    if hit:
        return hit
    port = int(entry.get('info', {}).get('port') or 18200)
    for ip in entry.get('info', {}).get('ips') or []:
        alt = probe_server_health(
            f'http://{ip}:{port}',
            timeout=timeout,
            allowed_roles=allowed_roles,
            exclude_instance_id=exclude_instance_id,
        )
        if alt:
            return alt
    return None


def _dedupe_urls(urls: list[str]) -> list[str]:
    out: list[str] = []
    seen = set()
    for raw in urls:
        norm = _normalize_base_url(raw)
        if norm and norm not in seen:
            seen.add(norm)
            out.append(norm)
    return out


def _probe_urls_parallel(
    urls: list[str],
    allowed_roles: tuple[str, ...],
    timeout: float,
    exclude_instance_id: str | None = None,
    require_initialized: bool = False,
    configured_primary: str = '',
) -> dict | None:
    if not urls:
        return None
    if len(urls) == 1:
        hit = probe_server_health(
            urls[0],
            timeout=timeout,
            allowed_roles=allowed_roles,
            exclude_instance_id=exclude_instance_id,
        )
        if hit and (not require_initialized or hit.get('initialized') is not False or _normalize_base_url(hit['url']) == configured_primary):
            return hit
        return None
    pool = ThreadPoolExecutor(max_workers=min(4, len(urls)))
    try:
        futures = [
            pool.submit(
                probe_server_health,
                url,
                timeout=timeout,
                allowed_roles=allowed_roles,
                exclude_instance_id=exclude_instance_id,
            )
            for url in urls
        ]
        for fut in futures:
            try:
                hit = fut.result(timeout=timeout + 0.5)
            except Exception:
                hit = None
            if hit:
                if require_initialized and hit.get('initialized') is False and _normalize_base_url(hit['url']) != configured_primary:
                    continue
                return hit
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    return None


def discover_primary_server(
    settings: dict | None = None,
    timeout: float = 0.65,
    exclude_instance_id: str | None = None,
    udp_entries: list[dict] | None = None,
    require_initialized: bool = False,
) -> dict | None:
    cfg = settings or {}
    default_port = int(os.environ.get('UNM_DEFAULT_PORT') or DEFAULT_PORT)
    strict_cfg = os.environ.get('UNM_STRICT_CONFIGURED_URLS') == '1'
    configured_primary = _normalize_base_url(str(cfg.get('primaryServerUrl') or ''))
    raw_direct = [
        str(cfg.get('primaryServerUrl') or ''),
        str(cfg.get('serverUrl') or ''),
    ]
    if not strict_cfg:
        if DEFAULT_PRIMARY_URL:
            raw_direct.append(DEFAULT_PRIMARY_URL)
        raw_direct.append(f'http://127.0.0.1:{default_port}')
    direct_urls = [
        u for u in _dedupe_urls(raw_direct)
        if not _is_apipa_url(u)
    ]
    direct_hit = _probe_urls_parallel(
        direct_urls,
        ('server',),
        min(max(timeout, 0.8), 3.5),
        exclude_instance_id=exclude_instance_id,
        require_initialized=require_initialized,
        configured_primary=configured_primary,
    )
    if direct_hit:
        return direct_hit

    entries = udp_entries if udp_entries is not None else _udp_discover_lan(timeout=timeout)
    for entry in entries:
        if entry.get('role') != 'server':
            continue
        hit = _probe_udp_entry(entry, ('server',), min(max(timeout, 0.65), 1.3), exclude_instance_id)
        if hit:
            if require_initialized and hit.get('initialized') is False and _normalize_base_url(hit['url']) != configured_primary:
                continue
            return hit
    return None


def discover_admin_failover(
    settings: dict | None = None,
    timeout: float = 0.65,
    exclude_instance_id: str | None = None,
    udp_entries: list[dict] | None = None,
) -> dict | None:
    cfg = settings or {}
    default_port = int(os.environ.get('UNM_DEFAULT_PORT') or DEFAULT_PORT)
    strict_cfg = os.environ.get('UNM_STRICT_CONFIGURED_URLS') == '1'
    admin_host = str(cfg.get('adminHost') or ('' if strict_cfg else DEFAULT_ADMIN_HOST)).strip()
    admin_ip = str(cfg.get('adminIp') or ('' if strict_cfg else DEFAULT_ADMIN_IP)).strip()
    admin_mac = normalize_mac(cfg.get('adminMac') or ('' if strict_cfg else DEFAULT_ADMIN_MAC))
    admin_url = str(
        cfg.get('adminUrl') or ('' if (strict_cfg or not DEFAULT_ADMIN_IP) else f'http://{DEFAULT_ADMIN_IP}:{default_port}')
    ).strip()

    fallback_port = default_port
    norm_adm = _normalize_base_url(admin_url)
    if norm_adm and ':' in norm_adm.split('://', 1)[1]:
        try:
            fallback_port = int(norm_adm.split('://', 1)[1].rsplit(':', 1)[1])
        except Exception:
            fallback_port = default_port

    arp_ip = lookup_ip_by_mac(admin_mac) if (admin_mac and not strict_cfg) else None
    candidates = [
        admin_url,
        f'http://{admin_ip}:{fallback_port}' if admin_ip else '',
        f'http://{admin_host}:{fallback_port}' if admin_host else '',
        f'http://{arp_ip}:{fallback_port}' if arp_ip else '',
    ]
    adm_hit = _probe_urls_parallel(
        _dedupe_urls(candidates),
        ('admin',),
        min(max(timeout, 0.55), 1.3),
        exclude_instance_id=exclude_instance_id,
    )
    if adm_hit:
        return adm_hit

    entries = udp_entries if udp_entries is not None else _udp_discover_lan(timeout=timeout)
    for entry in entries:
        if entry.get('role') != 'admin':
            continue
        hit = _probe_udp_entry(entry, ('admin',), min(max(timeout, 0.65), 1.3), exclude_instance_id)
        if hit:
            return hit
    return None


def resolve_best_upstream(
    settings: dict | None = None,
    allow_admin: bool = True,
    timeout: float = 0.7,
    exclude_instance_id: str | None = None,
) -> dict | None:
    cfg = settings or {}
    # Single UDP scan when direct probes miss, checking Tier 1 then Tier 2
    primary_direct = discover_primary_server(
        cfg,
        timeout=min(timeout, 0.5),
        exclude_instance_id=exclude_instance_id,
        udp_entries=[],
    )
    if primary_direct:
        return primary_direct

    udp_entries = _udp_discover_lan(timeout=timeout)
    primary_udp = discover_primary_server(
        cfg,
        timeout=timeout,
        exclude_instance_id=exclude_instance_id,
        udp_entries=udp_entries,
    )
    if primary_udp:
        return primary_udp

    if allow_admin:
        return discover_admin_failover(
            cfg,
            timeout=timeout,
            exclude_instance_id=exclude_instance_id,
            udp_entries=udp_entries,
        )
    return None


def discover_lan_server(saved_url: str | None = None, timeout: float = 0.65) -> dict | None:
    """Wrapper compatível para descobrir o ParksNM Server primário na LAN ou localhost."""
    return discover_primary_server({'serverUrl': saved_url or ''}, timeout=timeout)


def _ts_ms(iso: str | None) -> float:
    if not iso or not isinstance(iso, str):
        return 0.0
    try:
        dt = datetime.datetime.fromisoformat(iso.replace('Z', '+00:00'))
        return dt.timestamp() * 1000.0
    except Exception:
        return 0.0


def _merge_cache_snapshot(data_dir: str, remote_cache: dict) -> None:
    if not isinstance(remote_cache, dict) or not remote_cache:
        return
    cache_path = os.path.join(data_dir, 'cache.json')
    cur_raw = _read_json_dict(cache_path)
    cur_olts = cur_raw.get('olts') if cur_raw.get('__schemaVersion') == 2 and isinstance(cur_raw.get('olts'), dict) else {}

    changed = False
    for olt_id, payload in remote_cache.items():
        if not isinstance(payload, dict):
            continue
        cur_entry = cur_olts.get(olt_id) if isinstance(cur_olts.get(olt_id), dict) else {}
        entry_changed = False
        next_summary = cur_entry.get('summary')
        rem_sum = payload.get('summary')
        if isinstance(rem_sum, dict) and _ts_ms(rem_sum.get('collectedAt')) > _ts_ms((next_summary or {}).get('collectedAt')):
            next_summary = rem_sum
            entry_changed = True

        cur_pons = cur_entry.get('ponDetails') if isinstance(cur_entry.get('ponDetails'), dict) else {}
        next_pons = dict(cur_pons)
        rem_pons = payload.get('ponDetails')
        if isinstance(rem_pons, dict):
            for iface, det in rem_pons.items():
                if isinstance(det, dict) and _ts_ms(det.get('collectedAt')) > _ts_ms((next_pons.get(iface) or {}).get('collectedAt')):
                    next_pons[iface] = det
                    entry_changed = True

        if entry_changed:
            changed = True
            cur_olts[olt_id] = {
                'summary': next_summary,
                'ponDetails': next_pons,
                'updatedAt': payload.get('updatedAt') or cur_entry.get('updatedAt') or datetime.datetime.now(datetime.timezone.utc).isoformat(),
            }

    if changed:
        os.makedirs(data_dir, exist_ok=True)
        out = {
            '__schemaVersion': 2,
            'updatedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
            'olts': cur_olts,
        }
        _write_json_atomic(cache_path, out, indent=None)
        _sync_cache_dict_to_sqlite(data_dir, cur_olts)


def _sync_cache_dict_to_sqlite(data_dir: str, olt_entries: dict) -> None:
    db_path = os.path.join(data_dir, 'state.sqlite')
    if not os.path.isfile(db_path) or not isinstance(olt_entries, dict):
        return
    try:
        import sqlite3
        conn = sqlite3.connect(db_path, timeout=5.0)
        try:
            conn.execute('PRAGMA busy_timeout = 5000;')
            with conn:
                for olt_id, entry in olt_entries.items():
                    if not isinstance(entry, dict):
                        continue
                    sum_json = json.dumps(entry.get('summary'), ensure_ascii=False) if entry.get('summary') else None
                    upd_at = str(entry.get('updatedAt') or datetime.datetime.now(datetime.timezone.utc).isoformat())
                    conn.execute(
                        'INSERT INTO olt_cache (olt_id, summary_json, updated_at, seq) VALUES (?, ?, ?, 0) '
                        'ON CONFLICT(olt_id) DO UPDATE SET summary_json=excluded.summary_json, updated_at=excluded.updated_at',
                        (str(olt_id), sum_json, upd_at),
                    )
                    pons = entry.get('ponDetails')
                    if isinstance(pons, dict):
                        for iface, det in pons.items():
                            if not isinstance(det, dict):
                                continue
                            conn.execute(
                                'INSERT INTO pon_cache (olt_id, iface, detail_json, collected_at, seq) VALUES (?, ?, ?, ?, 0) '
                                'ON CONFLICT(olt_id, iface) DO UPDATE SET detail_json=excluded.detail_json, collected_at=excluded.collected_at',
                                (str(olt_id), str(iface), json.dumps(det, ensure_ascii=False), str(det.get('collectedAt') or upd_at)),
                            )
        finally:
            conn.close()
    except Exception:
        pass


def _apply_cache_delta_local(data_dir: str, delta: dict) -> None:
    if not isinstance(delta, dict) or not isinstance(delta.get('ops'), list):
        return
    ops = delta['ops']
    if not ops:
        return
    cache_path = os.path.join(data_dir, 'cache.json')
    cur_raw = _read_json_dict(cache_path)
    cur_olts = cur_raw.get('olts') if cur_raw.get('__schemaVersion') == 2 and isinstance(cur_raw.get('olts'), dict) else {}
    touched: dict[str, dict] = {}
    for op in ops:
        if not isinstance(op, dict) or not op.get('oltId'):
            continue
        oid = str(op['oltId'])
        kind = op.get('kind')
        prev = cur_olts.get(oid) if isinstance(cur_olts.get(oid), dict) else {'summary': None, 'ponDetails': {}}
        if kind == 'summary':
            cur_olts[oid] = {
                **prev,
                'summary': op.get('summary'),
                'updatedAt': op.get('updatedAt') or datetime.datetime.now(datetime.timezone.utc).isoformat(),
            }
            touched[oid] = cur_olts[oid]
        elif kind == 'pon' and op.get('iface'):
            pons = dict(prev.get('ponDetails') or {})
            pons[str(op['iface'])] = op.get('detail')
            cur_olts[oid] = {
                **prev,
                'ponDetails': pons,
                'updatedAt': op.get('updatedAt') or datetime.datetime.now(datetime.timezone.utc).isoformat(),
            }
            touched[oid] = cur_olts[oid]
        elif kind == 'olt_full' and isinstance(op.get('entry'), dict):
            cur_olts[oid] = op['entry']
            touched[oid] = cur_olts[oid]
    if touched:
        db_path = os.path.join(data_dir, 'state.sqlite')
        if os.path.isfile(db_path):
            _sync_cache_dict_to_sqlite(data_dir, touched)
        else:
            _write_json_atomic(
                cache_path,
                {
                    '__schemaVersion': 2,
                    'updatedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
                    'olts': cur_olts,
                },
                indent=None,
            )


def _apply_onu_delta_local(data_dir: str, delta: dict) -> None:
    if not isinstance(delta, dict):
        return
    r_onus = delta.get('onus') if isinstance(delta.get('onus'), dict) else {}
    has_aux = any(k in delta for k in ('unconfigured', 'blacklist', 'recentDrops', 'ponBaselines'))
    if not r_onus and not has_aux:
        return
    db_path = os.path.join(data_dir, 'state.sqlite')
    if os.path.isfile(db_path):
        try:
            import sqlite3
            now_ms = int(time.time() * 1000)
            conn = sqlite3.connect(db_path, timeout=5.0)
            try:
                conn.execute('PRAGMA busy_timeout = 5000;')
                with conn:
                    for k, rec in r_onus.items():
                        if isinstance(rec, dict):
                            conn.execute(
                                'INSERT INTO onu_records (serial_key, record_json, last_seen_at, seq) VALUES (?, ?, ?, 0) '
                                'ON CONFLICT(serial_key) DO UPDATE SET record_json=excluded.record_json, last_seen_at=excluded.last_seen_at',
                                (str(k), json.dumps(rec, ensure_ascii=False), str(rec.get('lastSeenAt') or '')),
                            )
                    if 'unconfigured' in delta and isinstance(delta['unconfigured'], dict):
                        conn.execute("DELETE FROM onu_aux WHERE bucket = 'unconfigured'")
                        for k, v in delta['unconfigured'].items():
                            conn.execute(
                                "INSERT INTO onu_aux (bucket, item_key, payload_json, updated_at, seq) VALUES ('unconfigured', ?, ?, ?, 0)",
                                (str(k), json.dumps(v, ensure_ascii=False), now_ms),
                            )
                    if 'blacklist' in delta and isinstance(delta['blacklist'], dict):
                        conn.execute("DELETE FROM onu_aux WHERE bucket = 'blacklist'")
                        for k, v in delta['blacklist'].items():
                            conn.execute(
                                "INSERT INTO onu_aux (bucket, item_key, payload_json, updated_at, seq) VALUES ('blacklist', ?, ?, ?, 0)",
                                (str(k), json.dumps(v, ensure_ascii=False), now_ms),
                            )
                    if 'ponBaselines' in delta and isinstance(delta['ponBaselines'], dict):
                        conn.execute("DELETE FROM onu_aux WHERE bucket = 'pon_baselines'")
                        for k, v in delta['ponBaselines'].items():
                            conn.execute(
                                "INSERT INTO onu_aux (bucket, item_key, payload_json, updated_at, seq) VALUES ('pon_baselines', ?, ?, ?, 0)",
                                (str(k), json.dumps(v, ensure_ascii=False), now_ms),
                            )
                    if 'recentDrops' in delta and isinstance(delta['recentDrops'], list):
                        conn.execute(
                            "INSERT INTO onu_aux (bucket, item_key, payload_json, updated_at, seq) VALUES ('recent_drops', 'list', ?, ?, 0) "
                            "ON CONFLICT(bucket, item_key) DO UPDATE SET payload_json=excluded.payload_json, updated_at=excluded.updated_at",
                            (json.dumps(delta['recentDrops'], ensure_ascii=False), now_ms),
                        )
            finally:
                conn.close()
            return
        except Exception:
            pass

    hist_path = os.path.join(data_dir, 'onu-history.json')
    cur = _read_json_dict(hist_path)
    cur_onus = cur.get('onus') if isinstance(cur.get('onus'), dict) else {}
    cur_onus.update(r_onus)
    out = {
        '__version': int(cur.get('__version') or 1),
        'onus': cur_onus,
        'unconfigured': delta.get('unconfigured') if isinstance(delta.get('unconfigured'), dict) else (cur.get('unconfigured') or {}),
        'blacklist': delta.get('blacklist') if isinstance(delta.get('blacklist'), dict) else (cur.get('blacklist') or {}),
        'recentDrops': delta.get('recentDrops') if isinstance(delta.get('recentDrops'), list) else (cur.get('recentDrops') or []),
        'ponBaselines': delta.get('ponBaselines') if isinstance(delta.get('ponBaselines'), dict) else (cur.get('ponBaselines') or {}),
    }
    _write_json_atomic(hist_path, out, indent=None)


_JSON_LOCKS_GUARD = threading.Lock()
_JSON_LOCKS: dict[str, threading.RLock] = {}


def _get_path_lock(target_path: str) -> threading.RLock:
    key = os.path.normcase(os.path.abspath(str(target_path or '')))
    with _JSON_LOCKS_GUARD:
        lock = _JSON_LOCKS.get(key)
        if lock is None:
            lock = threading.RLock()
            _JSON_LOCKS[key] = lock
        return lock


def _write_json_atomic(target_path: str, payload: dict | list, indent: int | None = 2) -> None:
    os.makedirs(os.path.dirname(target_path), exist_ok=True)
    lock = _get_path_lock(target_path)
    tmp = f'{target_path}.{os.getpid()}.{threading.get_ident()}.{uuid.uuid4().hex[:6]}.tmp'
    text = json.dumps(payload, indent=indent) if indent is not None else json.dumps(payload)
    with lock:
        try:
            Path(tmp).write_text(text, encoding='utf-8')
            for attempt in range(12):
                try:
                    os.replace(tmp, target_path)
                    return
                except OSError:
                    if attempt == 11:
                        Path(target_path).write_text(text, encoding='utf-8')
                        return
                    time.sleep(min(0.15, 0.015 * (attempt + 1)))
        finally:
            if os.path.exists(tmp):
                try:
                    os.remove(tmp)
                except Exception:
                    pass


def get_or_init_node_id(data_dir: str) -> str:
    p = os.path.join(data_dir, 'client.json')
    cur = _read_json_dict(p)
    existing = str(cur.get('nodeId') or '').strip()
    if existing:
        return existing
    node_id = str(uuid.uuid4())
    cur['nodeId'] = node_id
    _write_json_atomic(p, cur, indent=2)
    return node_id


def load_local_prefs(data_dir: str) -> dict:
    """Lê preferências estritamente locais desta máquina (tema, inspetor)."""
    raw = _read_json_dict(os.path.join(data_dir, 'local-prefs.json'))
    out: dict = {}
    theme_val = raw.get('theme')
    if isinstance(theme_val, str) and theme_val.strip():
        out['theme'] = theme_val.strip()[:64]
    if isinstance(raw.get('inspectorOpen'), bool):
        out['inspectorOpen'] = raw['inspectorOpen']
    return out


def save_local_prefs(data_dir: str, patch: dict) -> dict:
    """Persiste preferências locais desta estação sem sincronizar com o servidor."""
    os.makedirs(data_dir, exist_ok=True)
    p = os.path.join(data_dir, 'local-prefs.json')
    cur = _read_json_dict(p)
    if isinstance(patch, dict):
        theme_val = patch.get('theme')
        if isinstance(theme_val, str) and theme_val.strip():
            cur['theme'] = theme_val.strip()[:64]
        if isinstance(patch.get('inspectorOpen'), bool):
            cur['inspectorOpen'] = patch['inspectorOpen']
    cur['updatedAt'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    _write_json_atomic(p, cur, indent=2)
    return load_local_prefs(data_dir)


def _protect_local_secret(raw_bytes: bytes) -> str:
    if os.name == 'nt':
        class _DataBlob(_lc_ctypes.Structure):
            _fields_ = [
                ('cbData', _lc_ctypes.c_uint32),
                ('pbData', _lc_ctypes.POINTER(_lc_ctypes.c_char)),
            ]

        crypt32 = _lc_ctypes.windll.crypt32
        crypt32.CryptProtectData.argtypes = [
            _lc_ctypes.POINTER(_DataBlob),
            _lc_ctypes.c_wchar_p,
            _lc_ctypes.c_void_p,
            _lc_ctypes.c_void_p,
            _lc_ctypes.c_void_p,
            _lc_ctypes.c_uint32,
            _lc_ctypes.POINTER(_DataBlob),
        ]
        crypt32.CryptProtectData.restype = _lc_ctypes.c_int
        buf = _lc_ctypes.create_string_buffer(raw_bytes, len(raw_bytes))
        in_blob = _DataBlob(len(raw_bytes), buf)
        out_blob = _DataBlob()
        ok = crypt32.CryptProtectData(
            _lc_ctypes.byref(in_blob),
            'ParksNM Operator Credentials',
            None,
            None,
            None,
            0x1,  # CRYPTPROTECT_UI_FORBIDDEN
            _lc_ctypes.byref(out_blob),
        )
        if not ok:
            raise OSError('Falha ao proteger credenciais locais via DPAPI')
        try:
            enc = _lc_ctypes.string_at(out_blob.pbData, out_blob.cbData)
            return 'dpapi:' + base64.b64encode(enc).decode('ascii')
        finally:
            _lc_ctypes.windll.kernel32.LocalFree(out_blob.pbData)

    salt = os.urandom(16)
    uid = os.getuid() if hasattr(os, 'getuid') else 0
    secret = f'{socket.gethostname()}:{uid}:{getpass.getuser()}:parksnm-local-v1'.encode('utf-8')
    dk = hashlib.pbkdf2_hmac('sha256', secret, salt, 60000, dklen=64)
    stream_key, mac_key = dk[:32], dk[32:]
    cipher = bytearray(len(raw_bytes))
    offset = 0
    counter = 0
    while offset < len(raw_bytes):
        block = hashlib.sha256(stream_key + salt + counter.to_bytes(4, 'big')).digest()
        chunk = raw_bytes[offset : offset + 32]
        for i, b in enumerate(chunk):
            cipher[offset + i] = b ^ block[i]
        offset += len(chunk)
        counter += 1
    tag = hmac.new(mac_key, salt + bytes(cipher), hashlib.sha256).digest()
    return 'pbkdf2:' + base64.b64encode(salt + tag + bytes(cipher)).decode('ascii')


def _unprotect_local_secret(vault_str: str) -> bytes:
    val = str(vault_str or '').strip()
    if val.startswith('dpapi:') and os.name == 'nt':
        class _DataBlob(_lc_ctypes.Structure):
            _fields_ = [
                ('cbData', _lc_ctypes.c_uint32),
                ('pbData', _lc_ctypes.POINTER(_lc_ctypes.c_char)),
            ]

        raw_enc = base64.b64decode(val[6:])
        crypt32 = _lc_ctypes.windll.crypt32
        crypt32.CryptUnprotectData.argtypes = [
            _lc_ctypes.POINTER(_DataBlob),
            _lc_ctypes.c_void_p,
            _lc_ctypes.c_void_p,
            _lc_ctypes.c_void_p,
            _lc_ctypes.c_void_p,
            _lc_ctypes.c_uint32,
            _lc_ctypes.POINTER(_DataBlob),
        ]
        crypt32.CryptUnprotectData.restype = _lc_ctypes.c_int
        buf = _lc_ctypes.create_string_buffer(raw_enc, len(raw_enc))
        in_blob = _DataBlob(len(raw_enc), buf)
        out_blob = _DataBlob()
        ok = crypt32.CryptUnprotectData(
            _lc_ctypes.byref(in_blob),
            None,
            None,
            None,
            None,
            0x1,  # CRYPTPROTECT_UI_FORBIDDEN
            _lc_ctypes.byref(out_blob),
        )
        if not ok:
            raise OSError('Falha ao descriptografar credenciais locais via DPAPI')
        try:
            return _lc_ctypes.string_at(out_blob.pbData, out_blob.cbData)
        finally:
            _lc_ctypes.windll.kernel32.LocalFree(out_blob.pbData)

    if val.startswith('pbkdf2:'):
        blob = base64.b64decode(val[7:])
        if len(blob) < 48:
            raise ValueError('Vault local corrompido')
        salt, tag, cipher = blob[:16], blob[16:48], blob[48:]
        uid = os.getuid() if hasattr(os, 'getuid') else 0
        secret = f'{socket.gethostname()}:{uid}:{getpass.getuser()}:parksnm-local-v1'.encode('utf-8')
        dk = hashlib.pbkdf2_hmac('sha256', secret, salt, 60000, dklen=64)
        stream_key, mac_key = dk[:32], dk[32:]
        expected = hmac.new(mac_key, salt + cipher, hashlib.sha256).digest()
        if not hmac.compare_digest(tag, expected):
            raise ValueError('Assinatura inválida no vault local')
        plain = bytearray(len(cipher))
        offset = 0
        counter = 0
        while offset < len(cipher):
            block = hashlib.sha256(stream_key + salt + counter.to_bytes(4, 'big')).digest()
            chunk = cipher[offset : offset + 32]
            for i, b in enumerate(chunk):
                plain[offset + i] = b ^ block[i]
            offset += len(chunk)
            counter += 1
        return bytes(plain)

    raise ValueError('Formato de vault local desconhecido')


def _local_auth_paths(data_dir: str, role: str = '') -> tuple[str, str]:
    clean_role = re.sub(r'[^a-z0-9_-]', '', str(role or '').strip().lower())
    legacy_path = os.path.join(data_dir, 'local-auth.json')
    if clean_role:
        return os.path.join(data_dir, f'local-auth-{clean_role}.json'), legacy_path
    return legacy_path, legacy_path


def clear_local_operator_auth(data_dir: str, role: str = '') -> dict:
    primary_p, legacy_p = _local_auth_paths(data_dir, role)
    targets = [primary_p]
    if not role or str(role).strip().lower() == 'admin':
        targets.append(legacy_p)
    for p in targets:
        if p and os.path.exists(p):
            try:
                os.remove(p)
            except Exception:
                pass
    return {'ok': True}


def save_local_operator_auth(
    data_dir: str,
    username: str,
    password: str,
    token: str = '',
    remember: bool = True,
    role: str = '',
    upstream_url: str = '',
) -> dict:
    clean_user = str(username or '').strip()
    if not remember or not clean_user or not password:
        clear_local_operator_auth(data_dir, role=role)
        return {'ok': True, 'saved': False}
    os.makedirs(data_dir, exist_ok=True)
    inner = json.dumps({
        'username': clean_user,
        'password': str(password),
        'token': str(token or ''),
        'upstreamUrl': str(upstream_url or ''),
        'savedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }).encode('utf-8')
    vault = _protect_local_secret(inner)
    envelope = {'v': 1, 'remember': True, 'vault': vault}
    primary_p, legacy_p = _local_auth_paths(data_dir, role)
    _write_json_atomic(primary_p, envelope, indent=2)
    if primary_p != legacy_p and (str(role or '').strip().lower() == 'admin' or not os.path.exists(legacy_p)):
        _write_json_atomic(legacy_p, envelope, indent=2)
    for p in (primary_p, legacy_p):
        if os.name != 'nt' and os.path.exists(p):
            try:
                os.chmod(p, 0o600)
            except Exception:
                pass
    return {'ok': True, 'saved': True}


def load_local_operator_auth(data_dir: str, role: str = '') -> dict:
    primary_p, legacy_p = _local_auth_paths(data_dir, role)
    candidates = [primary_p] if primary_p == legacy_p else [primary_p, legacy_p]
    for idx, p in enumerate(candidates):
        meta = _read_json_dict(p)
        if not meta.get('remember') or not meta.get('vault'):
            continue
        try:
            raw = _unprotect_local_secret(str(meta['vault']))
            parsed = json.loads(raw.decode('utf-8'))
            if not isinstance(parsed, dict) or not parsed.get('username') or not parsed.get('password'):
                continue
            out = {
                'ok': True,
                'remember': True,
                'username': str(parsed['username']).strip(),
                'password': str(parsed['password']),
                'token': str(parsed.get('token') or ''),
                'upstreamUrl': str(parsed.get('upstreamUrl') or ''),
            }
            if idx > 0 and primary_p != legacy_p and not os.path.exists(primary_p):
                try:
                    _write_json_atomic(primary_p, {'v': 1, 'remember': True, 'vault': meta['vault']}, indent=2)
                except Exception:
                    pass
            return out
        except Exception:
            continue
    return {'ok': True, 'remember': False, 'username': '', 'password': '', 'token': '', 'upstreamUrl': ''}


def update_local_operator_token(
    data_dir: str,
    token: str,
    role: str = '',
    upstream_url: str = '',
) -> dict:
    current = load_local_operator_auth(data_dir, role=role)
    if not current.get('remember') or not current.get('username') or not current.get('password'):
        return {'ok': False, 'saved': False}
    return save_local_operator_auth(
        data_dir=data_dir,
        username=current['username'],
        password=current['password'],
        token=str(token or ''),
        remember=True,
        role=role,
        upstream_url=str(upstream_url or current.get('upstreamUrl') or ''),
    )


def _http_json_request(
    url: str,
    method: str = 'GET',
    payload: dict | None = None,
    headers: dict | None = None,
    timeout: float = 5.0,
) -> tuple[int, dict | None, str]:
    req_headers = {
        'Accept': 'application/json',
        'Accept-Encoding': 'gzip, identity',
        **(headers or {}),
    }
    data_bytes = None
    if payload is not None:
        data_bytes = json.dumps(payload).encode('utf-8')
        req_headers.setdefault('Content-Type', 'application/json')
    req = urllib.request.Request(url, data=data_bytes, method=method, headers=req_headers)
    ssl_ctx = build_ssl_context() if str(url).lower().startswith('https://') else None
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ssl_ctx) as resp:
            raw = resp.read()
            ce = str(resp.headers.get('Content-Encoding') or '').lower()
            if 'gzip' in ce:
                raw = gzip.decompress(raw)
            text = raw.decode('utf-8', errors='replace')
            parsed = None
            try:
                parsed = json.loads(text)
            except Exception:
                pass
            return int(resp.status), parsed, text
    except urllib.error.HTTPError as err:
        raw = err.read() if hasattr(err, 'read') else b''
        ce = str(err.headers.get('Content-Encoding') or '').lower() if err.headers else ''
        if 'gzip' in ce and raw:
            try:
                raw = gzip.decompress(raw)
            except Exception:
                pass
        text = raw.decode('utf-8', errors='replace') if raw else str(err)
        parsed = None
        try:
            parsed = json.loads(text)
        except Exception:
            pass
        return int(err.code), parsed, text
    except Exception as exc:
        return 0, None, str(exc)


def _apply_client_inventory_safe(data_dir: str, remote_data: dict) -> None:
    cfg_path = os.path.join(data_dir, 'config.json')
    cur = _read_json_dict(cfg_path)
    remote_olts = remote_data.get('olts')
    if not isinstance(remote_olts, list):
        return
    sanitized_olts = []
    for ro in remote_olts:
        if not isinstance(ro, dict) or not ro.get('id') or not ro.get('host'):
            continue
        sanitized_olts.append({
            'id': str(ro['id']),
            'name': str(ro.get('name') or ro['id']),
            'host': str(ro['host']),
            'port': int(ro.get('port') or 22),
            'originGroup': str(ro.get('originGroup') or ''),
            'username': '',
            'password': '',
            'notes': str(ro.get('notes') or ''),
        })
    next_cfg = {
        **cur,
        'initialized': True,
        'cityName': str(remote_data.get('cityName') or cur.get('cityName') or 'Rede Unificada'),
        'customOlts': sanitized_olts,
        'oltFilter': remote_data.get('oltFilter') if isinstance(remote_data.get('oltFilter'), list) else cur.get('oltFilter', []),
        'cluster': remote_data.get('cluster') if isinstance(remote_data.get('cluster'), dict) else cur.get('cluster', {}),
        'universalUsername': '',
        'universalPassword': '',
        'snmpCommunity': '',
        'clusterPassiveVault': '',
    }
    _write_json_atomic(cfg_path, next_cfg, indent=2)


def _merge_olt_metadata_safe(data_dir: str, remote_olts: list) -> None:
    _apply_client_inventory_safe(data_dir, {'olts': remote_olts})


def send_cluster_heartbeat(
    base_url: str,
    data_dir: str,
    role: str,
    mode: str,
    app_version: str = APP_VERSION,
    mirrored_releases_ver: str = '',
    os_user: str = '',
    operator_user: str = '',
    operator_profile: str = '',
    failover_eligible: bool = True,
    standby: bool = False,
    ssh_sessions_count: int = 0,
) -> dict | None:
    clean = _normalize_base_url(base_url)
    if not clean:
        return None
    node_id = get_or_init_node_id(data_dir)
    client_data = _read_json_dict(os.path.join(data_dir, 'client.json'))
    headers = {}
    if role == 'admin' and client_data.get('clusterToken'):
        headers['X-ParksNM-Cluster-Token'] = str(client_data['clusterToken'])
    resolved_os_user = str(os_user or '').strip()
    if not resolved_os_user:
        try:
            resolved_os_user = getpass.getuser()
        except Exception:
            resolved_os_user = ''
    eff_prof = str(operator_profile or client_data.get('operatorProfile') or '').strip().lower()
    eff_failover = False if eff_prof == 'noc' else bool(failover_eligible)
    lan_ip = get_primary_lan_ipv4()
    status, data, _ = _http_json_request(
        f'{clean}/api/cluster/heartbeat',
        method='POST',
        payload={
            'nodeId': node_id,
            'role': role,
            'hostname': socket.gethostname(),
            'lanIp': lan_ip,
            'osUser': resolved_os_user,
            'operatorUser': str(operator_user or '').strip(),
            'operatorProfile': eff_prof,
            'failoverEligible': eff_failover,
            'standby': bool(standby),
            'sshSessionsCount': max(0, int(ssh_sessions_count or 0)),
            'appVersion': app_version,
            'mode': mode,
            'mirroredReleasesVersion': mirrored_releases_ver,
            'revisions': client_data.get('syncRevisions') or {},
            'lastSyncAt': client_data.get('lastMirrorAt') or client_data.get('lastClientSyncAt') or None,
        },
        headers=headers,
        timeout=2.5,
    )
    if status == 200 and isinstance(data, dict) and data.get('ok'):
        return data
    return None


def pair_admin_with_server(base_url: str, data_dir: str, password: str) -> dict:
    clean = _normalize_base_url(base_url)
    if not clean:
        return {'ok': False, 'status': 0, 'error': 'Endereço do servidor inválido.'}
    node_id = get_or_init_node_id(data_dir)
    status, data, raw = _http_json_request(
        f'{clean}/api/cluster/pair',
        method='POST',
        payload={
            'role': 'admin',
            'nodeId': node_id,
            'hostname': socket.gethostname(),
            'lanIp': get_primary_lan_ipv4(),
            'appVersion': APP_VERSION,
            'mode': 'admin_standby',
            'password': str(password or ''),
        },
        timeout=4.0,
    )
    if status == 200 and isinstance(data, dict) and data.get('ok') and data.get('clusterToken'):
        token = str(data['clusterToken']).strip()
        save_client_settings(
            data_dir,
            {
                'clusterToken': token,
                'pairingRequired': False,
                'autoPairAttempted': True,
            },
        )
        cfg_path = os.path.join(data_dir, 'config.json')
        cfg = _read_json_dict(cfg_path)
        repo = cfg.get('releaseRepo') if isinstance(cfg.get('releaseRepo'), dict) else {}
        repo['clusterUpdateToken'] = token
        cfg['releaseRepo'] = repo
        _write_json_atomic(cfg_path, cfg, indent=2)
        return {'ok': True, 'clusterToken': token}
    msg = (data.get('message') if isinstance(data, dict) else '') or raw or 'Falha ao parear com o servidor.'
    return {'ok': False, 'status': status, 'error': msg}


def sync_client_bundle(base_url: str, data_dir: str) -> dict:
    clean = _normalize_base_url(base_url)
    if not clean:
        return {'ok': False, 'error': 'URL inválida'}
    cur_client = _read_json_dict(os.path.join(data_dir, 'client.json'))
    cur_rev = cur_client.get('syncRevisions') if isinstance(cur_client.get('syncRevisions'), dict) else {}
    params = urllib.parse.urlencode({
        'sinceInventory': str(cur_rev.get('inventory') or ''),
        'sinceLayout': str(cur_rev.get('layout') or ''),
        'sinceCache': str(cur_rev.get('cache') or ''),
        'sinceInstanceId': str(cur_rev.get('instanceId') or ''),
        'sinceCacheSeq': str(cur_rev.get('cacheSeq') or '0'),
    })
    status, data, raw = _http_json_request(f'{clean}/api/cluster/client-bundle?{params}', timeout=4.5)
    if status != 200 or not isinstance(data, dict) or not data.get('ok'):
        return {'ok': False, 'status': status, 'error': raw or 'Falha ao baixar bundle client'}

    changed = data.get('changed') if isinstance(data.get('changed'), dict) else {}
    if changed.get('inventory'):
        _apply_client_inventory_safe(data_dir, data)
    if changed.get('layout') and isinstance(data.get('layout'), dict):
        remote_pos = data['layout'].get('topologyPositions')
        if isinstance(remote_pos, dict):
            _write_json_atomic(os.path.join(data_dir, 'layout.json'), {'topologyPositions': remote_pos}, indent=2)
    if changed.get('cache'):
        if data.get('cacheMode') == 'delta' and isinstance(data.get('cacheDelta'), dict):
            _apply_cache_delta_local(data_dir, data['cacheDelta'])
        elif isinstance(data.get('cache'), dict):
            _merge_cache_snapshot(data_dir, data['cache'])

    next_rev = dict(cur_rev)
    if isinstance(data.get('revisions'), dict):
        for k in ('inventory', 'layout', 'cache', 'instanceId', 'cacheSeq'):
            if data['revisions'].get(k) is not None and data['revisions'].get(k) != '':
                next_rev[k] = str(data['revisions'][k])

    save_client_settings(
        data_dir,
        {
            'syncRevisions': next_rev,
            'lastClientSyncAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        },
    )
    return {'ok': True, 'changed': changed, 'revisions': next_rev}


def _file_sha256(path_str: str) -> str:
    h = hashlib.sha256()
    with open(path_str, 'rb') as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().lower()


def mirror_releases_from_server(base_url: str, data_dir: str, cluster_token: str, remote_manifest: dict) -> dict:
    clean = _normalize_base_url(base_url)
    if not clean or not isinstance(remote_manifest, dict):
        return {'ok': False, 'downloaded': 0}
    releases_dir = os.path.join(data_dir, 'releases')
    os.makedirs(releases_dir, exist_ok=True)

    assets = remote_manifest.get('assets') if isinstance(remote_manifest.get('assets'), dict) else {}
    keep_filenames = {'manifest.json'}
    downloaded = 0

    for asset_key, asset in assets.items():
        if not isinstance(asset, dict) or not asset.get('available') or not asset.get('filename'):
            continue
        fname = os.path.basename(str(asset['filename']))
        expected_sha = str(asset.get('sha256') or '').strip().lower()
        keep_filenames.add(fname)
        dst = os.path.join(releases_dir, fname)

        if os.path.isfile(dst) and expected_sha:
            try:
                if _file_sha256(dst) == expected_sha:
                    continue
            except Exception:
                pass

        tmp = os.path.join(releases_dir, f'.{fname}.{os.getpid()}.tmp')
        req = urllib.request.Request(
            f'{clean}/api/releases/download/{urllib.parse.quote(asset_key)}',
            headers={'X-ParksNM-Cluster-Token': cluster_token},
        )
        ssl_dl = build_ssl_context(data_dir) if clean.lower().startswith('https://') else None
        try:
            h = hashlib.sha256()
            with urllib.request.urlopen(req, timeout=60.0, context=ssl_dl) as resp, open(tmp, 'wb') as out:
                while True:
                    chunk = resp.read(256 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
                    h.update(chunk)
            actual_sha = h.hexdigest().lower()
            if expected_sha and actual_sha != expected_sha:
                raise ValueError(f'SHA256 mismatch on {fname}: {actual_sha} != {expected_sha}')
            os.replace(tmp, dst)
            downloaded += 1
        except Exception:
            if os.path.exists(tmp):
                try:
                    os.remove(tmp)
                except Exception:
                    pass
            return {'ok': False, 'downloaded': downloaded, 'failedAsset': asset_key}

    # Prune superseded release installers so Admin disk keeps only current version
    for existing in os.listdir(releases_dir):
        full = os.path.join(releases_dir, existing)
        if os.path.isfile(full) and existing not in keep_filenames and not existing.startswith('.'):
            try:
                os.remove(full)
            except Exception:
                pass

    _write_json_atomic(os.path.join(releases_dir, 'manifest.json'), remote_manifest, indent=2)
    return {'ok': True, 'downloaded': downloaded, 'version': str(remote_manifest.get('version') or '')}


def _merge_audit_days_local(data_dir: str, audit_days: dict) -> int:
    if not isinstance(audit_days, dict) or not audit_days:
        return 0
    audit_dir = os.path.join(data_dir, 'audit-logs')
    os.makedirs(audit_dir, exist_ok=True)
    merged_total = 0
    for day, entries in audit_days.items():
        if not re.match(r'^\d{4}-\d{2}-\d{2}$', str(day)) or not isinstance(entries, list):
            continue
        day_path = os.path.join(audit_dir, f'audit-{day}.jsonl')
        by_id: dict[str, dict] = {}
        if os.path.isfile(day_path):
            try:
                for line in Path(day_path).read_text(encoding='utf-8').splitlines():
                    s = line.strip()
                    if not s:
                        continue
                    try:
                        obj = json.loads(s)
                        if isinstance(obj, dict) and obj.get('id'):
                            by_id[str(obj['id'])] = obj
                    except Exception:
                        pass
            except Exception:
                pass
        added = 0
        for item in entries:
            if isinstance(item, dict) and item.get('id'):
                eid = str(item['id'])
                if eid not in by_id:
                    by_id[eid] = item
                    added += 1
                    merged_total += 1
        if added > 0:
            ordered = sorted(by_id.values(), key=lambda x: str(x.get('ts') or ''))
            tmp = f'{day_path}.{os.getpid()}.tmp'
            try:
                Path(tmp).write_text(
                    '\n'.join(json.dumps(x, ensure_ascii=False) for x in ordered) + '\n',
                    encoding='utf-8',
                )
                os.replace(tmp, day_path)
            finally:
                if os.path.exists(tmp):
                    try:
                        os.remove(tmp)
                    except Exception:
                        pass
    return merged_total


def sync_admin_full_mirror(
    base_url: str,
    data_dir: str,
    auto_pair_default: bool = True,
    sync_releases: bool = True,
) -> dict:
    clean = _normalize_base_url(base_url)
    if not clean:
        return {'ok': False, 'error': 'Endereço do servidor inválido.'}

    node_id = get_or_init_node_id(data_dir)
    client_data = _read_json_dict(os.path.join(data_dir, 'client.json'))
    token = str(client_data.get('clusterToken') or '').strip()

    if not token and auto_pair_default and not client_data.get('autoPairAttempted'):
        env_pwd = str(os.environ.get('PARKSNM_REPO_PASSWORD') or '').strip()
        if env_pwd:
            pair_res = pair_admin_with_server(clean, data_dir, env_pwd)
            if pair_res.get('ok'):
                token = str(pair_res['clusterToken'])
            else:
                save_client_settings(data_dir, {'autoPairAttempted': True, 'pairingRequired': True})
                return {
                    'ok': False,
                    'pairingRequired': True,
                    'error': pair_res.get('error') or 'Pareamento Admin necessário.',
                }

    if not token:
        save_client_settings(data_dir, {'pairingRequired': True})
        return {'ok': False, 'pairingRequired': True, 'error': 'Pareamento Admin necessário (informe a senha técnica).'}

    cur_rev = client_data.get('syncRevisions') if isinstance(client_data.get('syncRevisions'), dict) else {}
    params = urllib.parse.urlencode({
        'nodeId': node_id,
        'sinceInventory': str(cur_rev.get('inventory') or ''),
        'sinceLayout': str(cur_rev.get('layout') or ''),
        'sinceCache': str(cur_rev.get('cache') or ''),
        'sinceOnuTracker': str(cur_rev.get('onuTracker') or ''),
        'sinceAudit': str(cur_rev.get('audit') or ''),
        'sinceReleases': str(cur_rev.get('releases') or ''),
        'sinceInstanceId': str(cur_rev.get('instanceId') or ''),
        'sinceCacheSeq': str(cur_rev.get('cacheSeq') or '0'),
        'sinceOnuSeq': str(cur_rev.get('onuSeq') or '0'),
    })
    status, data, raw = _http_json_request(
        f'{clean}/api/cluster/admin-bundle?{params}',
        headers={
            'X-ParksNM-Cluster-Token': token,
            'X-ParksNM-Node-Id': node_id,
        },
        timeout=12.0,
    )
    if status == 401:
        save_client_settings(data_dir, {'clusterToken': '', 'pairingRequired': True})
        return {'ok': False, 'pairingRequired': True, 'error': 'Token rejeitado pelo servidor; informe a senha técnica.'}
    if status != 200 or not isinstance(data, dict) or not data.get('ok'):
        return {'ok': False, 'status': status, 'error': raw or 'Falha ao puxar espelho completo.'}

    changed = data.get('changed') if isinstance(data.get('changed'), dict) else {}
    if changed.get('inventory') and isinstance(data.get('inventory'), dict):
        inv = data['inventory']
        cfg_path = os.path.join(data_dir, 'config.json')
        cur_cfg = _read_json_dict(cfg_path)
        repo = dict(cur_cfg.get('releaseRepo') or {}) if isinstance(cur_cfg.get('releaseRepo'), dict) else {}
        if isinstance(inv.get('releaseRepo'), dict):
            inv_repo = inv['releaseRepo']
            if inv_repo.get('passwordSalt') and inv_repo.get('passwordHash'):
                repo['passwordSalt'] = str(inv_repo['passwordSalt'])
                repo['passwordHash'] = str(inv_repo['passwordHash'])
            if 'customRepoUrl' in inv_repo:
                repo['customRepoUrl'] = str(inv_repo['customRepoUrl'] or '').strip().rstrip('/')
        repo['clusterUpdateToken'] = token
        next_cfg = {
            **cur_cfg,
            'initialized': True,
            'cityName': str(inv.get('cityName') or cur_cfg.get('cityName') or 'Rede Unificada'),
            'oltFilter': inv.get('oltFilter') if isinstance(inv.get('oltFilter'), list) else [],
            'pingIntervalSec': inv.get('pingIntervalSec') if inv.get('pingIntervalSec') is not None else cur_cfg.get('pingIntervalSec', 30),
            'autoRefreshMin': inv.get('autoRefreshMin') if inv.get('autoRefreshMin') is not None else cur_cfg.get('autoRefreshMin', 5),
            'idleTimeoutMin': inv.get('idleTimeoutMin') if inv.get('idleTimeoutMin') is not None else cur_cfg.get('idleTimeoutMin', 30),
            'unconfRefreshSec': inv.get('unconfRefreshSec') if inv.get('unconfRefreshSec') is not None else cur_cfg.get('unconfRefreshSec', 180),
            'sshTimeoutMs': inv.get('sshTimeoutMs') if inv.get('sshTimeoutMs') is not None else cur_cfg.get('sshTimeoutMs', 18000),
            'snmpEnabled': inv.get('snmpEnabled') if inv.get('snmpEnabled') is not None else cur_cfg.get('snmpEnabled', True),
            'snmpPollSec': inv.get('snmpPollSec') if inv.get('snmpPollSec') is not None else cur_cfg.get('snmpPollSec', 45),
            'audit': inv.get('audit') if isinstance(inv.get('audit'), dict) else cur_cfg.get('audit', {}),
            'cluster': inv.get('cluster') if isinstance(inv.get('cluster'), dict) else cur_cfg.get('cluster', {}),
            'universalUsername': str(inv.get('universalUsername') or ''),
            'universalPassword': '',
            'snmpCommunity': '',
            'customOlts': inv.get('customOlts') if isinstance(inv.get('customOlts'), list) else [],
            'sshHosts': inv.get('sshHosts') if isinstance(inv.get('sshHosts'), list) else [],
            'clusterPassiveVault': str(data.get('passiveCredsEncrypted') or ''),
            'releaseRepo': repo,
        }
        if 'presetsCustomized' in inv:
            next_cfg['presetsCustomized'] = bool(inv.get('presetsCustomized'))
        if isinstance(inv.get('presets'), list):
            next_cfg['presets'] = inv['presets']
        _write_json_atomic(cfg_path, next_cfg, indent=2)

    if changed.get('layout') and isinstance(data.get('layout'), dict):
        remote_pos = data['layout'].get('topologyPositions')
        if isinstance(remote_pos, dict):
            _write_json_atomic(os.path.join(data_dir, 'layout.json'), {'topologyPositions': remote_pos}, indent=2)
    if changed.get('cache'):
        if data.get('cacheMode') == 'delta' and isinstance(data.get('cacheDelta'), dict):
            _apply_cache_delta_local(data_dir, data['cacheDelta'])
        elif isinstance(data.get('cache'), dict):
            _merge_cache_snapshot(data_dir, data['cache'])
    if changed.get('onuTracker'):
        if data.get('onuMode') == 'delta' and isinstance(data.get('onuDelta'), dict):
            _apply_onu_delta_local(data_dir, data['onuDelta'])
        elif isinstance(data.get('onuHistory'), dict):
            hist = data['onuHistory']
            _apply_onu_delta_local(data_dir, hist)
            if not os.path.isfile(os.path.join(data_dir, 'state.sqlite')):
                _write_json_atomic(
                    os.path.join(data_dir, 'onu-history.json'),
                    {
                        '__version': int(hist.get('__version') or 1),
                        'onus': hist.get('onus') or {},
                        'unconfigured': hist.get('unconfigured') or {},
                        'blacklist': hist.get('blacklist') or {},
                        'recentDrops': hist.get('recentDrops') or [],
                        'ponBaselines': hist.get('ponBaselines') or {},
                    },
                    indent=None,
                )
    if changed.get('audit') and isinstance(data.get('auditDays'), dict):
        _merge_audit_days_local(data_dir, data['auditDays'])

    mirrored_ver = str(client_data.get('mirroredReleasesVersion') or '')
    if sync_releases and changed.get('releases') and isinstance(data.get('releasesManifest'), dict):
        rel_res = mirror_releases_from_server(clean, data_dir, token, data['releasesManifest'])
        if rel_res.get('ok'):
            mirrored_ver = rel_res.get('version') or mirrored_ver
        else:
            if isinstance(data.get('revisions'), dict) and 'releases' in data['revisions']:
                data['revisions']['releases'] = cur_rev.get('releases') or ''
    elif not sync_releases and isinstance(data.get('revisions'), dict) and 'releases' in data['revisions']:
        data['revisions']['releases'] = cur_rev.get('releases') or ''

    next_rev = dict(cur_rev)
    if isinstance(data.get('revisions'), dict):
        for k, v in data['revisions'].items():
            if v:
                next_rev[k] = str(v)

    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    save_client_settings(
        data_dir,
        {
            'pairingRequired': False,
            'syncRevisions': next_rev,
            'lastMirrorAt': now_iso,
            'mirroredReleasesVersion': mirrored_ver,
        },
    )
    return {
        'ok': True,
        'pairingRequired': False,
        'changed': changed,
        'revisions': next_rev,
        'mirroredReleasesVersion': mirrored_ver,
        'lastMirrorAt': now_iso,
    }


def reconcile_admin_to_server(base_url: str, data_dir: str, lookback_days: int = 7) -> dict:
    clean = _normalize_base_url(base_url)
    if not clean:
        return {'ok': False, 'skipped': True}
    client_data = _read_json_dict(os.path.join(data_dir, 'client.json'))
    token = str(client_data.get('clusterToken') or '').strip()
    if not token:
        return {'ok': False, 'skipped': True, 'error': 'Admin sem token pareado.'}

    audit_dir = os.path.join(data_dir, 'audit-logs')
    entries = []
    if os.path.isdir(audit_dir):
        files = sorted(
            [f for f in os.listdir(audit_dir) if re.match(r'^audit-\d{4}-\d{2}-\d{2}\.jsonl$', f)],
            reverse=True,
        )[:max(1, lookback_days)]
        for fname in files:
            try:
                for line in Path(os.path.join(audit_dir, fname)).read_text(encoding='utf-8').splitlines():
                    s = line.strip()
                    if not s:
                        continue
                    try:
                        obj = json.loads(s)
                        if isinstance(obj, dict) and obj.get('id'):
                            entries.append(obj)
                    except Exception:
                        pass
            except Exception:
                pass
            if len(entries) >= 4000:
                break

    layout_path = os.path.join(data_dir, 'layout.json')
    layout_obj = _read_json_dict(layout_path) if os.path.isfile(layout_path) else None
    layout_mtime_ms = int(os.path.getmtime(layout_path) * 1000) if os.path.isfile(layout_path) else 0
    cfg_data = _read_json_dict(os.path.join(data_dir, 'config.json'))
    safe_olts = []
    for o in cfg_data.get('customOlts') or []:
        if isinstance(o, dict) and o.get('id') and o.get('host'):
            safe_olts.append({
                'id': o.get('id'),
                'name': o.get('name'),
                'host': o.get('host'),
                'port': o.get('port') or 22,
                'originGroup': o.get('originGroup') or '',
                'username': o.get('username') or '',
                'notes': o.get('notes') or '',
            })

    status, data, raw = _http_json_request(
        f'{clean}/api/cluster/reconcile',
        method='POST',
        payload={
            'hostname': socket.gethostname(),
            'auditEntries': entries[:4000],
            'layout': layout_obj,
            'layoutUpdatedAtMs': layout_mtime_ms,
            'customOlts': safe_olts,
        },
        headers={'X-ParksNM-Cluster-Token': token},
        timeout=10.0,
    )
    if status == 200 and isinstance(data, dict) and data.get('ok'):
        return data
    return {'ok': False, 'status': status, 'error': raw or 'Falha na reconciliação.'}


def sync_upstream_metadata(base_url: str, data_dir: str, sync_cache: bool = False, role: str = 'client') -> dict | None:
    clean = _normalize_base_url(base_url)
    if not clean:
        return None
    try:
        cli_cfg = load_client_settings(data_dir)
        hdrs = {}
        tok = str(cli_cfg.get('clusterToken') or '').strip()
        if tok:
            hdrs['X-ParksNM-Cluster-Token'] = tok
        status, info, _ = _http_json_request(f'{clean}/api/server-info', headers=hdrs, timeout=2.0)
        if status == 401 or status != 200 or not isinstance(info, dict):
            # Fallback ao /api/health mínimo quando /api/server-info exigir sessão/token
            h_hit = probe_server_health(clean, timeout=2.0, data_dir=data_dir)
            if not isinstance(h_hit, dict):
                return None
            info = h_hit

        patch = {'serverUrl': clean}
        srv_role = str(info.get('role') or '').lower()
        cluster = info.get('cluster') if isinstance(info.get('cluster'), dict) else {}
        if srv_role == 'server':
            patch['primaryServerUrl'] = clean
        elif str(cluster.get('primaryServerUrl') or '').strip():
            patch['primaryServerUrl'] = str(cluster['primaryServerUrl']).strip()

        for k in ('adminUrl', 'adminHost', 'adminIp', 'adminMac'):
            val = str(cluster.get(k) or '').strip()
            if val:
                patch[k] = val
        save_client_settings(data_dir, patch)

        if sync_cache:
            if role == 'admin' and srv_role == 'server':
                sync_admin_full_mirror(clean, data_dir)
            else:
                sync_client_bundle(clean, data_dir)
        return info
    except Exception:
        return None


_WIN_RESERVED_NAMES = {
    'CON', 'PRN', 'AUX', 'NUL',
    *(f'COM{i}' for i in range(1, 10)),
    *(f'LPT{i}' for i in range(1, 10)),
}


def resolve_downloads_dir() -> str:
    env_override = str(os.environ.get('PARKSNM_DOWNLOADS_DIR') or '').strip()
    if env_override:
        os.makedirs(env_override, exist_ok=True)
        return env_override

    if os.name == 'nt':
        try:
            class _Guid(_lc_ctypes.Structure):
                _fields_ = [
                    ('Data1', _lc_ctypes.c_uint32),
                    ('Data2', _lc_ctypes.c_uint16),
                    ('Data3', _lc_ctypes.c_uint16),
                    ('Data4', _lc_ctypes.c_ubyte * 8),
                ]

            folder_id = _Guid(
                0x374DE290,
                0x123F,
                0x4565,
                (_lc_ctypes.c_ubyte * 8)(0x91, 0x64, 0x39, 0xC4, 0x92, 0x5E, 0x46, 0x7B),
            )
            psz_path = _lc_ctypes.c_wchar_p()
            shell32 = _lc_ctypes.windll.shell32
            ole32 = _lc_ctypes.windll.ole32
            hr = shell32.SHGetKnownFolderPath(
                _lc_ctypes.byref(folder_id),
                0,
                None,
                _lc_ctypes.byref(psz_path),
            )
            if hr == 0 and psz_path.value:
                resolved = str(psz_path.value)
                ole32.CoTaskMemFree(psz_path)
                if resolved:
                    os.makedirs(resolved, exist_ok=True)
                    return resolved
            if psz_path:
                ole32.CoTaskMemFree(psz_path)
        except Exception:
            pass
        home = os.environ.get('USERPROFILE') or os.path.expanduser('~')
        dl = os.path.join(home, 'Downloads')
        os.makedirs(dl, exist_ok=True)
        return dl

    try:
        r = subprocess.run(
            ['xdg-user-dir', 'DOWNLOAD'],
            capture_output=True,
            text=True,
            timeout=1.5,
        )
        if r.returncode == 0 and r.stdout.strip().startswith('/'):
            cand = r.stdout.strip()
            os.makedirs(cand, exist_ok=True)
            return cand
    except Exception:
        pass
    try:
        dirs_cfg = os.path.expanduser('~/.config/user-dirs.dirs')
        if os.path.isfile(dirs_cfg):
            raw_cfg = Path(dirs_cfg).read_text(encoding='utf-8', errors='replace')
            m = re.search(r'^\s*XDG_DOWNLOAD_DIR="([^"]+)"', raw_cfg, re.MULTILINE)
            if m:
                val = m.group(1).replace('$HOME', os.path.expanduser('~'))
                if os.path.isabs(val):
                    os.makedirs(val, exist_ok=True)
                    return val
    except Exception:
        pass
    dl = os.path.join(os.path.expanduser('~'), 'Downloads')
    os.makedirs(dl, exist_ok=True)
    return dl


def save_file_to_downloads_dir(
    filename: str,
    content: str | bytes,
    is_base64: bool = False,
    subdir: str = '',
) -> dict:
    try:
        dl_root = os.path.abspath(resolve_downloads_dir())
        dest_dir = dl_root
        if subdir:
            clean_parts = [
                re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', seg).strip(' .')
                for seg in re.split(r'[/\\]+', str(subdir))
                if seg and seg not in ('.', '..')
            ]
            clean_parts = [p for p in clean_parts if p]
            if clean_parts:
                cand_dir = os.path.abspath(os.path.join(dl_root, *clean_parts))
                if os.path.commonpath([os.path.normcase(dl_root), os.path.normcase(cand_dir)]) == os.path.normcase(dl_root):
                    dest_dir = cand_dir
        os.makedirs(dest_dir, exist_ok=True)

        base_name = os.path.basename(str(filename or 'ParksNM_Export.csv'))
        base_name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', base_name).strip(' .')
        if not base_name:
            base_name = 'ParksNM_Export.csv'
        stem, ext = os.path.splitext(base_name)
        if stem.upper() in _WIN_RESERVED_NAMES:
            stem = f'_{stem}'
        if not ext:
            ext = '.csv'
        safe_name = f'{stem}{ext}'

        if isinstance(content, bytes):
            raw_bytes = content
        elif is_base64:
            raw_bytes = base64.b64decode(str(content or ''))
        else:
            raw_bytes = str(content or '').encode('utf-8')

        lock = _get_path_lock(os.path.join(dest_dir, safe_name))
        with lock:
            final_name = safe_name
            final_path = os.path.join(dest_dir, final_name)
            idx = 1
            while os.path.exists(final_path) and idx < 999:
                final_name = f'{stem} ({idx}){ext}'
                final_path = os.path.join(dest_dir, final_name)
                idx += 1

            tmp_path = f'{final_path}.tmp.{os.getpid()}.{uuid.uuid4().hex[:6]}'
            try:
                with open(tmp_path, 'wb') as fh:
                    fh.write(raw_bytes)
                os.replace(tmp_path, final_path)
            finally:
                if os.path.exists(tmp_path):
                    try:
                        os.remove(tmp_path)
                    except Exception:
                        pass

        return {
            'ok': True,
            'path': final_path,
            'filename': final_name,
            'bytes': len(raw_bytes),
        }
    except Exception as exc:
        return {
            'ok': False,
            'error': str(exc),
        }
