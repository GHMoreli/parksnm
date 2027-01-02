import ctypes
import getpass
import html
import inspect
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
import webview

from launcher_common import (
    APP_VERSION,
    DEFAULT_ADMIN_HOST,
    DEFAULT_ADMIN_IP,
    DEFAULT_ADMIN_URL,
    DISCOVERY_PORT,
    _config_is_initialized,
    _normalize_base_url,
    acquire_role_mutex,
    assign_pid_to_job,
    clear_local_operator_auth,
    create_kill_on_close_job,
    detect_installed_role,
    discover_admin_failover,
    discover_primary_server,
    find_free_port,
    focus_existing_instance,
    get_or_init_node_id,
    get_persistent_data_dir,
    get_primary_lan_ipv4,
    get_resource_base,
    has_node_backend,
    is_designated_admin_host,
    load_client_settings,
    load_local_operator_auth,
    load_local_prefs,
    pair_admin_with_server,
    parse_udp_discovery_packet,
    print_version_and_exit,
    probe_server_health,
    reconcile_admin_to_server,
    release_role_mutexes,
    resolve_app_icon_path,
    resolve_best_upstream,
    save_client_settings,
    save_local_operator_auth,
    save_local_prefs,
    send_cluster_heartbeat,
    set_windows_app_id,
    start_ipc_server,
    sync_admin_full_mirror,
    sync_client_bundle,
    sync_upstream_metadata,
    update_local_operator_token,
    wait_for_backend,
)
from telemetry import emit_event as telem_emit, get_telemetry, init_telemetry
from updater import UpdateManager

CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002

if os.name == 'nt':
    _user32 = ctypes.WinDLL('user32')
    _kernel32 = ctypes.WinDLL('kernel32')

    _user32.OpenClipboard.argtypes = [ctypes.c_void_p]
    _user32.OpenClipboard.restype = ctypes.c_int
    _user32.CloseClipboard.argtypes = []
    _user32.CloseClipboard.restype = ctypes.c_int
    _user32.EmptyClipboard.argtypes = []
    _user32.EmptyClipboard.restype = ctypes.c_int
    _user32.IsClipboardFormatAvailable.argtypes = [ctypes.c_uint]
    _user32.IsClipboardFormatAvailable.restype = ctypes.c_int
    _user32.GetClipboardData.argtypes = [ctypes.c_uint]
    _user32.GetClipboardData.restype = ctypes.c_void_p
    _user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]
    _user32.SetClipboardData.restype = ctypes.c_void_p

    _kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
    _kernel32.GlobalAlloc.restype = ctypes.c_void_p
    _kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
    _kernel32.GlobalLock.restype = ctypes.c_void_p
    _kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
    _kernel32.GlobalUnlock.restype = ctypes.c_int
    _kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
    _kernel32.GlobalFree.restype = ctypes.c_void_p

    _user32.FindWindowW.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p]
    _user32.FindWindowW.restype = ctypes.c_void_p
    _user32.LoadImageW.argtypes = [
        ctypes.c_void_p,
        ctypes.c_wchar_p,
        ctypes.c_uint,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_uint,
    ]
    _user32.LoadImageW.restype = ctypes.c_void_p
    _user32.SendMessageW.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint,
        ctypes.c_size_t,
        ctypes.c_void_p,
    ]
    _user32.SendMessageW.restype = ctypes.c_void_p
    _user32.SendMessageTimeoutW.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint,
        ctypes.c_size_t,
        ctypes.c_void_p,
        ctypes.c_uint,
        ctypes.c_uint,
        ctypes.POINTER(ctypes.c_size_t),
    ]
    _user32.SendMessageTimeoutW.restype = ctypes.c_void_p
    _user32.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
    _user32.ShowWindow.restype = ctypes.c_int
    _user32.SetForegroundWindow.argtypes = [ctypes.c_void_p]
    _user32.SetForegroundWindow.restype = ctypes.c_int


def _bring_window_to_front(window) -> None:
    if window is not None:
        for method_name in ('restore', 'show'):
            fn = getattr(window, method_name, None)
            if callable(fn):
                try:
                    fn()
                except Exception:
                    pass
    if os.name == 'nt':
        try:
            title = getattr(window, 'title', '') or ''
            hwnd = _user32.FindWindowW(None, title) if title else None
            if hwnd:
                _user32.ShowWindow(hwnd, 9)  # SW_RESTORE
                _user32.SetForegroundWindow(hwnd)
        except Exception:
            pass


def build_splash_html(role: str = 'client') -> str:
    role_label = 'Admin' if role == 'admin' else ('Server' if role == 'server' else 'Client')
    return f"""<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>ParksNM {role_label} — Inicializando</title>
<style>
  * {{ box-sizing: border-box; font-family: 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif; }}
  body {{ margin: 0; height: 100vh; background: #101215; color: #eeeae3; display: flex; align-items: center; justify-content: center;
         background-image: radial-gradient(circle, rgba(67,77,91,0.3) 1px, transparent 1px); background-size: 20px 20px; }}
  .box {{ width: 440px; background: #16191e; border: 1px solid #2b323c; border-top: 2px solid #e07a3f; border-radius: 6px; padding: 28px; text-align: center; box-shadow: 0 20px 45px rgba(0,0,0,0.6); }}
  .mark {{ width: 42px; height: 42px; margin: 0 auto 14px; border-radius: 6px; background: #e07a3f; color: #fff; font-weight: 700; font-size: 16px; display: flex; align-items: center; justify-content: center; }}
  h1 {{ font-size: 16px; margin: 0 0 6px; }}
  p {{ font-size: 12px; color: #9ca3af; margin: 0 0 18px; line-height: 1.5; }}
  .bar {{ height: 3px; width: 100%; background: #232830; border-radius: 99px; overflow: hidden; }}
  .ind {{ height: 100%; width: 40%; background: #e07a3f; animation: slide 1.2s ease-in-out infinite; }}
  .ver {{ margin-top: 14px; font-size: 11px; color: #6b7280; font-family: Consolas, monospace; }}
  .fallback {{ display: none; margin-top: 16px; padding-top: 14px; border-top: 1px solid #232830; text-align: left; }}
  .fallback p {{ font-size: 11px; margin: 0 0 8px; color: #a4aab4; }}
  .fallback input {{ width: 100%; background: #101215; border: 1px solid #2b323c; border-radius: 4px; padding: 8px 10px; color: #eeeae3; font-family: Consolas, monospace; font-size: 12px; margin-bottom: 8px; }}
  .fb-row {{ display: flex; gap: 8px; }}
  .fb-row button {{ flex: 1; cursor: pointer; border-radius: 4px; padding: 7px 10px; font-size: 11px; font-weight: 600; border: 1px solid #2b323c; background: #1e232a; color: #eeeae3; }}
  .fb-row button.prim {{ background: #e07a3f; border-color: #e07a3f; color: #fff; }}
  .fb-row button:disabled {{ opacity: 0.5; cursor: not-allowed; }}
  .fb-st {{ margin-top: 8px; font-size: 11px; font-family: Consolas, monospace; min-height: 15px; color: #a4aab4; }}
  .fb-st.err {{ color: #fb7185; }}
  .fb-st.ok {{ color: #34d399; }}
  @keyframes slide {{ 0% {{ transform: translateX(-100%); }} 100% {{ transform: translateX(350%); }} }}
</style>
</head>
<body>
  <div class="box">
    <div class="mark">PN</div>
    <h1>ParksNM {role_label}</h1>
    <p id="bootMsg">Localizando Servidor na LAN e inicializando painel de gerência...</p>
    <div class="bar"><div class="ind"></div></div>
    <div id="fallback" class="fallback">
      <p>Demorando mais que o esperado? Informe o IP do Servidor diretamente ou pesquise na rede:</p>
      <input id="fbSrv" type="text" placeholder="Ex: 10.1.0.50:18200" onkeydown="if(event.key==='Enter') fbConnect()" />
      <div class="fb-row">
        <button id="fbBtnScan" onclick="fbDiscover()">Procurar na Rede</button>
        <button id="fbBtnConn" class="prim" onclick="fbConnect()">Conectar por IP</button>
      </div>
      <div id="fbSt" class="fb-st"></div>
    </div>
    <div class="ver">v{APP_VERSION}</div>
  </div>
<script>
  const fbBox = document.getElementById('fallback');
  const fbSt = document.getElementById('fbSt');
  function setFb(msg, cls) {{ fbSt.textContent = msg || ''; fbSt.className = 'fb-st ' + (cls || ''); }}
  function setFbBusy(b) {{
    document.getElementById('fbBtnScan').disabled = b;
    document.getElementById('fbBtnConn').disabled = b;
  }}
  async function waitApi(ms) {{
    if (window.pywebview && window.pywebview.api) return window.pywebview.api;
    return await new Promise((resolve) => {{
      const t = setTimeout(() => resolve(window.pywebview && window.pywebview.api || null), ms);
      window.addEventListener('pywebviewready', () => {{ clearTimeout(t); resolve(window.pywebview && window.pywebview.api || null); }}, {{ once: true }});
    }});
  }}
  async function callApi(method, args, ms) {{
    const api = await waitApi(2500);
    if (!api || typeof api[method] !== 'function') throw new Error('Bridge desktop ainda não pronta.');
    return await Promise.race([
      api[method](...(args || [])),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Tempo limite excedido ao conectar.')), ms || 10000))
    ]);
  }}
  async function fbDiscover() {{
    setFbBusy(true);
    setFb('Procurando Servidor na rede...');
    try {{
      const res = await callApi('discover_server', [], 10000);
      if (res && res.ok && res.url) {{
        document.getElementById('fbSrv').value = res.url;
        setFb('Encontrado ' + res.url + ' — abrindo...', 'ok');
        const c = await callApi('connect_to_server', [res.url], 10000);
        if (!c || !c.ok) setFb((c && c.error) || 'Falha ao abrir servidor encontrado.', 'err');
      }} else {{
        setFb('Nenhum Servidor ou Admin respondeu via LAN.', 'err');
      }}
    }} catch (e) {{
      setFb(e && e.message ? e.message : String(e), 'err');
    }} finally {{
      setFbBusy(false);
    }}
  }}
  async function fbConnect() {{
    const val = document.getElementById('fbSrv').value.trim();
    if (!val) {{ setFb('Informe o IP ou URL do Servidor.', 'err'); return; }}
    setFbBusy(true);
    setFb('Conectando em ' + val + '...');
    try {{
      const res = await callApi('connect_to_server', [val], 10000);
      if (!res || !res.ok) setFb((res && res.error) || 'Servidor não respondeu.', 'err');
      else setFb('Conectado! Carregando interface...', 'ok');
    }} catch (e) {{
      setFb(e && e.message ? e.message : String(e), 'err');
    }} finally {{
      setFbBusy(false);
    }}
  }}
  setTimeout(() => {{ if (fbBox) fbBox.style.display = 'block'; }}, 5000);
</script>
</body>
</html>"""


