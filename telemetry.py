"""Privacy-safe rotating JSONL forensic telemetry & crash capture for ParksNM launchers."""
from __future__ import annotations

import atexit
from collections import deque
import faulthandler
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import socket
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
import uuid

MAX_LOG_BYTES = 5 * 1024 * 1024
MAX_LOG_BACKUPS = 5
RETENTION_SEC = 14 * 86400
MAX_SPOOL_EVENTS = 500
MAX_SPOOL_BYTES = 2 * 1024 * 1024
MAX_FAULT_LOG_BYTES = 1024 * 1024

_SECRET_KEYS = re.compile(
    r'^(?:pass(?:word|wd|phrase)?|pwd|universalPassword|customPassword|serverPassword|'
    r'adminPass|sshPass|releasePortalPassword|portalPassword|snmpCommunity|community|'
    r'token|sessionToken|clusterToken|clusterUpdateToken|downloadToken|accessToken|'
    r'refreshToken|secret|privateKey|apiKey|authorization|cookie)$',
    re.IGNORECASE,
)


def mask_os_user_paths(text: str) -> str:
    s = str(text or '')
    s = re.sub(
        r'([A-Za-z]:\\Users\\)([^\\/:*?"<>|\r\n]+)',
        lambda m: m.group(0) if m.group(2).lower() in ('public', 'default', 'default user', 'all users', '<user>') else f'{m.group(1)}<USER>',
        s,
        flags=re.IGNORECASE,
    )
    s = re.sub(
        r'(/home/)([^/\s\r\n:]+)',
        lambda m: m.group(0) if m.group(2) == '<USER>' else f'{m.group(1)}<USER>',
        s,
    )
    return s


def redact_text(text: str) -> str:
    s = str(text or '')
    if not s:
        return ''
    s = re.sub(
        r'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----',
        '[REDACTED_PRIVATE_KEY]',
        s,
    )
    s = re.sub(r'((?:https?|wss?)://[^/\s:@]+:)([^@\s/]+)(@)', r'\1[REDACTED]\3', s, flags=re.IGNORECASE)
    s = re.sub(
        r'([?&](?:token|sessionToken|clusterToken|downloadToken|pass|password|passwd|pwd|snmp|community|secret|auth|apiKey)=)([^&#\s]+)',
        r'\1[REDACTED]',
        s,
        flags=re.IGNORECASE,
    )
    s = re.sub(
        r'((?:Authorization|Proxy-Authorization)\s*:\s*(?:Bearer|Basic|Token)?\s*)([^\r\n]+)',
        r'\1[REDACTED]',
        s,
        flags=re.IGNORECASE,
    )
    s = re.sub(
        r'((?:Cookie|Set-Cookie|X-ParksNM-Token|X-ParksNM-Cluster-Token|X-Session-Token)\s*:\s*)([^\r\n]+)',
        r'\1[REDACTED]',
        s,
        flags=re.IGNORECASE,
    )
    s = re.sub(
        r'(["\']?\b(?:pass|password|passwd|pwd|masterPassword|autoUnlockWrap|universalPassword|customPassword|serverPassword|releasePortalPassword|portalPassword|snmpCommunity|token|sessionToken|clusterToken|clusterUpdateToken|downloadToken|accessToken|refreshToken|secret|privateKey|passphrase|apiKey)\b["\']?\s*[:=]\s*["\']?)([^"\'\s,;}\]]+)',
        r'\1[REDACTED]',
        s,
        flags=re.IGNORECASE,
    )
    s = re.sub(r'\bdpapi(?:-v\d+)?\s*:[A-Za-z0-9+/=_-]{8,}', '[REDACTED_DPAPI]', s, flags=re.IGNORECASE)
    s = re.sub(r'\b(?:enc:v1|pbkdf2|scrypt)\$?[A-Za-z0-9+/=$:_-]{12,}', '[REDACTED_ENC]', s, flags=re.IGNORECASE)
    s = re.sub(r'\bv1:[0-9a-f]{16,}:[0-9a-f]{16,}(?::[0-9a-f]{16,})?', '[REDACTED_V1_VAULT]', s, flags=re.IGNORECASE)
    s = re.sub(
        r'\b(ppp\s+(?:(?:chap|pap)\s+)?password|password(?:\s+[07])?|enable\s+(?:secret|password)|snmp-server\s+community|set\s+password)\s+([^\r\n\s]+)',
        r'\1 [REDACTED]',
        s,
        flags=re.IGNORECASE,
    )
    return mask_os_user_paths(s)


