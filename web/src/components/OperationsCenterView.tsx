import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  BellOff,
  CalendarClock,
  CheckCircle2,
  Clipboard,
  Code,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  Loader2,
  Play,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Trash2,
  X,
  XCircle,
  Zap
} from 'lucide-react';
import { api } from '../api';
import { copyTextToClipboard } from '../utils/clipboard';
import { fetchAndSaveToDownloads } from '../utils/csvExport';
import { FreshnessBadge } from './FreshnessBadge';
import { notifyToast } from './PrecisionUi';
import type {
  AlarmEventItem,
  AutonomousAnalyticsReport,
  MaintenanceJobItem,
  MaintenanceJobReport,
  ManualNoteItem,
  MutedMaintenanceScope,
  NocScriptTemplate,
  OltDevice,
  OperatorSessionInfo,
  OutageIncidentItem
} from '../types';

interface OperationsCenterViewProps {
  olts: OltDevice[];
  operator?: OperatorSessionInfo | null;
  isClientRole?: boolean;
  initialSubTab?: 'incidents' | 'alarms' | 'maintenance' | 'reports' | 'notes';
  onInspectOnu?: (oltId: string, iface: string, serial: string) => void;
}

const KIND_LABELS: Record<string, string> = {
  pon_fiber_cut: 'Rompimento Total PON',
  pon_partial_cut: 'Queda Parcial / Splitter',
  power_outage_dying_gasp: 'Queda Elétrica (Dying Gasp)',
  pon_mass_burst: 'Rajada Massiva na PON',
  olt_unreachable: 'OLT Inacessível (Uplink/Energia)',
  olt_group_outage: 'Falha Regional (Múltiplas OLTs)'
};

