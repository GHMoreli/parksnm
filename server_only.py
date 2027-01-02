import json
import os
import signal
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser

from launcher_common import (
    APP_VERSION,
    DEFAULT_ADMIN_HOST,
    DEFAULT_ADMIN_IP,
    acquire_role_mutex,
    assign_pid_to_job,
    create_kill_on_close_job,
    find_free_port,
    find_node_executable,
    focus_existing_instance,
    get_persistent_data_dir,
    get_resource_base,
    ipc_descriptor_path,
    print_version_and_exit,
    probe_server_health,
    release_role_mutexes,
    resolve_app_icon_path,
    send_ipc_command,
    set_windows_app_id,
    start_ipc_server,
    wait_for_backend,
)
from telemetry import init_telemetry
from updater import UpdateManager

RUN_REG_PATH = r'Software\Microsoft\Windows\CurrentVersion\Run'
RUN_REG_NAME = 'ParksNMServer'


def _fetch_server_info(port: int) -> dict | None:
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/server-info', timeout=1.2) as resp:
            if resp.status == 200:
                return json.loads(resp.read().decode('utf-8'))
    except Exception:
        return None
    return None


def _autostart_cmd() -> str:
    if getattr(sys, 'frozen', False):
        return f'"{os.path.abspath(sys.executable)}" --headless'
    return f'"{os.path.abspath(sys.executable)}" "{os.path.abspath(__file__)}" --headless'


def _is_autostart_enabled() -> bool:
    if os.name != 'nt':
        return False
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_REG_PATH, 0, winreg.KEY_READ) as k:
            val, _ = winreg.QueryValueEx(k, RUN_REG_NAME)
            return bool(str(val or '').strip())
    except Exception:
        return False


def _set_autostart(enable: bool) -> bool:
    if os.name != 'nt':
        return False
    import winreg

    if enable:
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, RUN_REG_PATH) as k:
            winreg.SetValueEx(k, RUN_REG_NAME, 0, winreg.REG_SZ, _autostart_cmd())
        return True
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_REG_PATH, 0, winreg.KEY_SET_VALUE) as k:
            winreg.DeleteValue(k, RUN_REG_NAME)
    except FileNotFoundError:
        pass
    return False


