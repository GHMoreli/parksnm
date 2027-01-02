"""Generate PyInstaller VSVersionInfo resource files from VERSION."""
from __future__ import annotations

import argparse
from pathlib import Path
import re


ROOT_DIR = Path(__file__).resolve().parent.parent

ROLE_META = {
    'admin': {
        'filename': 'ParksNM.exe',
        'internal': 'ParksNM',
        'description': 'ParksNM Admin & Backup Manager',
        'product': 'ParksNM Admin',
    },
    'client': {
        'filename': 'ParksNM-Client.exe',
        'internal': 'ParksNM-Client',
        'description': 'ParksNM Client Console',
        'product': 'ParksNM Client',
    },
    'server': {
        'filename': 'ParksNM-Server.exe',
        'internal': 'ParksNM-Server',
        'description': 'ParksNM Dedicated Server',
        'product': 'ParksNM Server',
    },
}


def read_version_string(version_override: str | None = None) -> str:
    raw = (version_override or '').strip()
    if not raw:
        ver_file = ROOT_DIR / 'VERSION'
        raw = ver_file.read_text(encoding='utf-8').strip()
    match = re.match(r'^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$', raw)
    if not match:
        raise ValueError(f'Versao invalida em VERSION: {raw!r}')
    return raw


def parse_version_tuple(version_str: str) -> tuple[int, int, int, int]:
    match = re.match(r'^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$', version_str.strip())
    if not match:
        raise ValueError(f'Versao invalida: {version_str!r}')
    return (
        int(match.group(1)),
        int(match.group(2)),
        int(match.group(3)),
        int(match.group(4) or 0),
    )


def render_version_info(role: str, version_str: str) -> str:
    meta = ROLE_META[role]
    vt = parse_version_tuple(version_str)
    ver_quad = f'{vt[0]}.{vt[1]}.{vt[2]}.{vt[3]}'
    return f"""# UTF-8
VSVersionInfo(
  ffi=FixedFileInfo(
    filevers={vt},
    prodvers={vt},
    mask=0x3f,
    flags=0x0,
    OS=0x40004,
    fileType=0x1,
    subtype=0x0,
    date=(0, 0)
  ),
  kids=[
    StringFileInfo([
      StringTable(
        '040904B0',
        [
          StringStruct('CompanyName', 'ParksNM'),
          StringStruct('FileDescription', '{meta["description"]}'),
          StringStruct('FileVersion', '{ver_quad}'),
          StringStruct('InternalName', '{meta["internal"]}'),
          StringStruct('OriginalFilename', '{meta["filename"]}'),
          StringStruct('ProductName', '{meta["product"]}'),
          StringStruct('ProductVersion', '{ver_quad}'),
        ]
      )
    ]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
"""


def write_all_version_files(out_dir: Path | None = None, version_override: str | None = None) -> dict[str, Path]:
    version_str = read_version_string(version_override)
    target_dir = out_dir or (ROOT_DIR / 'build')
    target_dir.mkdir(parents=True, exist_ok=True)
    written: dict[str, Path] = {}
    for role in ('client', 'admin', 'server'):
        out_path = target_dir / f'ver_{role}.txt'
        out_path.write_text(render_version_info(role, version_str), encoding='utf-8')
        written[role] = out_path
    return written


def main() -> int:
    parser = argparse.ArgumentParser(description='Generate Win32 VSVersionInfo files for PyInstaller.')
    parser.add_argument('--version', default='', help='Version string override (defaults to VERSION file)')
    parser.add_argument('--out-dir', default='', help='Output directory (defaults to ./build)')
    args = parser.parse_args()
    out_dir = Path(args.out_dir) if args.out_dir else None
    written = write_all_version_files(out_dir=out_dir, version_override=args.version or None)
    ver = read_version_string(args.version or None)
    for role, p in written.items():
        print(f'[{role}] {ver} -> {p}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