def sanitize_value(val, depth: int = 0, key_hint: str = ''):
    if val is None:
        return None
    if key_hint and _SECRET_KEYS.match(key_hint):
        return '[REDACTED]' if val else ''
    if isinstance(val, str):
        clean = redact_text(val)
        return f'{clean[:3980]}...[truncated]' if len(clean) > 4000 else clean
    if isinstance(val, (int, float, bool)):
        return val
    if depth >= 5:
        return '[MAX_DEPTH]'
    if isinstance(val, (list, tuple)):
        return [sanitize_value(item, depth + 1) for item in list(val)[:60]]
    if isinstance(val, dict):
        out = {}
        for idx, (k, v) in enumerate(val.items()):
            if idx >= 80:
                out['_truncated'] = True
                break
            out[str(k)] = sanitize_value(v, depth + 1, str(k))
        return out
    return redact_text(str(val))


def compute_fingerprint(component: str, event_type: str, msg_or_frame: str) -> str:
    norm = re.sub(r'0x[0-9a-fA-F]+', '0xADDR', redact_text(msg_or_frame))
    norm = re.sub(r'\b\d{4,}\b', '<N>', norm)
    raw = f'{component}|{event_type}|{norm[:300]}'
    return hashlib.sha256(raw.encode('utf-8', errors='replace')).hexdigest()[:16]


def _atomic_write_text(path: str, content: str) -> None:
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp = f'{path}.tmp.{os.getpid()}.{threading.get_ident()}'
    with open(tmp, 'w', encoding='utf-8') as fh:
        fh.write(content)
    for attempt in range(5):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 4:
                try:
                    os.remove(tmp)
                except OSError:
                    pass
                return
            time.sleep(0.03 * (attempt + 1))


def _load_or_create_install_id(telem_dir: str) -> str:
    id_file = os.path.join(telem_dir, 'install-id.txt')
    try:
        if os.path.isfile(id_file):
            val = Path(id_file).read_text(encoding='utf-8').strip()
            if val and len(val) >= 12:
                return val
    except Exception:
        pass
    new_id = str(uuid.uuid4())
    try:
        _atomic_write_text(id_file, new_id + '\n')
    except Exception:
        pass
    return new_id