def _run_tk_console(
    port: int,
    proc: subprocess.Popen | None,
    attached_existing: bool = False,
    update_manager: UpdateManager | None = None,
):
    import tkinter as tk

    info = _fetch_server_info(port) or {}
    ips = info.get('ips') or ['127.0.0.1']
    primary_url = f'http://{ips[0]}:{port}'
    cluster = info.get('cluster') or {}
    adm_host = cluster.get('adminHost') or DEFAULT_ADMIN_HOST
    adm_ip = cluster.get('adminIp') or DEFAULT_ADMIN_IP

    root = tk.Tk()
    root.title(f'ParksNM Server {APP_VERSION}')
    ico_path = resolve_app_icon_path(get_resource_base())
    if ico_path and os.path.isfile(ico_path):
        try:
            root.iconbitmap(default=ico_path)
        except Exception:
            pass
    root.geometry('640x380')
    root.resizable(False, False)
    root.configure(bg='#101215')

    header = tk.Frame(root, bg='#16191e', highlightbackground='#2b323c', highlightthickness=1)
    header.pack(fill='x', padx=14, pady=(14, 10))
    title_text = (
        'ParksNM Server — Online (Instância Existente)'
        if attached_existing
        else 'ParksNM Server — Online (LAN)'
    )
    tk.Label(
        header,
        text=title_text,
        bg='#16191e',
        fg='#34d399',
        font=('Segoe UI', 11, 'bold'),
    ).pack(anchor='w', padx=12, pady=(8, 2))
    tk.Label(
        header,
        text='Perfil: Servidor Dedicado • Beacon UDP Exclusivo (PARKSNM_SRV_BEACON_V1 • UDP 18201)',
        bg='#16191e',
        fg='#e5e7eb',
        font=('Segoe UI', 9, 'bold'),
    ).pack(anchor='w', padx=12, pady=(0, 2))
    tk.Label(
        header,
        text=f'Failover Admin configurado: {adm_host} ({adm_ip}:{port})',
        bg='#16191e',
        fg='#a4aab4',
        font=('Segoe UI', 8),
    ).pack(anchor='w', padx=12, pady=(0, 8))

    info_var = tk.StringVar(value=f'Endereço LAN: {primary_url}')

    def _format_stats(inf: dict) -> str:
        nodes_cnt = inf.get('connectedNodesCount', inf.get('clientsCount', 0))
        acc_user = str(inf.get('serverAccountUsername') or '').strip()
        acc_txt = f'Configurada ({acc_user})' if inf.get('serverAccountConfigured') else 'Em branco — clique em Configurar Servidor'
        init_txt = 'Inicializado' if inf.get('initialized', True) else 'Setup Inicial Pendente'
        rel_ver = inf.get('latestReleaseVersion') or APP_VERSION
        return (
            f"Estado: {init_txt}  •  OLTs: {inf.get('oltsCount', 0)}  •  "
            f"Estações: {nodes_cnt}  •  /downloads: v{rel_ver}\n"
            f"Conta SSH Dedicada do Servidor: {acc_txt}"
        )

    stats_var = tk.StringVar(value=_format_stats(info))

    tk.Label(root, textvariable=info_var, bg='#101215', fg='#eeeae3', font=('Consolas', 10, 'bold')).pack(
        anchor='w', padx=16, pady=(4, 2)
    )
    all_ips = ', '.join(f'http://{ip}:{port}' for ip in ips[:3])
    tk.Label(root, text=f'Interfaces LAN: {all_ips}', bg='#101215', fg='#a4aab4', font=('Consolas', 8)).pack(
        anchor='w', padx=16, pady=(0, 6)
    )
    tk.Label(root, textvariable=stats_var, bg='#101215', fg='#e07a3f', font=('Segoe UI', 9, 'bold'), justify='left').pack(
        anchor='w', padx=16, pady=(2, 10)
    )

    msg_var = tk.StringVar(
        value=(
            'Monitorando instância existente em segundo plano.'
            if attached_existing
            else 'Use "Configurar Servidor (Setup)" para cadastrar OLTs, testar a conta SSH do servidor e definir a senha do portal.'
        )
    )
    tk.Label(root, textvariable=msg_var, bg='#101215', fg='#6e7682', font=('Segoe UI', 8), wraplength=600, justify='left').pack(
        anchor='w', padx=16, pady=(0, 10)
    )

    btn_row_top = tk.Frame(root, bg='#101215')
    btn_row_top.pack(fill='x', padx=16, pady=(0, 6))
    btn_row = tk.Frame(root, bg='#101215')
    btn_row.pack(fill='x', padx=16, pady=4)

    def open_setup():
        webbrowser.open(f'http://127.0.0.1:{port}/?clientMode=server-setup&appVer={APP_VERSION}')

    def open_console():
        webbrowser.open(f'http://127.0.0.1:{port}/?clientMode=server-console&appVer={APP_VERSION}')

    def open_portal():
        webbrowser.open(f'http://127.0.0.1:{port}/downloads')

    def copy_lan():
        root.clipboard_clear()
        root.clipboard_append(primary_url)
        msg_var.set(f'Copiado: {primary_url}')

    def stop_server():
        root.destroy()

    tk.Button(
        btn_row_top,
        text='Configurar Servidor (Setup)',
        command=open_setup,
        bg='#14332a',
        fg='#34d399',
        relief='flat',
        padx=10,
        pady=6,
        font=('Segoe UI', 9, 'bold'),
    ).pack(side='left', padx=(0, 6))

    tk.Button(
        btn_row_top,
        text='Abrir Painel Completo',
        command=open_console,
        bg='#1e232a',
        fg='#eeeae3',
        relief='flat',
        padx=10,
        pady=6,
        font=('Segoe UI', 9, 'bold'),
    ).pack(side='left', padx=(0, 6))

    tk.Button(
        btn_row,
        text='Portal /downloads',
        command=open_portal,
        bg='#e07a3f',
        fg='#ffffff',
        relief='flat',
        padx=10,
        pady=6,
        font=('Segoe UI', 9, 'bold'),
    ).pack(side='left', padx=(0, 6))

    tk.Button(
        btn_row,
        text='Copiar IP LAN',
        command=copy_lan,
        bg='#1e232a',
        fg='#eeeae3',
        relief='flat',
        padx=10,
        pady=6,
        font=('Segoe UI', 9),
    ).pack(side='left', padx=(0, 6))

    if os.name == 'nt':
        auto_var = tk.BooleanVar(value=_is_autostart_enabled())
        auto_btn_text = tk.StringVar(
            value='Iniciar c/ Windows: ON' if auto_var.get() else 'Iniciar c/ Windows: OFF'
        )

        def toggle_autostart():
            try:
                nxt = not auto_var.get()
                _set_autostart(nxt)
                auto_var.set(nxt)
                auto_btn_text.set('Iniciar c/ Windows: ON' if nxt else 'Iniciar c/ Windows: OFF')
                auto_btn.configure(
                    bg='#14332a' if nxt else '#1e232a',
                    fg='#34d399' if nxt else '#a4aab4',
                )
                msg_var.set(
                    'Autostart ativado no logon do Windows (--headless).'
                    if nxt
                    else 'Autostart removido do logon do Windows.'
                )
            except Exception as exc:
                msg_var.set(f'Falha ao configurar autostart: {exc}')

        auto_btn = tk.Button(
            btn_row,
            textvariable=auto_btn_text,
            command=toggle_autostart,
            bg='#14332a' if auto_var.get() else '#1e232a',
            fg='#34d399' if auto_var.get() else '#a4aab4',
            relief='flat',
            padx=8,
            pady=6,
            font=('Segoe UI', 8, 'bold'),
        )
        auto_btn.pack(side='left', padx=(0, 6))

    def check_updates_gui():
        def _worker():
            mgr = update_manager or UpdateManager(
                role='server',
                data_dir=get_persistent_data_dir(role='server', run_migration=False),
                get_active_url=lambda: f'http://127.0.0.1:{port}',
            )
            st = mgr.check_now()
            if st.get('status') == 'available':
                ver = st.get('latestVersion')
                root.after(0, lambda: msg_var.set(f'Nova versão disponível: v{ver}. Baixando e aplicando...'))
                res = mgr.download_and_apply(spawn_exit=True)
                if not res.get('ok'):
                    err = res.get('error') or 'Falha ao atualizar.'
                    root.after(0, lambda: msg_var.set(f'Erro na atualização: {err}'))
            elif st.get('status') == 'up_to_date':
                root.after(0, lambda: msg_var.set(f'ParksNM Server atualizado (v{st.get("currentVersion")}).'))
            else:
                root.after(0, lambda: msg_var.set('Repositório de atualizações indisponível no momento.'))

        msg_var.set('Verificando atualizações...')
        threading.Thread(target=_worker, daemon=True).start()

    tk.Button(
        btn_row_top,
        text='Atualizar Versão',
        command=check_updates_gui,
        bg='#1e232a',
        fg='#eeeae3',
        relief='flat',
        padx=10,
        pady=6,
        font=('Segoe UI', 9),
    ).pack(side='left', padx=(0, 6))

    tk.Button(
        btn_row,
        text='Fechar Monitor' if attached_existing else 'Encerrar Servidor',
        command=stop_server,
        bg='#2b171b',
        fg='#fda4af',
        relief='flat',
        padx=10,
        pady=6,
        font=('Segoe UI', 9),
    ).pack(side='right')

    def poll_status():
        if proc is not None and proc.poll() is not None:
            root.destroy()
            return
        cur = _fetch_server_info(port)
        if cur:
            cur_ips = cur.get('ips') or ips
            info_var.set(f'Endereço LAN: http://{cur_ips[0]}:{port}')
            stats_var.set(_format_stats(cur))
        root.after(5000, poll_status)

    root.protocol('WM_DELETE_WINDOW', stop_server)
    gui_ipc = start_ipc_server(
        role='server',
        data_dir=get_persistent_data_dir(role='server', run_migration=False),
        on_activate=lambda: root.after(0, lambda: (root.deiconify(), root.lift(), root.focus_force())),
        on_shutdown=lambda: root.after(0, stop_server),
        headless=False,
        suffix='gui',
    )
    if not attached_existing and info and not info.get('initialized', True):
        root.after(600, open_setup)
    root.after(2000, poll_status)
    try:
        root.mainloop()
    finally:
        if gui_ipc is not None:
            gui_ipc.stop()


