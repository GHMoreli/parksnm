import React, { useEffect, useState } from 'react';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileText,
  Lock,
  Moon,
  Terminal,
  Unlock
} from 'lucide-react';
import { api } from '../api';
import type {
  ConfMeta,
  DowntimeEvent,
  ProgressiveSyncState,
  StreamConnectionState,
  TaskLogItem
} from '../types';
import { fetchAndSaveToDownloads, saveCsvToDownloads } from '../utils/csvExport';
import { InfoTip } from './InfoTip';

interface StatusDrawerProps {
  downtimeEvents: DowntimeEvent[];
  taskLogs: TaskLogItem[];
  onSelectOlt: (oltId: string) => void;
  meta?: ConfMeta;
  progressiveSync?: ProgressiveSyncState;
  standby?: boolean;
  onOpenUnlock?: () => void;
  onEnterStandby?: () => void;
  onOpenAudit?: () => void;
  serverAccountConfigured?: boolean;
  onOpenSettings?: () => void;
  streamState?: StreamConnectionState;
}

function formatDuration(sec: number | null) {
  if (sec === null) return 'Em andamento';
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export const StatusDrawer: React.FC<StatusDrawerProps> = ({
  downtimeEvents,
  taskLogs,
  onSelectOlt,
  meta,
  progressiveSync,
  standby,
  onOpenUnlock,
  onEnterStandby,
  onOpenAudit,
  serverAccountConfigured,
  onOpenSettings,
  streamState
}) => {
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<'downtime' | 'logs'>('downtime');
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, []);

  const liveStatusBadge = (() => {
    if (standby) {
      return {
        label: 'Repouso',
        dotClass: 'bg-zinc-500',
        textClass: 'text-zinc-400 border-zinc-800 bg-zinc-900/60',
        title: 'Em repouso (conexões pausadas)'
      };
    }
    const st = streamState?.status || 'live';
    const lat = typeof streamState?.latencyMs === 'number' ? ` ${streamState.latencyMs}ms` : '';
    const agoSec = streamState?.lastEventAt
      ? Math.max(0, Math.floor((nowMs - Date.parse(streamState.lastEventAt)) / 1000))
      : null;
    if (st === 'live') {
      return {
        label: `Ao vivo${lat}`,
        dotClass: 'bg-emerald-400',
        textClass: 'text-emerald-300 border-emerald-900/60 bg-emerald-950/35',
        title:
          agoSec !== null
            ? `Stream WS em tempo real conectado (último evento há ${agoSec}s${lat ? ` • latência${lat}` : ''})`
            : 'Stream WS em tempo real conectado'
      };
    }
    if (st === 'reconnecting') {
      return {
        label: 'Reconectando…',
        dotClass: 'bg-amber-400',
        textClass: 'text-amber-300 border-amber-800/60 bg-amber-950/35',
        title: 'Reconectando ao stream em tempo real do servidor'
      };
    }
    return {
      label: 'Offline',
      dotClass: 'bg-rose-400',
      textClass: 'text-rose-300 border-rose-800/60 bg-rose-950/35',
      title: 'Sem conexão com o stream do servidor'
    };
  })();

  const cycleStatusText = (() => {
    if (standby) return '';
    if (progressiveSync?.active) {
      const eta = progressiveSync.etaSec && progressiveSync.etaSec > 0 ? ` • ~${formatDuration(progressiveSync.etaSec)}` : '';
      return `Sync ${progressiveSync.percent}%${eta}`;
    }
    return '';
  })();

  return (
    <section
      style={
        expanded
          ? { height: 'min(176px, 42vh)' }
          : { height: 'var(--pnm-statusbar-h)' }
      }
      className="pnm-statusbar flex flex-col shrink-0 transition-[height] duration-150"
    >
      <div
        style={{
          height: 'var(--pnm-statusbar-h)',
          borderColor: 'var(--pnm-border-subtle)'
        }}
        className="px-2.5 flex items-center justify-between gap-2 border-b overflow-hidden shrink-0 max-w-full"
      >
        <div className="w-0 flex-1 min-w-0 flex items-center gap-1 overflow-x-auto pnm-no-scrollbar whitespace-nowrap">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="pnm-pill shrink-0 flex items-center gap-1 text-[10px] font-medium text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)]"
          >
            {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
            <span className="hidden sm:inline">Status</span>
            <span className="hidden xl:inline">&amp; Downtime</span>
          </button>

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setTab('downtime');
                setExpanded(true);
              }}
              className={`pnm-pill shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono pnm-num ${
                tab === 'downtime' && expanded
                  ? 'pnm-statusbar-tab-active'
                  : 'text-[var(--pnm-text-muted)] hover:text-[var(--pnm-text-primary)]'
              }`}
            >
              <span className="hidden xl:inline">Quedas / Retornos</span>
              <span className="xl:hidden">Quedas</span>
              <span> ({downtimeEvents.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('logs');
                setExpanded(true);
              }}
              className={`pnm-pill shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono pnm-num ${
                tab === 'logs' && expanded
                  ? 'pnm-statusbar-tab-active'
                  : 'text-[var(--pnm-text-muted)] hover:text-[var(--pnm-text-primary)]'
              }`}
            >
              <span className="hidden xl:inline">Log de Consultas</span>
              <span className="xl:hidden">Logs</span>
              <span> ({taskLogs.length})</span>
            </button>
            {onOpenAudit && (
              <button
                type="button"
                onClick={onOpenAudit}
                className="pnm-pill shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)] hover:bg-[var(--pnm-bg-elevated)] whitespace-nowrap"
              >
                <FileText className="w-3 h-3 shrink-0" style={{ color: 'var(--pnm-warn)' }} />
                <span>Auditoria</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (tab === 'downtime') {
                  void fetchAndSaveToDownloads(api.getOnuDropsCsvUrl(), 'ParksNM_Quedas_ONU', undefined, 'csv');
                } else {
                  void saveCsvToDownloads(
                    'ParksNM_Logs_Consultas',
                    ['Timestamp', 'Nivel', 'OLT', 'IP', 'Mensagem'],
                    taskLogs.map((l) => [l.ts, l.level, l.neName, l.ip, l.message])
                  );
                }
              }}
              title={tab === 'downtime' ? 'Exportar histórico de quedas de ONU (CSV)' : 'Exportar log de consultas (CSV)'}
              className="pnm-pill shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)] hover:bg-[var(--pnm-bg-elevated)] whitespace-nowrap"
            >
              <Download className="w-3 h-3 shrink-0" />
              <span className="hidden 2xl:inline">{tab === 'downtime' ? 'Quedas CSV' : 'Logs CSV'}</span>
              <span className="2xl:hidden">CSV</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 text-[10px] shrink-0">
          {progressiveSync?.interactionPaused && (
            <InfoTip term="atualização automática" showIcon={false}>
              <span className="hidden xl:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-950/35 border border-amber-700/50 text-amber-200 font-medium whitespace-nowrap">
                Pausa interação
              </span>
            </InfoTip>
          )}

          {(progressiveSync?.snmpTotalCount || 0) > 0 && (
            <InfoTip term="snmp">
              <span className="hidden lg:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-950/30 border border-sky-800/60 text-sky-300 font-mono whitespace-nowrap">
                SNMP {progressiveSync?.snmpOkCount ?? 0}/{progressiveSync?.snmpTotalCount}
              </span>
            </InfoTip>
          )}

          <span
            title={liveStatusBadge.title}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-mono whitespace-nowrap ${liveStatusBadge.textClass}`}
          >
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${liveStatusBadge.dotClass}`} />
            <span>{liveStatusBadge.label}</span>
          </span>

          {cycleStatusText && (
            <span className="hidden sm:inline-flex items-center font-mono text-zinc-400 whitespace-nowrap max-w-[140px] truncate">
              {cycleStatusText}
            </span>
          )}

          {progressiveSync?.sharedCacheActive && (
            <span className="hidden 2xl:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-950/30 border border-emerald-900/60 text-emerald-300 font-mono whitespace-nowrap">
              Cache Rede
            </span>
          )}

          {onEnterStandby && !standby && (
            <InfoTip term="repouso" showIcon={false}>
              <button
                onClick={onEnterStandby}
                title="Entrar em repouso (encerra conexões e pulls até clicar em reconectar)"
                className="hidden lg:inline-flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-800 bg-[#09090b] text-zinc-400 hover:text-zinc-200 hover:border-zinc-700 font-mono transition whitespace-nowrap"
              >
                <Moon className="w-3 h-3" />
                <span>Repouso</span>
              </button>
            </InfoTip>
          )}

          {serverAccountConfigured === false && (
            <button
              type="button"
              onClick={onOpenSettings}
              title="Conta SSH dedicada do servidor ainda está em branco — clique para configurar quando criada"
              className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-800/70 bg-amber-950/30 text-amber-300 hover:bg-amber-950/50 font-mono transition whitespace-nowrap"
            >
              Conta Servidor: Em branco
            </button>
          )}

          {meta && (
            <button
              onClick={onOpenUnlock}
              title={meta.needsCustomMaster ? 'Clique para desbloquear o Cofre AES-256' : 'Cofre AES-256 ativo'}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border font-mono transition ${
                meta.needsCustomMaster
                  ? 'bg-[#09090b] border-amber-800/80 text-amber-300 hover:bg-zinc-900'
                  : 'bg-[#09090b] border-zinc-800 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {meta.needsCustomMaster ? (
                <>
                  <Lock className="w-3 h-3 text-amber-400" />
                  <span>Cofre Bloqueado</span>
                </>
              ) : (
                <>
                  <Unlock className="w-3 h-3 text-emerald-400" />
                  <span>AES-256</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="flex-1 overflow-y-auto text-xs bg-black">
          {tab === 'downtime' ? (
            downtimeEvents.length === 0 ? (
              <div className="h-full flex items-center justify-center text-zinc-600 gap-2">
                <Clock className="w-3.5 h-3.5" />
                <span>Nenhuma queda ou oscilação registrada nesta sessão.</span>
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-[#09090b] text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
                  <tr>
                    <th className="py-1.5 px-3">Evento</th>
                    <th className="py-1.5 px-2">OLT</th>
                    <th className="py-1.5 px-2">IP</th>
                    <th className="py-1.5 px-2">Início</th>
                    <th className="py-1.5 px-2">Retorno</th>
                    <th className="py-1.5 px-3 text-right">Duração</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900">
                  {downtimeEvents.map((ev) => (
                    <tr
                      key={ev.id}
                      onClick={() => onSelectOlt(ev.oltId)}
                      className="hover:bg-zinc-900/60 cursor-pointer"
                    >
                      <td className="py-1.5 px-3">
                        {ev.type === 'down' ? (
                          <span className="text-rose-400 flex items-center gap-1">
                            <ArrowDownCircle className="w-3 h-3" /> Offline
                          </span>
                        ) : (
                          <span className="text-emerald-400 flex items-center gap-1">
                            <ArrowUpCircle className="w-3 h-3" /> Normalizado
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 px-2 font-medium text-zinc-200">{ev.neName}</td>
                      <td className="py-1.5 px-2 font-mono text-zinc-400">{ev.ip}</td>
                      <td className="py-1.5 px-2 font-mono text-zinc-400">
                        {new Date(ev.startedAt).toLocaleTimeString('pt-BR')}
                      </td>
                      <td className="py-1.5 px-2 font-mono text-zinc-400">
                        {ev.endedAt ? new Date(ev.endedAt).toLocaleTimeString('pt-BR') : '--'}
                      </td>
                      <td className="py-1.5 px-3 text-right font-mono text-zinc-300">
                        {formatDuration(ev.durationSec)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : (
            <div className="divide-y divide-zinc-900">
              {taskLogs.map((log) => (
                <div key={log.id} className="px-3 py-1.5 flex items-center gap-3 hover:bg-zinc-900/40">
                  <span className="font-mono text-[10px] text-zinc-600 w-16 shrink-0">
                    {new Date(log.ts).toLocaleTimeString('pt-BR')}
                  </span>
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      log.level === 'ok'
                        ? 'bg-emerald-400'
                        : log.level === 'error'
                        ? 'bg-rose-400'
                        : 'bg-zinc-400'
                    }`}
                  />
                  <span className="font-medium text-zinc-200 w-24 truncate shrink-0">{log.neName}</span>
                  <span className="font-mono text-zinc-500 w-24 truncate shrink-0">{log.ip}</span>
                  <span className="text-zinc-400 flex items-center gap-1.5 truncate">
                    <Terminal className="w-3 h-3 text-zinc-600 shrink-0" />
                    {log.message}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
