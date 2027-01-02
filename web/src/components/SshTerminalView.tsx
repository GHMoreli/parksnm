import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import {
  Bookmark,
  ChevronDown,
  ClipboardPaste,
  Code2,
  Copy,
  Palette,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal as TerminalIcon,
  Trash2,
  X
} from 'lucide-react';
import { getOperatorToken, getOrInitLocalNodeId } from '../api';
import type { OltDevice, SavedSshHost } from '../types';

function readXtermThemeFromCss() {
  if (typeof window === 'undefined') {
    return {
      background: '#080a0e',
      foreground: '#e8edf4',
      cursor: '#10b981',
      selectionBackground: 'rgba(16, 185, 129, 0.25)'
    };
  }
  const cs = window.getComputedStyle(document.documentElement);
  const v = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb;
  const bg = v('--pnm-bg-canvas', v('--pnm-desk', '#080a0e'));
  const fg = v('--pnm-text-primary', v('--pnm-fg', '#e8edf4'));
  const accent = v('--pnm-accent', '#10b981');
  const ok = v('--pnm-ok', '#10b981');
  const good = v('--pnm-good', '#38bdf8');
  const warn = v('--pnm-warn', '#f59e0b');
  const critical = v('--pnm-critical', '#f43f5e');
  const sel = v('--pnm-accent-soft', 'rgba(16, 185, 129, 0.22)');
  return {
    background: bg,
    foreground: fg,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: sel,
    green: ok,
    brightGreen: ok,
    cyan: good,
    brightCyan: good,
    yellow: warn,
    brightYellow: warn,
    red: critical,
    brightRed: critical
  };
}

const BLOCKED_PASTE_PATTERNS = [
  /^\s*reload\b/i,
  /\breload\b/i,
  /^\s*reboot\b/i,
  /^\s*reset\b/i,
  /^\s*erase\b/i,
  /\bwrite\s+erase\b/i,
  /^\s*format\b/i,
  /^\s*default\b/i,
  /^\s*shutdown\b/i
];

function findBlockedPasteLine(lines: string[]): string | null {
  for (const line of lines) {
    const clean = line.trim();
    if (clean && BLOCKED_PASTE_PATTERNS.some((rx) => rx.test(clean))) {
      return clean;
    }
  }
  return null;
}

async function readClipboardText(): Promise<string> {
  const pyApi = (
    window as unknown as {
      pywebview?: { api?: { read_clipboard?: () => Promise<string> | string } };
    }
  ).pywebview?.api;
  if (pyApi?.read_clipboard) {
    try {
      const val = await pyApi.read_clipboard();
      if (typeof val === 'string') return val;
    } catch {}
  }
  if (navigator.clipboard?.readText) {
    try {
      return await navigator.clipboard.readText();
    } catch {}
  }
  return '';
}