def _apply_win32_window_icon(window, ico_path: str) -> None:
    if os.name != 'nt' or not ico_path or not os.path.isfile(ico_path):
        return
    try:
        h_small = _user32.LoadImageW(None, ico_path, 1, 16, 16, 0x0010)
        h_big = _user32.LoadImageW(None, ico_path, 1, 32, 32, 0x0010)
        if not h_small and not h_big:
            return
        res_out = ctypes.c_size_t(0)
        for _ in range(15):
            title = getattr(window, 'title', '') or ''
            hwnd = _user32.FindWindowW(None, title) if title else None
            if hwnd:
                if h_small:
                    _user32.SendMessageTimeoutW(hwnd, 0x0080, 0, h_small, 0x0002, 200, ctypes.byref(res_out))
                if h_big:
                    _user32.SendMessageTimeoutW(hwnd, 0x0080, 1, h_big, 0x0002, 200, ctypes.byref(res_out))
                return
            time.sleep(0.12)
    except Exception:
        pass


def build_client_connect_html(
    saved_url: str = '',
    settings: dict | None = None,
    boot_error: str = '',
    role: str = 'client',
) -> str:
    safe_url = html.escape(saved_url or '', quote=True)
    cfg = settings or {}
    adm_host = html.escape(str(cfg.get('adminHost') or DEFAULT_ADMIN_HOST).strip())
    adm_ip = html.escape(str(cfg.get('adminIp') or DEFAULT_ADMIN_IP).strip())
    safe_err = html.escape(boot_error or '')
    role_label = 'Admin' if role == 'admin' else ('Server' if role == 'server' else 'Client')
    err_block = (
        f'<div class="hint" style="border-color:#7f1d1d;color:#fda4af;">Diagnóstico local: {safe_err}</div>'
        if safe_err
        else ''
    )
    adm_label = f'<strong>Admin ({adm_host})</strong>' if adm_host else '<strong>PC Admin</strong>'
    if adm_host or adm_ip:
        adm_desc = f"{adm_host or 'Admin'}{f' ({adm_ip}:18200)' if adm_ip else ''}"
        adm_hint = f'<div class="hint">Failover Admin configurado: {adm_desc}</div>'
    else:
        adm_hint = ''
    retry_btn = (
        '<button class="primary" id="btnRetryLocal" onclick="doRetryLocal()">Iniciar Motor Local</button>'
        if role in ('admin', 'server', 'backup')
        else ''
    )
    return f"""<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>ParksNM {role_label} — Conectar ao Servidor</title>
<style>
  * {{ box-sizing: border-box; font-family: 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif; }}
  body {{ margin: 0; height: 100vh; background: #101215; color: #eeeae3; display: flex; align-items: center; justify-content: center;
         background-image: radial-gradient(circle, rgba(67,77,91,0.38) 1px, transparent 1px); background-size: 20px 20px; }}
  .card {{ width: 100%; max-width: 480px; background: #16191e; border: 1px solid #2b323c; border-top: 2px solid #e07a3f;
           border-radius: 6px; padding: 24px; box-shadow: 0 20px 45px rgba(0,0,0,0.55); }}
  .brand {{ display: flex; align-items: center; gap: 10px; margin-bottom: 14px; }}
  .mark {{ width: 28px; height: 28px; border-radius: 4px; background: #e07a3f; color: #fff; font-weight: 700; font-size: 12px;
           display: flex; align-items: center; justify-content: center; }}
  h1 {{ font-size: 16px; margin: 0; }}
  p {{ font-size: 12px; color: #a4aab4; line-height: 1.5; margin: 6px 0 14px; }}
  .hint {{ font-size: 11px; color: #8c95a3; background: #101215; border: 1px solid #252b34; border-radius: 4px; padding: 8px 10px; margin-bottom: 12px; font-family: 'Cascadia Mono', Consolas, monospace; }}
  label {{ display: block; font-size: 11px; color: #a4aab4; margin-bottom: 6px; }}
  input {{ width: 100%; background: #101215; border: 1px solid #2b323c; border-radius: 4px; padding: 10px 12px;
           color: #eeeae3; font-family: 'Cascadia Mono', Consolas, monospace; font-size: 13px; margin-bottom: 12px; }}
  input:focus {{ outline: 1px solid #e07a3f; border-color: #e07a3f; }}
  .row {{ display: flex; gap: 8px; flex-wrap: wrap; }}
  button {{ flex: 1; min-width: 120px; cursor: pointer; border-radius: 4px; padding: 9px 12px; font-size: 12px; font-weight: 600; border: 1px solid #2b323c; }}
  button:disabled {{ opacity: 0.5; cursor: not-allowed; }}
  .primary {{ background: #e07a3f; border-color: #e07a3f; color: #fff; }}
  .primary:hover:not(:disabled) {{ filter: brightness(1.08); }}
  .secondary {{ background: #1e232a; color: #eeeae3; }}
  .secondary:hover:not(:disabled) {{ background: #262d36; }}
  .status {{ margin-top: 14px; font-size: 11px; color: #a4aab4; min-height: 18px; font-family: 'Cascadia Mono', Consolas, monospace; }}
  .err {{ color: #fb7185; }}
  .ok {{ color: #34d399; }}
</style>
</head>
<body>
  <div class="card">
    <div class="brand">
      <div class="mark">PN</div>
      <div>
        <h1>ParksNM {role_label} {APP_VERSION}</h1>
      </div>
    </div>
    <p>Nenhum <strong>Servidor</strong> ou {adm_label} foi detectado automaticamente agora. Você pode informar o IP/URL manualmente ou iniciar em Modo Backup.</p>
    {err_block}
    {adm_hint}
    <label for="srv">Endereço do Servidor / Admin (IP ou http://IP:18200)</label>
    <input id="srv" type="text" value="{safe_url}" placeholder="Ex: 10.1.0.50:18200" onkeydown="if(event.key==='Enter') doConnect()" />
    <div class="row">
      <button class="secondary" id="btnScan" onclick="doDiscover()">Procurar na Rede</button>
      <button class="secondary" id="btnBackup" onclick="doBackup()">Modo Backup</button>
      {retry_btn}
      <button class="primary" id="btnConn" onclick="doConnect()">Conectar</button>
    </div>
    <div id="status" class="status"></div>
  </div>
<script>
  const st = document.getElementById('status');
  function setMsg(txt, cls) {{ st.textContent = txt || ''; st.className = 'status ' + (cls || ''); }}
  function setBusy(busy) {{
    document.querySelectorAll('.row button').forEach((btn) => {{ btn.disabled = Boolean(busy); }});
    const inp = document.getElementById('srv');
    if (inp) inp.disabled = Boolean(busy);
  }}
  async function waitBridge(ms) {{
    if (window.pywebview && window.pywebview.api) return window.pywebview.api;
    return await new Promise((resolve) => {{
      const t = setTimeout(() => resolve(window.pywebview && window.pywebview.api || null), ms || 2500);
      window.addEventListener('pywebviewready', () => {{ clearTimeout(t); resolve(window.pywebview && window.pywebview.api || null); }}, {{ once: true }});
    }});
  }}
  async function callBridge(method, args, timeoutMs) {{
    const api = await waitBridge(2500);
    if (!api || typeof api[method] !== 'function') {{
      throw new Error('Bridge desktop indisponível no momento.');
    }}
    return await Promise.race([
      api[method](...(args || [])),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Tempo limite excedido (timeout).')), timeoutMs || 10000))
    ]);
  }}
  async function doRetryLocal() {{
    setBusy(true);
    setMsg('Iniciando motor local ParksNM...');
    try {{
      const res = await callBridge('retry_local_backend', [], 38000);
      if (!res || !res.ok) {{
        setMsg((res && res.error) || 'Ainda não foi possível iniciar o motor local.', 'err');
      }} else {{
        setMsg('Motor local pronto — abrindo painel...', 'ok');
      }}
    }} catch (e) {{
      setMsg('Erro: ' + (e && e.message ? e.message : e), 'err');
    }} finally {{
      setBusy(false);
    }}
  }}
  async function doDiscover() {{
    setBusy(true);
    setMsg('Procurando Servidor ou Admin na rede (UDP/18201 + TCP)...');
    try {{
      const res = await callBridge('discover_server', [], 10000);
      if (res && res.ok && res.url) {{
        document.getElementById('srv').value = res.url;
        setMsg('Encontrado: ' + (res.hostname || res.url) + ' — conectando...', 'ok');
        const cRes = await callBridge('connect_to_server', [res.url], 10000);
        if (!cRes || !cRes.ok) {{
          setMsg((cRes && cRes.error) || 'Falha ao conectar no servidor encontrado.', 'err');
        }}
      }} else {{
        setMsg('Nenhum Servidor ou Admin respondeu na rede (use o IP manual se estiver em outra sub-rede).', 'err');
      }}
    }} catch (e) {{
      setMsg('Falha na busca: ' + (e && e.message ? e.message : e), 'err');
    }} finally {{
      setBusy(false);
    }}
  }}
  async function doBackup() {{
    setBusy(true);
    setMsg('Iniciando Modo Backup local (sob demanda)...');
    try {{
      const res = await callBridge('switch_to_backup_mode', [], 38000);
      if (!res || !res.ok) {{
        setMsg((res && res.error) || 'Motor local indisponível nesta máquina.', 'err');
      }} else {{
        setMsg('Modo Backup iniciado — abrindo...', 'ok');
      }}
    }} catch (e) {{
      setMsg('Erro: ' + (e && e.message ? e.message : e), 'err');
    }} finally {{
      setBusy(false);
    }}
  }}
  async function doConnect() {{
    const val = document.getElementById('srv').value.trim();
    if (!val) {{ setMsg('Informe o IP ou URL do servidor.', 'err'); return; }}
    setBusy(true);
    setMsg('Conectando em ' + val + '...');
    try {{
      const res = await callBridge('connect_to_server', [val], 10000);
      if (!res || !res.ok) {{
        setMsg((res && res.error) || 'Falha ao conectar.', 'err');
      }} else {{
        setMsg('Conectado em ' + (res.url || val) + ' — abrindo...', 'ok');
      }}
    }} catch (e) {{
      setMsg('Erro: ' + (e && e.message ? e.message : e), 'err');
    }} finally {{
      setBusy(false);
    }}
  }}
</script>
</body>
</html>"""


