"""Unified CI verification suite for ParksNM 3.5."""
from __future__ import annotations

import glob
import os
from pathlib import Path
import re
import subprocess
import sys
import time

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
SCRATCH_DIR = r'C:\Users\Suporte\.gemini\antigravity\brain\7c27cff5-436f-4cdc-bcdd-276851160aec\scratch'

FORBIDDEN_RE = re.compile(r'\b(' + '|'.join(['Fro' + 'ta', 'Mo' + 'dos']) + r')\b', re.IGNORECASE)
FORBIDDEN_SCAN_DIRS = [
    ('server', ('*.js',)),
    ('web/src', ('*.ts', '*.tsx')),
    ('.', ('*.py',)),
    ('installer', ('*.ps1', '*.iss', '*.py')),
]


def check_syntax() -> tuple[bool, str]:
    js_files = sorted(glob.glob(os.path.join(REPO_ROOT, 'server', '*.js')))
    for f in js_files:
        res = subprocess.run(['node', '--check', f], capture_output=True, text=True, timeout=15)
        if res.returncode != 0:
            return False, f'node --check failed for {f}: {res.stderr}'
    py_files = [
        os.path.join(REPO_ROOT, n)
        for n in ('launcher_common.py', 'desktop.py', 'updater.py', 'telemetry.py', 'voalle_client.py')
    ]
    py_files = [p for p in py_files if os.path.isfile(p)]
    res = subprocess.run([sys.executable, '-m', 'py_compile', *py_files], capture_output=True, text=True, timeout=20)
    if res.returncode != 0:
        return False, f'py_compile failed: {res.stderr}'
    return True, f'JS={len(js_files)} Py={len(py_files)}'


def check_forbidden_words() -> tuple[bool, str]:
    hits = []
    for rel_dir, patterns in FORBIDDEN_SCAN_DIRS:
        base = os.path.join(REPO_ROOT, rel_dir)
        for pat in patterns:
            if rel_dir == '.':
                candidates = glob.glob(os.path.join(base, pat))
            else:
                candidates = [str(p) for p in Path(base).rglob(pat)]
            for path in candidates:
                norm = os.path.normpath(path)
                if 'node_modules' in norm or 'bundle' in norm or 'dist' in norm:
                    continue
                try:
                    txt = Path(norm).read_text(encoding='utf-8', errors='replace')
                except Exception:
                    continue
                for lineno, line in enumerate(txt.splitlines(), 1):
                    m = FORBIDDEN_RE.search(line)
                    if m:
                        hits.append(f'{norm}:{lineno}: {m.group(0)}')
    if hits:
        return False, f'{len(hits)} forbidden hits: {hits[:5]}'
    return True, 'FORBIDDEN_WORDS_0_OK'


def run_step(name: str, cmd: list[str], cwd: str = REPO_ROOT, timeout: int = 240) -> tuple[bool, float, str]:
    t0 = time.time()
    env = os.environ.copy()
    env['PYTHONIOENCODING'] = 'utf-8'
    res = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=timeout)
    dt = time.time() - t0
    tail = '\n'.join((res.stdout + '\n' + res.stderr).strip().splitlines()[-8:])
    return res.returncode == 0, dt, tail


def main() -> int:
    results: list[tuple[str, bool, float, str]] = []

    ok_syn, syn_msg = check_syntax()
    results.append(('syntax_checks', ok_syn, 0.0, syn_msg))

    ok_forb, forb_msg = check_forbidden_words()
    results.append(('forbidden_words_audit', ok_forb, 0.0, forb_msg))

    include_host_windows = (
        '--include-host-windows' in sys.argv
        or os.environ.get('PARKSNM_CI_HOST_WINDOWS', '').strip() == '1'
    )
    suites = [
        ('qa_v36_isolated.js', ['node', os.path.join(SCRATCH_DIR, 'qa_v36_isolated.js')]),
        ('qa_v35_complete.js', ['node', os.path.join(SCRATCH_DIR, 'qa_v35_complete.js')]),
        ('qa_v35_desktop_downloads.py', [sys.executable, os.path.join(SCRATCH_DIR, 'qa_v35_desktop_downloads.py')]),
        ('qa_v34_ssh_telemetry_and_auth.js', ['node', os.path.join(SCRATCH_DIR, 'qa_v34_ssh_telemetry_and_auth.js')]),
        ('verify_audit_and_auth.js', ['node', os.path.join(SCRATCH_DIR, 'verify_audit_and_auth.js')]),
        ('verify_scripts_diag.js', ['node', os.path.join(SCRATCH_DIR, 'verify_scripts_diag.js')]),
        ('verify_failover_python.py', [sys.executable, os.path.join(SCRATCH_DIR, 'verify_failover_python.py')]),
        ('simulate_3_versions_orchestration.py', [sys.executable, os.path.join(SCRATCH_DIR, 'simulate_3_versions_orchestration.py')]),
    ]
    if include_host_windows:
        suites.append(('qa_v34_update_and_boot_windows.py', [sys.executable, os.path.join(SCRATCH_DIR, 'qa_v34_update_and_boot_windows.py')]))

    for label, cmd in suites:
        print(f'>>> Running {label}...', flush=True)
        ok, dt, tail = run_step(label, cmd, timeout=300)
        results.append((label, ok, dt, tail))
        print(f'    [{"PASS" if ok else "FAIL"}] {label} ({dt:.1f}s)', flush=True)
        if not ok:
            print(tail, flush=True)

    passed = sum(1 for _, ok, _, _ in results if ok)
    total = len(results)
    print(f'\n=== CI SUMMARY: {passed}/{total} checks passed ===')
    for label, ok, dt, detail in results:
        status = 'PASS' if ok else 'FAIL'
        first_line = detail.splitlines()[-1] if detail else ''
        print(f'  [{status}] {label:36s} {dt:5.1f}s  {first_line}')

    return 0 if passed == total else 1


if __name__ == '__main__':
    sys.exit(main())
