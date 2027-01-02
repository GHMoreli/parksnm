import {
  THEME_CATALOG_TUPLES,
  type ThemeTuple,
  type ThemeTupleCanvas,
  type ThemeTupleCategory,
  type ThemeTupleChrome,
  type ThemeTupleRadius
} from './themeCatalogData';

export type ThemeCategory = ThemeTupleCategory;
export type ThemeChrome = ThemeTupleChrome;
export type ThemeRadius = ThemeTupleRadius;
export type ThemeCanvas = ThemeTupleCanvas;

export interface ParksTheme {
  id: string;
  label: string;
  tagline: string;
  category: ThemeCategory;
  mode: 'dark' | 'light';
  chrome: ThemeChrome;
  radius: ThemeRadius;
  canvas: ThemeCanvas;
  badge: string;
  fontUi: string;
  fontMono: string;
  bg: string;
  desk: string;
  toolbar: string;
  header: string;
  fg: string;
  muted: string;
  subtle: string;
  border: string;
  borderStrong: string;
  accent: string;
  accent2: string;
  accentFg: string;
  accentSoft: string;
  accentBorder: string;
  linkLine: string;
  gridColor: string;
  gridMajorColor: string;
  bgCanvas: string;
  bgShell: string;
  bgSurface: string;
  bgElevated: string;
  bgHover: string;
  bgSelected: string;
  borderSubtle: string;
  borderDefault: string;
  borderFocus: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textMono: string;
  ok: string;
  okSoft: string;
  okBorder: string;
  good: string;
  goodSoft: string;
  goodBorder: string;
  warn: string;
  warnSoft: string;
  warnBorder: string;
  critical: string;
  criticalSoft: string;
  criticalBorder: string;
  offline: string;
  offlineSoft: string;
}

export const DEFAULT_THEME_ID = 'Parks_Atelier';

export const THEME_CATEGORY_LABELS: Record<ThemeCategory, string> = {
  signature: 'Assinatura & TurboX',
  instrument: 'Instrumento & Retrô',
  classic_dark: 'Clássicos Dark',
  classic_light: 'Clássicos & Editoriais Light',
  conceptual_dark: 'Conceituais Dark',
  conceptual_light: 'Conceituais Light'
};

export const THEME_CATEGORY_ORDER: ThemeCategory[] = [
  'signature',
  'classic_dark',
  'classic_light',
  'conceptual_dark',
  'conceptual_light',
  'instrument'
];

const FONT_UI_PRECISION = "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif";
const FONT_UI_CLASSIC = "'Tahoma', 'Segoe UI', sans-serif";
const FONT_UI_TERMINAL = "'Cascadia Mono', 'Cascadia Code', 'Consolas', monospace";
const FONT_MONO = "'Cascadia Mono', 'Cascadia Code', 'Consolas', 'Courier New', monospace";

export const RADIUS_SCALE: Record<ThemeRadius, { sm: string; md: string; lg: string; xl: string }> = {
  sharp: { sm: '1px', md: '2px', lg: '3px', xl: '3px' },
  crisp: { sm: '2px', md: '4px', lg: '5px', xl: '6px' },
  balanced: { sm: '4px', md: '6px', lg: '8px', xl: '10px' },
  soft: { sm: '6px', md: '8px', lg: '11px', xl: '14px' }
};

function parseRgb(color: string): [number, number, number] | null {
  const c = String(color || '').trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
  if (hex) {
    let raw = hex[1];
    if (raw.length === 3) raw = raw.split('').map((ch) => ch + ch).join('');
    return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(c);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return null;
}

function rgbaOf(color: string, alpha: number, fallback: string): string {
  const parsed = parseRgb(color);
  return parsed ? `rgba(${parsed[0]}, ${parsed[1]}, ${parsed[2]}, ${alpha})` : fallback;
}

function mixColors(a: string, b: string, weightB: number): string {
  const pa = parseRgb(a);
  const pb = parseRgb(b);
  if (!pa || !pb) return a;
  const wa = 1 - weightB;
  return `rgb(${Math.round(pa[0] * wa + pb[0] * weightB)}, ${Math.round(pa[1] * wa + pb[1] * weightB)}, ${Math.round(pa[2] * wa + pb[2] * weightB)})`;
}

function pickContrastFg(hex: string): string {
  const p = parseRgb(hex);
  if (!p) return '#ffffff';
  const lum = (0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]) / 255;
  return lum > 0.62 ? '#0b0e14' : '#ffffff';
}

function badgeFor(id: string, category: ThemeCategory, mode: 'dark' | 'light'): string {
  if (id === 'Parks_Atelier') return 'Padrão';
  if (id === 'TurboX_Dark' || id === 'TurboX_Light') return 'TurboX';
  if (category === 'signature') return 'Oficial';
  if (category === 'instrument') return 'Lab';
  if (category === 'conceptual_dark' || category === 'conceptual_light') return 'Raro';
  return mode === 'dark' ? 'Dark' : 'Light';
}