class TelemetryManager:
    def __init__(
        self,
        role: str,
        data_dir: str,
        app_version: str = '3.4.0',
        get_ingest_targets=None,
        get_headers=None,
    ):
        self.role = str(role or 'client').strip().lower()
        self.data_dir = data_dir
        self.app_version = app_version
        self.get_ingest_targets = get_ingest_targets
        self.get_headers = get_headers

        self.telem_dir = os.path.join(data_dir, 'telemetry') if data_dir else ''
        if self.telem_dir:
            os.makedirs(self.telem_dir, exist_ok=True)

        self.install_id = _load_or_create_install_id(self.telem_dir) if self.telem_dir else str(uuid.uuid4())
        self.boot_id = str(uuid.uuid4())
        self.host_alias = socket.gethostname() or 'station'
        self.node_id = f'{self.role}-{hashlib.sha256(self.install_id.encode("utf-8")).hexdigest()[:10]}'

        self._lock = threading.RLock()
        self._stop_event = threading.Event()
        self._flush_thread: threading.Thread | None = None
        self._fault_fh = None
        self._hooks_installed = False

        self.log_path = os.path.join(self.telem_dir, f'events-{self.role}.jsonl') if self.telem_dir else ''
        self.spool_path = os.path.join(self.telem_dir, f'spool-{self.role}.jsonl') if self.telem_dir else ''
        self.fault_path = os.path.join(self.telem_dir, f'faulthandler-{self.role}.log') if self.telem_dir else ''

        self._prune_old_files()

    def _prune_old_files(self) -> None:
        if not self.telem_dir or not os.path.isdir(self.telem_dir):
            return
        now = time.time()
        try:
            with os.scandir(self.telem_dir) as it:
                for entry in it:
                    try:
                        if entry.name in ('install-id.txt',):
                            continue
                        st = entry.stat(follow_symlinks=False)
                        if now - st.st_mtime > RETENTION_SEC:
                            os.remove(entry.path)
                    except Exception:
                        pass
        except Exception:
            pass

    def _rotate_if_needed(self, path: str, max_bytes: int = MAX_LOG_BYTES, backups: int = MAX_LOG_BACKUPS) -> None:
        if not path or not os.path.isfile(path):
            return
        try:
            if os.path.getsize(path) < max_bytes:
                return
            oldest = f'{path}.{backups}'
            if os.path.exists(oldest):
                os.remove(oldest)
            for idx in range(backups - 1, 0, -1):
                src = f'{path}.{idx}'
                dst = f'{path}.{idx + 1}'
                if os.path.exists(src):
                    os.replace(src, dst)
            os.replace(path, f'{path}.1')
        except Exception:
            pass

    def install_crash_hooks(self) -> None:
        if self._hooks_installed:
            return
        self._hooks_installed = True

        # Check & rotate previous native faulthandler log before enabling new session
        if self.fault_path:
            prev_fault_text = ''
            try:
                if os.path.isfile(self.fault_path) and os.path.getsize(self.fault_path) > 0:
                    prev_fault_text = Path(self.fault_path).read_text(encoding='utf-8', errors='replace')[-3500:]
                    prev_backup = f'{self.fault_path}.prev'
                    if os.path.exists(prev_backup) and os.path.getsize(self.fault_path) >= MAX_FAULT_LOG_BYTES:
                        os.remove(prev_backup)
                    os.replace(self.fault_path, prev_backup)
            except Exception:
                pass
            if prev_fault_text.strip():
                self.emit(
                    component='python-runtime',
                    event_type='NATIVE_FAULT_PREVIOUS_BOOT',
                    level='fatal',
                    message='Falha nativa registrada no faulthandler durante execução anterior.',
                    data={'tail': prev_fault_text},
                )
            try:
                self._fault_fh = open(self.fault_path, 'w', encoding='utf-8', errors='replace')
                faulthandler.enable(self._fault_fh, all_threads=True)
            except Exception:
                self._fault_fh = None

        self._check_previous_update_result()

        orig_sys_hook = sys.excepthook
        orig_thread_hook = getattr(threading, 'excepthook', None)
        orig_unraisable_hook = getattr(sys, 'unraisablehook', None)

        def _sys_hook(exc_type, exc_value, exc_tb):
            tb_txt = ''.join(traceback.format_exception(exc_type, exc_value, exc_tb))
            self.emit(
                component='python-main',
                event_type='UNHANDLED_EXCEPTION',
                level='fatal',
                message=f'{getattr(exc_type, "__name__", exc_type)}: {exc_value}',
                data={'stack': tb_txt},
            )
            try:
                if callable(orig_sys_hook):
                    orig_sys_hook(exc_type, exc_value, exc_tb)
            except Exception:
                pass

        def _thread_hook(args):
            tb_txt = ''.join(traceback.format_exception(args.exc_type, args.exc_value, args.exc_traceback))
            th_name = getattr(args.thread, 'name', 'worker') if args.thread else 'worker'
            exc_name = getattr(args.exc_type, '__name__', str(args.exc_type))
            exc_msg = str(args.exc_value or '')
            if exc_name == 'JavascriptException' and (
                '_returnValuesCallbacks' in exc_msg or '_returnValuesCallbacks' in tb_txt
            ):
                return
            if exc_name == 'WebViewException' and (
                'Main window failed to start' in exc_msg or 'Main window failed to start' in tb_txt
            ):
                self.emit(
                    component='python-thread',
                    event_type='WEBVIEW_START_RETRY',
                    level='warn',
                    message=f'[{th_name}] {exc_name}: {exc_msg}',
                    data={'thread': th_name, 'stack': tb_txt},
                )
                return
            self.emit(
                component='python-thread',
                event_type='THREAD_EXCEPTION',
                level='error',
                message=f'[{th_name}] {exc_name}: {exc_msg}',
                data={'thread': th_name, 'stack': tb_txt},
            )
            try:
                if callable(orig_thread_hook):
                    orig_thread_hook(args)
            except Exception:
                pass

        def _unraisable_hook(unraisable):
            tb_txt = ''.join(
                traceback.format_exception(unraisable.exc_type, unraisable.exc_value, unraisable.exc_traceback)
            )
            self.emit(
                component='python-gc',
                event_type='UNRAISABLE_EXCEPTION',
                level='warn',
                message=str(unraisable.err_msg or unraisable.exc_value),
                data={'stack': tb_txt},
            )
            try:
                if callable(orig_unraisable_hook):
                    orig_unraisable_hook(unraisable)
            except Exception:
                pass

        sys.excepthook = _sys_hook
        if orig_thread_hook is not None:
            threading.excepthook = _thread_hook
        if orig_unraisable_hook is not None:
            sys.unraisablehook = _unraisable_hook

        atexit.register(self.close)

    def _check_previous_update_result(self) -> None:
        if not self.telem_dir:
            return
        res_file = os.path.join(self.telem_dir, f'update-result-{self.role}.json')
        marker_file = os.path.join(self.telem_dir, f'update-result-{self.role}.reported')
        if not os.path.isfile(res_file):
            return
        try:
            raw = Path(res_file).read_text(encoding='utf-8')
            rec = json.loads(raw)
            if not isinstance(rec, dict):
                return
            sig = f"{rec.get('ts')}|{rec.get('exitCode')}|{rec.get('sha256')}"
            if os.path.isfile(marker_file):
                if Path(marker_file).read_text(encoding='utf-8').strip() == sig:
                    return
            code = int(rec.get('exitCode') or 0)
            self.emit(
                component='updater',
                event_type='UPDATE_APPLIED' if code == 0 else 'UPDATE_FAILED',
                level='info' if code == 0 else 'error',
                message=f"Atualização {rec.get('fromVersion')} -> {self.app_version} finalizada com ExitCode={code} ({rec.get('relaunchMode')})",
                data=rec,
            )
            _atomic_write_text(marker_file, sig)
        except Exception:
            pass

    def emit(
        self,
        component: str,
        event_type: str,
        level: str = 'info',
        message: str = '',
        data: dict | None = None,
        spool: bool = True,
    ) -> dict:
        clean_msg = redact_text(message or event_type)[:1000]
        clean_data = sanitize_value(data or {})
        fp_src = clean_msg
        if isinstance(clean_data, dict) and clean_data.get('stack'):
            fp_src = str(clean_data['stack'])[:400]
        ev = {
            'schema': 1,
            'eventId': f'evt-{uuid.uuid4().hex[:16]}',
            'ts': time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime()) + f'.{int((time.time() % 1) * 1000):03d}Z',
            'tsEpoch': round(time.time(), 3),
            'installId': self.install_id,
            'bootId': self.boot_id,
            'nodeId': self.node_id,
            'role': self.role,
            'appVersion': self.app_version,
            'os': platform.platform(),
            'hostname': self.host_alias,
            'pid': os.getpid(),
            'component': str(component or 'launcher'),
            'eventType': str(event_type or 'EVENT'),
            'level': str(level or 'info').lower(),
            'fingerprint': compute_fingerprint(component, event_type, fp_src),
            'message': clean_msg,
            'data': clean_data,
        }
        line = json.dumps(ev, ensure_ascii=False) + '\n'
        with self._lock:
            if self.log_path:
                self._rotate_if_needed(self.log_path)
                try:
                    with open(self.log_path, 'a', encoding='utf-8') as fh:
                        fh.write(line)
                        if ev['level'] in ('error', 'fatal'):
                            fh.flush()
                except Exception:
                    pass
            if spool and self.spool_path:
                self._append_spool(line)
        return ev

    def _append_spool(self, line: str) -> None:
        try:
            with open(self.spool_path, 'a', encoding='utf-8') as fh:
                fh.write(line)
            if os.path.getsize(self.spool_path) > MAX_SPOOL_BYTES:
                self._trim_spool()
        except Exception:
            pass

    def _trim_spool(self) -> None:
        if not self.spool_path or not os.path.isfile(self.spool_path):
            return
        try:
            with open(self.spool_path, 'r', encoding='utf-8', errors='replace') as fh:
                tail = deque(fh, maxlen=MAX_SPOOL_EVENTS)
            _atomic_write_text(self.spool_path, ''.join(tail))
        except Exception:
            pass

    def flush_once(self) -> bool:
        if not self.spool_path or not os.path.isfile(self.spool_path):
            return True
        if not callable(self.get_ingest_targets):
            return False

        with self._lock:
            try:
                raw_lines = [ln for ln in open(self.spool_path, 'r', encoding='utf-8', errors='replace') if ln.strip()]
            except Exception:
                return False
        if not raw_lines:
            return True

        batch_lines = raw_lines[:50]
        events = []
        for ln in batch_lines:
            try:
                events.append(json.loads(ln))
            except Exception:
                pass
        if not events:
            with self._lock:
                _atomic_write_text(self.spool_path, ''.join(raw_lines[len(batch_lines):]))
            return True

        targets = []
        try:
            targets = list(self.get_ingest_targets() or [])
        except Exception:
            targets = []
        if not targets:
            return False

        hdrs = {'Content-Type': 'application/json'}
        if callable(self.get_headers):
            try:
                hdrs.update(dict(self.get_headers() or {}))
            except Exception:
                pass

        payload = json.dumps({'events': events}, ensure_ascii=False).encode('utf-8')
        for base in targets:
            url = f"{str(base).rstrip('/')}/api/telemetry/ingest"
            req = urllib.request.Request(url, data=payload, headers=hdrs, method='POST')
            try:
                with urllib.request.urlopen(req, timeout=3.0) as resp:
                    if 200 <= resp.status < 300:
                        with self._lock:
                            try:
                                cur = [ln for ln in open(self.spool_path, 'r', encoding='utf-8', errors='replace') if ln.strip()]
                            except Exception:
                                cur = []
                            remaining = cur[len(batch_lines):] if len(cur) >= len(batch_lines) else []
                            _atomic_write_text(self.spool_path, ''.join(remaining))
                        return True
            except Exception:
                continue
        return False

    def start_background_flush(self) -> None:
        if self._flush_thread and self._flush_thread.is_alive():
            return

        def _loop():
            wait_sec = 4.0
            while not self._stop_event.wait(wait_sec):
                ok = False
                try:
                    ok = self.flush_once()
                except Exception:
                    ok = False
                wait_sec = 10.0 if ok else min(60.0, wait_sec * 1.5)

        self._flush_thread = threading.Thread(target=_loop, name='TelemetryFlush', daemon=True)
        self._flush_thread.start()

    def get_snapshot(self, limit: int = 80) -> dict:
        events: list[dict] = []
        if self.log_path and os.path.isfile(self.log_path):
            try:
                with open(self.log_path, 'r', encoding='utf-8', errors='replace') as fh:
                    for ln in deque(fh, maxlen=max(10, min(500, limit))):
                        ln = ln.strip()
                        if not ln:
                            continue
                        try:
                            events.append(json.loads(ln))
                        except Exception:
                            pass
            except Exception:
                pass
        fault_tail = ''
        prev_fault = f'{self.fault_path}.prev' if self.fault_path else ''
        if prev_fault and os.path.isfile(prev_fault):
            try:
                fault_tail = redact_text(Path(prev_fault).read_text(encoding='utf-8', errors='replace')[-2000:])
            except Exception:
                pass
        return {
            'installId': self.install_id,
            'bootId': self.boot_id,
            'nodeId': self.node_id,
            'role': self.role,
            'appVersion': self.app_version,
            'events': list(reversed(events)),
            'faultTail': fault_tail,
        }

    def close(self) -> None:
        self._stop_event.set()
        try:
            faulthandler.disable()
        except Exception:
            pass
        if self._fault_fh is not None:
            try:
                self._fault_fh.close()
            except Exception:
                pass
            self._fault_fh = None