class ClusterSupervisor:
    """Supervisiona conexão Client (Server -> Admin -> Backup) e promoção/failback do Admin."""

    def __init__(self, role: str, data_dir: str, res_base: str, force_local: bool = False):
        self.role = role
        self.data_dir = data_dir
        self.res_base = res_base
        self.force_local = force_local
        self.window = None

        self.local_proc: subprocess.Popen | None = None
        self.local_port: int | None = None
        self.local_instance_id: str | None = None
        self.local_role: str | None = None

        self.mode = 'init'
        self.active_url: str | None = None
        self.upstream_hostname = ''
        self.pending_failback_url: str | None = None
        self.pending_failback_label: str = ''
        self._ui_busy: bool = False

        self._lock = threading.RLock()
        self._nav_timer_lock = threading.Lock()
        self._nav_timer: threading.Timer | None = None
        self._stop_event = threading.Event()
        self._ui_loaded = threading.Event()
        self._win_job_handle = create_kill_on_close_job()
        self._watchdog_thread: threading.Thread | None = None
        self._beacon_thread: threading.Thread | None = None
        self._upstream_fail_streak = 0
        self._tier1_recovery_streak = 0
        self._tier2_recovery_streak = 0
        self._last_sync_ts = 0.0
        self._last_heartbeat_ts = 0.0
        self.last_sync_at: str | None = None
        self.last_sync_error: str | None = None
        self.last_boot_error: str = ''
        self.pairing_required = False
        self.mirrored_releases_version = ''
        self.station_operator_user: str = ''
        self.station_standby: bool = False
        self.station_ssh_count: int = 0
        try:
            _init_cs = load_client_settings(data_dir)
        except Exception:
            _init_cs = {}
        self.active_operator_profile: str = str(_init_cs.get('operatorProfile') or '').strip().lower()
        self.failover_eligible: bool = self.active_operator_profile != 'noc' and bool(_init_cs.get('failoverEligible', True))
        self._pending_commands: list[dict] = []
        self._node_id_cached: str = get_or_init_node_id(data_dir)
        self._cached_settings: dict = dict(_init_cs) if isinstance(_init_cs, dict) else {}
        self._cached_status: dict | None = None
        self._refresh_cached_status(_init_cs)

    def set_operator_failover_policy(self, profile: str = '', failover_eligible: bool = True) -> dict:
        clean_prof = str(profile or '').strip().lower()
        eligible = False if clean_prof == 'noc' else bool(failover_eligible)
        self.active_operator_profile = clean_prof
        self.failover_eligible = eligible
        try:
            save_client_settings(
                self.data_dir,
                {'operatorProfile': clean_prof, 'failoverEligible': eligible},
            )
        except Exception:
            pass
        if clean_prof == 'noc' and self.role != 'server' and self.local_proc is not None:
            self.stop_local_backend()
        return {'ok': True, 'profile': clean_prof, 'failoverEligible': eligible}

    def is_failover_blocked_for_profile(self, settings: dict | None = None) -> bool:
        """Garante que operadores com perfil NOC nunca assumam failover local no PC."""
        prof = str(self.active_operator_profile or '').strip().lower()
        if not prof and isinstance(settings, dict):
            prof = str(settings.get('operatorProfile') or '').strip().lower()
        if prof == 'noc':
            return True
        if self.role != 'server' and not bool(self.failover_eligible):
            return prof in ('noc', 'operator', 'field_tech', 'readonly')
        return False

    def push_pending_commands(self, cmds: list) -> None:
        if not isinstance(cmds, list) or not cmds:
            return
        with self._lock:
            for item in cmds:
                if isinstance(item, dict) and item.get('action'):
                    self._pending_commands.append(item)

    def drain_pending_commands(self) -> list[dict]:
        with self._lock:
            if not self._pending_commands:
                return []
            out = list(self._pending_commands)
            self._pending_commands.clear()
            return out

    def _send_hb(self, url: str) -> dict | None:
        hb = send_cluster_heartbeat(
            url,
            self.data_dir,
            role=self.role,
            mode=self.mode,
            app_version=APP_VERSION,
            mirrored_releases_ver=self.mirrored_releases_version,
            operator_user=self.station_operator_user,
            operator_profile=self.active_operator_profile,
            failover_eligible=not self.is_failover_blocked_for_profile(),
            standby=self.station_standby,
            ssh_sessions_count=self.station_ssh_count,
        )
        if isinstance(hb, dict) and isinstance(hb.get('commands'), list) and hb['commands']:
            self.push_pending_commands(hb['commands'])
        return hb

    def start_local_backend(self, backend_role: str, bind_host: str, preferred_port: int = 18200) -> dict | None:
        with self._lock:
            if (
                self.local_proc is not None
                and self.local_proc.poll() is None
                and self.local_role == backend_role
                and self.local_port
            ):
                health = probe_server_health(f'http://127.0.0.1:{self.local_port}', timeout=1.0)
                if health:
                    return {
                        'port': self.local_port,
                        'url': f'http://127.0.0.1:{self.local_port}',
                        'instanceId': self.local_instance_id or health.get('instanceId', ''),
                        'hostname': health.get('hostname', ''),
                    }

            self.stop_local_backend()
            node_exe, server_entry = has_node_backend(self.res_base)
            if not node_exe or not server_entry:
                self.last_boot_error = 'Motor Node.js local não encontrado na instalação.'
                return None

            os.makedirs(self.data_dir, exist_ok=True)
            boot_log_path = os.path.join(self.data_dir, 'backend-boot.log')
            creationflags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' and hasattr(subprocess, 'CREATE_NO_WINDOW') else 0

            for attempt in range(2):
                req_port = preferred_port if attempt == 0 else 0
                port = find_free_port(req_port, bind_host=bind_host)
                env = os.environ.copy()
                env['UNM_PORT'] = str(port)
                env['UNM_DATA_DIR'] = self.data_dir
                env['UNM_DIST_DIR'] = os.path.join(self.res_base, 'web', 'dist')
                env['UNM_ROLE'] = backend_role
                env['UNM_HOST'] = bind_host
                env['UNM_DISCOVERY_PORT'] = env.get('UNM_DISCOVERY_PORT', '18201')
                heap_mb = '512' if backend_role in ('admin', 'server') else '384'
                env.setdefault('NODE_OPTIONS', f'--max-old-space-size={heap_mb}')

                if attempt == 1 and backend_role in ('admin', 'server') and port != preferred_port:
                    telem_emit(
                        data_dir=self.data_dir,
                        role=self.role,
                        component='supervisor',
                        event_type='LOCAL_PORT_FALLBACK',
                        level='warn',
                        message=f'Porta preferencial {preferred_port} ocupada; backend {backend_role} iniciou na porta {port}.',
                        data={'preferredPort': preferred_port, 'actualPort': port, 'backendRole': backend_role},
                    )

                err_fh = None
                try:
                    err_fh = open(boot_log_path, 'a', encoding='utf-8', errors='replace')
                    err_fh.write(f'\n[{time.strftime("%Y-%m-%d %H:%M:%S")}] Boot attempt {attempt + 1} ({backend_role} on {bind_host}:{port})\n')
                    err_fh.flush()
                except Exception:
                    err_fh = None

                try:
                    proc = subprocess.Popen(
                        [node_exe, server_entry],
                        cwd=self.data_dir,
                        env=env,
                        stdout=subprocess.DEVNULL,
                        stderr=err_fh if err_fh is not None else subprocess.DEVNULL,
                        creationflags=creationflags,
                    )
                except Exception as exc:
                    if err_fh is not None:
                        try:
                            err_fh.close()
                        except Exception:
                            pass
                    self.last_boot_error = f'Falha ao iniciar Node ({exc})'
                    continue
                finally:
                    if err_fh is not None:
                        try:
                            err_fh.close()
                        except Exception:
                            pass

                assign_pid_to_job(self._win_job_handle, proc.pid)

                if wait_for_backend(port, timeout=35.0, proc=proc):
                    health = probe_server_health(f'http://127.0.0.1:{port}', timeout=1.5) or {}
                    self.local_proc = proc
                    self.local_port = port
                    self.local_role = backend_role
                    self.local_instance_id = health.get('instanceId', '')
                    self.last_boot_error = ''
                    return {
                        'port': port,
                        'url': f'http://127.0.0.1:{port}',
                        'instanceId': self.local_instance_id,
                        'hostname': health.get('hostname', ''),
                    }

                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        proc.kill()

            self.last_boot_error = f'Motor local ({backend_role}) não respondeu a tempo; verifique antivírus ou backend-boot.log.'
            return None

    def stop_local_backend(self):
        with self._lock:
            proc = self.local_proc
            self.local_proc = None
            self.local_port = None
            self.local_role = None
            self.local_instance_id = None
            if proc is not None and proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()

    def on_ui_loaded(self, *_args):
        self._ui_loaded.set()

    def _is_ui_busy(self) -> bool:
        return bool(self._ui_busy)

    def _notify_ui_upstream_available(self, url: str, label: str):
        self.pending_failback_url = url
        self.pending_failback_label = label

    def _navigate_url(self, url: str, title: str):
        win = self.window
        if win is None or self._stop_event.is_set():
            return
        self._ui_loaded.clear()
        try:
            win.set_title(title)
        except Exception as exc:
            telem_emit(self.data_dir, self.role, 'desktop', 'WINDOW_TITLE_WARN', level='warn', message=str(exc))
        try:
            win.load_url(url)
        except Exception as exc:
            telem_emit(self.data_dir, self.role, 'desktop', 'WINDOW_NAVIGATE_ERROR', level='error', message=str(exc), data={'url': url})

    def _navigate_html(self, raw_html: str, title: str):
        win = self.window
        if win is None or self._stop_event.is_set():
            return
        self._ui_loaded.clear()
        try:
            win.set_title(title)
        except Exception as exc:
            telem_emit(self.data_dir, self.role, 'desktop', 'WINDOW_TITLE_WARN', level='warn', message=str(exc))
        try:
            win.load_html(raw_html)
        except Exception as exc:
            telem_emit(self.data_dir, self.role, 'desktop', 'WINDOW_HTML_ERROR', level='error', message=str(exc))

    def _schedule_navigation(self, kind: str, target: str, title: str, delay: float = 0.08):
        with self._nav_timer_lock:
            if self._nav_timer is not None:
                try:
                    self._nav_timer.cancel()
                except Exception:
                    pass
                self._nav_timer = None

            def _go():
                if self._stop_event.is_set():
                    return
                if kind == 'html':
                    self._navigate_html(target, title)
                else:
                    self._navigate_url(target, title)

            timer = threading.Timer(delay, _go)
            timer.daemon = True
            self._nav_timer = timer
            timer.start()

    def _start_post_connect_tasks(self, url: str, sync_releases: bool = True, stop_local: bool = False):
        def _bg():
            if self._stop_event.is_set():
                return
            try:
                self._sync_from_upstream(url, sync_releases=sync_releases)
            except Exception:
                pass
            try:
                self._send_hb(url)
                self._last_heartbeat_ts = time.time()
            except Exception:
                pass
            if stop_local:
                try:
                    self.stop_local_backend()
                except Exception:
                    pass

        threading.Thread(target=_bg, name='ParksPostConnectSync', daemon=True).start()

    def _notify_local_redirect(self, target_url: str, reason: str = 'primary_restored'):
        if not self.local_port:
            return
        try:
            body = json.dumps({'targetUrl': target_url, 'reason': reason}).encode('utf-8')
            req = urllib.request.Request(
                f'http://127.0.0.1:{self.local_port}/api/cluster/notify-redirect',
                data=body,
                headers={'Content-Type': 'application/json'},
                method='POST',
            )
            with urllib.request.urlopen(req, timeout=1.5):
                pass
        except Exception:
            pass

    def _sync_from_upstream(self, url: str, sync_releases: bool = True) -> dict:
        sync_upstream_metadata(url, self.data_dir, sync_cache=False, role=self.role)
        if self.role == 'admin':
            res = sync_admin_full_mirror(url, self.data_dir, auto_pair_default=True, sync_releases=sync_releases)
            self.pairing_required = bool(res.get('pairingRequired'))
            if res.get('ok'):
                self.last_sync_at = res.get('lastMirrorAt') or self.last_sync_at
                self.mirrored_releases_version = res.get('mirroredReleasesVersion') or self.mirrored_releases_version
                self.last_sync_error = None
            else:
                self.last_sync_error = res.get('error') or 'Falha no espelho Admin'
        else:
            res = sync_client_bundle(url, self.data_dir)
            if res.get('ok'):
                self.last_sync_error = None
            else:
                self.last_sync_error = res.get('error') or None
        self._last_sync_ts = time.time()
        return res

    def _heartbeat_and_maybe_sync(self, url: str):
        now = time.time()
        need_hb = (now - self._last_heartbeat_ts) >= 8.0
        need_periodic_sync = (now - self._last_sync_ts) >= 90.0
        if not need_hb and not need_periodic_sync:
            return
        hb = self._send_hb(url)
        self._last_heartbeat_ts = now
        rev_changed = False
        if isinstance(hb, dict) and isinstance(hb.get('revisions'), dict):
            local_rev = load_client_settings(self.data_dir).get('syncRevisions') or {}
            keys = (
                ('inventory', 'layout', 'cache', 'onuTracker', 'audit', 'releases')
                if self.role == 'admin'
                else ('inventory', 'layout', 'cache')
            )
            for k in keys:
                if hb['revisions'].get(k) and hb['revisions'].get(k) != local_rev.get(k):
                    rev_changed = True
                    break
        if rev_changed or need_periodic_sync:
            self._sync_from_upstream(url)

    def _build_app_url(self, base_url: str, client_mode: str) -> str:
        clean = str(base_url or '').rstrip('/')
        node_id = ''
        ws_host = ''
        ws_user = ''
        try:
            node_id = str(get_or_init_node_id(self.data_dir) or '').strip()
        except Exception:
            node_id = ''
        try:
            ws_host = socket.gethostname() or ''
        except Exception:
            ws_host = ''
        try:
            ws_user = getpass.getuser() or ''
        except Exception:
            ws_user = ''
        params = {
            'clientMode': client_mode,
            'appVer': APP_VERSION,
        }
        if node_id:
            params['nodeId'] = node_id
        if ws_host:
            params['wsHost'] = ws_host
        if ws_user:
            params['wsUser'] = ws_user
        return f'{clean}/?{urllib.parse.urlencode(params)}'

    def _activate_upstream_hit(self, hit: dict, target_role: str, defer_navigate: bool = False):
        url = hit['url']
        hostname = hit.get('hostname') or 'Servidor'
        tier = int(hit.get('tier') or (1 if hit.get('role') == 'server' else 2))
        self.active_url = url
        self.upstream_hostname = hostname
        self.pending_failback_url = None
        self.pending_failback_label = ''
        self._upstream_fail_streak = 0
        self._tier1_recovery_streak = 0
        self._tier2_recovery_streak = 0

        if target_role == 'admin':
            self.mode = 'admin_standby'
            full_url = self._build_app_url(url, 'auto-disabled-admin')
            title = f'ParksNM Admin Standby — {hostname}'
        elif tier == 1:
            self.mode = 'tier1_server'
            full_url = self._build_app_url(url, 'client')
            title = f'ParksNM Client — {hostname}'
        else:
            self.mode = 'tier2_admin'
            full_url = self._build_app_url(url, 'client-failover-admin')
            title = f'ParksNM Client (Failover Admin) — {hostname}'

        self._last_heartbeat_ts = time.time()
        if defer_navigate:
            self._start_post_connect_tasks(url, sync_releases=True, stop_local=True)
            self._schedule_navigation('url', full_url, title)
        else:
            self._sync_from_upstream(url)
            self._send_hb(url)
            self._navigate_url(full_url, title)
            self.stop_local_backend()
        return {'url': full_url, 'title': title, 'mode': self.mode}

    def _activate_backup_or_picker(self, navigate: bool = True, defer_navigate: bool = False):
        settings = load_client_settings(self.data_dir)
        self._upstream_fail_streak = 0
        self.pending_failback_url = None
        self.pending_failback_label = ''
        if self.is_failover_blocked_for_profile(settings):
            # Regra RBAC: usuário NOC nunca assume failover/backup local no PC
            self.stop_local_backend()
            self.mode = 'offline_picker'
            self.active_url = None
            self.upstream_hostname = ''
            raw_html = build_client_connect_html(
                settings.get('primaryServerUrl') or settings.get('serverUrl') or '',
                settings,
                boot_error='Failover local desabilitado para perfil NOC — reconecte ao Servidor ou PC Admin.',
                role=self.role,
            )
            title = f'ParksNM NOC — Aguardando Servidor ({self.role.capitalize()})'
            if navigate:
                if defer_navigate:
                    self._schedule_navigation('html', raw_html, title)
                else:
                    self._navigate_html(raw_html, title)
            return {'kind': 'html', 'html': raw_html, 'title': title, 'nocFailoverBlocked': True}

        started = self.start_local_backend('backup', '127.0.0.1', 18200)
        if started:
            self.mode = 'tier3_backup'
            self.active_url = started['url']
            self.upstream_hostname = ''
            full_url = self._build_app_url(started['url'], 'backup')
            title = 'ParksNM Backup (Sob Demanda — Local)'
            if navigate:
                if defer_navigate:
                    self._schedule_navigation('url', full_url, title)
                else:
                    self._navigate_url(full_url, title)
            return {'kind': 'url', 'url': full_url, 'title': title}

        self.mode = 'offline_picker'
        self.active_url = None
        self.upstream_hostname = ''
        raw_html = build_client_connect_html(
            settings.get('primaryServerUrl') or settings.get('serverUrl') or '',
            settings,
            boot_error=self.last_boot_error,
            role=self.role,
        )
        title = f'ParksNM {self.role.capitalize()} — Conectar ao Servidor'
        if navigate:
            if defer_navigate:
                self._schedule_navigation('html', raw_html, title)
            else:
                self._navigate_html(raw_html, title)
        return {'kind': 'html', 'html': raw_html, 'title': title}

    def resolve_initial_target(self, defer_releases: bool = False) -> dict:
        settings = load_client_settings(self.data_dir)

        if self.role == 'client':
            hit = resolve_best_upstream(settings, allow_admin=True, timeout=2.5)
            if hit:
                self.active_url = hit['url']
                self.upstream_hostname = hit.get('hostname') or 'Servidor'
                self._last_heartbeat_ts = time.time()
                self._start_post_connect_tasks(hit['url'], sync_releases=not defer_releases, stop_local=False)
                if int(hit.get('tier') or 1) == 1:
                    self.mode = 'tier1_server'
                    return {
                        'kind': 'url',
                        'url': self._build_app_url(hit['url'], 'client'),
                        'title': f"ParksNM Client — {self.upstream_hostname}",
                    }
                self.mode = 'tier2_admin'
                return {
                    'kind': 'url',
                    'url': self._build_app_url(hit['url'], 'client-failover-admin'),
                    'title': f"ParksNM Client (Failover Admin) — {self.upstream_hostname}",
                }
            has_prior_cluster = bool(
                settings.get('primaryServerUrl')
                or settings.get('serverUrl')
                or settings.get('adminUrl')
                or _config_is_initialized(os.path.join(self.data_dir, 'config.json'))
            )
            if not has_prior_cluster:
                self.mode = 'offline_picker'
                self.active_url = None
                self.upstream_hostname = ''
                return {
                    'kind': 'html',
                    'html': build_client_connect_html('', settings, boot_error='', role=self.role),
                    'title': f'ParksNM {self.role.capitalize()} — Conectar ao Servidor',
                }
            return self._activate_backup_or_picker(navigate=False)

        if self.role == 'admin':
            if not self.force_local:
                hit = discover_primary_server(settings, timeout=2.5)
                if hit:
                    self.mode = 'admin_standby'
                    self.active_url = hit['url']
                    self.upstream_hostname = hit.get('hostname') or 'Servidor'
                    self._last_heartbeat_ts = time.time()
                    self._start_post_connect_tasks(hit['url'], sync_releases=not defer_releases, stop_local=False)
                    return {
                        'kind': 'url',
                        'url': self._build_app_url(hit['url'], 'auto-disabled-admin'),
                        'title': f"ParksNM Admin Standby — {self.upstream_hostname}",
                    }
            if self.is_failover_blocked_for_profile(settings):
                self.mode = 'offline_picker'
                return {
                    'kind': 'html',
                    'html': build_client_connect_html(
                        settings.get('primaryServerUrl') or '',
                        settings,
                        boot_error='Failover local desabilitado para perfil NOC — conecte ao Servidor ativo.',
                        role='admin',
                    ),
                    'title': 'ParksNM NOC — Conectar ao Servidor',
                }
            started = self.start_local_backend('admin', '0.0.0.0', 18200)
            if not started:
                self.mode = 'offline_picker'
                return {
                    'kind': 'html',
                    'html': build_client_connect_html(
                        settings.get('primaryServerUrl') or '',
                        settings,
                        boot_error=self.last_boot_error,
                        role='admin',
                    ),
                    'title': 'ParksNM Admin — Diagnóstico de Inicialização',
                }
            self.mode = 'admin_active'
            self.active_url = started['url']
            return {
                'kind': 'url',
                'url': self._build_app_url(started['url'], 'admin-active'),
                'title': 'ParksNM Admin Ativo — Servindo LAN',
            }

        if self.role == 'backup':
            started = self.start_local_backend('backup', '127.0.0.1', 18200)
            if not started:
                self.mode = 'offline_picker'
                return {
                    'kind': 'html',
                    'html': build_client_connect_html('', settings, boot_error=self.last_boot_error, role='backup'),
                    'title': 'ParksNM Backup — Diagnóstico de Inicialização',
                }
            self.mode = 'tier3_backup'
            self.active_url = started['url']
            return {
                'kind': 'url',
                'url': self._build_app_url(started['url'], 'backup'),
                'title': 'ParksNM Backup (Sob Demanda)',
            }

        started = self.start_local_backend('server', '0.0.0.0', 18200)
        if not started:
            self.mode = 'offline_picker'
            return {
                'kind': 'html',
                'html': build_client_connect_html('', settings, boot_error=self.last_boot_error, role='server'),
                'title': 'ParksNM Server — Diagnóstico de Inicialização',
            }
        self.mode = 'server_local'
        self.active_url = started['url']
        return {
            'kind': 'url',
            'url': self._build_app_url(started['url'], 'admin-active'),
            'title': 'ParksNM Server — Gerenciador Óptico',
        }

    def start_watchdog(self):
        if self.role not in ('client', 'admin'):
            return
        self._stop_event.clear()
        if not self._watchdog_thread or not self._watchdog_thread.is_alive():
            self._watchdog_thread = threading.Thread(target=self._watchdog_loop, name='ParksClusterWatchdog', daemon=True)
            self._watchdog_thread.start()
        if not self._beacon_thread or not self._beacon_thread.is_alive():
            self._beacon_thread = threading.Thread(target=self._beacon_listener_loop, name='ParksServerBeaconListener', daemon=True)
            self._beacon_thread.start()

    def _beacon_listener_loop(self):
        """Escuta passivamente o pacote exclusivo PARKSNM_SRV_BEACON_V1 emitido apenas pelo Servidor."""
        sock = None
        while not self._stop_event.is_set():
            if self.force_local or self.mode in ('tier1_server', 'admin_standby', 'init'):
                if sock is not None:
                    try:
                        sock.close()
                    except Exception:
                        pass
                    sock = None
                if self._stop_event.wait(1.5):
                    break
                continue

            if sock is None:
                try:
                    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                    s.settimeout(1.5)
                    s.bind(('0.0.0.0', DISCOVERY_PORT))
                    sock = s
                except Exception:
                    sock = None
                    if self._stop_event.wait(3.0):
                        break
                    continue

            try:
                raw, addr = sock.recvfrom(2048)
            except socket.timeout:
                continue
            except Exception:
                try:
                    sock.close()
                except Exception:
                    pass
                sock = None
                continue

            parsed = parse_udp_discovery_packet(raw, addr[0])
            if not parsed or not parsed.get('exclusiveBeacon') or parsed.get('role') != 'server':
                continue

            settings = load_client_settings(self.data_dir)
            explicit_pri = str(settings.get('primaryServerUrl') or '').strip()
            hit = probe_server_health(
                parsed['url'],
                timeout=1.0,
                allowed_roles=('server',),
                exclude_instance_id=self.local_instance_id,
            )
            if not hit:
                continue
            if explicit_pri and _normalize_base_url(explicit_pri) != _normalize_base_url(hit['url']):
                continue
            if not explicit_pri and not hit.get('initialized', True):
                continue

            if self.role == 'client' and self.mode in ('tier2_admin', 'tier3_backup', 'offline_picker'):
                if self._is_ui_busy():
                    self.pending_failback_url = hit['url']
                    self._notify_ui_upstream_available(hit['url'], f"Servidor {hit.get('hostname', 'LAN')}")
                else:
                    self._activate_upstream_hit(hit, 'client')
            elif self.role == 'admin' and self.mode in ('admin_active', 'offline_picker'):
                try:
                    reconcile_admin_to_server(hit['url'], self.data_dir)
                except Exception:
                    pass
                self._notify_local_redirect(hit['url'], 'primary_restored')
                time.sleep(0.8)
                self._activate_upstream_hit(hit, 'admin')

        if sock is not None:
            try:
                sock.close()
            except Exception:
                pass

    def _watchdog_tick_client(self, settings: dict):
        if self.mode == 'tier1_server':
            ok_hit = probe_server_health(self.active_url or '', timeout=0.8, allowed_roles=('server',))
            if ok_hit:
                self._upstream_fail_streak = 0
                self._heartbeat_and_maybe_sync(ok_hit['url'])
                return
            self._upstream_fail_streak += 1
            if self._upstream_fail_streak >= 3:
                adm = discover_admin_failover(settings, timeout=0.8)
                if adm:
                    self._activate_upstream_hit(adm, 'client')
                else:
                    self._activate_backup_or_picker()
            return

        if self.mode == 'tier2_admin':
            pri = discover_primary_server(settings, timeout=0.6)
            if pri:
                self._tier1_recovery_streak += 1
                if self._tier1_recovery_streak >= 2:
                    if self._is_ui_busy():
                        self.pending_failback_url = pri['url']
                        self._notify_ui_upstream_available(pri['url'], f"Servidor {pri.get('hostname', 'LAN')}")
                    else:
                        self._activate_upstream_hit(pri, 'client')
                return
            self._tier1_recovery_streak = 0
            if self.pending_failback_url:
                self.pending_failback_url = None
                self.pending_failback_label = ''
            adm_ok = probe_server_health(self.active_url or '', timeout=0.8, allowed_roles=('admin',))
            if adm_ok:
                self._upstream_fail_streak = 0
                self._heartbeat_and_maybe_sync(adm_ok['url'])
                return
            self._upstream_fail_streak += 1
            if self._upstream_fail_streak >= 3:
                self._activate_backup_or_picker()
            return

        if self.mode in ('tier3_backup', 'offline_picker'):
            pri = discover_primary_server(settings, timeout=1.0)
            if pri:
                self._tier2_recovery_streak = 0
                self._tier1_recovery_streak += 1
                if self._tier1_recovery_streak >= 1:
                    self._activate_upstream_hit(pri, 'client')
                return
            self._tier1_recovery_streak = 0
            adm = discover_admin_failover(settings, timeout=1.0)
            if adm:
                self._tier2_recovery_streak += 1
                if self._tier2_recovery_streak >= 1:
                    self._activate_upstream_hit(adm, 'client')
            else:
                self._tier2_recovery_streak = 0

    def _watchdog_tick_admin(self, settings: dict):
        if self.force_local:
            return
        if self.mode == 'admin_standby':
            ok_hit = probe_server_health(self.active_url or '', timeout=0.8, allowed_roles=('server',))
            if not ok_hit:
                ok_hit = discover_primary_server(settings, timeout=0.65)
                if ok_hit:
                    self.active_url = ok_hit['url']
            if ok_hit:
                self._upstream_fail_streak = 0
                self._heartbeat_and_maybe_sync(ok_hit['url'])
                return
            self._upstream_fail_streak += 1
            if self._upstream_fail_streak >= 3:
                if self.is_failover_blocked_for_profile(settings):
                    self.stop_local_backend()
                    return
                started = self.start_local_backend('admin', '0.0.0.0', 18200)
                if started:
                    self._upstream_fail_streak = 0
                    self._tier1_recovery_streak = 0
                    self.mode = 'admin_active'
                    self.active_url = started['url']
                    self.upstream_hostname = ''
                    self._navigate_url(
                        self._build_app_url(started['url'], 'admin-failover'),
                        'ParksNM Admin Ativo — Failover LAN',
                    )
            return

        if self.mode == 'admin_active':
            pri = discover_primary_server(
                settings,
                timeout=0.6,
                exclude_instance_id=self.local_instance_id,
                require_initialized=not bool(settings.get('primaryServerUrl')),
            )
            if pri:
                self._tier1_recovery_streak += 1
                if self._tier1_recovery_streak >= 2:
                    try:
                        reconcile_admin_to_server(pri['url'], self.data_dir)
                    except Exception:
                        pass
                    self._notify_local_redirect(pri['url'], 'primary_restored')
                    time.sleep(1.2)
                    self._activate_upstream_hit(pri, 'admin')
            else:
                self._tier1_recovery_streak = 0

    def _watchdog_loop(self):
        while not self._stop_event.wait(10.0):
            try:
                settings = load_client_settings(self.data_dir)
                self._refresh_cached_status(settings)
                if self.role == 'client':
                    self._watchdog_tick_client(settings)
                elif self.role == 'admin':
                    self._watchdog_tick_admin(settings)
                self._refresh_cached_status(settings)
            except Exception:
                pass

    def retry_upstream_now(self, defer_navigate: bool = False) -> dict:
        settings = load_client_settings(self.data_dir)
        allow_admin = self.role == 'client'
        hit = resolve_best_upstream(
            settings,
            allow_admin=allow_admin,
            timeout=0.9,
            exclude_instance_id=self.local_instance_id,
        )
        if not hit:
            return {'ok': False, 'mode': self.mode, 'message': 'Nenhum Servidor ou Admin acessível no momento.'}
        if self.role == 'admin' and self.mode == 'admin_active':
            try:
                reconcile_admin_to_server(hit['url'], self.data_dir)
            except Exception:
                pass
            self._notify_local_redirect(hit['url'], 'primary_restored')
            time.sleep(0.8)
        res = self._activate_upstream_hit(hit, 'admin' if self.role == 'admin' else 'client', defer_navigate=defer_navigate)
        return {'ok': True, **res}

    def _refresh_cached_status(self, settings: dict | None = None) -> dict:
        if settings is None:
            try:
                settings = load_client_settings(self.data_dir)
            except Exception:
                settings = self._cached_settings or {}
        if isinstance(settings, dict):
            self._cached_settings = dict(settings)
        cs = self._cached_settings
        snap = {
            'ok': True,
            'version': APP_VERSION,
            'nodeId': self._node_id_cached,
            'role': self.role,
            'mode': self.mode,
            'activeUrl': self.active_url,
            'upstreamHostname': self.upstream_hostname,
            'pendingFailbackUrl': self.pending_failback_url,
            'pendingFailbackLabel': self.pending_failback_label,
            'localPort': self.local_port,
            'isDesignatedAdmin': is_designated_admin_host(cs),
            'pairingRequired': self.pairing_required or bool(cs.get('pairingRequired')),
            'lastSyncAt': self.last_sync_at or cs.get('lastMirrorAt') or cs.get('lastClientSyncAt'),
            'lastSyncError': self.last_sync_error,
            'mirroredReleasesVersion': self.mirrored_releases_version or cs.get('mirroredReleasesVersion') or '',
            'cluster': cs,
        }
        with self._lock:
            self._cached_status = snap
        return snap

    def get_cached_status(self) -> dict:
        with self._lock:
            base = dict(self._cached_status) if self._cached_status else {}
        if not base:
            base = self._refresh_cached_status()
        else:
            base.update({
                'mode': self.mode,
                'activeUrl': self.active_url,
                'upstreamHostname': self.upstream_hostname,
                'pendingFailbackUrl': self.pending_failback_url,
                'pendingFailbackLabel': self.pending_failback_label,
                'localPort': self.local_port,
                'pairingRequired': self.pairing_required or bool((self._cached_settings or {}).get('pairingRequired')),
                'lastSyncAt': self.last_sync_at or base.get('lastSyncAt'),
                'lastSyncError': self.last_sync_error,
                'mirroredReleasesVersion': self.mirrored_releases_version or base.get('mirroredReleasesVersion') or '',
            })
        base['pendingCommands'] = self.drain_pending_commands()
        return base

    def get_status(self) -> dict:
        snap = dict(self._refresh_cached_status())
        snap['pendingCommands'] = self.drain_pending_commands()
        return snap

    def shutdown(self):
        self._stop_event.set()
        with self._nav_timer_lock:
            if self._nav_timer is not None:
                try:
                    self._nav_timer.cancel()
                except Exception:
                    pass
                self._nav_timer = None
        self.stop_local_backend()