function hydrateTheme(tuple: ThemeTuple): ParksTheme {
  const [id, label, category, mode, desk, surface, fg, accent, accent2, chrome, radius, canvas, tagline] = tuple;
  const isLight = mode === 'light';
  const toolbar = mixColors(surface, fg, isLight ? 0.05 : 0.045);
  const header = mixColors(surface, fg, isLight ? 0.095 : 0.085);
  const muted = mixColors(fg, surface, isLight ? 0.34 : 0.36);
  const subtle = mixColors(muted, surface, isLight ? 0.25 : 0.34);
  const border = mixColors(surface, fg, isLight ? 0.17 : 0.13);
  const borderStrong = mixColors(border, fg, isLight ? 0.28 : 0.22);
  const accentSoft = rgbaOf(accent, isLight ? 0.12 : 0.14, 'rgba(128,128,128,0.14)');
  const accentBorder = rgbaOf(accent, isLight ? 0.44 : 0.50, 'rgba(128,128,128,0.45)');
  const fontUi =
    chrome === 'terminal' ? FONT_UI_TERMINAL : chrome === 'bevel' ? FONT_UI_CLASSIC : FONT_UI_PRECISION;
  const ok = isLight ? '#047857' : '#10b981';
  const good = accent2 || (isLight ? '#0369a1' : '#38bdf8');
  const warn = isLight ? '#b45309' : '#f59e0b';
  const critical = isLight ? '#be123c' : '#f43f5e';
  const offline = '#64748b';
  const softAlpha = isLight ? 0.11 : 0.13;
  const borderAlpha = isLight ? 0.32 : 0.34;

  return {
    id,
    label,
    tagline,
    category,
    mode,
    chrome,
    radius,
    canvas,
    badge: badgeFor(id, category, mode),
    fontUi,
    fontMono: FONT_MONO,
    bg: surface,
    desk,
    toolbar,
    header,
    fg,
    muted,
    subtle,
    border,
    borderStrong,
    accent,
    accent2: accent2 || good,
    accentFg: pickContrastFg(accent),
    accentSoft,
    accentBorder,
    linkLine: rgbaOf(accent, isLight ? 0.34 : 0.30, 'rgba(128,128,128,0.28)'),
    gridColor: rgbaOf(borderStrong, isLight ? 0.36 : 0.28, 'rgba(128,128,128,0.14)'),
    gridMajorColor: rgbaOf(accent, 0.15, 'rgba(128,128,128,0.2)'),
    bgCanvas: desk,
    bgShell: mixColors(desk, surface, 0.52),
    bgSurface: surface,
    bgElevated: toolbar,
    bgHover: header,
    bgSelected: accentSoft,
    borderSubtle: rgbaOf(border, isLight ? 0.44 : 0.34, border),
    borderDefault: border,
    borderFocus: accentBorder,
    textPrimary: fg,
    textSecondary: muted,
    textMuted: subtle,
    textMono: mixColors(fg, muted, 0.1),
    ok,
    okSoft: rgbaOf(ok, softAlpha, 'rgba(16,185,129,0.13)'),
    okBorder: rgbaOf(ok, borderAlpha, 'rgba(16,185,129,0.34)'),
    good,
    goodSoft: rgbaOf(good, softAlpha, 'rgba(56,189,248,0.13)'),
    goodBorder: rgbaOf(good, borderAlpha, 'rgba(56,189,248,0.34)'),
    warn,
    warnSoft: rgbaOf(warn, softAlpha, 'rgba(245,158,11,0.13)'),
    warnBorder: rgbaOf(warn, borderAlpha, 'rgba(245,158,11,0.34)'),
    critical,
    criticalSoft: rgbaOf(critical, softAlpha, 'rgba(244,63,94,0.13)'),
    criticalBorder: rgbaOf(critical, borderAlpha, 'rgba(244,63,94,0.34)'),
    offline,
    offlineSoft: rgbaOf(offline, softAlpha, 'rgba(100,116,139,0.13)')
  };
}

export const UNM_THEMES: ParksTheme[] = THEME_CATALOG_TUPLES.map(hydrateTheme);
const _themeIndex = new Map<string, ParksTheme>(UNM_THEMES.map((t) => [t.id.toLowerCase(), t]));

export function getParksTheme(id?: string): ParksTheme {
  const defaultTheme = _themeIndex.get(DEFAULT_THEME_ID.toLowerCase()) || UNM_THEMES[0];
  if (!id) return defaultTheme;
  return _themeIndex.get(id.toLowerCase()) || defaultTheme;
}

export function exportThemeCssSnippet(theme: ParksTheme): string {
  const radii = RADIUS_SCALE[theme.radius];
  return [
    `:root[data-theme="${theme.id}"] {`,
    `  /* ${theme.label} (${theme.mode}) — ${theme.chrome}/${theme.radius}/${theme.canvas} */`,
    `  --bg-canvas: ${theme.bgCanvas};`,
    `  --bg-surface: ${theme.bgSurface};`,
    `  --bg-elevated: ${theme.bgElevated};`,
    `  --border: ${theme.borderDefault};`,
    `  --text-main: ${theme.textPrimary};`,
    `  --text-muted: ${theme.textSecondary};`,
    `  --accent-1: ${theme.accent};`,
    `  --accent-2: ${theme.accent2};`,
    `  --radius-md: ${radii.md};`,
    `}`
  ].join('\n');
}