_SINGLETON_LOCK = threading.Lock()
_SINGLETON: TelemetryManager | None = None


def init_telemetry(
    role: str,
    data_dir: str,
    app_version: str = '3.4.0',
    get_ingest_targets=None,
    get_headers=None,
    install_hooks: bool = True,
) -> TelemetryManager:
    global _SINGLETON
    with _SINGLETON_LOCK:
        mgr = TelemetryManager(
            role=role,
            data_dir=data_dir,
            app_version=app_version,
            get_ingest_targets=get_ingest_targets,
            get_headers=get_headers,
        )
        if install_hooks:
            mgr.install_crash_hooks()
        _SINGLETON = mgr
        return mgr


def get_telemetry() -> TelemetryManager | None:
    return _SINGLETON


def emit_event(
    data_dir: str = '',
    role: str = 'client',
    component: str = 'launcher',
    event_type: str = 'EVENT',
    level: str = 'info',
    message: str = '',
    data: dict | None = None,
) -> dict | None:
    mgr = _SINGLETON
    if mgr is not None:
        return mgr.emit(component=component, event_type=event_type, level=level, message=message, data=data)
    if not data_dir:
        return None
    tmp_mgr = TelemetryManager(role=role, data_dir=data_dir)
    return tmp_mgr.emit(component=component, event_type=event_type, level=level, message=message, data=data)
