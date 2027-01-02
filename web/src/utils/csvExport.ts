import { redactClientText } from '../telemetry';

const UTF8_BOM = '\uFEFF';
const PLAIN_NEGATIVE_NUMBER_RE = /^-\d+(?:[.,]\d+)?$/;
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const NEEDS_QUOTES_RE = /[,;"\r\n]|^\s|\s$/;

export interface ExportSaveResult {
  ok: boolean;
  filename: string;
  path?: string;
  bytes?: number;
  mode: 'desktop-downloads' | 'browser-download';
  error?: string;
}

export function formatCsvCell(value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  let raw: string;
  if (value instanceof Date) {
    raw = Number.isNaN(value.getTime()) ? '' : value.toISOString();
  } else if (Array.isArray(value)) {
    raw = value
      .map((v) => (v === null || v === undefined ? '' : String(v)))
      .filter(Boolean)
      .join(' | ');
  } else if (typeof value === 'object') {
    try {
      raw = JSON.stringify(value);
    } catch {
      raw = String(value);
    }
  } else {
    raw = String(value);
  }
  if (!raw) return '';

  let s = redactClientText(raw).replace(/\r\n|\r/g, '\n');
  let forcedQuote = false;
  if (FORMULA_PREFIX_RE.test(s) && !PLAIN_NEGATIVE_NUMBER_RE.test(s)) {
    s = `'${s}`;
    forcedQuote = true;
  }
  if (forcedQuote || NEEDS_QUOTES_RE.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildCsvContent(
  headers: string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
  includeBom = true
): string {
  const chunks: string[] = [];
  if (headers.length > 0) {
    chunks.push(headers.map(formatCsvCell).join(','));
  }
  const blockSize = 1000;
  for (let i = 0; i < rows.length; i += blockSize) {
    const slice = rows.slice(i, i + blockSize);
    const lines = slice.map((r) => r.map(formatCsvCell).join(','));
    chunks.push(lines.join('\r\n'));
  }
  const body = chunks.join('\r\n') + '\r\n';
  return includeBom ? UTF8_BOM + body : body;
}

export function makeTimestampedFilename(prefix: string, ext = 'csv', now = new Date()): string {
  const cleanPrefix =
    String(prefix || 'ParksNM_Export')
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'ParksNM_Export';
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(
    now.getHours()
  )}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const cleanExt = String(ext || 'csv').replace(/^\.+/, '');
  return `${cleanPrefix}_${stamp}.${cleanExt}`;
}

function emitExportToast(detail: ExportSaveResult) {
  try {
    window.dispatchEvent(new CustomEvent('parksnm-export-saved', { detail }));
  } catch {}
}

export async function saveTextFileToDownloads(
  filename: string,
  content: string,
  mimeType = 'text/csv;charset=utf-8'
): Promise<ExportSaveResult> {
  const safeName = filename.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || makeTimestampedFilename('ParksNM_Export');
  const desktopBridge = window.pywebview?.api?.save_file_to_downloads;
  if (typeof desktopBridge === 'function') {
    try {
      const res = await desktopBridge(safeName, content, false);
      if (res && res.ok) {
        const out: ExportSaveResult = {
          ok: true,
          filename: res.filename || safeName,
          path: res.path,
          bytes: res.bytes,
          mode: 'desktop-downloads'
        };
        emitExportToast(out);
        return out;
      }
    } catch {}
  }

  try {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    const out: ExportSaveResult = {
      ok: true,
      filename: safeName,
      bytes: blob.size,
      mode: 'browser-download'
    };
    emitExportToast(out);
    return out;
  } catch (err) {
    const out: ExportSaveResult = {
      ok: false,
      filename: safeName,
      mode: 'browser-download',
      error: err instanceof Error ? err.message : 'Falha ao salvar arquivo'
    };
    emitExportToast(out);
    return out;
  }
}

export async function saveCsvToDownloads(
  prefixOrFilename: string,
  headers: string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>
): Promise<ExportSaveResult> {
  const filename = /\.csv$/i.test(prefixOrFilename)
    ? prefixOrFilename
    : makeTimestampedFilename(prefixOrFilename, 'csv');
  const csv = buildCsvContent(headers, rows, true);
  return saveTextFileToDownloads(filename, csv, 'text/csv;charset=utf-8');
}

export async function fetchAndSaveToDownloads(
  url: string,
  fallbackPrefix: string,
  headers: Record<string, string> = {},
  defaultExt = 'csv'
): Promise<ExportSaveResult> {
  const res = await fetch(url, { headers });
  if (!res.ok) {
    let errMsg = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data?.message || data?.error) errMsg = String(data.message || data.error);
    } catch {}
    const failRes: ExportSaveResult = {
      ok: false,
      filename: makeTimestampedFilename(fallbackPrefix, defaultExt),
      mode: 'browser-download',
      error: errMsg
    };
    emitExportToast(failRes);
    throw new Error(errMsg);
  }
  const cd = res.headers.get('X-Export-Filename') || res.headers.get('Content-Disposition') || '';
  const match = cd.match(/filename="?([^";\r\n]+)"?/i);
  const resolvedFilename =
    (match && match[1] ? match[1].trim() : '') || makeTimestampedFilename(fallbackPrefix, defaultExt);
  const contentType = res.headers.get('Content-Type') || 'text/csv;charset=utf-8';
  const text = await res.text();
  return saveTextFileToDownloads(resolvedFilename, text, contentType);
}

export async function revealSavedDownload(targetPath?: string): Promise<void> {
  if (!targetPath) return;
  try {
    await window.pywebview?.api?.reveal_in_downloads?.(targetPath);
  } catch {}
}