let _themeSwitchRaf1 = 0;
let _themeSwitchRaf2 = 0;
let _themeSwitchTimer = 0;

export function applyThemeToDom(themeId?: string) {
  const th = getParksTheme(themeId);
  const root = document.documentElement;
  if (root.getAttribute('data-theme') === th.id && root.dataset.pnmApplied === '1') {
    return;
  }
  const radii = RADIUS_SCALE[th.radius];

  if (typeof window !== 'undefined') {
    if (_themeSwitchRaf1) cancelAnimationFrame(_themeSwitchRaf1);
    if (_themeSwitchRaf2) cancelAnimationFrame(_themeSwitchRaf2);
    if (_themeSwitchTimer) window.clearTimeout(_themeSwitchTimer);
    root.classList.add('pnm-theme-switching');
  }

  root.setAttribute('data-theme', th.id);
  root.setAttribute('data-theme-mode', th.mode);
  root.setAttribute('data-chrome', th.chrome);
  root.setAttribute('data-radius', th.radius);
  root.setAttribute('data-canvas', th.canvas);
  root.dataset.pnmApplied = '1';

  if (th.mode === 'light') {
    root.classList.add('theme-light');
    root.classList.remove('dark');
  } else {
    root.classList.remove('theme-light');
    root.classList.add('dark');
  }

  root.style.cssText =
    `color-scheme:${th.mode};` +
    `--pnm-bg:${th.bg};` +
    `--pnm-desk:${th.desk};` +
    `--pnm-toolbar:${th.toolbar};` +
    `--pnm-header:${th.header};` +
    `--pnm-fg:${th.fg};` +
    `--pnm-muted:${th.muted};` +
    `--pnm-subtle:${th.subtle};` +
    `--pnm-border:${th.border};` +
    `--pnm-border-strong:${th.borderStrong};` +
    `--pnm-accent:${th.accent};` +
    `--pnm-accent-fg:${th.accentFg};` +
    `--pnm-accent-soft:${th.accentSoft};` +
    `--pnm-accent-border:${th.accentBorder};` +
    `--pnm-link-line:${th.linkLine};` +
    `--pnm-grid:${th.gridColor};` +
    `--pnm-grid-major:${th.gridMajorColor};` +
    `--pnm-font-ui:${th.fontUi};` +
    `--pnm-font-mono:${th.fontMono};` +
    `--pnm-r-sm:${radii.sm};` +
    `--pnm-r-md:${radii.md};` +
    `--pnm-r-lg:${radii.lg};` +
    `--pnm-r-xl:${radii.xl};` +
    `--pnm-bg-canvas:${th.bgCanvas};` +
    `--pnm-bg-shell:${th.bgShell};` +
    `--pnm-bg-surface:${th.bgSurface};` +
    `--pnm-bg-elevated:${th.bgElevated};` +
    `--pnm-bg-hover:${th.bgHover};` +
    `--pnm-bg-selected:${th.bgSelected};` +
    `--pnm-border-subtle:${th.borderSubtle};` +
    `--pnm-border-default:${th.borderDefault};` +
    `--pnm-border-focus:${th.borderFocus};` +
    `--pnm-text-primary:${th.textPrimary};` +
    `--pnm-text-secondary:${th.textSecondary};` +
    `--pnm-text-muted:${th.textMuted};` +
    `--pnm-text-mono:${th.textMono};` +
    `--pnm-ok:${th.ok};` +
    `--pnm-ok-soft:${th.okSoft};` +
    `--pnm-ok-border:${th.okBorder};` +
    `--pnm-good:${th.good};` +
    `--pnm-good-soft:${th.goodSoft};` +
    `--pnm-good-border:${th.goodBorder};` +
    `--pnm-warn:${th.warn};` +
    `--pnm-warn-soft:${th.warnSoft};` +
    `--pnm-warn-border:${th.warnBorder};` +
    `--pnm-critical:${th.critical};` +
    `--pnm-critical-soft:${th.criticalSoft};` +
    `--pnm-critical-border:${th.criticalBorder};` +
    `--pnm-offline:${th.offline};` +
    `--pnm-offline-soft:${th.offlineSoft};`;

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pnm-theme-change', { detail: th }));
    _themeSwitchTimer = window.setTimeout(() => {
      _themeSwitchTimer = 0;
      root.classList.remove('pnm-theme-switching');
    }, 120);
    _themeSwitchRaf1 = requestAnimationFrame(() => {
      _themeSwitchRaf2 = requestAnimationFrame(() => {
        if (_themeSwitchTimer) {
          window.clearTimeout(_themeSwitchTimer);
          _themeSwitchTimer = 0;
        }
        root.classList.remove('pnm-theme-switching');
      });
    });
  }
}