class DesktopApi:
    """Bridge nativa Win32/Linux Clipboard + descoberta/failover LAN para WebView2."""

    def __init__(self, data_dir: str, supervisor: ClusterSupervisor, update_manager: UpdateManager | None = None):
        self._data_dir = data_dir
        self._supervisor = supervisor
        self._update_manager = update_manager
        self._window = None
        try:
            from voalle_client import VoalleWorkstationManager
            self._voalle = VoalleWorkstationManager(self._data_dir, role=self._supervisor.role)
        except Exception:
            self._voalle = None

    @staticmethod
    def _open_clipboard():
        for _ in range(5):
            if _user32.OpenClipboard(None):
                return True
            time.sleep(0.015)
        return False

    def read_clipboard(self) -> str:
        if os.name != 'nt':
            for cmd in (['wl-paste', '-n'], ['xclip', '-o', '-selection', 'clipboard'], ['xsel', '-ob']):
                try:
                    res = subprocess.run(cmd, capture_output=True, text=True, timeout=1.5)
                    if res.returncode == 0:
                        return res.stdout or ''
                except Exception:
                    continue
            return ''
        if not self._open_clipboard():
            return ''
        try:
            if not _user32.IsClipboardFormatAvailable(CF_UNICODETEXT):
                return ''
            handle = _user32.GetClipboardData(CF_UNICODETEXT)
            if not handle:
                return ''
            ptr = _kernel32.GlobalLock(handle)
            if not ptr:
                return ''
            try:
                return ctypes.wstring_at(ptr) or ''
            finally:
                _kernel32.GlobalUnlock(handle)
        except Exception:
            return ''
        finally:
            try:
                _user32.CloseClipboard()
            except Exception:
                pass

    def write_clipboard(self, text: str) -> bool:
        if os.name != 'nt':
            val = str(text or '')
            for cmd in (['wl-copy'], ['xclip', '-selection', 'clipboard'], ['xsel', '-ib']):
                try:
                    res = subprocess.run(cmd, input=val, text=True, timeout=1.5)
                    if res.returncode == 0:
                        return True
                except Exception:
                    continue
            return False
        raw = (str(text or '') + '\x00').encode('utf-16-le')
        if not self._open_clipboard():
            return False
        hmem = None
        try:
            _user32.EmptyClipboard()
            hmem = _kernel32.GlobalAlloc(GMEM_MOVEABLE, len(raw))
            if not hmem:
                return False
            ptr = _kernel32.GlobalLock(hmem)
            if not ptr:
                _kernel32.GlobalFree(hmem)
                return False
            try:
                ctypes.memmove(ptr, raw, len(raw))
            finally:
                _kernel32.GlobalUnlock(hmem)
            if not _user32.SetClipboardData(CF_UNICODETEXT, hmem):
                _kernel32.GlobalFree(hmem)
                return False
            hmem = None
            return True
        except Exception:
            if hmem:
                try:
                    _kernel32.GlobalFree(hmem)
                except Exception:
                    pass
            return False
        finally:
            try:
                _user32.CloseClipboard()
            except Exception:
                pass

    def discover_server(self) -> dict:
        settings = load_client_settings(self._data_dir)
        hit = resolve_best_upstream(settings, allow_admin=(self._supervisor.role != 'admin'), timeout=0.9)
        if not hit:
            return {'ok': False}
        save_client_settings(self._data_dir, {'serverUrl': hit['url']})
        return {'ok': True, **hit}

    def connect_to_server(self, raw_url: str) -> dict:
        hit = probe_server_health(raw_url, timeout=4.0, allowed_roles=('server', 'admin'), data_dir=self._data_dir)
        if not hit:
            return {
                'ok': False,
                'error': 'Servidor não respondeu na porta 18200. Confira IP, se o ParksNM Server/Admin está aberto e a rede.',
            }
        target_role = 'admin' if self._supervisor.role == 'admin' else 'client'
        self._supervisor._activate_upstream_hit(hit, target_role, defer_navigate=True)
        return {'ok': True, **hit}

    def get_cluster_status(self) -> dict:
        return self._supervisor.get_cached_status()

    def set_ui_busy(self, busy: bool = False) -> dict:
        self._supervisor._ui_busy = bool(busy)
        return {'ok': True}

    def retry_upstream_now(self) -> dict:
        return self._supervisor.retry_upstream_now(defer_navigate=True)

    def switch_to_backup_mode(self) -> dict:
        if self._supervisor.is_failover_blocked_for_profile():
            return {
                'ok': False,
                'code': 'NOC_FAILOVER_BLOCKED',
                'error': 'Failover/Modo Backup local bloqueado para perfil NOC — utilize o Servidor ou PC Admin.',
            }
        res = self._supervisor._activate_backup_or_picker(navigate=True, defer_navigate=True)
        if res.get('nocFailoverBlocked'):
            return {
                'ok': False,
                'code': 'NOC_FAILOVER_BLOCKED',
                'error': 'Failover/Modo Backup local bloqueado para perfil NOC.',
            }
        if res.get('kind') == 'url':
            return {'ok': True, 'url': res['url']}
        return {'ok': False, 'error': self._supervisor.last_boot_error or 'Motor local (Node.js) indisponível nesta estação.'}

    def retry_local_backend(self) -> dict:
        role = self._supervisor.role
        if role != 'server' and self._supervisor.is_failover_blocked_for_profile():
            return {
                'ok': False,
                'code': 'NOC_FAILOVER_BLOCKED',
                'error': 'Failover local desabilitado para perfil NOC — reconecte ao Servidor.',
            }
        b_role = 'admin' if role == 'admin' else ('server' if role == 'server' else 'backup')
        b_host = '0.0.0.0' if b_role in ('admin', 'server') else '127.0.0.1'
        started = self._supervisor.start_local_backend(b_role, b_host, 18200)
        if not started:
            return {'ok': False, 'error': self._supervisor.last_boot_error or 'Motor local não respondeu.'}
        if b_role == 'admin':
            self._supervisor.mode = 'admin_active'
            client_mode = 'admin-active'
            title = 'ParksNM Admin Ativo — Servindo LAN'
        elif b_role == 'server':
            self._supervisor.mode = 'server_local'
            client_mode = 'admin-active'
            title = 'ParksNM Server — Gerenciador Óptico'
        else:
            self._supervisor.mode = 'tier3_backup'
            client_mode = 'backup'
            title = 'ParksNM Backup (Sob Demanda — Local)'
        self._supervisor.active_url = started['url']
        self._supervisor._refresh_cached_status()
        full_url = f"{started['url']}/?clientMode={client_mode}&appVer={APP_VERSION}"
        self._supervisor._schedule_navigation('url', full_url, title)
        return {'ok': True, 'url': full_url}

    def get_local_prefs(self) -> dict:
        return load_local_prefs(self._data_dir)

    def save_local_prefs(self, patch: dict) -> dict:
        return save_local_prefs(self._data_dir, patch or {})

    def save_local_operator(
        self,
        username: str,
        password: str,
        token: str = '',
        remember: bool = True,
        upstream_url: str = '',
    ) -> dict:
        return save_local_operator_auth(
            self._data_dir,
            username,
            password,
            token=token,
            remember=remember,
            role=self._supervisor.role,
            upstream_url=upstream_url or self._supervisor.active_url or '',
        )

    def load_local_operator(self) -> dict:
        return load_local_operator_auth(self._data_dir, role=self._supervisor.role)

    def update_local_operator_token(self, token: str = '', upstream_url: str = '') -> dict:
        return update_local_operator_token(
            self._data_dir,
            token=token,
            role=self._supervisor.role,
            upstream_url=upstream_url or self._supervisor.active_url or '',
        )

    def clear_local_operator(self) -> dict:
        return clear_local_operator_auth(self._data_dir, role=self._supervisor.role)

    def voalle_get_status(self, operator_user: str = '') -> dict:
        if not self._voalle:
            return {'ok': False, 'available': False, 'error': 'Módulo cliente Voalle indisponível.'}
        return self._voalle.get_status(operator_user)

    def voalle_login(
        self,
        operator_user: str = '',
        login: str = '',
        password: str = '',
        otp_secret: str = '',
        remember: bool = True,
        mfa_code: str = '',
    ) -> dict:
        if not self._voalle:
            return {'ok': False, 'error': 'Módulo cliente Voalle indisponível.'}
        return self._voalle.login(
            operator_user,
            login=login,
            password=password,
            otp_secret=otp_secret,
            remember=bool(remember),
            mfa_code=mfa_code,
        )

    def voalle_submit_mfa(self, operator_user: str = '', code: str = '', use_backup_code: bool = False) -> dict:
        if not self._voalle:
            return {'ok': False, 'error': 'Módulo cliente Voalle indisponível.'}
        return self._voalle.submit_mfa(operator_user, code, use_backup_code=bool(use_backup_code))

    def voalle_logout(self, operator_user: str = '', forget_credentials: bool = False) -> dict:
        if not self._voalle:
            return {'ok': False}
        return self._voalle.logout(operator_user, forget_credentials=bool(forget_credentials))

    def voalle_search(self, operator_user: str = '', query: str = '', search_type: str = 'auto') -> dict:
        if not self._voalle:
            return {'ok': False, 'error': 'Módulo cliente Voalle indisponível.'}
        return self._voalle.search(operator_user, query, search_type=search_type)

    def voalle_sync_batch(self, operator_user: str = '', limit: int = 40) -> dict:
        if not self._voalle:
            return {'ok': False, 'error': 'Módulo cliente Voalle indisponível.'}
        return self._voalle.sync_recent_batch(operator_user, limit=int(limit or 40))

    def set_station_telemetry(
        self,
        operator_user: str = '',
        standby: bool = False,
        ssh_count: int = 0,
    ) -> dict:
        clean_op = str(operator_user or '').strip()
        clean_sb = bool(standby)
        clean_ssh = max(0, int(ssh_count or 0))
        changed = (
            self._supervisor.station_operator_user != clean_op
            or self._supervisor.station_standby != clean_sb
            or self._supervisor.station_ssh_count != clean_ssh
        )
        self._supervisor.station_operator_user = clean_op
        self._supervisor.station_standby = clean_sb
        self._supervisor.station_ssh_count = clean_ssh
        if changed and self._supervisor.active_url and self._supervisor.mode in ('tier1_server', 'tier2_admin', 'admin_standby'):
            url = self._supervisor.active_url
            threading.Thread(target=self._supervisor._send_hb, args=(url,), daemon=True).start()
        return {'ok': True}

    def set_operator_failover_policy(self, profile: str = '', failover_eligible: bool = True) -> dict:
        clean_prof = str(profile or '').strip().lower()
        eligible = False if clean_prof == 'noc' else bool(failover_eligible)
        self._supervisor.active_operator_profile = clean_prof
        self._supervisor.failover_eligible = eligible
        try:
            save_client_settings(
                self._data_dir,
                {'operatorProfile': clean_prof, 'failoverEligible': eligible},
            )
        except Exception:
            pass
        if clean_prof == 'noc' and self._supervisor.role != 'server' and self._supervisor.local_proc is not None:
            self._supervisor.stop_local_backend()
        return {'ok': True, 'profile': clean_prof, 'failoverEligible': eligible}

    def save_cluster_settings(self, patch: dict) -> dict:
        allowed = {}
        for k in ('primaryServerUrl', 'adminUrl', 'adminHost', 'adminIp', 'adminMac'):
            if isinstance(patch, dict) and k in patch and patch[k] is not None:
                allowed[k] = str(patch[k]).strip()
        if allowed:
            save_client_settings(self._data_dir, allowed)
            self._supervisor._refresh_cached_status()
        return self._supervisor.get_cached_status()

    def set_primary_server(self, raw_url: str = '', connect_now: bool = True, save_if_offline: bool = False) -> dict:
        clean = str(raw_url or '').strip()
        if not clean:
            save_client_settings(self._data_dir, {'primaryServerUrl': '', 'serverUrl': ''})
            self._supervisor._refresh_cached_status()
            if connect_now:
                res = self._supervisor.retry_upstream_now(defer_navigate=True)
                return {**res, 'cleared': True, 'message': 'Descoberta automática na LAN ativada.'}
            return {'ok': True, 'cleared': True, 'message': 'Descoberta automática na LAN ativada.'}

        hit = probe_server_health(clean, timeout=1.6, allowed_roles=('server', 'admin'))
        if hit:
            if hit.get('role') == 'server':
                save_client_settings(self._data_dir, {'primaryServerUrl': hit['url'], 'serverUrl': hit['url']})
            else:
                save_client_settings(self._data_dir, {'adminUrl': hit['url'], 'serverUrl': hit['url']})
            if connect_now:
                target_role = 'admin' if self._supervisor.role == 'admin' else 'client'
                self._supervisor._activate_upstream_hit(hit, target_role, defer_navigate=True)
            self._supervisor._refresh_cached_status()
            return {'ok': True, 'connected': bool(connect_now), **hit}

        norm = _normalize_base_url(clean)
        if save_if_offline and norm:
            save_client_settings(self._data_dir, {'primaryServerUrl': norm})
            self._supervisor._refresh_cached_status()
            return {
                'ok': True,
                'connected': False,
                'savedOffline': True,
                'url': norm,
                'message': 'Endereço salvo. O cliente conectará automaticamente assim que o servidor ficar acessível.',
            }
        return {
            'ok': False,
            'error': 'Servidor não respondeu na porta 18200. Confira IP/porta ou salve para reconexão automática.',
        }

    def get_update_status(self) -> dict:
        if self._update_manager is None:
            return {'status': 'idle', 'currentVersion': APP_VERSION}
        return self._update_manager.get_state()

    def check_for_updates(self, repo_url: str = '') -> dict:
        if self._update_manager is None:
            return {'status': 'idle', 'currentVersion': APP_VERSION}
        clean = str(repo_url or '').strip()
        return self._update_manager.check_now(preferred_repo_url=clean or None)

    def apply_update_now(self, repo_password: str = '') -> dict:
        if self._update_manager is None:
            return {'ok': False, 'error': 'Gerenciador de atualização indisponível.'}
        pwd = str(repo_password or '')
        threading.Thread(
            target=self._update_manager.download_and_apply,
            kwargs={'repo_password': pwd, 'spawn_exit': True},
            daemon=True,
        ).start()
        return {'ok': True, 'started': True}

    def open_downloads_portal(self) -> dict:
        if self._update_manager is not None:
            url = self._update_manager.resolve_downloads_portal_url()
        else:
            settings = load_client_settings(self._data_dir)
            base = (
                settings.get('customRepoUrl')
                or settings.get('primaryServerUrl')
                or self._supervisor.active_url
                or settings.get('adminUrl')
                or DEFAULT_ADMIN_URL
            ).rstrip('/')
            url = f'{base}/downloads'
        webbrowser.open(url)
        return {'ok': True, 'url': url}

    def get_workstation_identity(self) -> dict:
        return {
            'hostname': socket.gethostname(),
            'osUser': getpass.getuser(),
            'lanIp': get_primary_lan_ipv4(),
            'role': self._supervisor.role,
            'appVersion': APP_VERSION,
        }

    def get_cluster_auth_token(self) -> str:
        if self._supervisor.role != 'admin':
            return ''
        return str(load_client_settings(self._data_dir).get('clusterUpdateToken') or '').strip()

    def pair_admin_server(self, password: str = '') -> dict:
        if self._supervisor.role != 'admin':
            return {'ok': False, 'error': 'Pareamento completo disponível apenas na edição Admin.'}
        url = self._supervisor.active_url or load_client_settings(self._data_dir).get('primaryServerUrl') or ''
        if not url:
            return {'ok': False, 'error': 'Nenhum Servidor central conectado no momento.'}
        res = pair_admin_with_server(url, self._data_dir, password)
        if not res.get('ok'):
            return res
        sync_res = self._supervisor._sync_from_upstream(url)
        return {
            'ok': bool(sync_res.get('ok')),
            'sync': sync_res,
            'status': self._supervisor.get_status(),
            'error': sync_res.get('error'),
        }

    def trigger_cluster_sync(self) -> dict:
        url = self._supervisor.active_url or ''
        if not url:
            return {'ok': False, 'error': 'Sem servidor upstream ativo para sincronizar.'}
        res = self._supervisor._sync_from_upstream(url)
        self._supervisor._send_hb(url)
        return {'ok': bool(res.get('ok')), 'sync': res, 'status': self._supervisor.get_status(), 'error': res.get('error')}

    def report_ui_telemetry(
        self,
        component: str = 'web-ui',
        event_type: str = 'UI_EVENT',
        level: str = 'info',
        message: str = '',
        data: dict | None = None,
    ) -> dict:
        ev = telem_emit(
            data_dir=self._data_dir,
            role=self._supervisor.role,
            component=component or 'web-ui',
            event_type=event_type or 'UI_EVENT',
            level=level or 'info',
            message=message or '',
            data=data if isinstance(data, dict) else {},
        )
        return {'ok': True, 'eventId': ev.get('eventId') if isinstance(ev, dict) else ''}

    def get_telemetry_context(self) -> dict:
        mgr = get_telemetry()
        if mgr is None:
            return {'ok': True, 'role': self._supervisor.role, 'appVersion': APP_VERSION, 'events': []}
        return {'ok': True, **mgr.get_snapshot(limit=80)}

    def save_file_to_downloads(
        self,
        filename: str,
        content: str,
        is_base64: bool = False,
        subdir: str = '',
    ) -> dict:
        from launcher_common import save_file_to_downloads_dir
        res = save_file_to_downloads_dir(
            filename=filename,
            content=content,
            is_base64=bool(is_base64),
            subdir=subdir,
        )
        if res.get('ok'):
            telem_emit(
                data_dir=self._data_dir,
                role=self._supervisor.role,
                component='desktop',
                event_type='FILE_EXPORT_SAVED',
                level='info',
                message=f"Arquivo exportado em Downloads: {res.get('filename')}",
                data={'filename': res.get('filename'), 'bytes': res.get('bytes', 0)},
            )
        return res

    def reveal_in_downloads(self, target_path: str) -> dict:
        from launcher_common import resolve_downloads_dir
        try:
            dl_root = os.path.abspath(resolve_downloads_dir())
            clean_target = os.path.abspath(str(target_path or ''))
            if not clean_target or os.path.commonpath([os.path.normcase(dl_root), os.path.normcase(clean_target)]) != os.path.normcase(dl_root):
                return {'ok': False, 'error': 'Caminho fora da pasta Downloads.'}
            if os.name == 'nt':
                if os.path.exists(clean_target):
                    subprocess.Popen(['explorer.exe', f'/select,{os.path.normpath(clean_target)}'])
                else:
                    subprocess.Popen(['explorer.exe', os.path.normpath(dl_root)])
            else:
                subprocess.Popen(['xdg-open', os.path.dirname(clean_target) if os.path.exists(clean_target) else dl_root])
            return {'ok': True}
        except Exception as exc:
            return {'ok': False, 'error': str(exc)}

    def send_diagnostic_bundle(self) -> dict:
        mgr = get_telemetry()
        snap = mgr.get_snapshot(limit=200) if mgr is not None else {'events': []}
        settings = load_client_settings(self._data_dir)
        active = self._supervisor.active_url or settings.get('primaryServerUrl') or settings.get('serverUrl') or settings.get('adminUrl') or ''
        active = str(active).strip().rstrip('/')
        upd_res_file = os.path.join(self._data_dir, 'telemetry', f'update-result-{self._supervisor.role}.json')
        last_update = {}
        if os.path.isfile(upd_res_file):
            try:
                last_update = json.loads(Path(upd_res_file).read_text(encoding='utf-8'))
            except Exception:
                last_update = {}
        payload = {
            'role': self._supervisor.role,
            'appVersion': APP_VERSION,
            'hostname': socket.gethostname(),
            'clusterStatus': self._supervisor.get_cached_status(),
            'lastUpdateResult': last_update,
            'snapshot': snap,
        }
        from launcher_common import save_file_to_downloads_dir
        if not active:
            dl_res = save_file_to_downloads_dir(
                f"ParksNM_Diagnostico_Local_{time.strftime('%Y-%m-%d_%H-%M-%S')}.json",
                json.dumps(payload, ensure_ascii=False, indent=2),
                is_base64=False,
            )
            if dl_res.get('ok'):
                return {
                    'ok': True,
                    'offlineSaved': True,
                    'path': dl_res.get('path'),
                    'filename': dl_res.get('filename'),
                    'warning': 'Nenhum Servidor ou Admin ativo encontrado; salvo localmente em Downloads.',
                }
            return {'ok': False, 'error': 'Nenhum Servidor ou Admin ativo encontrado para envio do diagnóstico.'}
        body_bytes = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        req = urllib.request.Request(
            f'{active}/api/telemetry/diagnostic-bundle',
            data=body_bytes,
            headers={'Content-Type': 'application/json; charset=utf-8'},
            method='POST',
        )
        try:
            with urllib.request.urlopen(req, timeout=8.0) as resp:
                raw = json.loads(resp.read().decode('utf-8'))
                dl_res = save_file_to_downloads_dir(
                    f"ParksNM_Diagnostico_{time.strftime('%Y-%m-%d_%H-%M-%S')}.json",
                    json.dumps(raw, ensure_ascii=False, indent=2),
                    is_base64=False,
                )
                return {
                    'ok': bool(raw.get('ok', True)),
                    'targetUrl': active,
                    'reportId': raw.get('reportId', ''),
                    'path': dl_res.get('path'),
                    'filename': dl_res.get('filename'),
                }
        except Exception as exc:
            dl_res = save_file_to_downloads_dir(
                f"ParksNM_Diagnostico_Local_{time.strftime('%Y-%m-%d_%H-%M-%S')}.json",
                json.dumps(payload, ensure_ascii=False, indent=2),
                is_base64=False,
            )
            if dl_res.get('ok'):
                return {
                    'ok': True,
                    'offlineSaved': True,
                    'path': dl_res.get('path'),
                    'filename': dl_res.get('filename'),
                    'warning': str(exc),
                }
            return {'ok': False, 'error': str(exc)}


