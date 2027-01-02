import type { OltDevice } from '../types';

export function deriveDefaultOltAlias(name?: string, originGroup?: string): string {
  const n = String(name || '').trim();
  const g = String(originGroup || '').trim();
  let m = /^OLTMV(\d*)$/i.exec(n);
  if (m) return `SITE_E${m[1] ? ` ${m[1]}` : ''}`;
  m = /^OLTC(\d*)$/i.exec(n);
  if (m) return `SITE_A${m[1] ? ` ${m[1]}` : ''}`;
  m = /^OLTS(\d*)$/i.exec(n);
  if (m) return `SITE_B${m[1] ? ` ${m[1]}` : ''}`;
  m = /^OLTE(\d*)$/i.exec(n);
  if (m) return `SITE_C${m[1] ? ` ${m[1]}` : ''}`;
  m = /^OLTN(\d*)$/i.exec(n);
  if (m) return `SITE_D${m[1] ? ` ${m[1]}` : ''}`;
  if (g && !/^rede unificada$/i.test(g)) return g;
  return n;
}

export function getOltAlias(olt?: Partial<OltDevice> | null): string {
  if (!olt) return '';
  const explicit = String(olt.alias || '').trim();
  if (explicit) return explicit;
  return deriveDefaultOltAlias(olt.name, olt.originGroup);
}

export function formatOltLabel(olt?: Partial<OltDevice> | null): string {
  if (!olt) return 'OLT';
  const name = String(olt.name || olt.id || 'OLT').trim();
  const alias = getOltAlias(olt);
  if (alias && alias.toUpperCase() !== name.toUpperCase()) {
    return `${alias} (${name})`;
  }
  return name;
}

export function formatOltCompact(olt?: Partial<OltDevice> | null): string {
  if (!olt) return 'OLT';
  const name = String(olt.name || olt.id || 'OLT').trim();
  const alias = getOltAlias(olt);
  if (alias && alias.toUpperCase() !== name.toUpperCase()) {
    return `${alias} • ${name}`;
  }
  return name;
}