async function writeClipboardText(text: string): Promise<boolean> {
  const pyApi = (
    window as unknown as {
      pywebview?: { api?: { write_clipboard?: (t: string) => Promise<boolean> | boolean } };
    }
  ).pywebview?.api;
  if (pyApi?.write_clipboard) {
    try {
      const ok = await pyApi.write_clipboard(text);
      if (ok) return true;
    } catch {}
  }
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export interface SshSessionTab {
  tabId: string;
  oltId?: string;
  sshHostId?: string;
  host?: string;
  port?: number;
  title?: string;
  user?: string;
  pass?: string;
  nonce: number;
}

interface SshTerminalViewProps {
  olts: OltDevice[];
  sshHosts?: SavedSshHost[];
  tabs: SshSessionTab[];
  activeTabId: string | null;
  macros: { label: string; cmd: string }[];
  onSelectTab: (tabId: string) => void;
  onOpenTab: (oltId: string) => void;
  onOpenCustomTab?: (spec: {
    host: string;
    port: number;
    title: string;
    user?: string;
    pass?: string;
    sshHostId?: string;
  }) => void;
  onSaveSshHost?: (payload: {
    name: string;
    host: string;
    port: number;
    username: string;
    password?: string;
  }) => Promise<void>;
  onDeleteSshHost?: (id: string) => Promise<void>;
  onCloseTab: (tabId: string) => void;
  onReconnectTab: (tabId: string) => void;
}

/**
 * Real-time ANSI syntax colorizer for Parks CLI output streams.
 * Skips chunks that already contain ANSI escape sequences so interactive prompts/cursors stay intact.
 */
function colorizeParksCliOutput(chunk: string, enabled: boolean): string {
  if (!enabled || !chunk || chunk.includes('\x1b[')) return chunk;

  let out = chunk;
  // Highlight INACTIVE / NO SIGNAL / Error / Invalid in bright rose-red BEFORE ACTIVE
  out = out.replace(/\b(INACTIVE|NO SIGNAL|DOWN|ERROR|DENIED|FAILED)\b/gi, '\x1b[1;31m$1\x1b[0m');
  // Highlight INVALID in amber
  out = out.replace(/\b(INVALID|WARNING|PENDING)\b/g, '\x1b[1;33m$1\x1b[0m');
  // Highlight ACTIVE (PROVISIONED) / ACTIVE / OPERATIONAL / UP in emerald
  out = out.replace(/\b(ACTIVE(?:\s*\(PROVISIONED\))?|OPERATIONAL|PRESENT\s*\(OK\))\b/gi, '\x1b[1;32m$1\x1b[0m');
  // Highlight GPON serial numbers (prks00..., fhtt..., hwtc..., zte...)
  out = out.replace(/\b((?:prks|fhtt|hwtc|ztex|alcl)[0-9a-fA-F]{8})\b/g, '\x1b[1;36m$1\x1b[0m');
  // Highlight MAC addresses
  out = out.replace(/\b([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})\b/g, '\x1b[36m$1\x1b[0m');
  // Highlight GPON / Ethernet / VLAN interfaces
  out = out.replace(/\b(gpon\d+\/\d+|10giga-ethernet\d+\/\d+|giga-ethernet\d+\/\d+|vlan\d+)\b/gi, '\x1b[1;34m$1\x1b[0m');
  // Highlight dBm values by signal band
  out = out.replace(/(-?\d+\.\d+)\s*(dBm)/g, (_m, valStr, unit) => {
    const v = parseFloat(valStr);
    if (v < -28 || v > -7) return `\x1b[1;31m${valStr} ${unit}\x1b[0m`;
    if (v < -25.5) return `\x1b[1;33m${valStr} ${unit}\x1b[0m`;
    return `\x1b[1;32m${valStr} ${unit}\x1b[0m`;
  });
  // Highlight CLI Prompt (e.g. OLTC1#, OLTC1(config-if)#)
  out = out.replace(/(^|\r|\n)([A-Za-z0-9_-]+(?:\([^)]+\))?#)/g, '$1\x1b[1;35m$2\x1b[0m');
  return out;
}

const SCRIPT_TEMPLATES = [
  {
    id: 'prov_bridge_30',
    category: 'OLT Parks — Provisionamento',
    label: 'Provisionar Bridge + VLAN _30 (#70)',
    build: (p: { iface: string; serial: string; alias: string; flow: string; vlan: string; ip: string }) => [
      'conf t',
      `interface ${p.iface}`,
      `onu add serial-number ${p.serial}`,
      `onu ${p.serial} flow-profile ${p.flow || 'Bridge'}`,
      `onu ${p.serial} vlan-translation-profile ${p.vlan || '_30'} uni-port 1`,
      `onu ${p.serial} alias ${p.alias}`,
      'end',
      'copy running-config startup-config'
    ]
  },
  {
    id: 'prov_router_voip',
    category: 'OLT Parks — Provisionamento',
    label: 'Provisionar Router Dados+VoIP (#101)',
    build: (p: { iface: string; serial: string; alias: string }) => [
      'conf t',
      `interface ${p.iface}`,
      `onu add serial-number ${p.serial}`,
      `onu ${p.serial} flow-profile router_dados_voip`,
      `onu ${p.serial} alias ${p.alias}`,
      'end',
      'copy running-config startup-config'
    ]
  },
  {
    id: 'prov_bridge_ip',
    category: 'OLT Parks — Provisionamento',
    label: 'Bridge + IP Gerência /20 (#72)',
    build: (p: { iface: string; serial: string; alias: string; flow: string; vlan: string; ip: string }) => [
      'conf t',
      `interface ${p.iface}`,
      `onu add serial-number ${p.serial}`,
      `onu ${p.serial} ip address ${p.ip || '10.1.10.2'}/20 gw 192.0.2.1`,
      `onu ${p.serial} flow-profile ${p.flow || 'Bridge'}`,
      `onu ${p.serial} vlan-translation-profile ${p.vlan || '_30'} uni-port 1`,
      `onu ${p.serial} alias ${p.alias}`,
      'end',
      'copy running-config startup-config'
    ]
  },
  {
    id: 'diag_mac_serial',
    category: 'OLT Parks — Diagnóstico',
    label: 'Consultar MAC da ONU (#86)',
    build: (p: { iface: string; serial: string }) => [
      `show interface ${p.iface} onu mac | include ${p.serial}`,
      `show gpon onu ${p.serial} summary`,
      `show gpon onu ${p.serial} performance`
    ]
  },
  {
    id: 'remove_onu',
    category: 'OLT Parks — Manutenção',
    label: 'Desprovisionar ONU (#74)',
    build: (p: { iface: string; serial: string }) => [
      'conf t',
      `interface ${p.iface}`,
      `no onu ${p.serial}`,
      'end',
      'copy r s'
    ]
  },
  {
    id: 'onu_pppoe',
    category: 'ONU Roteada Parks',
    label: 'Configurar PPPoE + NAT (#88/#98)',
    build: (p: { alias: string }) => [
      'conf t',
      'vlan database',
      'vlan 30',
      'exit',
      'interface pppoe1',
      'ip nat DMZ in',
      'ip nat masquerade out',
      'ip address negotiated',
      'ppp authentication pap',
      'ppp ipcp default-route',
      'ppp ipcp dns-accept',
      `ppp username ${p.alias || 'cliente'}`,
      'ppp password 080725',
      'no shutdown',
      'exit',
      'interface vlan30',
      'pppoe 1',
      'no shutdown',
      'end',
      'copy r s'
    ]
  },
  {
    id: 'onu_dmz',
    category: 'ONU Roteada Parks',
    label: 'Redirecionamento DMZ (#90)',
    build: (p: { ip: string }) => [
      'conf t',
      `nat-rule DMZ ip any any change-destination-to ${p.ip || '192.168.1.100'}`,
      'interface pppoe1',
      'ip nat DMZ in',
      'end',
      'copy r s'
    ]
  }
];

const SingleTerminalPane: React.FC<{
  olt?: OltDevice;
  tab: SshSessionTab;
  visible: boolean;
  macros: { label: string; cmd: string }[];
  colorizeEnabled: boolean;
  onToggleColorize: () => void;
  onToggleScripts: () => void;
  scriptsOpen: boolean;
  onBindSend: (fn: (cmd: string) => void) => void;
}> = ({
  olt,
  tab,
  visible,
  macros,
  colorizeEnabled,
  onToggleColorize,
  onToggleScripts,
  scriptsOpen,
  onBindSend
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const macrosMenuRef = useRef<HTMLDivElement | null>(null);
  const colorizeRef = useRef(colorizeEnabled);
  colorizeRef.current = colorizeEnabled;

  const [connState, setConnState] = useState<'connecting' | 'connected' | 'closed' | 'need_auth'>('connecting');
  const connStateRef = useRef(connState);
  connStateRef.current = connState;

  const [manualUser, setManualUser] = useState(tab.oltId ? '' : tab.user || '');
  const [manualPass, setManualPass] = useState(tab.oltId ? '' : tab.pass || '');
  const [authNonce, setAuthNonce] = useState(0);
  const [macrosOpen, setMacrosOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const flashToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 1600);
  };

  const pasteTextToSession = async (rawText: string) => {
    if (!rawText) {
      flashToast('Área de transferência vazia');
      return;
    }
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || connStateRef.current !== 'connected') {
      flashToast('Sessão SSH desconectada');
      return;
    }

    const normalized = rawText.replace(/\r\n|\n/g, '\r');
    const lines = normalized.split('\r');
    const nonEmptyLines = lines.filter((l) => l.trim().length > 0);
    const blockedLine = findBlockedPasteLine(nonEmptyLines);
    if (blockedLine) {
      // Envia apenas a linha bloqueada ao guardião server-side para registrar no log sem executar linhas anteriores
      ws.send(JSON.stringify({ type: 'input', data: blockedLine, isPaste: true }));
      flashToast('Comando bloqueado!');
      termRef.current?.focus();
      return;
    }

    if (nonEmptyLines.length > 15) {
      const confirmed = window.confirm(
        `Colar bloco com ${nonEmptyLines.length} linhas diretamente no terminal SSH?`
      );
      if (!confirmed) {
        termRef.current?.focus();
        return;
      }
    }

    if (lines.length <= 3) {
      ws.send(JSON.stringify({ type: 'input', data: normalized, isPaste: true }));
    } else {
      const endsWithCr = normalized.endsWith('\r');
      for (let i = 0; i < lines.length; i++) {
        if (ws.readyState !== WebSocket.OPEN) break;
        const isLast = i === lines.length - 1;
        if (isLast && endsWithCr && lines[i] === '') continue;
        const chunk = isLast && !endsWithCr ? lines[i] : lines[i] + '\r';
        if (!chunk) continue;
        ws.send(JSON.stringify({ type: 'input', data: chunk, isPaste: true }));
        if (i < lines.length - 1) {
          await new Promise((r) => setTimeout(r, 30));
        }
      }
    }

    flashToast('Colado!');
    termRef.current?.focus();
  };

  const handlePasteFromClipboard = async () => {
    const text = await readClipboardText();
    await pasteTextToSession(text);
  };

  const handleCopySelection = async () => {
    const term = termRef.current;
    if (!term) return;
    const sel = term.getSelection();
    if (!sel) {
      flashToast('Nada selecionado');
      return;
    }
    const ok = await writeClipboardText(sel);
    flashToast(ok ? 'Copiado!' : 'Falha ao copiar');
    term.focus();
  };

  const pasteFnRef = useRef(handlePasteFromClipboard);
  pasteFnRef.current = handlePasteFromClipboard;
  const copyFnRef = useRef(handleCopySelection);
  copyFnRef.current = handleCopySelection;

  const sendMacro = (cmd: string) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'input', data: cmd }));
      termRef.current?.focus();
    }
  };

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (macrosMenuRef.current && !macrosMenuRef.current.contains(e.target as Node)) {
        setMacrosOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, []);

  useEffect(() => {
    if (visible) {
      onBindSend(sendMacro);
    }
  }, [visible]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: '"Cascadia Mono", Consolas, "Courier New", monospace',
      theme: readXtermThemeFromCss()
    });
    termRef.current = term;
    const onThemeSync = () => {
      try {
        term.options.theme = readXtermThemeFromCss();
      } catch {}
    };
    window.addEventListener('pnm-theme-change', onThemeSync);
    const fitAddon = new FitAddon();
    fitRef.current = fitAddon;
    term.loadAddon(fitAddon);
    term.open(el);
    setTimeout(() => fitAddon.fit(), 60);

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true;
      const key = ev.key.toLowerCase();
      if ((ev.ctrlKey && ev.shiftKey && key === 'v') || (ev.shiftKey && ev.key === 'Insert')) {
        ev.preventDefault();
        void pasteFnRef.current();
        return false;
      }
      if (ev.ctrlKey && ev.shiftKey && key === 'c') {
        ev.preventDefault();
        void copyFnRef.current();
        return false;
      }
      if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && key === 'c' && term.hasSelection()) {
        ev.preventDefault();
        void copyFnRef.current().then(() => term.clearSelection());
        return false;
      }
      return true;
    });

    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const params = new URLSearchParams();
    const sessTok = getOperatorToken();
    if (sessTok) params.set('sessionToken', sessTok);
    const localNodeId = getOrInitLocalNodeId();
    if (localNodeId) params.set('nodeId', localNodeId);
    if (tab.oltId) params.set('oltId', tab.oltId);
    if (tab.sshHostId) params.set('sshHostId', tab.sshHostId);
    if (tab.host) {
      params.set('host', tab.host);
      params.set('port', String(tab.port || 22));
      params.set('name', tab.title || tab.host);
    }
    if (!tab.oltId && manualUser) params.set('user', manualUser);
    if (!tab.oltId && manualPass) params.set('pass', manualPass);

    const ws = new WebSocket(`${proto}://${window.location.host}/ws/ssh?${params.toString()}`);
    wsRef.current = ws;
    setConnState('connecting');

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.data) {
          term.write(colorizeParksCliOutput(msg.data, colorizeRef.current));
        }
        if (msg.type === 'status') {
          if (msg.state === 'connected') setConnState('connected');
          if (msg.state === 'closed') setConnState('closed');
        }
        if (msg.type === 'need_auth') setConnState('need_auth');
        if (msg.type === 'auth_required') {
          setConnState('closed');
          window.dispatchEvent(new CustomEvent('parksnm-auth-required'));
        }
      } catch {
        term.write(colorizeParksCliOutput(ev.data, colorizeRef.current));
      }
    };

    ws.onclose = () => {
      setConnState((prev) => (prev === 'need_auth' ? 'need_auth' : 'closed'));
    };

    const disp = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const onResize = () => {
      try {
        fitAddon.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      } catch {}
    };
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('pnm-theme-change', onThemeSync);
      window.removeEventListener('resize', onResize);
      disp.dispose();
      try {
        ws.close();
      } catch {}
      termRef.current = null;
      term.dispose();
    };
  }, [tab.oltId, tab.sshHostId, tab.host, tab.port, tab.nonce, authNonce]);

  useEffect(() => {
    if (visible && fitRef.current) {
      setTimeout(() => fitRef.current?.fit(), 50);
    }
  }, [visible, scriptsOpen]);

  return (
    <div className={`${visible ? 'flex' : 'hidden'} flex-1 flex-col overflow-hidden`}>
      <div className="h-8 px-3 bg-[#09090b] border-b border-zinc-800/80 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => void handlePasteFromClipboard()}
            disabled={connState !== 'connected'}
            title="Colar área de transferência (ou clique com botão direito no terminal)"
            className="px-2 py-0.5 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-200 flex items-center gap-1 disabled:opacity-40"
          >
            <ClipboardPaste className="w-3 h-3 text-emerald-400" />
            <span>Colar</span>
          </button>

          <button
            onClick={() => void handleCopySelection()}
            title="Copiar texto selecionado (Ctrl+Shift+C)"
            className="px-2 py-0.5 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300 flex items-center gap-1"
          >
            <Copy className="w-3 h-3 text-zinc-400" />
            <span>Copiar</span>
          </button>

          <div ref={macrosMenuRef} className="relative">
            <button
              onClick={() => setMacrosOpen((v) => !v)}
              disabled={connState !== 'connected'}
              className="px-2 py-0.5 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300 flex items-center gap-1 disabled:opacity-40"
            >
              <span>Macros</span>
              <ChevronDown className="w-3 h-3 text-zinc-500" />
            </button>
            {macrosOpen && (
              <div className="absolute left-0 top-full mt-1 z-50 w-52 bg-[#09090b] border border-zinc-800 rounded-lg shadow-2xl py-1 max-h-72 overflow-y-auto">
                {macros.map((m) => (
                  <button
                    key={m.label}
                    onClick={() => {
                      sendMacro(m.cmd);
                      setMacrosOpen(false);
                    }}
                    className="w-full px-3 py-1.5 text-left text-[11px] text-zinc-200 hover:bg-zinc-800 flex items-center justify-between gap-2"
                  >
                    <span>{m.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {toastMsg && (
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-950/40 border border-emerald-800/60 text-emerald-300">
              {toastMsg}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={onToggleColorize}
            title="Ativar/Desativar Syntax Highlighting colorido no CLI"
            className={`px-2 py-0.5 rounded border text-[10px] font-mono flex items-center gap-1 ${
              colorizeEnabled
                ? 'bg-emerald-950/30 border-emerald-800 text-emerald-300'
                : 'bg-black border-zinc-800 text-zinc-500'
            }`}
          >
            <Palette className="w-3 h-3" />
            <span className="hidden sm:inline">CLI Colorido</span>
          </button>

          <button
            onClick={onToggleScripts}
            className={`px-2 py-0.5 rounded border text-[10px] font-mono flex items-center gap-1 ${
              scriptsOpen
                ? 'bg-zinc-800 border-zinc-600 text-zinc-100'
                : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Code2 className="w-3 h-3" />
            <span>Scripts ({SCRIPT_TEMPLATES.length})</span>
          </button>

          <span className="hidden lg:flex items-center gap-1 text-[10px] text-zinc-500" title="Botão direito sempre cola no terminal">
            <ShieldCheck className="w-3 h-3 text-emerald-400" />
          </span>
          <span
            className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
              connState === 'connected'
                ? 'border-emerald-900 text-emerald-400 bg-emerald-950/20'
                : connState === 'connecting'
                ? 'border-zinc-700 text-zinc-300'
                : 'border-rose-900 text-rose-400 bg-rose-950/20'
            }`}
          >
            {connState === 'connected'
              ? 'CONECTADO'
              : connState === 'connecting'
              ? 'CONECTANDO...'
              : connState === 'need_auth'
              ? 'AUTENTICAR'
              : 'DESCONECTADO'}
          </span>
        </div>
      </div>

      {connState === 'need_auth' && (
        <div className="px-4 py-2 bg-[#09090b] border-b border-zinc-800 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-zinc-300">Credencial SSH da sessão:</span>
          <input
            type="text"
            value={manualUser}
            onChange={(e) => setManualUser(e.target.value)}
            placeholder="Usuário"
            className="bg-black border border-zinc-800 rounded px-2 py-1 text-xs text-white w-36"
          />
          <input
            type="password"
            value={manualPass}
            onChange={(e) => setManualPass(e.target.value)}
            placeholder="Senha SSH"
            className="bg-black border border-zinc-800 rounded px-2 py-1 text-xs text-white w-40"
          />
          <button
            onClick={() => setAuthNonce((n) => n + 1)}
            className="px-3 py-1 rounded bg-zinc-100 hover:bg-white text-black font-semibold"
          >
            Conectar Agora
          </button>
        </div>
      )}

      <div
        ref={containerRef}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void handlePasteFromClipboard();
        }}
        title="Botão direito cola diretamente no terminal"
        className="flex-1 bg-black p-2 overflow-hidden"
      />
    </div>
  );
};

export const SshTerminalView: React.FC<SshTerminalViewProps> = ({
  olts,
  sshHosts = [],
  tabs,
  activeTabId,
  macros,
  onSelectTab,
  onOpenTab,
  onOpenCustomTab,
  onSaveSshHost,
  onDeleteSshHost,
  onCloseTab,
  onReconnectTab
}) => {
  const [pickOltId, setPickOltId] = useState<string>(olts[0]?.id || '');
  const [quickHost, setQuickHost] = useState('');
  const [quickPort, setQuickPort] = useState('22');
  const [quickUser, setQuickUser] = useState('');
  const [quickPass, setQuickPass] = useState('');
  const [quickName, setQuickName] = useState('');
  const [colorizeEnabled, setColorizeEnabled] = useState(true);
  const [scriptsOpen, setScriptsOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const connectRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (connectRef.current && !connectRef.current.contains(e.target as Node)) {
        setConnectOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConnectOpen(false);
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // Script Generator state
  const [selectedScriptId, setSelectedScriptId] = useState(SCRIPT_TEMPLATES[0].id);
  const [scIface, setScIface] = useState('gpon1/1');
  const [scSerial, setScSerial] = useState('prks00d3e8fb');
  const [scAlias, setScAlias] = useState('cliente_01');
  const [scFlow, setScFlow] = useState('Bridge');
  const [scVlan, setScVlan] = useState('_30');
  const [scIp, setScIp] = useState('10.1.10.2');

  const activeSendRef = useRef<((cmd: string) => void) | null>(null);
  const activeScript = SCRIPT_TEMPLATES.find((s) => s.id === selectedScriptId) || SCRIPT_TEMPLATES[0];
  const generatedLines = activeScript.build({
    iface: scIface,
    serial: scSerial,
    alias: scAlias,
    flow: scFlow,
    vlan: scVlan,
    ip: scIp
  });

  const handleQuickConnect = async (saveBookmark: boolean) => {
    if (!quickHost.trim()) return;
    if (saveBookmark && onSaveSshHost) {
      await onSaveSshHost({
        name: quickName.trim() || quickHost.trim(),
        host: quickHost.trim(),
        port: parseInt(quickPort || '22', 10) || 22,
        username: quickUser.trim(),
        password: quickPass
      });
    }
    onOpenCustomTab?.({
      host: quickHost.trim(),
      port: parseInt(quickPort || '22', 10) || 22,
      title: quickName.trim() || quickHost.trim(),
      user: quickUser.trim(),
      pass: quickPass
    });
  };

  return (
    <div className="h-full flex flex-col bg-black overflow-hidden">
      {/* Row 1: Concise Session Tabs + Single "+ Conectar" Popover */}
      <div className="h-9 bg-[#09090b] border-b border-zinc-800/80 px-2 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1 overflow-x-auto flex-1">
          {tabs.map((tab) => {
            const olt = tab.oltId ? olts.find((o) => o.id === tab.oltId) : undefined;
            const label = tab.title || olt?.name || tab.host || 'SSH';
            const active = tab.tabId === activeTabId;
            return (
              <div
                key={tab.tabId}
                onClick={() => onSelectTab(tab.tabId)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer border shrink-0 ${
                  active
                    ? 'bg-black border-zinc-700 text-zinc-100'
                    : 'bg-zinc-900/50 border-transparent text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <TerminalIcon className="w-3 h-3 text-emerald-400" />
                <span className="font-medium">{label}</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onReconnectTab(tab.tabId);
                  }}
                  title="Reconectar"
                  className="hover:text-white"
                >
                  <RefreshCw className="w-3 h-3" />
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.tabId);
                  }}
                  title="Fechar"
                  className="hover:text-rose-400"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>

        <div ref={connectRef} className="relative shrink-0">
          <button
            onClick={() => setConnectOpen((v) => !v)}
            className="flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-100 hover:bg-white text-black text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Conectar</span>
            <ChevronDown className="w-3 h-3" />
          </button>

          {connectOpen && (
            <div className="pnm-dropdown-clamp absolute right-0 top-full mt-1 z-50 w-[min(24rem,calc(100vw-24px))] max-h-[calc(100vh-84px)] overflow-y-auto bg-[#09090b] border border-zinc-800 rounded-xl shadow-2xl p-3 space-y-3 text-xs">
              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Abrir OLT da Rede
                </div>
                <div className="flex items-center gap-1.5">
                  <select
                    value={pickOltId || olts[0]?.id || ''}
                    onChange={(e) => setPickOltId(e.target.value)}
                    className="flex-1 bg-black border border-zinc-800 rounded px-2 py-1.5 text-xs text-zinc-200"
                  >
                    {olts.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name} ({o.host})
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() => {
                      const id = pickOltId || olts[0]?.id;
                      if (id) {
                        onOpenTab(id);
                        setConnectOpen(false);
                      }
                    }}
                    className="px-3 py-1.5 rounded bg-zinc-100 hover:bg-white text-black font-semibold shrink-0"
                  >
                    Abrir
                  </button>
                </div>
              </div>

              {sshHosts.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-zinc-800/80">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                    Favoritos SSH Salvos
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {sshHosts.map((h) => (
                      <div
                        key={h.id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black border border-zinc-800 text-[11px]"
                      >
                        <button
                          onClick={() => {
                            onOpenCustomTab?.({
                              host: h.host,
                              port: h.port,
                              title: h.name,
                              user: h.username,
                              sshHostId: h.id
                            });
                            setConnectOpen(false);
                          }}
                          className="text-zinc-200 hover:text-white font-mono"
                        >
                          {h.name}
                        </button>
                        {onDeleteSshHost && (
                          <button
                            onClick={() => onDeleteSshHost(h.id)}
                            className="text-zinc-600 hover:text-rose-400"
                            title="Remover favorito"
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2 pt-2 border-t border-zinc-800/80">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Conexão Rápida SSH (Host / IP)
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <input
                    type="text"
                    value={quickHost}
                    onChange={(e) => setQuickHost(e.target.value)}
                    placeholder="Host / IP"
                    className="col-span-2 bg-black border border-zinc-800 rounded px-2 py-1.5 font-mono text-xs text-zinc-100"
                  />
                  <input
                    type="number"
                    value={quickPort}
                    onChange={(e) => setQuickPort(e.target.value)}
                    placeholder="22"
                    className="bg-black border border-zinc-800 rounded px-2 py-1.5 font-mono text-xs text-zinc-200"
                  />
                  <input
                    type="text"
                    value={quickName}
                    onChange={(e) => setQuickName(e.target.value)}
                    placeholder="Apelido (opcional)"
                    className="col-span-3 bg-black border border-zinc-800 rounded px-2 py-1.5 text-xs text-zinc-200"
                  />
                  <input
                    type="text"
                    value={quickUser}
                    onChange={(e) => setQuickUser(e.target.value)}
                    placeholder="Usuário"
                    className="col-span-1 bg-black border border-zinc-800 rounded px-2 py-1.5 text-xs text-zinc-200"
                  />
                  <input
                    type="password"
                    value={quickPass}
                    onChange={(e) => setQuickPass(e.target.value)}
                    placeholder="Senha"
                    className="col-span-2 bg-black border border-zinc-800 rounded px-2 py-1.5 text-xs text-zinc-200"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={async () => {
                      await handleQuickConnect(false);
                      setConnectOpen(false);
                    }}
                    disabled={!quickHost.trim()}
                    className="flex-1 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium disabled:opacity-40"
                  >
                    Conectar SSH
                  </button>
                  {onSaveSshHost && (
                    <button
                      onClick={async () => {
                        await handleQuickConnect(true);
                        setConnectOpen(false);
                      }}
                      disabled={!quickHost.trim()}
                      title="Salvar nos Favoritos SSH e Conectar"
                      className="px-3 py-1.5 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-300 flex items-center gap-1 disabled:opacity-40"
                    >
                      <Bookmark className="w-3 h-3" /> Salvar
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Main Split: Terminal + Colorized Scripts Sidebar */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
          {tabs.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-zinc-500 p-6">
              <TerminalIcon className="w-8 h-8 text-zinc-700 mb-2" />
              <p className="text-xs font-medium text-zinc-300">Cliente SSH Universal &amp; Console Parks CLI</p>
              <p className="text-[11px] text-zinc-500 mt-1 max-w-md text-center">
                Use &ldquo;+ Conectar&rdquo; no canto superior direito ou inicie abaixo. No terminal, clique com o botão direito para colar automaticamente.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <select
                  value={pickOltId || olts[0]?.id || ''}
                  onChange={(e) => setPickOltId(e.target.value)}
                  className="bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-zinc-200"
                >
                  {olts.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} ({o.host})
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => {
                    const id = pickOltId || olts[0]?.id;
                    if (id) onOpenTab(id);
                  }}
                  className="px-3 py-1.5 rounded bg-zinc-100 hover:bg-white text-black text-xs font-semibold flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Abrir Sessão OLT
                </button>
              </div>
            </div>
          ) : (
            tabs.map((tab) => {
              const olt = tab.oltId ? olts.find((o) => o.id === tab.oltId) : undefined;
              return (
                <SingleTerminalPane
                  key={tab.tabId}
                  olt={olt}
                  tab={tab}
                  visible={tab.tabId === activeTabId}
                  macros={macros}
                  colorizeEnabled={colorizeEnabled}
                  onToggleColorize={() => setColorizeEnabled((v) => !v)}
                  onToggleScripts={() => setScriptsOpen((v) => !v)}
                  scriptsOpen={scriptsOpen}
                  onBindSend={(fn) => {
                    activeSendRef.current = fn;
                  }}
                />
              );
            })
          )}
        </div>

        {/* Colorized Scripts & Macros Drawer */}
        {scriptsOpen && (
          <aside className="max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:shadow-2xl w-[min(20rem,88vw)] bg-[#09090b] border-l border-zinc-800/80 flex flex-col shrink-0 overflow-hidden text-xs">
            <div className="h-8 px-3 bg-black border-b border-zinc-800/80 flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                <Code2 className="w-3.5 h-3.5 text-emerald-400" /> Scripts & CLI Colorido
              </span>
              <button onClick={() => setScriptsOpen(false)} className="text-zinc-500 hover:text-zinc-200">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              <div>
                <label className="text-[10px] uppercase text-zinc-500">Script / Template</label>
                <select
                  value={selectedScriptId}
                  onChange={(e) => setSelectedScriptId(e.target.value)}
                  className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100"
                >
                  {SCRIPT_TEMPLATES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-zinc-500">Interface GPON</label>
                  <input
                    type="text"
                    value={scIface}
                    onChange={(e) => setScIface(e.target.value)}
                    className="w-full mt-0.5 bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-500">Serial ONU</label>
                  <input
                    type="text"
                    value={scSerial}
                    onChange={(e) => setScSerial(e.target.value)}
                    className="w-full mt-0.5 bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-500">Alias / Usuário</label>
                  <input
                    type="text"
                    value={scAlias}
                    onChange={(e) => setScAlias(e.target.value.replace(/\s+/g, '_'))}
                    className="w-full mt-0.5 bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-500">IP / DMZ</label>
                  <input
                    type="text"
                    value={scIp}
                    onChange={(e) => setScIp(e.target.value)}
                    className="w-full mt-0.5 bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-500">Flow Profile</label>
                  <input
                    type="text"
                    value={scFlow}
                    onChange={(e) => setScFlow(e.target.value)}
                    className="w-full mt-0.5 bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-500">VLAN Profile</label>
                  <input
                    type="text"
                    value={scVlan}
                    onChange={(e) => setScVlan(e.target.value)}
                    className="w-full mt-0.5 bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100"
                  />
                </div>
              </div>

              {/* Colorized Script Preview */}
              <div>
                <div className="text-[10px] uppercase text-zinc-500 mb-1">Prévia Colorida do Script CLI</div>
                <div className="rounded-lg bg-black border border-zinc-800 p-2.5 font-mono text-[11px] space-y-0.5 max-h-56 overflow-y-auto">
                  {generatedLines.map((line, i) => {
                    const isMode = /^(conf t|end|exit|copy )/i.test(line);
                    const isIface = /^interface /i.test(line);
                    const isNo = /^no /i.test(line);
                    const cls = isNo
                      ? 'text-rose-400'
                      : isIface
                      ? 'text-sky-400 font-semibold'
                      : isMode
                      ? 'text-amber-300'
                      : 'text-emerald-400';
                    return (
                      <div key={i} className={cls}>
                        {line}
                      </div>
                    );
                  })}
                </div>
              </div>

              <button
                disabled={tabs.length === 0}
                onClick={() => {
                  if (!activeSendRef.current) return;
                  activeSendRef.current(generatedLines.join('\r') + '\r');
                }}
                className="w-full py-2 px-3 rounded-lg bg-zinc-100 hover:bg-white text-black font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40"
              >
                <Play className="w-3.5 h-3.5" /> Enviar Script para o Terminal
              </button>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