def main():
    role = detect_installed_role('admin')
    if '--version' in sys.argv or '-v' in sys.argv:
        print_version_and_exit(role)
        return

    data_dir = get_persistent_data_dir(role=role, run_migration=(role != 'client'))
    telem = init_telemetry(role=role, data_dir=data_dir, app_version=APP_VERSION, install_hooks=True)
    set_windows_app_id(role)

    if not acquire_role_mutex(role):
        telem.emit(
            component='desktop',
            event_type='DUPLICATE_INSTANCE_BLOCKED',
            level='info',
            message=f'Segunda instância {role} bloqueada; ativando janela existente.',
            data={'argv': sys.argv[1:]},
            spool=True,
        )
        focus_existing_instance(role, data_dir)
        try:
            telem.flush_once()
        except Exception:
            pass
        return

    if os.name == 'nt':
        os.environ.setdefault(
            'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS',
            '--disable-features=RendererCodeIntegrity --disable-gpu-shader-disk-cache',
        )

    boot_t0 = time.time()
    telem.emit(component='desktop', event_type='APP_BOOT_START', level='info', message=f'Iniciando ParksNM ({role}) v{APP_VERSION}')
    force_local = '--force-local' in sys.argv or os.environ.get('UNM_FORCE_LOCAL') == '1'
    res_base = get_resource_base()
    ico_path = resolve_app_icon_path(res_base)

    supervisor = ClusterSupervisor(role=role, data_dir=data_dir, res_base=res_base, force_local=force_local)
    telem.get_ingest_targets = lambda: [supervisor.active_url] if supervisor.active_url else []

    def on_update_state(_state: dict):
        # Estado consumido via polling seguro no frontend após pywebviewready, evitando deadlock WinForms/WebView2 STA
        return

    update_win_ref: dict[str, object] = {'win': None}
    ipc_handle_ref: dict[str, object] = {'handle': None}

    def request_graceful_update_exit():
        supervisor._stop_event.set()
        h = ipc_handle_ref.get('handle')
        if h is not None and hasattr(h, 'stop'):
            try:
                h.stop()
            except Exception:
                pass
        try:
            supervisor.stop_local_backend()
        except Exception:
            pass
        release_role_mutexes()

        def _force_exit_fallback():
            os._exit(0)

        t = threading.Timer(2.5, _force_exit_fallback)
        t.daemon = True
        t.start()

        win_obj = update_win_ref.get('win')
        if win_obj is not None:
            try:
                win_obj.destroy()
            except Exception:
                pass

    update_manager = UpdateManager(
        role=role,
        data_dir=data_dir,
        get_active_url=lambda: supervisor.active_url,
        on_state_change=on_update_state,
        on_before_exit=request_graceful_update_exit,
    )
    js_api = DesktopApi(data_dir, supervisor, update_manager=update_manager)

    def _on_gui_started(window):
        if ico_path:
            threading.Thread(target=_apply_win32_window_icon, args=(window, ico_path), daemon=True).start()
        ipc_handle_ref['handle'] = start_ipc_server(
            role=role,
            data_dir=data_dir,
            on_activate=lambda: _bring_window_to_front(window),
            on_shutdown=request_graceful_update_exit,
            headless=False,
        )

        def _bootstrap_worker():
            try:
                target = supervisor.resolve_initial_target(defer_releases=True)
                elapsed_ms = int((time.time() - boot_t0) * 1000)
                if target.get('kind') == 'url':
                    supervisor._navigate_url(target['url'], target['title'])
                else:
                    supervisor._navigate_html(target.get('html') or '', target.get('title') or 'ParksNM')
                telem.emit(
                    component='desktop',
                    event_type='APP_BOOT_READY',
                    level='info',
                    message=f'Janela inicial pronta em {elapsed_ms}ms ({supervisor.mode}).',
                    data={'elapsedMs': elapsed_ms, 'mode': supervisor.mode, 'targetKind': target.get('kind')},
                )
            except Exception as exc:
                telem.emit(
                    component='desktop',
                    event_type='BOOT_TARGET_FAILED',
                    level='error',
                    message=str(exc),
                )
            supervisor.start_watchdog()
            update_manager.start_watchdog(auto_apply_headless=False)
            telem.start_background_flush()

            if role == 'admin' and supervisor.mode == 'admin_standby' and supervisor.active_url:
                def _deferred_releases():
                    if not supervisor._stop_event.wait(5.0):
                        try:
                            supervisor._sync_from_upstream(supervisor.active_url, sync_releases=True)
                        except Exception:
                            pass
                threading.Thread(target=_deferred_releases, name='DeferredReleaseMirror', daemon=True).start()

        threading.Thread(target=_bootstrap_worker, name='SplashBootstrapWorker', daemon=True).start()

    def _create_main_window():
        role_label = 'Admin' if role == 'admin' else ('Server' if role == 'server' else 'Client')
        win_obj = webview.create_window(
            title=f'ParksNM {role_label} — Iniciando...',
            html=build_splash_html(role),
            js_api=js_api,
            width=1440,
            height=900,
            min_size=(1100, 680),
            background_color='#101215',
        )
        update_win_ref['win'] = win_obj
        js_api._window = win_obj
        supervisor.window = win_obj
        try:
            win_obj.events.loaded += supervisor.on_ui_loaded
        except Exception:
            pass
        return win_obj

    def _prepare_webview_storage() -> str:
        base_storage_parent = os.path.dirname(data_dir) if os.path.basename(data_dir).lower() == 'data' else data_dir
        primary_dir = os.path.join(base_storage_parent, f'webview2-{role}')
        try:
            # Limpa sessões isoladas antigas já desbloqueadas
            for entry in os.listdir(base_storage_parent):
                if entry.startswith(f'webview2-{role}-s') or entry.startswith(f'webview2-{role}-fallback-'):
                    old_path = os.path.join(base_storage_parent, entry)
                    if os.path.isdir(old_path):
                        shutil.rmtree(old_path, ignore_errors=True)
        except Exception:
            pass
        try:
            os.makedirs(primary_dir, exist_ok=True)
            lockfile = os.path.join(primary_dir, 'EBWebView', 'lockfile')
            if os.path.isfile(lockfile):
                try:
                    os.remove(lockfile)
                except OSError:
                    # Processo WebView2 zumbi prendendo o perfil padrão -> isola perfil da sessão
                    session_dir = os.path.join(base_storage_parent, f'webview2-{role}-s{os.getpid()}')
                    os.makedirs(session_dir, exist_ok=True)
                    return session_dir
            return primary_dir
        except Exception:
            return ''

    try:
        win = _create_main_window()
        webview_storage_dir = _prepare_webview_storage()

        start_kwargs: dict = {'func': _on_gui_started, 'args': (win,)}
        try:
            sig = inspect.signature(webview.start)
            if 'private_mode' in sig.parameters:
                start_kwargs['private_mode'] = False
            if webview_storage_dir and 'storage_path' in sig.parameters:
                start_kwargs['storage_path'] = webview_storage_dir
        except Exception:
            pass

        try:
            if hasattr(webview, 'settings') and isinstance(webview.settings, dict):
                webview.settings['ALLOW_DOWNLOADS'] = True
        except Exception:
            pass

        try:
            webview.start(**start_kwargs)
        except Exception as start_exc:
            if 'storage_path' in start_kwargs:
                telem.emit(
                    component='desktop',
                    event_type='WEBVIEW_STORAGE_FALLBACK',
                    level='warn',
                    message=f'WebView2 falhou com storage_path ({start_exc}); reiniciando janela em perfil temporário limpo.',
                )
                supervisor._stop_event.set()
                try:
                    win.destroy()
                except Exception:
                    pass
                supervisor._stop_event.clear()
                fallback_dir = os.path.join(
                    os.path.dirname(webview_storage_dir),
                    f'webview2-{role}-fallback-{os.getpid()}',
                )
                os.makedirs(fallback_dir, exist_ok=True)
                win2 = _create_main_window()
                retry_kwargs = {k: v for k, v in start_kwargs.items()}
                retry_kwargs['args'] = (win2,)
                retry_kwargs['storage_path'] = fallback_dir
                webview.start(**retry_kwargs)
            else:
                raise
    except Exception as exc:
        import traceback
        tb = traceback.format_exc()
        telem.emit(
            component='desktop',
            event_type='FATAL_DESKTOP_CRASH',
            level='fatal',
            message=str(exc),
            data={'stack': tb},
        )
        try:
            crash_path = os.path.join(data_dir, 'desktop-crash.log')
            with open(crash_path, 'a', encoding='utf-8') as f:
                f.write(f'\n[{time.strftime("%Y-%m-%d %H:%M:%S")}] Fatal desktop error: {exc}\n{tb}\n')
        except Exception:
            pass
        raise
    finally:
        h = ipc_handle_ref.get('handle')
        if h is not None and hasattr(h, 'stop'):
            try:
                h.stop()
            except Exception:
                pass
        update_manager.stop()
        supervisor.shutdown()
        telem.close()
        release_role_mutexes()


if __name__ == '__main__':
    main()