function fmtDurSec(sec?: number | null) {
  if (!sec || sec <= 0) return '--';
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${sec % 60}s`;
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
}

export const OperationsCenterView: React.FC<OperationsCenterViewProps> = ({
  olts,
  operator,
  isClientRole = false,
  initialSubTab = 'incidents',
  onInspectOnu
}) => {
  const canManageMaintenance =
    Boolean(operator?.canUseAdvancedTools || operator?.isNoc || operator?.isAdmin || operator?.profile === 'noc' || operator?.profile === 'admin') ||
    !isClientRole;
  const [subTab, setSubTab] = useState<'alarms' | 'incidents' | 'maintenance' | 'reports' | 'notes'>(initialSubTab);

  useEffect(() => {
    if (initialSubTab) setSubTab(initialSubTab);
  }, [initialSubTab]);

  const [loading, setLoading] = useState(true);
  const [scanBusy, setScanBusy] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Alarms state
  const [alarms, setAlarms] = useState<AlarmEventItem[]>([]);
  const [muted, setMuted] = useState<{ targetKey: string; until: string }[]>([]);
  const [alarmSeverity, setAlarmSeverity] = useState('');
  const [alarmOltId, setAlarmOltId] = useState('');

  // Server-side Outage Analytics & History state
  const [analyticsSummary, setAnalyticsSummary] = useState<any | null>(null);
  const [incidents, setIncidents] = useState<OutageIncidentItem[]>([]);
  const [detectedBursts, setDetectedBursts] = useState<any[]>([]);
  const [topUnstablePons, setTopUnstablePons] = useState<any[]>([]);
  const [topFlappingOnus, setTopFlappingOnus] = useState<any[]>([]);
  const [dropEvents, setDropEvents] = useState<any[]>([]);
  const [incActiveOnly, setIncActiveOnly] = useState(false);
  const [tierFilter, setTierFilter] = useState<'all' | 'confirmed' | 'possible'>('all');
  const [windowHours, setWindowHours] = useState<number>(24);
  const [causeFilter, setCauseFilter] = useState<string>('');
  const [dropSerialFilter, setDropSerialFilter] = useState('');

  // Maintenance & NOC Scripts state
  const [jobs, setJobs] = useState<MaintenanceJobItem[]>([]);
  const [mutedScopes, setMutedScopes] = useState<MutedMaintenanceScope[]>([]);
  const [nocScripts, setNocScripts] = useState<NocScriptTemplate[]>([]);
  const [selectedScriptId, setSelectedScriptId] = useState('');
  const [scriptEditorOpen, setScriptEditorOpen] = useState(false);
  const [scriptDraftName, setScriptDraftName] = useState('');
  const [scriptDraftCategory, setScriptDraftCategory] = useState('manutencao');
  const [scriptDraftCommands, setScriptDraftCommands] = useState('show gpon onu {iface} summary');
  const [scriptPreview, setScriptPreview] = useState<{ commands: string[]; missingVars: string[]; risk: any } | null>(null);
  const [varVlan, setVarVlan] = useState('');
  const [varAlias, setVarAlias] = useState('');
  const [jobRecurrence, setJobRecurrence] = useState<'once' | 'daily' | 'weekly'>('once');
  const [jobMuteAlerts, setJobMuteAlerts] = useState(true);
  const [jobPrePostCheck, setJobPrePostCheck] = useState(true);
  const [jobWindowMin, setJobWindowMin] = useState(30);
  const [jobReport, setJobReport] = useState<MaintenanceJobReport | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [jobType, setJobType] = useState<
    'olt_backup' | 'onu_reboot' | 'presets_bulk' | 'cli_script_mass' | 'deduplicate_active_mass'
  >('cli_script_mass');
  const [jobTitle, setJobTitle] = useState('');
  const [jobOltId, setJobOltId] = useState(olts[0]?.id || '');
  const [jobOltIds, setJobOltIds] = useState<string[]>([]);
  const [jobIface, setJobIface] = useState('gpon1/1');
  const [jobSerial, setJobSerial] = useState('');
  const [jobCommandsText, setJobCommandsText] = useState('show gpon onu summary');
  const [jobAutoBackup, setJobAutoBackup] = useState(true);
  const [jobSaveStartup, setJobSaveStartup] = useState(false);
  const [jobWhen, setJobWhen] = useState('');
  const [jobBusy, setJobBusy] = useState(false);

  // Reports filter state
  const [repOltId, setRepOltId] = useState('');
  const [repIface, setRepIface] = useState('');
  const [repStatus, setRepStatus] = useState('');

  // Manual Notes & Autonomous Analytics state
  const [manualNotes, setManualNotes] = useState<ManualNoteItem[]>([]);
  const [autonomousReport, setAutonomousReport] = useState<AutonomousAnalyticsReport | null>(null);
  const [analysisFindings, setAnalysisFindings] = useState<any[]>([]);
  const [opticalDelta, setOpticalDelta] = useState<{ days: number; degradedOnus: any[]; ponSummary: any[] } | null>(null);
  const [noteScopeType, setNoteScopeType] = useState<'olt' | 'pon' | 'onu' | 'cto' | 'global'>('onu');
  const [noteScopeKey, setNoteScopeKey] = useState('');
  const [noteType, setNoteType] = useState<'info' | 'vip' | 'infra_warning' | 'outage_exception'>('info');
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [noteTags, setNoteTags] = useState('');
  const [noteCtoCaixa, setNoteCtoCaixa] = useState('');
  const [noteVip, setNoteVip] = useState(false);
  const [noteIgnoreMassiva, setNoteIgnoreMassiva] = useState(false);
  const [noteBusy, setNoteBusy] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [alRes, mjRes, anRes, nsRes, mnRes, autoRes, findRes, optDeltaRes] = await Promise.all([
        api.getAlarms({
          severity: alarmSeverity || undefined,
          oltId: alarmOltId || undefined,
          limit: 200
        }),
        api.getMaintenanceJobs(),
        api.getOutageAnalytics({
          windowHours,
          oltId: alarmOltId || undefined,
          cause: causeFilter || undefined,
          search: dropSerialFilter.trim() || undefined,
          activeOnly: incActiveOnly
        }),
        canManageMaintenance ? api.listNocScripts().catch(() => ({ ok: true, scripts: [] })) : Promise.resolve({ ok: true, scripts: [] }),
        api.getManualNotes().catch(() => ({ ok: true, notes: [] })),
        api.getAutonomousAnalytics(alarmOltId || undefined, 50).catch(() => null),
        api.getAnalysisFindings({ state: 'open', oltId: alarmOltId || undefined, limit: 60 }).catch(() => ({ ok: false, items: [] })),
        api.getOpticalDeltaReport(windowHours >= 168 ? 7 : 1, alarmOltId || '').catch(() => null)
      ]);
      setAlarms(alRes.alarms || []);
      setMuted(alRes.muted || []);
      setJobs(mjRes.jobs || []);
      setMutedScopes(mjRes.mutedScopes || []);
      setNocScripts(nsRes.scripts || []);
      setAnalyticsSummary(anRes.summary || null);
      setIncidents(anRes.incidents || []);
      setDetectedBursts(anRes.detectedBursts || []);
      setTopUnstablePons(anRes.topUnstablePons || []);
      setTopFlappingOnus(anRes.topFlappingOnus || []);
      setDropEvents(anRes.dropEvents || []);
      setManualNotes(mnRes.notes || []);
      if (autoRes?.ok) setAutonomousReport(autoRes);
      if (findRes && Array.isArray(findRes.items)) setAnalysisFindings(findRes.items);
      if (optDeltaRes?.ok) setOpticalDelta(optDeltaRes);
      setLastUpdatedAt(anRes.summary?.serverUpdatedAt || new Date().toISOString());
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Falha ao carregar centro operacional.' });
    } finally {
      setLoading(false);
    }
  }, [alarmSeverity, alarmOltId, incActiveOnly, dropSerialFilter, windowHours, causeFilter, canManageMaintenance]);

  const handleScanNow = async () => {
    setScanBusy(true);
    try {
      const res = await api.scanOutagesNow(windowHours);
      if (res.summary) setAnalyticsSummary(res.summary);
      if (res.incidents) setIncidents(res.incidents);
      if (res.detectedBursts) setDetectedBursts(res.detectedBursts);
      if (res.topUnstablePons) setTopUnstablePons(res.topUnstablePons);
      if (res.topFlappingOnus) setTopFlappingOnus(res.topFlappingOnus);
      if (res.dropEvents) setDropEvents(res.dropEvents);
      setMsg({
        ok: true,
        text: `Varredura executada no servidor (${res.scan?.scannedOlts ?? 0} OLTs analisadas; ${res.summary?.activeMassCount ?? 0} evento(s) massivo(s) ativo(s)).`
      });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Erro ao reanalisar incidentes.' });
    } finally {
      setScanBusy(false);
    }
  };

  const copyBoletim = async (idKey: string, title: string, lines: string[]) => {
    const ok = await copyTextToClipboard([title, ...lines].join('\n'));
    if (ok) {
      setCopiedId(idKey);
      notifyToast('Boletim copiado para a área de transferência', 'ok');
      window.setTimeout(() => setCopiedId(null), 1800);
    } else {
      notifyToast('Falha ao acessar área de transferência', 'warn');
    }
  };

  useEffect(() => {
    void loadAll();
    const onNotesUpdated = () => {
      void api.getManualNotes().then((r) => setManualNotes(r.notes || [])).catch(() => {});
    };
    window.addEventListener('parksnm-manual-notes-updated', onNotesUpdated);
    return () => window.removeEventListener('parksnm-manual-notes-updated', onNotesUpdated);
  }, [loadAll]);

  const handleMute = async (targetKey: string, minutes: number) => {
    try {
      await api.muteAlarm(targetKey, minutes);
      setMsg({
        ok: true,
        text: minutes <= 0 ? `Silenciamento removido de ${targetKey}.` : `Alarme ${targetKey} silenciado por ${minutes} min.`
      });
      await loadAll();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Erro ao atualizar silenciamento.' });
    }
  };

  const handleTestDispatch = async () => {
    try {
      const out = await api.testAlarmDispatch();
      setMsg({ ok: out.ok, text: out.message || (out.ok ? 'Notificação de teste enviada!' : 'Canal não configurado.') });
      await loadAll();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Erro ao testar envio de alarme.' });
    }
  };

  const submitMaintenance = async (runImmediately: boolean) => {
    setJobBusy(true);
    setMsg(null);
    try {
      const targetOltIds = jobOltIds.length > 0 ? jobOltIds : jobOltId ? [jobOltId] : [];
      const cmds = jobCommandsText
        .split(/\r?\n/)
        .map((c) => c.trim())
        .filter(Boolean);
      const res = await api.createMaintenanceJob({
        type: jobType,
        title: jobTitle.trim() || undefined,
        scheduledAt: !runImmediately && jobWhen ? new Date(jobWhen).toISOString() : undefined,
        oltId: jobOltId || undefined,
        oltIds: targetOltIds,
        iface: jobType === 'onu_reboot' || jobType === 'cli_script_mass' ? jobIface.trim() : undefined,
        vlan: jobType === 'cli_script_mass' ? varVlan.trim() || undefined : undefined,
        alias: jobType === 'cli_script_mass' ? varAlias.trim() || undefined : undefined,
        serial: jobType === 'onu_reboot' || jobType === 'cli_script_mass' ? jobSerial.trim() : undefined,
        scriptId: jobType === 'cli_script_mass' && selectedScriptId ? selectedScriptId : undefined,
        variables:
          jobType === 'cli_script_mass'
            ? {
                ...(jobIface.trim() ? { iface: jobIface.trim() } : {}),
                ...(varVlan.trim() ? { vlan: varVlan.trim() } : {}),
                ...(jobSerial.trim() ? { serial: jobSerial.trim() } : {}),
                ...(varAlias.trim() ? { alias: varAlias.trim() } : {})
              }
            : undefined,
        commands: jobType === 'cli_script_mass' ? cmds : undefined,
        recurrence: jobRecurrence,
        muteAlerts: jobMuteAlerts,
        prePostCheck: jobPrePostCheck,
        windowMinutes: jobWindowMin,
        autoBackupBefore: jobType === 'cli_script_mass' ? jobAutoBackup : undefined,
        saveStartup: jobType === 'cli_script_mass' ? jobSaveStartup : undefined,
        runImmediately
      });
      setJobTitle('');
      setJobSerial('');
      setMsg({
        ok: true,
        text: runImmediately
          ? `Manutenção executada: ${res.job?.resultSummary || res.job?.status || 'concluída'}`
          : 'Janela de manutenção agendada com sucesso.'
      });
      await loadAll();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Falha ao programar manutenção.' });
    } finally {
      setJobBusy(false);
    }
  };

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitMaintenance(false);
  };

  const handleRunJobNow = async (id: string) => {
    setJobBusy(true);
    setMsg(null);
    try {
      const res = await api.runMaintenanceNow(id);
      setMsg({ ok: res.ok, text: res.job?.resultSummary || 'Manutenção executada.' });
      await loadAll();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Falha ao executar manutenção.' });
    } finally {
      setJobBusy(false);
    }
  };

  const handleCancelJob = async (id: string) => {
    try {
      await api.cancelMaintenanceJob(id);
      setMsg({ ok: true, text: 'Agendamento cancelado.' });
      await loadAll();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Falha ao cancelar.' });
    }
  };

  const downloadReport = (kind: 'optical' | 'unconfigured' | 'drops' | 'macs' | 'executive', ext: 'csv' | 'html') => {
    const url = api.getReportUrl(kind, ext, {
      oltId: repOltId || undefined,
      iface: repIface.trim() || undefined,
      status: repStatus || undefined
    });
    const prefixMap: Record<typeof kind, string> = {
      optical: 'ParksNM_Relatorio_Optico',
      unconfigured: 'ParksNM_ONUs_Nao_Provisionadas',
      drops: 'ParksNM_Relatorio_Quedas',
      macs: 'ParksNM_Tabela_MACs',
      executive: 'ParksNM_Resumo_Executivo'
    };
    void fetchAndSaveToDownloads(url, prefixMap[kind], undefined, ext);
  };

  return (
    <div className="h-full flex flex-col bg-[#07080a] text-zinc-100 overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 bg-[#09090b] border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5">
          <Bell className="w-4 h-4 text-[var(--pnm-accent)]" />
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-100">
              Centro Operacional — Alarmes, Quedas Massivas &amp; Relatórios
            </h2>
            <div className="flex flex-wrap items-center gap-2 mt-0.5">
              <p className="text-[11px] text-zinc-500">
                Monitoramento coerente de incidentes, histórico de quedas, manutenções e relatórios CSV/HTML.
              </p>
              <FreshnessBadge timestamp={lastUpdatedAt} label="Atualizado" compact />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="flex items-center gap-1 bg-black p-0.5 rounded-lg border border-zinc-800 text-xs">
            <button
              type="button"
              onClick={() => setSubTab('alarms')}
              className={`px-2.5 py-1 rounded flex items-center gap-1.5 ${
                subTab === 'alarms' ? 'bg-zinc-800 text-white font-semibold' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Bell className="w-3.5 h-3.5" /> Alarmes ({alarms.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('incidents')}
              className={`px-2.5 py-1 rounded flex items-center gap-1.5 ${
                subTab === 'incidents' ? 'bg-zinc-800 text-white font-semibold' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" /> Quedas &amp; Massivos ({incidents.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('maintenance')}
              className={`px-2.5 py-1 rounded flex items-center gap-1.5 ${
                subTab === 'maintenance' ? 'bg-zinc-800 text-white font-semibold' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <CalendarClock className="w-3.5 h-3.5" /> Manutenções ({jobs.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('reports')}
              className={`px-2.5 py-1 rounded flex items-center gap-1.5 ${
                subTab === 'reports' ? 'bg-zinc-800 text-white font-semibold' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" /> Relatórios CSV / HTML
            </button>
            <button
              type="button"
              onClick={() => setSubTab('notes')}
              className={`px-2.5 py-1 rounded flex items-center gap-1.5 ${
                subTab === 'notes' ? 'bg-zinc-800 text-white font-semibold' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <FileText className="w-3.5 h-3.5 text-amber-400" /> Notas Manuais &amp; Exceções ({manualNotes.length})
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-200 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Atualizar</span>
          </button>
        </div>
      </div>

      {msg && (
        <div
          className={`mx-4 mt-3 px-3 py-2 rounded-lg border text-xs flex items-center justify-between ${
            msg.ok
              ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-200'
              : 'bg-rose-950/35 border-rose-500/40 text-rose-200'
          }`}
        >
          <span>{msg.text}</span>
          <button type="button" onClick={() => setMsg(null)} className="text-[11px] opacity-75 hover:opacity-100">
            Fechar
          </button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {subTab === 'alarms' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-[#09090b] border border-zinc-800 rounded-xl p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={alarmSeverity}
                  onChange={(e) => setAlarmSeverity(e.target.value)}
                  className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-zinc-200"
                >
                  <option value="">Todas severidades</option>
                  <option value="critical">Crítico</option>
                  <option value="warn">Atenção</option>
                  <option value="info">Informativo</option>
                </select>
                <select
                  value={alarmOltId}
                  onChange={(e) => setAlarmOltId(e.target.value)}
                  className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-zinc-200"
                >
                  <option value="">Todas OLTs</option>
                  {olts.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
                {muted.length > 0 && (
                  <span className="px-2 py-1 rounded bg-amber-950/35 border border-amber-700/50 text-[11px] text-amber-200 font-mono">
                    {muted.length} alvo(s) silenciado(s)
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    void fetchAndSaveToDownloads(
                      api.getAlarmsCsvUrl({
                        severity: alarmSeverity || undefined,
                        oltId: alarmOltId || undefined
                      }),
                      'ParksNM_Alarmes',
                      undefined,
                      'csv'
                    )
                  }
                  className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-400" /> Exportar Alarmes CSV
                </button>
                {canManageMaintenance && (
                  <button
                    type="button"
                    onClick={() => void handleTestDispatch()}
                    className="px-3 py-1.5 rounded-lg bg-[var(--pnm-accent)] hover:brightness-110 text-[var(--pnm-accent-fg)] font-semibold flex items-center gap-1.5"
                  >
                    <Send className="w-3.5 h-3.5" /> Testar Telegram/Webhook
                  </button>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-[#09090b] overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-black text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
                  <tr>
                    <th className="py-2 px-3">Horário</th>
                    <th className="py-2 px-2">Severidade</th>
                    <th className="py-2 px-2">OLT / Interface</th>
                    <th className="py-2 px-2">Mensagem</th>
                    <th className="py-2 px-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900">
                  {alarms.map((a) => {
                    const isMuted = muted.some((m) => m.targetKey === a.targetKey);
                    return (
                      <tr key={a.id} className="hover:bg-zinc-900/40">
                        <td className="py-2 px-3 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                          {new Date(a.ts).toLocaleString('pt-BR')}
                        </td>
                        <td className="py-2 px-2">
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${
                              a.severity === 'critical'
                                ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                                : a.severity === 'warn'
                                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                            }`}
                          >
                            {a.severity}
                          </span>
                        </td>
                        <td className="py-2 px-2 font-mono text-[11px] text-zinc-200 whitespace-nowrap">
                          {a.oltName || a.oltId || '-'} {a.iface ? `• ${a.iface}` : ''}
                        </td>
                        <td className="py-2 px-2 text-zinc-300">{a.message}</td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          {isMuted ? (
                            <button
                              type="button"
                              onClick={() => void handleMute(a.targetKey, 0)}
                              className="px-2 py-0.5 rounded bg-emerald-950/40 border border-emerald-700/50 text-[11px] text-emerald-200"
                            >
                              Reativar
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleMute(a.targetKey, 60)}
                              className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-300 inline-flex items-center gap-1"
                            >
                              <BellOff className="w-3 h-3" /> Silenciar 1h
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {alarms.length === 0 && !loading && (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-zinc-500">
                        Nenhum alarme registrado até o momento.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {subTab === 'incidents' && (
          <div className="space-y-4">
            {/* Resumo KPIs do Servidor */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 text-xs">
              <div className="p-3 rounded-xl bg-[#09090b] border border-zinc-800">
                <div className="text-[10px] uppercase text-zinc-500">Massivos Ativos Agora</div>
                <div className={`text-lg font-bold font-mono mt-0.5 ${(analyticsSummary?.activeMassCount || 0) > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                  {analyticsSummary?.activeMassCount ?? 0}
                </div>
                <div className="text-[10px] text-zinc-500">
                  {analyticsSummary?.activeIncidentsCount ?? 0} inc. • {analyticsSummary?.activeBurstsCount ?? 0} rajada(s)
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#09090b] border border-zinc-800">
                <div className="text-[10px] uppercase text-zinc-500">Massivos Confirmados (3m • p&lt;10⁻⁵)</div>
                <div className="text-lg font-bold font-mono text-amber-300 mt-0.5">
                  {detectedBursts.length}
                </div>
                <div className="text-[10px] text-zinc-500">{incidents.length} incidente(s) formal(is)</div>
              </div>
              <div className="p-3 rounded-xl bg-[#09090b] border border-zinc-800">
                <div className="text-[10px] uppercase text-zinc-500">Quedas ({windowHours}h / SQLite)</div>
                <div className="text-lg font-bold font-mono text-zinc-100 mt-0.5">
                  {analyticsSummary?.totalDropsWindow ?? dropEvents.length}
                </div>
                <div className="text-[10px] text-zinc-500">
                  Base 30d: {analyticsSummary?.sqliteDropCount ?? 0} • Offline: {analyticsSummary?.activeOfflineDropsNow ?? 0}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#09090b] border border-zinc-800">
                <div className="text-[10px] uppercase text-zinc-500">Causa Predominante</div>
                <div className="text-sm font-semibold text-sky-300 mt-1">
                  DG {analyticsSummary?.dyingGaspCount ?? 0} / LOS {analyticsSummary?.opticalLosCount ?? 0}
                </div>
                <div className="text-[10px] text-zinc-500">Elétrica vs Óptica</div>
              </div>
              <div className="p-3 rounded-xl bg-[#09090b] border border-zinc-800">
                <div className="text-[10px] uppercase text-zinc-500">MTTR (Retorno Médio)</div>
                <div className="text-lg font-bold font-mono text-emerald-300 mt-0.5">
                  {fmtDurSec(analyticsSummary?.mttrSec)}
                </div>
                <div className="text-[10px] text-zinc-500">
                  {analyticsSummary?.mttrConfirmedHumanMin != null || analyticsSummary?.mttrAutoTotalMin != null
                    ? `Conf. ${analyticsSummary?.mttrConfirmedHumanMin ?? '--'}m • Auto ${analyticsSummary?.mttrAutoTotalMin ?? '--'}m`
                    : 'Calculado no servidor'}
                </div>
              </div>
            </div>

            {/* Filtros & Controles de Correlação */}
            <div className="p-3 rounded-xl bg-[#09090b] border border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={windowHours}
                  onChange={(e) => setWindowHours(Number(e.target.value))}
                  className="bg-black border border-zinc-800 rounded-lg px-2 py-1 text-zinc-200"
                >
                  <option value={24}>Últimas 24h</option>
                  <option value={168}>Últimos 7 dias</option>
                  <option value={720}>Últimos 30 dias (SQLite)</option>
                </select>
                <select
                  value={alarmOltId}
                  onChange={(e) => setAlarmOltId(e.target.value)}
                  className="bg-black border border-zinc-800 rounded-lg px-2 py-1 text-zinc-200"
                >
                  <option value="">Todas OLTs</option>
                  {olts.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.alias ? `${o.alias} (${o.name})` : o.name}
                    </option>
                  ))}
                </select>
                <select
                  value={causeFilter}
                  onChange={(e) => setCauseFilter(e.target.value)}
                  className="bg-black border border-zinc-800 rounded-lg px-2 py-1 text-zinc-200"
                >
                  <option value="">Todas Causas</option>
                  <option value="pon_cut">Rompimento / PON</option>
                  <option value="power_outage">Energia (Dying Gasp)</option>
                  <option value="olt_down">OLT Offline</option>
                  <option value="individual_los">LOS Individual</option>
                </select>
                <input
                  type="text"
                  value={dropSerialFilter}
                  onChange={(e) => setDropSerialFilter(e.target.value)}
                  placeholder="Serial, alias ou PON..."
                  className="w-56 bg-black border border-zinc-800 rounded-lg px-2.5 py-1 font-mono text-zinc-100"
                />
                <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={incActiveOnly}
                    onChange={(e) => setIncActiveOnly(e.target.checked)}
                  />
                  <span>Somente ativos</span>
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={scanBusy}
                  onClick={() => void handleScanNow()}
                  className="px-2.5 py-1 rounded-lg bg-[var(--pnm-accent)] text-[var(--pnm-accent-fg)] font-semibold text-[11px] flex items-center gap-1 disabled:opacity-50"
                >
                  {scanBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />}
                  <span>Reanalisar no Servidor</span>
                </button>
                <button
                  type="button"
                  onClick={() => void loadAll()}
                  className="px-2.5 py-1 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-200 flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" /> Atualizar
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void fetchAndSaveToDownloads(
                      api.getOutageIncidentsCsvUrl({
                        activeOnly: incActiveOnly || undefined,
                        oltId: alarmOltId || undefined
                      }),
                      'ParksNM_Incidentes_Quedas',
                      undefined,
                      'csv'
                    )
                  }
                  className="px-2.5 py-1 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-200 flex items-center gap-1"
                >
                  <Download className="w-3 h-3 text-emerald-400" /> CSV Massivos
                </button>
              </div>
            </div>

            {/* Rajadas Massivas Detectadas Automaticamente (Base Servidor 10 min) */}
            {detectedBursts.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-amber-400" />
                  <span>Rajadas Massivas Detectadas na Base do Servidor ({detectedBursts.length})</span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {detectedBursts.slice(0, 10).map((b) => (
                    <div
                      key={b.id}
                      className={`p-3 rounded-xl border space-y-1.5 text-xs ${
                        b.active ? 'bg-rose-950/20 border-rose-500/45' : 'bg-[#09090b] border-zinc-800'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-semibold text-zinc-100">{b.title}</div>
                          <div className="font-mono text-[10px] text-zinc-400 mt-0.5">
                            {new Date(b.startedAt).toLocaleString('pt-BR')} → {new Date(b.endedAt).toLocaleTimeString('pt-BR')} •{' '}
                            <strong className="text-zinc-200">{b.affectedCount}/{b.totalPonOnus || b.affectedCount} ONUs</strong> (Em aberto: {b.openNowCount})
                            {b.mathProof?.certain && (
                              <span className="ml-2 text-emerald-400">
                                Z={b.mathProof.zScore}σ • p={Number(b.mathProof.pValue).toExponential(1)} • σt={b.mathProof.stdDevSec}s
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${b.active ? 'bg-rose-500/20 border-rose-500/50 text-rose-300' : 'bg-emerald-950/40 border-emerald-700/50 text-emerald-300'}`}>
                            {b.active ? 'ATIVO' : 'RECUPERADO'}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void copyBoletim(b.id, `=== ${b.title} ===`, [
                                `Início: ${new Date(b.startedAt).toLocaleString('pt-BR')} | ONUs afetadas: ${b.affectedCount}`,
                                `Evidência: Dying Gasp=${b.dyingGaspCount} | LOS Óptico=${b.opticalLosCount}`,
                                `ONUs: ${(b.affectedOnus || []).slice(0, 12).map((u: any) => `${u.serial}${u.clientName ? ` (${u.clientName})` : u.alias ? ` (${u.alias})` : ''}`).join(', ')}`
                              ])
                            }
                            className="px-2 py-0.5 rounded bg-black border border-zinc-700 text-[10px] text-zinc-300 hover:text-white flex items-center gap-1"
                          >
                            {copiedId === b.id ? <CheckCircle2 className="w-3 h-3 text-emerald-400" /> : <Clipboard className="w-3 h-3" />}
                            {copiedId === b.id ? 'Copiado' : 'Boletim'}
                          </button>
                        </div>
                      </div>
                      <div className="text-[10px] font-mono text-zinc-400 flex flex-wrap gap-1.5">
                        {(b.affectedOnus || []).slice(0, 5).map((u: any, i: number) => (
                          <span key={i} className="px-1.5 py-0.5 rounded bg-black border border-zinc-800">
                            {u.clientName || u.alias || u.serial}
                          </span>
                        ))}
                        {(b.affectedOnus || []).length > 5 && (
                          <span className="text-zinc-500">+{b.affectedOnus.length - 5} ONU(s)</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Quedas Massivas Formais & Correlação Coerente */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-rose-400" />
                  <span>
                    Incidentes Massivos em 2 Camadas ({incidents.filter((i) => tierFilter === 'all' || (i.tier || 'confirmed') === tierFilter).length})
                  </span>
                </div>
                <div className="pnm-toolbar">
                  {(['all', 'confirmed', 'possible'] as const).map((tf) => (
                    <button
                      key={tf}
                      type="button"
                      onClick={() => setTierFilter(tf)}
                      className={`pnm-ctrl-sm border ${
                        tierFilter === tf
                          ? 'bg-zinc-800 border-[var(--pnm-accent-border)] text-white font-semibold'
                          : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {tf === 'all' ? 'Todas' : tf === 'confirmed' ? 'Confirmadas' : 'Possíveis'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="text-[11px] text-zinc-500">
                ONUs inativas crônicas (offline há &gt;7d no SQLite) ou marcadas em exceção manual são excluídas automaticamente para zerar falsos positivos antigos.
              </div>

              <div className="rounded-xl bg-[#09090b] border border-zinc-800 overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-zinc-800 text-[10px] uppercase text-zinc-500">
                    <tr>
                      <th className="py-2 px-3">Início / Duração</th>
                      <th className="py-2 px-2">Camada &amp; Causa</th>
                      <th className="py-2 px-2">OLT / CTO / Escopo</th>
                      <th className="py-2 px-2">Impacto</th>
                      <th className="py-2 px-2">Diagnóstico &amp; Impacto SQL</th>
                      <th className="py-2 px-3 text-right">Estado / Boletim</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900">
                    {incidents
                      .filter((inc: any) => tierFilter === 'all' || (inc.tier || 'confirmed') === tierFilter)
                      .map((inc: any) => (
                      <tr key={inc.id} className="hover:bg-zinc-900/40">
                        <td className="py-2 px-3 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                          <div>{new Date(inc.startedAt).toLocaleString('pt-BR')}</div>
                          <div className="text-[10px] text-zinc-500">
                            Duração: {fmtDurSec(inc.durationSec)}
                          </div>
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap space-y-1">
                          <div className="flex items-center gap-1">
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase font-bold ${
                                inc.tier === 'possible'
                                  ? 'bg-amber-950/60 border-amber-500/50 text-amber-300'
                                  : inc.autoConfirmed || inc.confirmSource === 'auto_historical'
                                  ? 'bg-cyan-950/70 border-cyan-500/50 text-cyan-300'
                                  : 'bg-rose-950/60 border-rose-500/50 text-rose-300'
                              }`}
                            >
                              {inc.tier === 'possible'
                                ? 'Possível'
                                : inc.autoConfirmed || inc.confirmSource === 'auto_historical'
                                ? `Auto-Confirmada (${Math.round(Number(inc.autoConfirmEvidence?.historySpanDays || inc.evidence?.historySpanDays || 7))}d)`
                                : 'Confirmada (Manual)'}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${
                                inc.severity === 'critical'
                                  ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                                  : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                              }`}
                            >
                              {KIND_LABELS[inc.kind] || inc.kind}
                            </span>
                          </div>
                          <div className="text-[10px] font-mono text-zinc-500">
                            Confiança: {Math.round(Number(inc.causeConfidence || 0.7) * 100)}%
                          </div>
                          {inc.autoConfirmEvidence && (
                            <div className="text-[9px] font-mono text-cyan-300/90">
                              Hist. {inc.autoConfirmEvidence.historySpanDays}d • {inc.autoConfirmEvidence.roundsConfirmed} rodadas
                              {typeof inc.autoConfirmEvidence.zScore === 'number' && inc.autoConfirmEvidence.zScore > 0
                                ? ` • Z=${inc.autoConfirmEvidence.zScore.toFixed(1)}`
                                : ''}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2 font-mono text-[11px] text-zinc-200 whitespace-nowrap">
                          <div>{inc.oltAlias || inc.oltName || inc.originGroup || inc.oltId || '-'}</div>
                          <div className="text-[10px] text-zinc-400">
                            {inc.iface || ''}{inc.cto ? ` • CTO ${inc.cto}` : ''}
                          </div>
                        </td>
                        <td className="py-2 px-2 font-mono text-[11px] text-zinc-200 whitespace-nowrap">
                          {inc.affectedCount}/{inc.totalOnus || '--'}
                          {typeof inc.dropRatio === 'number' && inc.dropRatio > 0
                            ? ` (${Math.round(inc.dropRatio * 100)}%)`
                            : ''}
                        </td>
                        <td className="py-2 px-2 text-zinc-300">
                          <div className="font-medium text-zinc-100">{inc.title}</div>
                          {inc.detail && <div className="text-[11px] text-zinc-400">{inc.detail}</div>}
                          {Array.isArray(inc.affectedClients) && inc.affectedClients.length > 0 && (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {inc.affectedClients.slice(0, 4).map((c: any, ci: number) => (
                                <span
                                  key={ci}
                                  className="px-1.5 py-0.5 rounded bg-black border border-zinc-800 text-[10px] font-mono text-zinc-300"
                                >
                                  {c.clientName || c.alias || c.serial}{c.cto ? ` (${c.cto})` : ''}
                                </span>
                              ))}
                              {inc.affectedClients.length > 4 && (
                                <span className="text-[10px] text-zinc-500">+{inc.affectedClients.length - 4} clientes</span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap font-mono text-[11px] space-x-1.5">
                          {inc.resolvedAt ? (
                            <span className="text-emerald-400">Resolvido</span>
                          ) : (
                            <>
                              <span
                                className={
                                  inc.manuallyConfirmed
                                    ? 'text-rose-400 font-semibold'
                                    : inc.autoConfirmed || inc.confirmSource === 'auto_historical'
                                    ? 'text-cyan-300 font-semibold'
                                    : 'text-amber-300 font-semibold'
                                }
                              >
                                {inc.manuallyConfirmed
                                  ? 'Manual'
                                  : inc.autoConfirmed || inc.confirmSource === 'auto_historical'
                                  ? 'Auto (≥7d)'
                                  : 'Aguardando'}
                              </span>
                              {canManageMaintenance && !inc.manuallyConfirmed && !inc.autoConfirmed && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await api.confirmOutageIncident(inc.id);
                                    setMsg({ ok: true, text: `Massiva confirmada manualmente (${inc.oltName || inc.oltId}).` });
                                    await loadAll();
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-rose-950/60 border border-rose-500/60 text-[10px] text-rose-200 hover:bg-rose-900/70"
                                >
                                  Confirmar
                                </button>
                              )}
                              {canManageMaintenance && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await api.dismissOutageIncident(inc.id);
                                    setMsg({ ok: true, text: `Incidente descartado (${inc.oltName || inc.oltId}).` });
                                    await loadAll();
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-[10px] text-zinc-300 hover:text-white"
                                >
                                  Descartar
                                </button>
                              )}
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              void copyBoletim(inc.id, `=== ${inc.title} ===`, [
                                `Camada: ${
                                  inc.tier === 'possible'
                                    ? 'Possível Massiva'
                                    : inc.autoConfirmed || inc.confirmSource === 'auto_historical'
                                    ? 'Massiva Auto-Confirmada (Histórico ≥7d)'
                                    : 'Massiva Confirmada (Manual)'
                                } | Tipo: ${KIND_LABELS[inc.kind] || inc.kind}`,
                                `Escopo: ${inc.oltAlias || inc.oltName || ''} ${inc.iface || ''} ${inc.cto ? `CTO ${inc.cto}` : ''} | Impacto: ${inc.affectedCount}/${inc.totalOnus || '--'}`,
                                `Detalhe: ${inc.detail || '--'}`,
                                ...(Array.isArray(inc.affectedClients) && inc.affectedClients.length > 0
                                  ? [
                                      'Clientes Voalle:',
                                      ...inc.affectedClients.slice(0, 10).map((c: any) => `- ${c.clientName || c.alias || c.serial} [${c.serial}]`)
                                    ]
                                  : [])
                              ])
                            }
                            className="px-1.5 py-0.5 rounded bg-black border border-zinc-700 text-[10px] text-zinc-300 hover:text-white"
                          >
                            {copiedId === inc.id ? 'Copiado' : 'Copiar'}
                          </button>
                        </td>
                      </tr>
                    ))}
                    {incidents.length === 0 && !loading && (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-zinc-500">
                          Nenhum incidente massivo formal no período — clique em "Reanalisar no Servidor" ou veja as rajadas detectadas.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Rankings Baseados no Servidor (PONs Instáveis & ONUs Reincidentes) */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-xl bg-[#09090b] border border-zinc-800 overflow-hidden">
                <div className="px-3 py-2 border-b border-zinc-800 text-xs font-semibold text-zinc-200 flex items-center justify-between">
                  <span>Top PONs Mais Instáveis ({windowHours}h)</span>
                  <span className="text-[10px] font-mono text-zinc-500">{topUnstablePons.length} PON(s)</span>
                </div>
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-zinc-800 text-[10px] uppercase text-zinc-500">
                    <tr>
                      <th className="py-1.5 px-3">OLT • PON</th>
                      <th className="py-1.5 px-2">Quedas</th>
                      <th className="py-1.5 px-2">ONUs</th>
                      <th className="py-1.5 px-3 text-right">Agora</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900">
                    {topUnstablePons.map((p, idx) => (
                      <tr key={idx} className="hover:bg-zinc-900/40 font-mono text-[11px]">
                        <td className="py-1.5 px-3 text-zinc-200">{p.oltAlias || p.oltName} • {p.iface}</td>
                        <td className="py-1.5 px-2 text-amber-300 font-semibold">{p.totalDrops}</td>
                        <td className="py-1.5 px-2 text-zinc-300">{p.uniqueOnus}</td>
                        <td className="py-1.5 px-3 text-right text-zinc-400">
                          {p.ponTotNow != null ? `${p.ponActNow}/${p.ponTotNow} ativas` : `${p.activeOfflineNow} off`}
                        </td>
                      </tr>
                    ))}
                    {topUnstablePons.length === 0 && (
                      <tr><td colSpan={4} className="py-4 text-center text-zinc-500 font-sans">Sem quedas na janela.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="rounded-xl bg-[#09090b] border border-zinc-800 overflow-hidden">
                <div className="px-3 py-2 border-b border-zinc-800 text-xs font-semibold text-zinc-200 flex items-center justify-between">
                  <span>Top ONUs Reincidentes (Flapping)</span>
                  <span className="text-[10px] font-mono text-zinc-500">{topFlappingOnus.length} ONU(s)</span>
                </div>
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-zinc-800 text-[10px] uppercase text-zinc-500">
                    <tr>
                      <th className="py-1.5 px-3">ONU / Alias</th>
                      <th className="py-1.5 px-2">OLT • PON</th>
                      <th className="py-1.5 px-2">Quedas</th>
                      <th className="py-1.5 px-3 text-right">Ação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900">
                    {topFlappingOnus.map((u, idx) => (
                      <tr key={idx} className="hover:bg-zinc-900/40 text-[11px]">
                        <td className="py-1.5 px-3">
                          <div className="text-zinc-100 font-medium truncate max-w-[180px]">{u.clientName || u.alias || u.serial}</div>
                          <div className="font-mono text-[10px] text-zinc-500">{u.serial} • Downtime {fmtDurSec(u.totalDowntimeSec)}</div>
                        </td>
                        <td className="py-1.5 px-2 font-mono text-zinc-300">{u.oltAlias || u.oltName} • {u.iface}</td>
                        <td className="py-1.5 px-2 font-mono">
                          <span className="text-rose-300 font-semibold">{u.dropCount}x</span>
                          {u.openNow && <span className="ml-1 text-[9px] text-rose-400">OFF</span>}
                        </td>
                        <td className="py-1.5 px-3 text-right">
                          {onInspectOnu && u.oltId && u.iface && (
                            <button
                              type="button"
                              onClick={() => onInspectOnu(u.oltId, u.iface, u.serial)}
                              className="px-2 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-[10px] text-sky-200"
                            >
                              Inspecionar
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {topFlappingOnus.length === 0 && (
                      <tr><td colSpan={4} className="py-4 text-center text-zinc-500">Nenhuma ONU reincidente no período.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Histórico Multi-Evento de Quedas por ONU (Base Servidor) */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-zinc-200">
                  Histórico Detalhado de Quedas (Servidor SQLite 30 dias • exibindo {dropEvents.length})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void fetchAndSaveToDownloads(
                      api.getOnuDropsCsvUrl({ oltId: alarmOltId || undefined }),
                      'ParksNM_Quedas_ONUs',
                      undefined,
                      'csv'
                    )
                  }
                  className="px-2.5 py-1 rounded bg-[#09090b] hover:bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-200 flex items-center gap-1"
                >
                  <Download className="w-3 h-3 text-emerald-400" /> Exportar Quedas CSV
                </button>
              </div>

              <div className="rounded-xl bg-[#09090b] border border-zinc-800 overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-zinc-800 text-[10px] uppercase text-zinc-500">
                    <tr>
                      <th className="py-2 px-3">Queda / Recuperação</th>
                      <th className="py-2 px-2">OLT • PON</th>
                      <th className="py-2 px-2">ONU / Alias</th>
                      <th className="py-2 px-2">Causa Provável</th>
                      <th className="py-2 px-2">RX Ant.</th>
                      <th className="py-2 px-3 text-right">Ação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900">
                    {dropEvents.map((ev, idx) => (
                      <tr key={ev.id || `${ev.serial}-${ev.droppedAt}-${idx}`} className="hover:bg-zinc-900/40">
                        <td className="py-1.5 px-3 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                          <div>{ev.droppedAt ? new Date(ev.droppedAt).toLocaleString('pt-BR') : '--'}</div>
                          {ev.recoveredAt ? (
                            <div className="text-[10px] text-emerald-400">
                              Voltou: {new Date(ev.recoveredAt).toLocaleTimeString('pt-BR')} ({fmtDurSec(ev.durationSec)})
                            </div>
                          ) : (
                            <div className="text-[10px] text-rose-400">Offline no momento</div>
                          )}
                        </td>
                        <td className="py-1.5 px-2 font-mono text-[11px] text-zinc-300 whitespace-nowrap">
                          {ev.oltAlias || ev.oltName || ev.oltId || '-'} • {ev.iface || '-'}
                        </td>
                        <td className="py-1.5 px-2">
                          <div className="text-zinc-100 font-medium">
                            {ev.clientName ? `${ev.clientName} (${ev.alias || ev.serial})` : ev.alias || ev.serial}
                          </div>
                          <div className="font-mono text-[10px] text-zinc-500">
                            {ev.serial}{ev.pppoe ? ` • PPPoE: ${ev.pppoe}` : ''}
                          </div>
                        </td>
                        <td className="py-1.5 px-2 font-mono text-[11px] text-amber-300">
                          {ev.deactivationReason || ev.rootCause || 'offline'}
                        </td>
                        <td className="py-1.5 px-2 font-mono text-[11px] text-zinc-300">
                          {ev.prevRxDbm != null ? `${Number(ev.prevRxDbm).toFixed(1)} dBm` : '--'}
                        </td>
                        <td className="py-1.5 px-3 text-right whitespace-nowrap">
                          {onInspectOnu && ev.oltId && ev.iface ? (
                            <button
                              type="button"
                              onClick={() => onInspectOnu(ev.oltId, ev.iface, ev.serial)}
                              className="px-2 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-[10px] text-sky-200"
                            >
                              Inspecionar
                            </button>
                          ) : (
                            <span className="font-mono text-[10px] text-zinc-500">{ev.incidentId || 'individual'}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {dropEvents.length === 0 && !loading && (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-zinc-500">
                          Nenhum evento de queda registrado para o filtro atual.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {subTab === 'maintenance' && (
          <div className="space-y-4">
            {mutedScopes.length > 0 && (
              <div className="px-3.5 py-2 rounded-xl border border-sky-500/40 bg-sky-950/20 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-sky-200">
                  <BellOff className="w-4 h-4 shrink-0" />
                  <span>
                    <strong>{mutedScopes.length} janela(s) com silenciamento automático ativo</strong> — alertas e falsos alarmes de massiva suprimidos durante execução NOC.
                  </span>
                </div>
              </div>
            )}

            {/* Biblioteca de Scripts NOC (Templates Reutilizáveis c/ Variáveis) */}
            {canManageMaintenance && (
              <div className="p-4 rounded-xl bg-[#09090b] border border-zinc-800 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
                    <Code className="w-4 h-4 text-[var(--pnm-accent)]" />
                    <span>Biblioteca de Scripts NOC ({nocScripts.length})</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setScriptEditorOpen((v) => !v)}
                    className="pnm-btn pnm-ctrl-sm"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{scriptEditorOpen ? 'Fechar Editor' : 'Novo Script NOC'}</span>
                  </button>
                </div>

                {scriptEditorOpen && (
                  <div className="p-3 rounded-lg bg-black border border-zinc-800 space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={scriptDraftName}
                        onChange={(e) => setScriptDraftName(e.target.value)}
                        placeholder="Nome do script (ex: Reset PON + Clean)"
                        className="sm:col-span-2 h-8 bg-[#09090b] border border-zinc-800 rounded px-2.5 text-zinc-100"
                      />
                      <select
                        value={scriptDraftCategory}
                        onChange={(e) => setScriptDraftCategory(e.target.value)}
                        className="h-8 bg-[#09090b] border border-zinc-800 rounded px-2.5 text-zinc-100"
                      >
                        <option value="diagnostico">Diagnóstico</option>
                        <option value="recuperacao">Recuperação</option>
                        <option value="configuracao">Configuração</option>
                        <option value="manutencao">Manutenção</option>
                      </select>
                    </div>
                    <textarea
                      rows={3}
                      value={scriptDraftCommands}
                      onChange={(e) => setScriptDraftCommands(e.target.value)}
                      placeholder={'Variáveis suportadas: {iface}, {vlan}, {serial}, {alias}\nEx: show gpon onu {iface} summary'}
                      className="w-full bg-[#09090b] border border-zinc-800 rounded p-2 font-mono text-[11px] text-zinc-100"
                    />
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-2 items-center">
                <input
                  type="text"
                  value={noteCtoCaixa}
                  onChange={(e) => setNoteCtoCaixa(e.target.value)}
                  placeholder="CTO / Caixa (opcional)"
                  className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100 font-mono"
                />
                <label className="flex items-center gap-1.5 text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={noteVip}
                    onChange={(e) => setNoteVip(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  <span>Cliente VIP / Prioritário</span>
                </label>
                {canManageMaintenance && (
                  <label className="flex items-center gap-1.5 text-amber-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={noteIgnoreMassiva}
                      onChange={(e) => setNoteIgnoreMassiva(e.target.checked)}
                      className="accent-amber-500"
                    />
                    <span>Ignorar em Massivas</span>
                  </label>
                )}
              </div>
              <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const r = await api.saveNocScript({
                              name: scriptDraftName,
                              category: scriptDraftCategory,
                              commandsText: scriptDraftCommands
                            });
                            setScriptDraftName('');
                            setScriptEditorOpen(false);
                            setMsg({ ok: true, text: `Script NOC "${r.script.name}" salvo no servidor SQLite.` });
                            await loadAll();
                          } catch (err) {
                            setMsg({ ok: false, text: err instanceof Error ? err.message : 'Erro ao salvar script.' });
                          }
                        }}
                        className="pnm-btn-primary pnm-ctrl-sm"
                      >
                        Salvar Script na Biblioteca
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  {nocScripts.map((sc) => {
                    const selected = selectedScriptId === sc.id;
                    return (
                      <div
                        key={sc.id}
                        className={`p-2.5 rounded-lg border flex flex-col justify-between gap-2 ${
                          selected ? 'bg-[var(--pnm-accent-soft)] border-[var(--pnm-accent-border)]' : 'bg-black/60 border-zinc-800'
                        }`}
                      >
                        <div className="space-y-1">
                          <div className="flex items-start justify-between gap-1.5">
                            <span className="font-semibold text-zinc-100 leading-snug">{sc.name}</span>
                            <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 font-mono text-[9px] uppercase text-zinc-400 shrink-0">
                              {sc.category}
                            </span>
                          </div>
                          <div className="font-mono text-[10px] text-zinc-400 line-clamp-2">
                            {sc.commands.join(' ; ')}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setJobType('cli_script_mass');
                              setSelectedScriptId(sc.id);
                              setJobCommandsText(sc.commands.join('\n'));
                              if (!jobTitle.trim()) setJobTitle(sc.name);
                              setScriptPreview(null);
                            }}
                            className="pnm-btn pnm-ctrl-sm"
                          >
                            <Play className="w-3 h-3" /> Carregar
                          </button>
                          {!sc.builtIn && (
                            <button
                              type="button"
                              onClick={async () => {
                                await api.deleteNocScript(sc.id);
                                if (selectedScriptId === sc.id) setSelectedScriptId('');
                                await loadAll();
                              }}
                              className="p-1 text-zinc-500 hover:text-rose-400"
                              title="Excluir script"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {canManageMaintenance && (
              <form
                onSubmit={handleCreateJob}
                className="p-4 rounded-xl bg-[#09090b] border border-zinc-800 space-y-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-zinc-100 flex items-center gap-1.5">
                    <Plus className="w-4 h-4 text-[#e07a3f]" /> Nova Janela de Manutenção NOC
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void fetchAndSaveToDownloads(api.getMaintenanceCsvUrl(), 'ParksNM_Manutencoes', undefined, 'csv')
                    }
                    className="pnm-btn pnm-ctrl-sm"
                  >
                    <Download className="w-3 h-3 text-emerald-400" /> Exportar Manutenções CSV
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-5 gap-2.5">
                  <div>
                    <label className="text-[11px] text-zinc-400">Tipo de Execução</label>
                    <select
                      value={jobType}
                      onChange={(e) => setJobType(e.target.value as any)}
                      className="w-full mt-1 h-8 bg-black border border-zinc-800 rounded px-2.5 text-zinc-100"
                    >
                      <option value="cli_script_mass">Script / Comandos CLI em Massa</option>
                      <option value="olt_backup">Backup running-config OLT(s)</option>
                      <option value="deduplicate_active_mass">Desduplicar Todas (Manter Ativas)</option>
                      <option value="onu_reboot">Reiniciar ONU(s) em Massa</option>
                      <option value="presets_bulk">Sincronizar Catálogo Padrão</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] text-zinc-400">OLT Principal / Alvo</label>
                    <select
                      value={jobOltId}
                      onChange={(e) => setJobOltId(e.target.value)}
                      className="w-full mt-1 h-8 bg-black border border-zinc-800 rounded px-2.5 text-zinc-100"
                    >
                      <option value="">Todas as OLTs ({olts.length})</option>
                      {olts.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name} ({o.host})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] text-zinc-400">Data/Hora Execução</label>
                    <input
                      type="datetime-local"
                      value={jobWhen}
                      onChange={(e) => setJobWhen(e.target.value)}
                      className="w-full mt-1 h-8 bg-black border border-zinc-800 rounded px-2 text-zinc-100 font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-zinc-400">Recorrência</label>
                    <select
                      value={jobRecurrence}
                      onChange={(e) => setJobRecurrence(e.target.value as any)}
                      className="w-full mt-1 h-8 bg-black border border-zinc-800 rounded px-2 text-zinc-100"
                    >
                      <option value="once">Única</option>
                      <option value="daily">Diária (+24h)</option>
                      <option value="weekly">Semanal (+7d)</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] text-zinc-400">Descrição / Título</label>
                    <input
                      type="text"
                      value={jobTitle}
                      onChange={(e) => setJobTitle(e.target.value)}
                      placeholder="Ex: Janela madrugada PON 1/2"
                      className="w-full mt-1 h-8 bg-black border border-zinc-800 rounded px-2.5 text-zinc-100"
                    />
                  </div>
                </div>

                {/* Seleção múltipla de OLTs */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span>
                      OLTs Alvo ({jobOltIds.length === 0 ? 'Usa seletor acima / Todas' : `${jobOltIds.length} selecionada(s)`})
                    </span>
                    {jobOltIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setJobOltIds([])}
                        className="text-[10px] text-sky-400 hover:text-sky-300"
                      >
                        Limpar seleção (usar Todas)
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {olts.map((o) => {
                      const checked = jobOltIds.includes(o.id);
                      return (
                        <button
                          key={o.id}
                          type="button"
                          onClick={() =>
                            setJobOltIds((prev) =>
                              prev.includes(o.id) ? prev.filter((id) => id !== o.id) : [...prev, o.id]
                            )
                          }
                          className={`px-2 py-0.5 rounded border text-[10px] font-mono transition ${
                            checked
                              ? 'bg-[#e07a3f]/20 border-[#e07a3f]/60 text-zinc-100 font-semibold'
                              : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {o.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {jobType === 'onu_reboot' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      value={jobIface}
                      onChange={(e) => setJobIface(e.target.value)}
                      placeholder="Interface (opcional, ex: gpon1/2)"
                      className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-zinc-100"
                    />
                    <input
                      type="text"
                      value={jobSerial}
                      onChange={(e) => setJobSerial(e.target.value)}
                      placeholder="Seriais separados por vírgula (ex: prks00b89a2b, prks...)"
                      className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-zinc-100"
                    />
                  </div>
                )}

                {jobType === 'cli_script_mass' && (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <input
                        type="text"
                        value={jobIface}
                        onChange={(e) => setJobIface(e.target.value)}
                        placeholder="{iface} ex: gpon1/1"
                        className="h-8 bg-black border border-zinc-800 rounded px-2.5 font-mono text-zinc-100"
                      />
                      <input
                        type="text"
                        value={varVlan}
                        onChange={(e) => setVarVlan(e.target.value)}
                        placeholder="{vlan} opcional"
                        className="h-8 bg-black border border-zinc-800 rounded px-2.5 font-mono text-zinc-100"
                      />
                      <input
                        type="text"
                        value={jobSerial}
                        onChange={(e) => setJobSerial(e.target.value)}
                        placeholder="{serial} opcional"
                        className="h-8 bg-black border border-zinc-800 rounded px-2.5 font-mono text-zinc-100"
                      />
                      <input
                        type="text"
                        value={varAlias}
                        onChange={(e) => setVarAlias(e.target.value)}
                        placeholder="{alias} opcional"
                        className="h-8 bg-black border border-zinc-800 rounded px-2.5 font-mono text-zinc-100"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-[11px] text-zinc-400">
                        Comandos CLI Parks (1 por linha — variáveis {'{iface}'}, {'{vlan}'}, {'{serial}'}, {'{alias}'})
                      </label>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const prev = await api.previewNocScript({
                              commands: jobCommandsText.split(/\r?\n/).map((c) => c.trim()).filter(Boolean),
                              variables: {
                                iface: jobIface.trim(),
                                vlan: varVlan.trim(),
                                serial: jobSerial.trim(),
                                alias: varAlias.trim()
                              }
                            });
                            setScriptPreview(prev);
                          } catch (err) {
                            setMsg({ ok: false, text: err instanceof Error ? err.message : 'Erro no preview.' });
                          }
                        }}
                        className="pnm-btn pnm-ctrl-sm"
                      >
                        <Search className="w-3 h-3" /> Validar &amp; Pré-visualizar Risco
                      </button>
                    </div>
                    <textarea
                      rows={4}
                      value={jobCommandsText}
                      onChange={(e) => setJobCommandsText(e.target.value)}
                      placeholder={'show gpon onu {iface} summary\nshow interface {iface} transceiver'}
                      className="w-full bg-black border border-zinc-800 rounded-lg p-2.5 font-mono text-[11px] text-zinc-100"
                    />
                    {scriptPreview && (
                      <div className="p-2.5 rounded-lg bg-black border border-zinc-700 space-y-1 text-[11px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-zinc-200">
                            Preview Resolvido ({scriptPreview.commands.length} cmd)
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded border font-mono text-[10px] uppercase ${
                              scriptPreview.risk?.riskLevel === 'high'
                                ? 'bg-rose-950/60 border-rose-600/60 text-rose-300'
                                : scriptPreview.risk?.riskLevel === 'moderate'
                                ? 'bg-amber-950/60 border-amber-600/60 text-amber-300'
                                : 'bg-emerald-950/60 border-emerald-600/60 text-emerald-300'
                            }`}
                          >
                            Risco: {scriptPreview.risk?.riskLevel || 'safe'}
                          </span>
                        </div>
                        {scriptPreview.missingVars.length > 0 && (
                          <div className="text-amber-300">
                            Variáveis não preenchidas: {scriptPreview.missingVars.join(', ')}
                          </div>
                        )}
                        <pre className="font-mono text-[10px] text-zinc-400 whitespace-pre-wrap">
                          {scriptPreview.commands.join('\n')}
                        </pre>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-4 text-[11px] text-zinc-300">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={jobMuteAlerts}
                          onChange={(e) => setJobMuteAlerts(e.target.checked)}
                        />
                        Silenciar alertas de massiva na janela ({jobWindowMin} min)
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={jobPrePostCheck}
                          onChange={(e) => setJobPrePostCheck(e.target.checked)}
                        />
                        Comparativo Pré/Pós de ONUs ativas (Voalle)
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={jobAutoBackup}
                          onChange={(e) => setJobAutoBackup(e.target.checked)}
                        />
                        Backup prévio
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={jobSaveStartup}
                          onChange={(e) => setJobSaveStartup(e.target.checked)}
                        />
                        Salvar startup-config
                      </label>
                      <div className="inline-flex items-center gap-1.5">
                        <span className="text-zinc-400">Janela (min):</span>
                        <input
                          type="number"
                          min={5}
                          max={360}
                          value={jobWindowMin}
                          onChange={(e) => setJobWindowMin(Number(e.target.value) || 30)}
                          className="w-14 h-6 bg-black border border-zinc-800 rounded px-1.5 text-center font-mono text-zinc-100"
                        />
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={jobBusy}
                    className="px-4 py-1.5 rounded-lg bg-[#e07a3f] hover:brightness-110 text-white font-semibold flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {jobBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CalendarClock className="w-3.5 h-3.5" />}
                    <span>Agendar Janela</span>
                  </button>
                  <button
                    type="button"
                    disabled={jobBusy}
                    onClick={() => void submitMaintenance(true)}
                    className="px-4 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-emerald-200 font-semibold flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Executar Agora</span>
                  </button>
                </div>
              </form>
            )}

            <div className="rounded-xl border border-zinc-800 bg-[#09090b] overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-black text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
                  <tr>
                    <th className="py-2 px-3">Agendado Para</th>
                    <th className="py-2 px-2">Tipo</th>
                    <th className="py-2 px-2">Título</th>
                    <th className="py-2 px-2">Status</th>
                    <th className="py-2 px-2">Criado Por</th>
                    <th className="py-2 px-2">Resultado</th>
                    <th className="py-2 px-3 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900">
                  {jobs.map((j) => (
                    <tr key={j.id} className="hover:bg-zinc-900/40">
                      <td className="py-2 px-3 font-mono text-[11px] text-zinc-300 whitespace-nowrap">
                        {new Date(j.scheduledAt).toLocaleString('pt-BR')}
                      </td>
                      <td className="py-2 px-2 font-mono text-[11px] text-sky-300">{j.type}</td>
                      <td className="py-2 px-2 text-zinc-100">{j.title}</td>
                      <td className="py-2 px-2">
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-mono inline-flex items-center gap-1 ${
                            j.status === 'completed'
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                              : j.status === 'failed'
                              ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                              : j.status === 'cancelled'
                              ? 'bg-zinc-800 border-zinc-700 text-zinc-400'
                              : 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                          }`}
                        >
                          {j.status === 'completed' && <CheckCircle2 className="w-3 h-3" />}
                          {j.status === 'failed' && <AlertTriangle className="w-3 h-3" />}
                          {j.status}
                        </span>
                      </td>
                      <td className="py-2 px-2 font-mono text-[11px] text-zinc-400">{j.createdBy}</td>
                      <td className="py-2 px-2 text-zinc-300 max-w-xs truncate">{j.resultSummary || j.error || '--'}</td>
                      <td className="py-2 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {j.status === 'scheduled' && canManageMaintenance && (
                            <>
                              <button
                                type="button"
                                disabled={jobBusy}
                                onClick={() => void handleRunJobNow(j.id)}
                                className="pnm-ctrl-sm bg-emerald-500/20 border border-emerald-500/45 text-emerald-200"
                              >
                                <Play className="w-3 h-3" /> Executar Agora
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleCancelJob(j.id)}
                                className="pnm-ctrl-sm bg-rose-950/35 border border-rose-700/50 text-rose-200"
                              >
                                <XCircle className="w-3 h-3" /> Cancelar
                              </button>
                            </>
                          )}
                          {(j.status === 'completed' || j.status === 'failed') && canManageMaintenance && (
                            <button
                              type="button"
                              disabled={reportBusy}
                              onClick={async () => {
                                setReportBusy(true);
                                try {
                                  const rep = await api.getMaintenanceReport(j.id);
                                  setJobReport(rep);
                                } catch (err) {
                                  setMsg({ ok: false, text: err instanceof Error ? err.message : 'Erro ao abrir relatório.' });
                                } finally {
                                  setReportBusy(false);
                                }
                              }}
                              className="pnm-btn pnm-ctrl-sm"
                            >
                              <FileText className="w-3 h-3 text-sky-400" /> Relatório / Logs
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {jobs.length === 0 && !loading && (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-zinc-500">
                        Nenhuma manutenção agendada ou executada.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {jobReport && (
              <div className="p-4 rounded-xl bg-[#09090b] border border-sky-500/40 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
                      <FileText className="w-4 h-4 text-sky-400" />
                      <span>Relatório Pós-Janela — {jobReport.job.title}</span>
                    </div>
                    <div className="text-[11px] text-zinc-400">{jobReport.job.resultSummary}</div>
                  </div>
                  <button type="button" onClick={() => setJobReport(null)} className="pnm-btn pnm-ctrl-sm">
                    <X className="w-3.5 h-3.5" /> Fechar Relatório
                  </button>
                </div>

                {jobReport.prePostReport && (
                  <div className="p-3 rounded-lg bg-black border border-zinc-800 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-mono text-[11px] text-zinc-200">
                        Comparativo ONUs Ativas: Pré <strong>{jobReport.prePostReport.preActiveCount}</strong> → Pós{' '}
                        <strong>{jobReport.prePostReport.postActiveCount}</strong> • Retornaram:{' '}
                        <strong className="text-emerald-400">{jobReport.prePostReport.returnedCount}</strong> • Pendentes:{' '}
                        <strong className={jobReport.prePostReport.missingCount > 0 ? 'text-rose-400' : 'text-emerald-400'}>
                          {jobReport.prePostReport.missingCount}
                        </strong>
                      </div>
                      {jobReport.prePostReport.missingOnus.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            void copyBoletim(
                              `rep-${jobReport.job.id}`,
                              `=== Pendências Pós-Manutenção: ${jobReport.job.title} ===`,
                              jobReport.prePostReport!.missingOnus.map(
                                (m) =>
                                  `- ${m.voalleClientName || m.alias || m.serial} [${m.serial}] (${m.oltName} ${m.iface})${
                                    m.voalleCto ? ` • CTO ${m.voalleCto}` : ''
                                  }${m.voalleContractId ? ` • Contrato #${m.voalleContractId}` : ''}`
                              )
                            )
                          }
                          className="pnm-btn pnm-ctrl-sm"
                        >
                          <Copy className="w-3 h-3" /> Copiar Pendentes p/ Campo
                        </button>
                      )}
                    </div>

                    {jobReport.prePostReport.missingOnus.length > 0 && (
                      <div className="max-h-48 overflow-y-auto divide-y divide-zinc-800/80 border-t border-zinc-800 pt-1">
                        {jobReport.prePostReport.missingOnus.map((m, i) => (
                          <div key={`${m.serial}-${i}`} className="py-1 flex items-center justify-between gap-2 text-[11px]">
                            <span className="text-zinc-200 truncate">
                              {m.voalleClientName || m.alias || m.serial}{' '}
                              <span className="font-mono text-zinc-500">({m.serial})</span>
                            </span>
                            <span className="font-mono text-[10px] text-zinc-400 shrink-0">
                              {m.oltName} {m.iface}
                              {m.voalleCto ? ` • CTO ${m.voalleCto}` : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {jobReport.executionLogs.length > 0 && (
                  <div className="space-y-2 max-h-60 overflow-y-auto">
                    {jobReport.executionLogs.map((l, idx) => (
                      <div key={idx} className="p-2.5 rounded-lg bg-black border border-zinc-800 space-y-1">
                        <div className="flex items-center justify-between text-[11px] font-mono">
                          <span className={l.ok ? 'text-emerald-300 font-semibold' : 'text-rose-300 font-semibold'}>
                            {l.oltName} ({l.ok ? 'OK' : 'ERRO'})
                          </span>
                          <span className="text-zinc-500">{new Date(l.executedAt).toLocaleTimeString('pt-BR')}</span>
                        </div>
                        {l.error && <div className="text-rose-300 text-[11px]">{l.error}</div>}
                        {l.output && (
                          <pre className="text-[10px] font-mono text-zinc-400 whitespace-pre-wrap max-h-28 overflow-auto">
                            {l.output}
                          </pre>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {subTab === 'reports' && (
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-[#09090b] border border-zinc-800 flex flex-wrap items-center gap-3 text-xs">
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Filtrar OLT</label>
                <select
                  value={repOltId}
                  onChange={(e) => setRepOltId(e.target.value)}
                  className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-200"
                >
                  <option value="">Todas as OLTs</option>
                  {olts.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Interface PON (opcional)</label>
                <input
                  type="text"
                  value={repIface}
                  onChange={(e) => setRepIface(e.target.value)}
                  placeholder="Ex: gpon1/2"
                  className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-zinc-200"
                />
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Filtro Sinal (Óptico)</label>
                <select
                  value={repStatus}
                  onChange={(e) => setRepStatus(e.target.value)}
                  className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-200"
                >
                  <option value="">Todas as ONUs</option>
                  <option value="critical">Somente Críticas (&lt;= -27 dBm)</option>
                  <option value="warn">Atenção + Críticas (&lt;= -25 dBm)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
              {(
                [
                  {
                    kind: 'optical',
                    title: 'Potência Óptica GPON',
                    desc: 'Níveis Rx ONU, Tx OLT, distância e classificação Crítico/Atenção/Normal de todas as ONUs.'
                  },
                  {
                    kind: 'unconfigured',
                    title: 'ONUs Não Provisionadas',
                    desc: 'Lista completa de seriais detectados aguardando ativação com modelo e firmware.'
                  },
                  {
                    kind: 'drops',
                    title: 'Histórico de Quedas (Drops)',
                    desc: 'Quedas registradas no tracker com último sinal Rx, motivo e duração.'
                  },
                  {
                    kind: 'macs',
                    title: 'Tabela Consolidada de MACs',
                    desc: 'Todos os endereços MAC aprendidos por OLT, porta GPON, ONU, VLAN e interface ETH.'
                  },
                  {
                    kind: 'executive',
                    title: 'Resumo Executivo da Rede',
                    desc: 'Status consolidado por OLT: ping, CPU, temperatura, ONUs ativas e offline.'
                  }
                ] as const
              ).map((item) => (
                <div
                  key={item.kind}
                  className="p-4 rounded-xl bg-[#09090b] border border-zinc-800 flex flex-col justify-between gap-3"
                >
                  <div>
                    <div className="font-semibold text-zinc-100">{item.title}</div>
                    <p className="text-[11px] text-zinc-400 mt-1">{item.desc}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => downloadReport(item.kind, 'csv')}
                      className="flex-1 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-100 flex items-center justify-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5 text-emerald-400" /> CSV Excel
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadReport(item.kind, 'html')}
                      className="flex-1 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-100 flex items-center justify-center gap-1.5"
                    >
                      <Printer className="w-3.5 h-3.5 text-sky-400" /> HTML / PDF
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {opticalDelta && (
              <div className="p-4 rounded-xl bg-[#09090b] border border-zinc-800 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-zinc-100">
                    Comparativo Óptico ({opticalDelta.days}d) — ONUs com Degradação ({opticalDelta.degradedOnus.length})
                  </div>
                  <span className="text-[10px] font-mono text-zinc-500">Base SQLite WAL</span>
                </div>
                {opticalDelta.degradedOnus.length === 0 ? (
                  <div className="text-[11px] text-zinc-500">Nenhuma degradação óptica relevante detectada na janela.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
                        <tr>
                          <th className="py-1.5 pr-2">Serial</th>
                          <th className="py-1.5 px-2">OLT / PON</th>
                          <th className="py-1.5 px-2 text-right">RX Inicial</th>
                          <th className="py-1.5 px-2 text-right">RX Atual</th>
                          <th className="py-1.5 pl-2 text-right">Δ dB</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-900">
                        {opticalDelta.degradedOnus.slice(0, 15).map((r: any, idx: number) => (
                          <tr key={`${r.serial}-${idx}`}>
                            <td className="py-1.5 pr-2 font-mono text-zinc-100">{r.serial}</td>
                            <td className="py-1.5 px-2 font-mono text-zinc-400">{r.oltId || '--'} {r.iface || ''}</td>
                            <td className="py-1.5 px-2 font-mono text-right text-zinc-400">{r.firstRxDbm ?? r.prevRxDbm ?? '--'}</td>
                            <td className="py-1.5 px-2 font-mono text-right text-amber-300">{r.lastRxDbm ?? r.curRxDbm ?? '--'}</td>
                            <td className="py-1.5 pl-2 font-mono text-right text-rose-400">{r.deltaDb ?? '--'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {subTab === 'notes' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
              <div className="p-3 rounded-xl bg-[#09090b] border border-zinc-800">
                <div className="text-[10px] text-zinc-500 uppercase">Notas Manuais</div>
                <div className="text-lg font-bold text-zinc-100">{manualNotes.length}</div>
              </div>
              <div className="p-3 rounded-xl bg-[#09090b] border border-zinc-800">
                <div className="text-[10px] text-zinc-500 uppercase">ONUs Inativas Crônicas</div>
                <div className="text-lg font-bold text-amber-300">{autonomousReport?.summary?.chronicInactiveTotal ?? 0}</div>
              </div>
              <div className="p-3 rounded-xl bg-[#09090b] border border-zinc-800">
                <div className="text-[10px] text-zinc-500 uppercase">PONs com Flap 24h</div>
                <div className="text-lg font-bold text-sky-300">{autonomousReport?.ponFlaps?.length ?? 0}</div>
              </div>
              <div className="p-3 rounded-xl bg-[#09090b] border border-zinc-800">
                <div className="text-[10px] text-zinc-500 uppercase">Amostras Ópticas SQLite</div>
                <div className="text-lg font-bold text-emerald-300">{autonomousReport?.summary?.signalHistoryTotal ?? 0}</div>
              </div>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!noteScopeKey.trim()) return;
                setNoteBusy(true);
                try {
                  await api.saveManualNote({
                    scopeType: noteScopeType,
                    scopeKey: noteScopeKey.trim(),
                    noteType,
                    title: noteTitle.trim(),
                    content: noteContent.trim(),
                    tags: noteTags.trim(),
                    ctoCaixa: noteCtoCaixa.trim() || undefined,
                    vip: noteVip || noteType === 'vip',
                    ignoreInMassiva: noteIgnoreMassiva || noteType === 'outage_exception'
                  });
                  setNoteScopeKey('');
                  setNoteTitle('');
                  setNoteContent('');
                  setNoteTags('');
                  setNoteCtoCaixa('');
                  setNoteVip(false);
                  setNoteIgnoreMassiva(false);
                  setMsg({ ok: true, text: 'Nota manual salva e replicada para toda a equipe.' });
                  await loadAll();
                } catch (err) {
                  setMsg({ ok: false, text: err instanceof Error ? err.message : 'Erro ao salvar nota manual.' });
                } finally {
                  setNoteBusy(false);
                }
              }}
              className="p-4 rounded-xl bg-[#09090b] border border-zinc-800 space-y-3 text-xs"
            >
              <div className="font-semibold text-zinc-100">
                Registrar Nota Universal / Cliente VIP / Exceção de Massiva
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                <select
                  value={noteScopeType}
                  onChange={(e) => setNoteScopeType(e.target.value as any)}
                  className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100"
                >
                  <option value="onu">ONU (Serial)</option>
                  <option value="pon">PON (oltId:gponX/Y)</option>
                  <option value="olt">OLT (oltId)</option>
                  <option value="cto">CTO</option>
                  <option value="global">Global (toda a rede)</option>
                </select>
                <input
                  type="text"
                  required
                  value={noteScopeKey}
                  onChange={(e) => setNoteScopeKey(e.target.value)}
                  placeholder="Chave (ex: PRKS... ou olt1:gpon1/2)"
                  className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100 font-mono"
                />
                <select
                  value={noteType}
                  onChange={(e) => setNoteType(e.target.value as any)}
                  className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100"
                >
                  <option value="info">Nota Operacional (info)</option>
                  <option value="vip">Cliente VIP / Prioritário</option>
                  <option value="infra_warning">Alerta de Infraestrutura</option>
                  {canManageMaintenance && (
                    <option value="outage_exception">Exceção de Massiva (NOC/Admin)</option>
                  )}
                </select>
                <input
                  type="text"
                  value={noteTags}
                  onChange={(e) => setNoteTags(e.target.value)}
                  placeholder="Tags (ex: vip, poste)"
                  className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100"
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="Título curto (opcional)"
                  className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100"
                />
                <input
                  type="text"
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder="Observação compartilhada com toda a equipe..."
                  className="md:col-span-2 bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100"
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2 items-center">
                <input
                  type="text"
                  value={noteCtoCaixa}
                  onChange={(e) => setNoteCtoCaixa(e.target.value)}
                  placeholder="CTO / Caixa (opcional)"
                  className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100 font-mono"
                />
                <label className="flex items-center gap-1.5 text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={noteVip}
                    onChange={(e) => setNoteVip(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  <span>Cliente VIP / Prioritário</span>
                </label>
                {canManageMaintenance && (
                  <label className="flex items-center gap-1.5 text-amber-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={noteIgnoreMassiva}
                      onChange={(e) => setNoteIgnoreMassiva(e.target.checked)}
                      className="accent-amber-500"
                    />
                    <span>Ignorar em Massivas</span>
                  </label>
                )}
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={noteBusy || !noteScopeKey.trim()}
                  className="px-3 py-1.5 rounded-lg bg-[#e07a3f] hover:bg-[#cf6b32] text-black font-semibold disabled:opacity-50"
                >
                  {noteBusy ? 'Salvando...' : 'Salvar Nota Universal'}
                </button>
              </div>
            </form>

            <div className="rounded-xl bg-[#09090b] border border-zinc-800 overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-zinc-800 text-[10px] uppercase text-zinc-500">
                  <tr>
                    <th className="py-2 px-3">Tipo</th>
                    <th className="py-2 px-2">Escopo</th>
                    <th className="py-2 px-2">Título / Conteúdo</th>
                    <th className="py-2 px-2">Autor</th>
                    <th className="py-2 px-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900">
                  {manualNotes.map((n) => (
                    <tr key={n.id} className="hover:bg-zinc-900/40">
                      <td className="py-2 px-3 font-mono text-[10px] whitespace-nowrap">
                        <span
                          className={`px-1.5 py-0.5 rounded border uppercase ${
                            n.noteType === 'outage_exception'
                              ? 'bg-amber-950/60 border-amber-500/50 text-amber-300'
                              : n.noteType === 'vip'
                              ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                              : n.noteType === 'infra_warning'
                              ? 'bg-rose-950/60 border-rose-500/50 text-rose-300'
                              : 'bg-zinc-900 border-zinc-700 text-zinc-300'
                          }`}
                        >
                          {n.noteType}
                        </span>
                      </td>
                      <td className="py-2 px-2 font-mono text-[11px] text-zinc-200 whitespace-nowrap">
                        {n.scopeType}:{n.scopeKey}
                      </td>
                      <td className="py-2 px-2 text-zinc-300">
                        {n.title && <div className="font-semibold text-zinc-100">{n.title}</div>}
                        <div className="text-[11px] text-zinc-400">{n.content}</div>
                      </td>
                      <td className="py-2 px-2 font-mono text-[10px] text-zinc-400 whitespace-nowrap">
                        {n.updatedBy} • {new Date(n.updatedAt).toLocaleString('pt-BR')}
                      </td>
                      <td className="py-2 px-3 text-right whitespace-nowrap">
                        {(n.noteType !== 'outage_exception' || canManageMaintenance) && (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteManualNote(n.id);
                              setMsg({ ok: true, text: 'Nota removida.' });
                              await loadAll();
                            }}
                            className="p-1 rounded text-rose-400 hover:bg-rose-950/40"
                            title="Excluir nota"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {manualNotes.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-zinc-500">
                        Nenhuma nota manual cadastrada no servidor ainda.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="rounded-xl bg-[#09090b] border border-zinc-800 overflow-hidden">
              <div className="px-4 py-2.5 border-b border-zinc-800 flex items-center justify-between text-xs">
                <span className="font-semibold text-zinc-100">
                  Achados Autônomos (Somente Leitura) — {analysisFindings.length} aberto(s)
                </span>
                <span className="text-[10px] font-mono text-zinc-500">analysis_findings</span>
              </div>
              {analysisFindings.length === 0 ? (
                <div className="py-5 text-center text-xs text-zinc-500">
                  Nenhum achado autônomo pendente nesta janela.
                </div>
              ) : (
                <div className="divide-y divide-zinc-900 text-xs">
                  {analysisFindings.slice(0, 40).map((f: any) => (
                    <div key={f.id || f.findingKey} className="px-4 py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase ${
                              f.severity === 'critical'
                                ? 'bg-rose-950/60 border-rose-500/40 text-rose-300'
                                : f.severity === 'warn'
                                ? 'bg-amber-950/60 border-amber-500/40 text-amber-300'
                                : 'bg-sky-950/60 border-sky-500/40 text-sky-300'
                            }`}
                          >
                            {f.severity}
                          </span>
                          <span className="font-medium text-zinc-100">{f.title}</span>
                          {f.targetKey && <span className="font-mono text-[10px] text-zinc-500">{f.targetKey}</span>}
                        </div>
                        {f.detail && <div className="text-[11px] text-zinc-400 mt-0.5 truncate">{f.detail}</div>}
                      </div>
                      {canManageMaintenance && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.ackAnalysisFinding(f.findingKey || f.id);
                              setAnalysisFindings((prev) => prev.filter((x) => (x.findingKey || x.id) !== (f.findingKey || f.id)));
                              setMsg({ ok: true, text: 'Achado reconhecido.' });
                            } catch (err) {
                              setMsg({ ok: false, text: err instanceof Error ? err.message : 'Erro ao reconhecer achado.' });
                            }
                          }}
                          className="px-2.5 py-1 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[10px] text-zinc-200 shrink-0"
                        >
                          Reconhecer
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