def main():
    if '--version' in sys.argv or '-v' in sys.argv:
        print_version_and_exit('server')
        return
    headless = '--headless' in sys.argv or '--service' in sys.argv
    forced_port = os.environ.get('UNM_PORT')
    preferred_port = int(forced_port or 18200)
    data_dir = get_persistent_data_dir(role='server', run_migration=True)
    os.makedirs(data_dir, exist_ok=True)
    telem = init_telemetry(
        role='server',
        data_dir=data_dir,
        app_version=APP_VERSION,
        get_ingest_targets=lambda: [f'http://127.0.0.1:{preferred_port}'],
        install_hooks=True,
    )
    set_windows_app_id('server')

    if not headless and not acquire_role_mutex('server', suffix='gui'):
        telem.emit('server', 'DUPLICATE_INSTANCE_BLOCKED', level='info', message='Segunda instância GUI do Server bloqueada.')
        focus_existing_instance('server', data_dir, suffix='gui')
        return

    existing = probe_server_health(
        f'http://127.0.0.1:{preferred_port}',
        timeout=1.0,
        require_server_role=True,
    )
    if existing:
        if headless:
            telem.emit('server', 'DUPLICATE_INSTANCE_BLOCKED', level='info', message='Instância headless Server já ativa.')
            return
        backend_headless = False
        try:
            desc_path = ipc_descriptor_path(data_dir, 'server', suffix='backend')
            if os.path.isfile(desc_path):
                desc = json.loads(open(desc_path, 'r', encoding='utf-8').read())
                backend_headless = bool(desc.get('headless'))
        except Exception:
            backend_headless = _is_autostart_enabled()

        def _shutdown_attached_backend():
            send_ipc_command('server', data_dir, 'SHUTDOWN', timeout=2.0, suffix='backend')
            release_role_mutexes()

        attached_updater = UpdateManager(
            role='server',
            data_dir=data_dir,
            get_active_url=lambda: f'http://127.0.0.1:{preferred_port}',
            on_before_exit=_shutdown_attached_backend,
            extra_launch_args=['--headless'] if backend_headless else [],
        )
        try:
            _run_tk_console(preferred_port, None, attached_existing=True, update_manager=attached_updater)
        finally:
            attached_updater.stop()
            release_role_mutexes()
        return

    if not acquire_role_mutex('server', suffix='backend'):
        telem.emit('server', 'DUPLICATE_INSTANCE_BLOCKED', level='warn', message='Backend mutex Server já ocupado.')
        return

    telem.emit('server', 'APP_BOOT_START', level='info', message=f'Iniciando ParksNM Server v{APP_VERSION} (headless={headless})')
    res_base = get_resource_base()
    node_exe = find_node_executable(res_base)
    bundled_server = os.path.join(res_base, 'build', 'server.cjs')
    server_entry = bundled_server if os.path.exists(bundled_server) else os.path.join(res_base, 'server', 'index.js')

    win_job = create_kill_on_close_job()
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' and hasattr(subprocess, 'CREATE_NO_WINDOW') else 0
    boot_log = os.path.join(data_dir, 'server-boot.log')
    proc: subprocess.Popen | None = None
    port = preferred_port

    max_attempts = 1 if forced_port else 2
    for attempt in range(max_attempts):
        port = int(forced_port) if forced_port else find_free_port(18200 if attempt == 0 else 0, bind_host='0.0.0.0')
        if attempt == 1 and port != 18200:
            telem.emit(
                'server',
                'LOCAL_PORT_FALLBACK',
                level='warn',
                message=f'Porta 18200 ocupada; Server iniciou na porta {port}.',
                data={'preferredPort': 18200, 'actualPort': port},
            )
        env = os.environ.copy()
        env['UNM_PORT'] = str(port)
        env['UNM_DATA_DIR'] = data_dir
        env['UNM_DIST_DIR'] = os.path.join(res_base, 'web', 'dist')
        env['UNM_ROLE'] = 'server'
        env['UNM_HOST'] = '0.0.0.0'
        env.setdefault('NODE_OPTIONS', '--max-old-space-size=512')

        err_fh = None
        try:
            err_fh = open(boot_log, 'a', encoding='utf-8', errors='replace')
            err_fh.write(f'\n[{time.strftime("%Y-%m-%d %H:%M:%S")}] Server boot attempt {attempt + 1} on port {port}\n')
            err_fh.flush()
        except Exception:
            err_fh = None

        try:
            proc = subprocess.Popen(
                [node_exe, server_entry],
                cwd=data_dir,
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=err_fh if err_fh is not None else subprocess.DEVNULL,
                creationflags=creationflags,
            )
        finally:
            if err_fh is not None:
                try:
                    err_fh.close()
                except Exception:
                    pass

        assign_pid_to_job(win_job, proc.pid)
        if wait_for_backend(port, timeout=35.0, proc=proc):
            break
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
        proc = None

    backend_ipc = None
    headless_stop = threading.Event()

    def terminate_child(*_args):
        headless_stop.set()
        if backend_ipc is not None:
            try:
                backend_ipc.stop()
            except Exception:
                pass
        release_role_mutexes()
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()

    update_manager = UpdateManager(
        role='server',
        data_dir=data_dir,
        get_active_url=lambda: f'http://127.0.0.1:{port}',
        on_before_exit=terminate_child,
        extra_launch_args=['--headless'] if headless else [],
    )

    try:
        if proc is None:
            raise RuntimeError(f'ParksNM Server não respondeu na porta {port} (veja {boot_log})')

        telem.get_ingest_targets = lambda: [f'http://127.0.0.1:{port}']
        telem.start_background_flush()
        telem.emit('server', 'APP_BOOT_READY', level='info', message=f'ParksNM Server pronto na porta {port}.', data={'port': port, 'headless': headless})
        backend_ipc = start_ipc_server(
            role='server',
            data_dir=data_dir,
            on_shutdown=terminate_child,
            headless=headless,
            suffix='backend',
        )
        update_manager.start_watchdog(auto_apply_headless=headless)
        if headless:
            signal.signal(signal.SIGINT, lambda *_: terminate_child())
            signal.signal(signal.SIGTERM, lambda *_: terminate_child())
            while not headless_stop.is_set() and proc.poll() is None:
                time.sleep(0.8)
        else:
            _run_tk_console(port, proc, attached_existing=False, update_manager=update_manager)
    except Exception as exc:
        import traceback
        tb = traceback.format_exc()
        telem.emit('server', 'FATAL_SERVER_CRASH', level='fatal', message=str(exc), data={'stack': tb})
        try:
            with open(os.path.join(data_dir, 'server-crash.log'), 'a', encoding='utf-8') as cf:
                cf.write(f'\n[{time.strftime("%Y-%m-%d %H:%M:%S")}] Fatal server error: {exc}\n{tb}\n')
        except Exception:
            pass
        if not headless and os.name == 'nt':
            try:
                import ctypes
                ctypes.windll.user32.MessageBoxW(None, f'Falha ao iniciar ParksNM Server:\n{exc}', 'ParksNM Server', 0x10)
            except Exception:
                pass
        raise
    finally:
        update_manager.stop()
        terminate_child()
        telem.close()
        release_role_mutexes()


if __name__ == '__main__':
    main()
