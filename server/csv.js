const { redactSecrets, maskOsUserPaths } = require('./redact');

const UTF8_BOM = '\uFEFF';
const PLAIN_NEGATIVE_NUMBER_RE = /^-\d+(?:[.,]\d+)?$/;
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const NEEDS_QUOTES_RE = /[,;"\r\n]|^\s|\s$/;

function formatCsvCell(value) {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  let raw;
  if (value instanceof Date) {
    raw = Number.isNaN(value.getTime()) ? '' : value.toISOString();
  } else if (Array.isArray(value)) {
    raw = value
      .map((item) => (item === null || item === undefined ? '' : String(item)))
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

  let s = maskOsUserPaths(redactSecrets(raw)).replace(/\r\n|\r/g, '\n');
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

function formatCsvRow(cells) {
  if (!Array.isArray(cells)) return '';
  const out = new Array(cells.length);
  for (let i = 0; i < cells.length; i++) {
    out[i] = formatCsvCell(cells[i]);
  }
  return out.join(',');
}

function buildCsvString(headers, rows, { includeBom = true } = {}) {
  const parts = [];
  if (Array.isArray(headers) && headers.length > 0) {
    parts.push(formatCsvRow(headers));
  }
  if (Array.isArray(rows)) {
    for (let i = 0; i < rows.length; i++) {
      parts.push(formatCsvRow(rows[i]));
    }
  }
  const body = parts.join('\r\n') + '\r\n';
  return includeBom ? UTF8_BOM + body : body;
}

function makeExportFilename(prefix = 'ParksNM_Relatorio', ext = 'csv', date = new Date()) {
  const cleanPrefix = String(prefix || 'ParksNM_Relatorio')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'ParksNM_Relatorio';
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  const cleanExt = String(ext || 'csv').replace(/^\.+/, '');
  return `${cleanPrefix}_${stamp}.${cleanExt}`;
}

function writeCsvStream(res, filename, headers, rowsIterable, { chunkSize = 500 } = {}) {
  const safeName = String(filename || makeExportFilename('ParksNM_Export', 'csv')).replace(/["\r\n]/g, '');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  res.setHeader('X-Export-Filename', safeName);
  res.setHeader('Cache-Control', 'no-store');

  res.write(UTF8_BOM);
  if (Array.isArray(headers) && headers.length > 0) {
    res.write(formatCsvRow(headers) + '\r\n');
  }

  let buf = [];
  for (const row of rowsIterable || []) {
    buf.push(formatCsvRow(row));
    if (buf.length >= chunkSize) {
      res.write(buf.join('\r\n') + '\r\n');
      buf = [];
    }
  }
  if (buf.length > 0) {
    res.write(buf.join('\r\n') + '\r\n');
  }
  res.end();
}

module.exports = {
  UTF8_BOM,
  formatCsvCell,
  formatCsvRow,
  buildCsvString,
  makeExportFilename,
  writeCsvStream
};
