# -*- mode: python ; coding: utf-8 -*-
import os
import sys
from PyInstaller.utils.hooks import collect_all

datas = [('build/server.cjs', 'build'), ('web/dist', 'web/dist'), ('assets/parksnm.ico', 'assets'), ('VERSION', '.')]
if os.path.isfile(os.path.join(SPECPATH, 'build', 'BUILD_ID')):
    datas.append(('build/BUILD_ID', '.'))
if os.path.isfile(os.path.join(SPECPATH, 'build', 'corporate_defaults.json')):
    datas.append(('build/corporate_defaults.json', '.'))
binaries = [('C:/Program Files/nodejs/node.exe', '.')]
py_dir = os.path.dirname(sys.executable)
for dll in ('vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'):
    p = os.path.join(py_dir, dll)
    if os.path.isfile(p):
        binaries.append((p, '.'))

hiddenimports = []
tmp_ret = collect_all('webview')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]


a = Analysis(
    ['desktop.py'],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

_ver_file = os.path.join(SPECPATH, 'build', 'ver_admin.txt')
if not os.path.isfile(_ver_file):
    if SPECPATH not in sys.path:
        sys.path.insert(0, SPECPATH)
    from installer.file_version_info import write_all_version_files
    _ver_file = str(write_all_version_files(out_dir=None)['admin'])

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='ParksNM',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=['assets/parksnm.ico'],
    version=_ver_file,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='ParksNM',
)
