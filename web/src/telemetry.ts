import { getOperatorToken, getOrInitLocalNodeId } from './api';

export function redactClientText(input: unknown): string {
  let s = String(input ?? '');
  if (!s) return '';
  s = s.replace(/((?:https?|wss?):\/\/[^/\s:@]+:)([^@\s/]+)(@)/gi, '$1[REDACTED]$3');
  s = s.replace(
    /([?&](?:token|sessionToken|clusterToken|downloadToken|pass|password|passwd|pwd|snmp|community|secret|auth|apiKey)=)([^&#\s]+)/gi,
    '$1[REDACTED]'
  );
  s = s.replace(
    /(["']?\b(?:pass|password|passwd|pwd|universalPassword|customPassword|serverPassword|releasePortalPassword|token|sessionToken|clusterToken|secret)["']?\s*[:=]\s*["']?)([^"'\s,;}\]]+)/gi,
    '$1[REDACTED]'
  );
  s = s.replace(/([A-Za-z]:\\Users\\)([^\\/:*?"<>|\r\n]+)/gi, (m, pfx, usr) =>
    /^(?:public|default|all users|<user>)$/i.test(usr) ? m : `${pfx}<USER>`
  );
  s = s.replace(/(\/home\/)([^/\s\r\n:]+)/g, (m, pfx, usr) => (usr === '<USER>' ? m : `${pfx}<USER>`));
  return s.length > 2500 ? `${s.slice(0, 2480)}...[truncated]` : s;
}

export interface ClientTelemetryEvent {
  component: string;
  eventType: string;
  level?: 'debug' | 'info' | 'warn' | 'error' | 'fatal';
  message: string;
  data?: Record<string, unknown>;
}

const pendingQueue: Record<string, unknown>[] = [];
let flushTimer: number | null = null;
let initialized = false;

async function flushTelemetryQueue(): Promise<void> {
  if (pendingQueue.length === 0) return;
  const batch = pendingQueue.splice(0, 20);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const tok = getOperatorToken();
  const nodeId = getOrInitLocalNodeId();
  if (tok) headers['X-ParksNM-Session'] = tok;
  if (nodeId) headers['X-ParksNM-Node-Id'] = nodeId;

  try {
    const res = await fetch('/api/telemetry/ingest', {
      method: 'POST',
      headers,
      body: JSON.stringify({ events: batch })
    });
    if (res.ok) return;
  } catch {
    // fallback to pywebview bridge below
  }

  const bridge = window.pywebview?.api?.report_ui_telemetry;
  if (typeof bridge === 'function') {
    for (const ev of batch) {
      try {
        await bridge(
          String(ev.component || 'web-ui'),
          String(ev.eventType || 'UI_ERROR'),
          String(ev.level || 'error'),
          String(ev.message || ''),
          (ev.data as Record<string, unknown>) || {}
        );
      } catch {
        break;
      }
    }
  }
}

export function reportFrontendTelemetry(ev: ClientTelemetryEvent): void {
  const item = {
    ts: new Date().toISOString(),
    nodeId: getOrInitLocalNodeId(),
    appVersion: (() => {
      try {
        return new URLSearchParams(window.location.search).get('appVer') || '3.4.0';
      } catch {
        return '3.4.0';
      }
    })(),
    component: ev.component || 'web-ui',
    eventType: ev.eventType || 'UI_EVENT',
    level: ev.level || 'info',
    message: redactClientText(ev.message),
    data: {
      url: redactClientText(window.location.pathname + window.location.search),
      ...(ev.data || {})
    }
  };

  pendingQueue.push(item);
  if (pendingQueue.length > 100) pendingQueue.shift();

  if (flushTimer === null) {
    flushTimer = window.setTimeout(() => {
      flushTimer = null;
      void flushTelemetryQueue();
    }, 350);
  }
}

export function initFrontendTelemetry(): void {
  if (initialized) return;
  initialized = true;

  window.addEventListener('error', (event) => {
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'SCRIPT' || target.tagName === 'LINK')) {
      const srcAttr = (target as HTMLScriptElement).src || (target as HTMLLinkElement).href || '';
      reportFrontendTelemetry({
        component: 'web-loader',
        eventType: 'ASSET_CHUNK_LOAD_ERROR',
        level: 'error',
        message: `Falha ao carregar chunk/ativo (${target.tagName}): ${redactClientText(srcAttr)}`,
        data: { tag: target.tagName, src: redactClientText(srcAttr) }
      });
      return;
    }

    reportFrontendTelemetry({
      component: 'web-runtime',
      eventType: 'WINDOW_ERROR',
      level: 'error',
      message: event.message || 'Erro de script no frontend',
      data: {
        filename: redactClientText(event.filename || ''),
        lineno: event.lineno || 0,
        colno: event.colno || 0,
        stack: redactClientText(event.error?.stack || '')
      }
    });
  }, true);

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || 'Promise rejection');
    reportFrontendTelemetry({
      component: 'web-runtime',
      eventType: 'UNHANDLED_REJECTION',
      level: 'error',
      message: msg,
      data: {
        stack: redactClientText(reason instanceof Error ? reason.stack || '' : '')
      }
    });
  });
}
