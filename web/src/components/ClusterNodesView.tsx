import React, { Suspense, useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  HardDrive,
  KeyRound,
  Loader2,
  LogOut,
  Monitor,
  Moon,
  Power,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  User,
  Users,
  Wifi,
  WifiOff
} from 'lucide-react';
import { api, getOrInitLocalNodeId } from '../api';
import { fetchAndSaveToDownloads } from '../utils/csvExport';
import { UsersManagementPanel } from './UsersManagementPanel';
import { HAS_HUB_SYNC, HAS_VOALLE_SYNC, HubStatusPanel } from './EnterpriseConnectors';
import type {
  ClientModeTag,
  ClusterNodeEntry,
  ClusterRevisions,
  InternalServerHealth,
  OperatorProfileName,
  OperatorSessionInfo,
  ServerInfo
} from '../types';

interface ClusterNodesViewProps {
  serverInfo?: ServerInfo | null;
  serverHealth?: InternalServerHealth | null;
  currentOperator?: OperatorSessionInfo | null;
  clientMode?: ClientModeTag;
  initialSubTab?: 'stations' | 'users';
  initialUserFilter?: string;
}

export const ClusterNodesView: React.FC<ClusterNodesViewProps> = ({
  serverInfo,
  serverHealth,
  currentOperator,
  clientMode,
  initialSubTab = 'stations',
  initialUserFilter = ''
}) => {
  const [subTab, setSubTab] = useState<'stations' | 'users'>(initialSubTab);
  const [userFilterDraft, setUserFilterDraft] = useState<string>(initialUserFilter);
  const [nodes, setNodes] = useState<ClusterNodeEntry[]>([]);
  const [revisions, setRevisions] = useState<ClusterRevisions | null>(serverInfo?.revisions || null);
  const [syncHealth, setSyncHealth] = useState<{
    cacheCoveragePct?: number;
    cachedPorts?: number;
    totalPorts?: number;
    wsDeltaCount?: number;
    snmpCadenceSec?: number;
    ghostQueueSize?: number;
  } | null>((serverInfo as any)?.syncHealth || null);
  const [lastReconcileAt, setLastReconcileAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBusyKey, setActionBusyKey] = useState<string | null>(null);

  const [localStatus, setLocalStatus] = useState<{
    role?: string;
    mode?: string;
    nodeId?: string;
    pairingRequired?: boolean;
    lastSyncAt?: string | null;
    lastSyncError?: string | null;
    mirroredReleasesVersion?: string;
  } | null>(null);
  const [pairPwd, setPairPwd] = useState('');
  const [pairBusy, setPairBusy] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [rotateBusy, setRotateBusy] = useState(false);
  const [pairMsg, setPairMsg] = useState<string | null>(null);
  const [internalHealth, setInternalHealth] = useState<InternalServerHealth | null>(serverHealth || null);
  const [voalleSyncBusy, setVoalleSyncBusy] = useState(false);

  useEffect(() => {
    if (serverHealth) setInternalHealth(serverHealth);
  }, [serverHealth]);

  useEffect(() => {
    if (initialSubTab) setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    if (initialUserFilter) setUserFilterDraft(initialUserFilter);
  }, [initialUserFilter]);

  const myNodeId = localStatus?.nodeId || getOrInitLocalNodeId();
  const isWebMode = typeof window !== 'undefined' && !(window as any).pywebview?.api;
  const canControlRemote =
    Boolean(currentOperator?.canManageServer || currentOperator?.isAdmin || currentOperator?.profile === 'admin') ||
    (!isWebMode &&
      clientMode !== 'client' &&
      clientMode !== 'client-failover-admin' &&
      String(currentOperator?.originRole || '').toLowerCase() !== 'client' &&
      String(currentOperator?.originRole || '').toLowerCase() !== 'web' &&
      currentOperator?.profile !== 'noc');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, ih] = await Promise.all([
        api.getClusterNodes(),
        api.getInternalServerHealth().catch(() => null)
      ]);
      setNodes(res.nodes || []);
      setRevisions(res.revisions || null);
      if (ih?.ok) setInternalHealth(ih);
      if ((res as any).serverInfo?.syncHealth) {
        setSyncHealth((res as any).serverInfo.syncHealth);
      }
      setLastReconcileAt(res.lastReconcileAt || null);
      if (window.pywebview?.api?.get_cluster_status) {
        const st = await window.pywebview.api.get_cluster_status();
        if (st) setLocalStatus(st);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao consultar estações conectadas.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
    const onLiveNodes = (ev: Event) => {
      const custom = ev as CustomEvent<ClusterNodeEntry[]>;
      if (Array.isArray(custom.detail)) {
        setNodes(custom.detail);
      }
    };
    window.addEventListener('parksnm-cluster-nodes-updated', onLiveNodes);
    const t = window.setInterval(() => {
      void loadData();
    }, 15000);
    return () => {
      window.removeEventListener('parksnm-cluster-nodes-updated', onLiveNodes);
      window.clearInterval(t);
    };
  }, [loadData]);

  const handleRemoteAction = async (
    target: string,
    action: 'logout' | 'standby' | 'resume',
    label: string
  ) => {
    const busyKey = `${target}:${action}`;
    setActionBusyKey(busyKey);
    setPairMsg(null);
    setError(null);
    try {
      const res = await api.controlClusterNode(target, action);
      if (Array.isArray(res.nodes)) {
        setNodes(res.nodes);
      }
      const verb =
        action === 'logout'
          ? 'Logout remoto enviado'
          : action === 'standby'
          ? 'Repouso remoto ativado'
          : 'Sessão retomada';
      setPairMsg(`${verb} em ${label} (${res.affectedCount} estação(ões)).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao executar comando remoto.');
    } finally {
      setActionBusyKey(null);
    }
  };

  const handlePairAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.pywebview?.api?.pair_admin_server) return;
    setPairBusy(true);
    setPairMsg(null);
    try {
      const res = await window.pywebview.api.pair_admin_server(pairPwd);
      if (res.ok) {
        setPairPwd('');
        setPairMsg('PC Admin pareado e espelho completo sincronizado com sucesso.');
        await loadData();
      } else {
        setPairMsg(res.error || 'Falha ao parear PC Admin.');
      }
    } catch (err) {
      setPairMsg(err instanceof Error ? err.message : 'Erro ao parear.');
    } finally {
      setPairBusy(false);
    }
  };

  const handleSyncNow = async () => {
    if (!window.pywebview?.api?.trigger_cluster_sync) return;
    setSyncBusy(true);
    setPairMsg(null);
    try {
      const res = await window.pywebview.api.trigger_cluster_sync();
      if (res.ok) {
        setPairMsg('Sincronização local concluída.');
      } else {
        setPairMsg(res.error || 'Não foi possível sincronizar agora.');
      }
      await loadData();
    } catch (err) {
      setPairMsg(err instanceof Error ? err.message : 'Erro na sincronização.');
    } finally {
      setSyncBusy(false);
    }
  };

  const onlineCount = nodes.filter((n) => n.online).length;
  const adminNode = nodes.find((n) => n.role === 'admin') || null;
  const clientNodes = nodes.filter((n) => n.role !== 'admin');
  const defaultAdminHost = serverInfo?.cluster?.adminHost || 'Não configurado';
  const defaultAdminIp = serverInfo?.cluster?.adminIp || '';

  const handleQuickStationProfile = async (username: string, nextProfile: OperatorProfileName) => {
    const clean = String(username || '').trim().toLowerCase();
    if (!clean || !canControlRemote) return;
    setActionBusyKey(`prof:${clean}`);
    setPairMsg(null);
    try {
      await api.setAdminUserAccess(clean, { profile: nextProfile });
      setPairMsg(`Perfil de "${clean}" alterado para ${nextProfile.toUpperCase()} em tempo real.`);
      await loadData();
    } catch (err) {
      setPairMsg(err instanceof Error ? err.message : 'Falha ao atualizar perfil no Cluster.');
    } finally {
      setActionBusyKey(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 space-y-4 bg-black">
      <div className="max-w-6xl mx-auto space-y-4">
        {/* Cabeçalho + Sub-Abas */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-[#09090b] border border-zinc-800 rounded-xl p-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100 flex-wrap">
              <Server className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Cluster, Estações &amp; Gestão de Usuários</span>
              <span className="px-2 py-0.5 rounded bg-emerald-950/40 border border-emerald-800/60 text-[10px] font-mono text-emerald-300">
                {onlineCount} online / {nodes.length} registrada(s)
              </span>
              {(syncHealth || (serverInfo as any)?.syncHealth) && (() => {
                const sh = syncHealth || (serverInfo as any).syncHealth;
                return (
                  <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-[10px] font-mono pnm-num text-zinc-300">
                    Cache Fantasma {sh.cacheCoveragePct ?? 0}% ({sh.cachedPorts ?? 0}/{sh.totalPorts ?? 0}) • WS Delta{' '}
                    {sh.wsDeltaCount ?? 0} • SNMP {sh.snmpCadenceSec ?? 15}s
                  </span>
                );
              })()}
            </div>
            <p className="text-xs text-zinc-400">
              Admin/Servidor controla sessões, perfis (`Comum`/`NOC`/`Admin`), Whitelist e espelho LAN em tempo real.
            </p>
          </div>

          <div className="pnm-toolbar w-full">
            <div className="flex items-center gap-1 bg-black p-0.5 rounded-lg border border-zinc-800 text-[11px] shrink-0">
              <button
                type="button"
                onClick={() => setSubTab('stations')}
                className={`pnm-ctrl-sm rounded ${
                  subTab === 'stations' ? 'bg-zinc-800 text-white font-semibold' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Server className="w-3.5 h-3.5 text-emerald-400" />
                <span>Estações &amp; Espelho</span>
              </button>
              <button
                type="button"
                onClick={() => setSubTab('users')}
                className={`pnm-ctrl-sm rounded ${
                  subTab === 'users' ? 'bg-zinc-800 text-white font-semibold' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Users className="w-3.5 h-3.5 text-sky-400" />
                <span>Gestão de Usuários</span>
              </button>
            </div>
            {window.pywebview?.api?.trigger_cluster_sync && (
              <button
                type="button"
                disabled={syncBusy}
                onClick={() => void handleSyncNow()}
                className="pnm-ctrl-sm bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 transition disabled:opacity-50"
              >
                {syncBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                <span>Sincronizar PC Local</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void fetchAndSaveToDownloads(api.getClusterSessionsCsvUrl('stations'), 'ParksNM_Estacoes_Conectadas', undefined, 'csv')}
              className="pnm-ctrl-sm bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 transition"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>Estações CSV</span>
            </button>
            <button
              type="button"
              onClick={() => void fetchAndSaveToDownloads(api.getClusterSessionsCsvUrl('active_sessions'), 'ParksNM_Sessoes_Ativas', undefined, 'csv')}
              className="pnm-ctrl-sm bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 transition"
            >
              <Download className="w-3.5 h-3.5 text-sky-400" />
              <span>Sessões Ativas CSV</span>
            </button>
            <button
              type="button"
              onClick={() => void fetchAndSaveToDownloads(api.getClusterSessionsCsvUrl('ssh_history'), 'ParksNM_Sessoes_SSH', undefined, 'csv')}
              className="pnm-ctrl-sm bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 transition"
            >
              <Download className="w-3.5 h-3.5 text-amber-400" />
              <span>Histórico SSH CSV</span>
            </button>
            <button
              type="button"
              onClick={() => void fetchAndSaveToDownloads(api.getClusterExportUrl(), 'ParksNM_Cluster_Snapshot', undefined, 'json')}
              className="pnm-ctrl-sm bg-zinc-100 hover:bg-white text-black font-semibold transition"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Snapshot JSON</span>
            </button>
            {canControlRemote && (
              <button
                type="button"
                disabled={rotateBusy}
                onClick={async () => {
                  setRotateBusy(true);
                  setPairMsg(null);
                  try {
                    const out = await api.rotateClusterToken();
                    setPairMsg(`Token do cluster rotacionado às ${new Date(out.rotatedAt).toLocaleTimeString('pt-BR')} (transição ${out.graceWindowSec}s).`);
                  } catch (e) {
                    setError(e instanceof Error ? e.message : 'Falha ao rotacionar token.');
                  } finally {
                    setRotateBusy(false);
                  }
                }}
                title="Gerar novo clusterToken com janela de transição de 5 min"
                className="pnm-ctrl-sm bg-zinc-900 hover:bg-zinc-800 border border-amber-700/60 text-amber-200 transition disabled:opacity-50"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>{rotateBusy ? 'Rotacionando...' : 'Rotacionar Token'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="pnm-ctrl-sm bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="text-xs text-rose-300 bg-rose-950/30 border border-rose-800/60 rounded-lg px-3 py-2">
            {error}
          </div>
        )}

        {pairMsg && (
          <div className="text-xs text-emerald-200 bg-emerald-950/25 border border-emerald-800/60 rounded-lg px-3 py-2">
            {pairMsg}
          </div>
        )}

        {subTab === 'users' ? (
          <UsersManagementPanel canEdit={canControlRemote} initialFilter={userFilterDraft} />
        ) : (
          <>
        {/* Saúde Interna do Servidor Central (RAM, CPU, SQLite WAL, Stream & Voalle Worker) */}
        {(() => {
          const ih = serverHealth || internalHealth;
          if (!ih) return null;
          const upH = Math.floor((ih.uptimeSec || 0) / 3600);
          const upM = Math.floor(((ih.uptimeSec || 0) % 3600) / 60);
          const vw = ih.voalleWorker;
          return (
            <div className="bg-[#09090b] border border-zinc-800 rounded-xl p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                  <HardDrive className="w-4 h-4 text-emerald-400" />
                  <span>Saúde Interna do Servidor ({ih.hostname || 'parksnm-server'}) • v{ih.version}</span>
                </div>
                <div className="flex items-center gap-2 text-[10px] font-mono text-zinc-400">
                  <span>PID {ih.pid} • Uptime {upH}h {upM}m • Load {ih.loadAvg1m}</span>
                  {HAS_VOALLE_SYNC && serverInfo?.integrations?.voalleSync !== false && vw?.configured && canControlRemote && (
                    <button
                      type="button"
                      disabled={voalleSyncBusy || vw.status === 'syncing'}
                      onClick={async () => {
                        setVoalleSyncBusy(true);
                        try {
                          const r = await api.syncVoalleWorkerNow('incremental');
                          setPairMsg(r.ok ? `Worker Voalle sincronizado (+${r.upserted || 0} registros).` : r.error || 'Falha no sync Voalle.');
                          await loadData();
                        } finally {
                          setVoalleSyncBusy(false);
                        }
                      }}
                      className="px-2 py-0.5 rounded border border-sky-700/60 bg-sky-950/40 text-sky-200 hover:bg-sky-900/50 disabled:opacity-50"
                    >
                      {voalleSyncBusy ? 'Sincronizando Voalle…' : 'Sync Voalle Agora'}
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 2xl:grid-cols-6 gap-2 text-[11px] font-mono">
                <div className="rounded-lg bg-black/70 border border-zinc-800 px-2.5 py-1.5">
                  <div className="text-[9px] text-zinc-500 uppercase">Heap Node / Limite</div>
                  <div className="text-zinc-100 font-semibold">
                    {ih.memory?.heapUsedMb ?? 0} / {ih.memory?.heapLimitMb ?? 0} MB
                  </div>
                </div>
                <div className="rounded-lg bg-black/70 border border-zinc-800 px-2.5 py-1.5">
                  <div className="text-[9px] text-zinc-500 uppercase">RSS / CPU Proc.</div>
                  <div className="text-zinc-100 font-semibold">
                    {ih.memory?.rssMb ?? 0} MB • {ih.cpuPct ?? 0}%
                  </div>
                </div>
                <div className="rounded-lg bg-black/70 border border-zinc-800 px-2.5 py-1.5">
                  <div className="text-[9px] text-zinc-500 uppercase">SQLite + WAL</div>
                  <div className={ih.sqlite?.walActive ? 'text-emerald-300 font-semibold' : 'text-amber-300 font-semibold'}>
                    {ih.sqlite?.dbMb ?? 0} + {ih.sqlite?.walMb ?? 0} MB
                  </div>
                </div>
                <div className="rounded-lg bg-black/70 border border-zinc-800 px-2.5 py-1.5">
                  <div className="text-[9px] text-zinc-500 uppercase">Stream Tempo Real</div>
                  <div className="text-sky-300 font-semibold">
                    {ih.stream?.wsClients ?? 0} WS • seq #{ih.stream?.wsEventSeq ?? 0}
                  </div>
                </div>
                <div className="rounded-lg bg-black/70 border border-zinc-800 px-2.5 py-1.5">
                  <div className="text-[9px] text-zinc-500 uppercase">Base Autônoma</div>
                  <div className="text-zinc-200 font-semibold">
                    {ih.autonomous?.chronicInactiveTotal ?? 0} crôn. • {ih.autonomous?.manualNotesTotal ?? 0} notas
                  </div>
                </div>
                {HAS_VOALLE_SYNC && serverInfo?.integrations?.voalleSync !== false && (
                  <div className="rounded-lg bg-black/70 border border-zinc-800 px-2.5 py-1.5">
                    <div className="text-[9px] text-zinc-500 uppercase">Voalle Worker</div>
                    <div
                      className={`font-semibold truncate ${
                        vw?.status === 'ok'
                          ? 'text-emerald-300'
                          : vw?.status === 'error'
                          ? 'text-rose-300'
                          : 'text-zinc-300'
                      }`}
                      title={vw ? `${vw.status}${vw.lastError ? `: ${vw.lastError}` : ''}` : ''}
                    >
                      {vw
                        ? `${
                            vw.status === 'disabled_unconfigured'
                              ? 'Não config.'
                              : vw.status === 'disabled'
                              ? 'Desativado'
                              : vw.status === 'ok'
                              ? 'Ativo'
                              : vw.status === 'syncing'
                              ? 'Sincronizando'
                              : vw.status === 'error'
                              ? 'Erro'
                              : vw.status
                          } (${vw.cacheCount ?? 0})`
                        : 'Indisponível'}
                    </div>
                  </div>
                )}
              </div>
              {(ih as any).latencyMetrics && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] font-mono text-zinc-400 pt-1">
                  <div className="rounded bg-black/50 border border-zinc-800/80 px-2 py-1">
                    API P95: {(ih as any).latencyMetrics.httpApi?.p95Ms ?? 0}ms • SQL P95: {(ih as any).latencyMetrics.sqliteQuery?.p95Ms ?? 0}ms
                  </div>
                  <div className="rounded bg-black/50 border border-zinc-800/80 px-2 py-1">
                    SSH P95: {(ih as any).latencyMetrics.sshCmd?.p95Ms ?? 0}ms • SNMP P95: {(ih as any).latencyMetrics.snmpPoll?.p95Ms ?? 0}ms
                  </div>
                  <div className="rounded bg-black/50 border border-zinc-800/80 px-2 py-1">
                    Pool SSH: {(ih as any).sshPool?.activeSessions ?? 0} ativas • Fila U/B: {(ih as any).sshPool?.userQueueDepth ?? 0}/{(ih as any).sshPool?.bgQueueDepth ?? 0}
                  </div>
                  <div className="rounded bg-black/50 border border-zinc-800/80 px-2 py-1">
                    Schema SQL v{(ih.sqlite as any)?.schemaVersion ?? 2} • {(ih as any).replicationLagSec != null ? `Lag Tier2: ${(ih as any).replicationLagSec}s` : 'Primary Tier1'}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
        {HAS_HUB_SYNC && serverInfo?.integrations?.hubSync !== false && (
          <Suspense fallback={null}>
            <HubStatusPanel isAdminOrNoc={Boolean(canControlRemote)} onSyncComplete={() => void loadData()} />
          </Suspense>
        )}

        {/* Mapa Visual da Topologia Server -> Admin -> Clientes */}
        <div className="bg-[#09090b] border border-zinc-800 rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 pb-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
              <Radio className="w-4 h-4 text-[#e07a3f]" />
              <span>Topologia em Tempo Real das Estações</span>
            </div>
            {canControlRemote && clientNodes.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={actionBusyKey !== null}
                  onClick={() => void handleRemoteAction('all-clients', 'standby', 'todos os clientes')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[11px] text-amber-200 font-medium transition disabled:opacity-50"
                >
                  <Moon className="w-3 h-3" />
                  <span>Repouso em Todos os Clientes</span>
                </button>
                <button
                  type="button"
                  disabled={actionBusyKey !== null}
                  onClick={() => void handleRemoteAction('all-clients', 'resume', 'todos os clientes')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[11px] text-emerald-200 font-medium transition disabled:opacity-50"
                >
                  <Power className="w-3 h-3" />
                  <span>Retomar Todos</span>
                </button>
                <button
                  type="button"
                  disabled={actionBusyKey !== null}
                  onClick={() => void handleRemoteAction('all-clients', 'logout', 'todos os clientes')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-[11px] text-rose-200 font-medium transition disabled:opacity-50"
                >
                  <LogOut className="w-3 h-3" />
                  <span>Deslogar Todos os Clientes</span>
                </button>
              </div>
            )}
          </div>

          {/* Tier 1 (Servidor) + Tier 2 (PC Admin Failover) */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/10 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-300 shrink-0">
                    <Server className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-zinc-100 truncate">
                      {serverInfo?.role === 'server'
                        ? `Servidor Central (${serverInfo.hostname})`
                        : `Host Ativo (${serverInfo?.hostname || 'Local'})`}
                    </div>
                    <div className="text-[11px] font-mono text-zinc-400 truncate">
                      {serverInfo?.ips?.[0] || '127.0.0.1'}:{serverInfo?.port || 18200} • v{serverInfo?.version || '3.1.0'}
                    </div>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-[10px] font-mono text-emerald-200 shrink-0">
                  {serverInfo?.role === 'server' ? 'Beacon Exclusivo UDP' : 'Failover Ativo'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] text-zinc-400 font-mono">
                <div>OLTs monitoradas: <strong className="text-zinc-200">{serverInfo?.oltsCount ?? 0}</strong></div>
                <div>
                  Conta Servidor:{' '}
                  <strong className={serverInfo?.serverAccountConfigured ? 'text-emerald-300' : 'text-amber-300'}>
                    {serverInfo?.serverAccountConfigured ? serverInfo.serverAccountUsername || 'Ativa' : 'Em branco'}
                  </strong>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-amber-500/35 bg-amber-950/10 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-500/40 flex items-center justify-center text-amber-300 shrink-0">
                    <HardDrive className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-zinc-100 truncate">
                      PC Admin Failover ({adminNode?.hostname || defaultAdminHost})
                    </div>
                    <div className="text-[11px] font-mono text-zinc-400 truncate">
                      {(adminNode?.ip || defaultAdminIp) ? `${adminNode?.ip || defaultAdminIp}:18200` : 'IP automático via pareamento'}
                      {adminNode?.appVersion ? ` • v${adminNode.appVersion}` : ''}
                    </div>
                  </div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded border text-[10px] font-mono shrink-0 ${
                    serverInfo?.role === 'admin' || adminNode?.online
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                  }`}
                >
                  {serverInfo?.role === 'admin'
                    ? 'Assumiu LAN'
                    : adminNode?.online
                    ? adminNode.standby
                      ? 'Em Repouso'
                      : 'Standby Pronto'
                    : 'Aguardando Sinal'}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-zinc-400 font-mono">
                <span>
                  Operador:{' '}
                  <strong className="text-zinc-200">
                    {adminNode?.operatorUser || (serverInfo?.role === 'admin' ? currentOperator?.username : '') || '--'}
                  </strong>
                </span>
                <span>
                  Espelho /downloads:{' '}
                  <strong className="text-zinc-200">
                    {adminNode?.mirroredReleasesVersion ? `v${adminNode.mirroredReleasesVersion}` : adminNode?.paired ? 'Pareado' : '--'}
                  </strong>
                </span>
              </div>
            </div>
          </div>

          {/* Grade Visual de Clientes */}
          <div className="space-y-2 pt-1">
            <div className="text-[11px] uppercase tracking-wider font-semibold text-zinc-500">
              Estações Clientes Conectadas ({clientNodes.length})
            </div>

            {clientNodes.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-800 bg-black/60 p-6 text-center text-xs text-zinc-500">
                Nenhuma estação cliente conectada ao servidor neste momento. Assim que um PC abrir o ParksNM Client, ele aparecerá automaticamente neste mapa.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {clientNodes.map((node) => {
                  const isSelf = node.nodeId === myNodeId;
                  const stateBadge = !node.online
                    ? { label: 'Ausente', cls: 'bg-zinc-900 border-zinc-700 text-zinc-400' }
                    : node.standby
                    ? { label: 'Em Repouso', cls: 'bg-amber-500/15 border-amber-500/40 text-amber-300' }
                    : node.operatorUser
                    ? { label: 'Sessão Ativa', cls: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300' }
                    : { label: 'Tela de Login', cls: 'bg-sky-500/15 border-sky-500/40 text-sky-300' };

                  return (
                    <div
                      key={node.nodeId}
                      className={`rounded-xl border p-3.5 space-y-2.5 transition ${
                        node.online
                          ? node.standby
                            ? 'border-amber-500/35 bg-amber-950/5'
                            : 'border-zinc-800 bg-black/75 hover:border-zinc-700'
                          : 'border-zinc-900 bg-black/40 opacity-75'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-zinc-900 border border-zinc-700 flex items-center justify-center text-sky-300 shrink-0">
                            <Monitor className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-zinc-100 truncate">
                              {node.hostname} {isSelf ? '(Este PC)' : ''}
                            </div>
                            <div className="text-[11px] font-mono text-zinc-500 truncate">
                              {node.ip || '--'} • v{node.appVersion || '--'}
                            </div>
                          </div>
                        </div>
                        <span className={`px-2 py-0.5 rounded border text-[10px] font-mono shrink-0 ${stateBadge.cls}`}>
                          {stateBadge.label}
                        </span>
                      </div>

                      <div className="space-y-1 text-[11px] text-zinc-400 bg-[#09090b] border border-zinc-800/80 rounded-lg p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-zinc-500">
                            <User className="w-3 h-3" /> Login OLT:
                          </span>
                          <span className="font-mono font-semibold text-zinc-200 truncate">
                            {node.operatorUser || 'Não autenticado'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-zinc-500">Usuário PC:</span>
                          <span className="font-mono text-zinc-300 truncate">{node.osUser || '--'}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-zinc-500">
                            <Terminal className="w-3 h-3" /> Terminais SSH:
                          </span>
                          <span className="font-mono text-zinc-300">{node.sshSessionsCount ?? 0}</span>
                        </div>
                        {(node.operatorProfile || node.failoverEligible === false) && (
                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <span className="text-zinc-500">Perfil / Failover:</span>
                            <span
                              className={`px-1.5 py-0.2 rounded border font-mono text-[9px] uppercase ${
                                node.operatorProfile === 'noc'
                                  ? 'bg-emerald-950/40 border-emerald-700/50 text-emerald-300'
                                  : node.operatorProfile === 'admin'
                                  ? 'bg-amber-950/40 border-amber-700/50 text-amber-300'
                                  : 'bg-zinc-900 border-zinc-700 text-zinc-300'
                              }`}
                            >
                              {node.operatorProfile || 'comum'}
                              {node.failoverEligible === false ? ' • Sem Failover' : ''}
                            </span>
                          </div>
                        )}
                      </div>

                      {canControlRemote && node.operatorUser && (
                        <div className="flex items-center justify-between gap-2 text-[10px] pt-0.5">
                          <div className="flex items-center gap-1">
                            <span className="text-zinc-500">Editar perfil:</span>
                            <select
                              value={node.operatorProfile || 'operator'}
                              disabled={actionBusyKey !== null}
                              onChange={(e) =>
                                void handleQuickStationProfile(
                                  node.operatorUser || '',
                                  e.target.value as OperatorProfileName
                                )
                              }
                              className="bg-[#09090b] border border-zinc-700 rounded px-1.5 py-0.5 text-zinc-100 font-mono"
                            >
                              <option value="operator">Comum</option>
                              <option value="noc">NOC</option>
                              <option value="admin">Admin</option>
                              <option value="readonly">RO</option>
                            </select>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setUserFilterDraft(node.operatorUser || '');
                              setSubTab('users');
                            }}
                            className="text-sky-300 hover:text-sky-200 underline"
                          >
                            Gerenciar usuário
                          </button>
                        </div>
                      )}

                      {canControlRemote && !isSelf && (
                        <div className="flex items-center gap-1.5 pt-0.5">
                          {node.standby ? (
                            <button
                              type="button"
                              disabled={actionBusyKey !== null}
                              onClick={() => void handleRemoteAction(node.nodeId, 'resume', node.hostname)}
                              className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[11px] text-emerald-200 font-medium transition disabled:opacity-50"
                            >
                              <Power className="w-3 h-3" />
                              <span>Retomar</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={actionBusyKey !== null}
                              onClick={() => void handleRemoteAction(node.nodeId, 'standby', node.hostname)}
                              className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[11px] text-amber-200 font-medium transition disabled:opacity-50"
                            >
                              <Moon className="w-3 h-3" />
                              <span>Repouso</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={actionBusyKey !== null}
                            onClick={() => void handleRemoteAction(node.nodeId, 'logout', node.hostname)}
                            className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-[11px] text-rose-200 font-medium transition disabled:opacity-50"
                          >
                            <LogOut className="w-3 h-3" />
                            <span>Deslogar</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Estado do PC Local / Pareamento Admin */}
        {(localStatus?.role === 'admin' || localStatus?.pairingRequired) && (
          <div className="bg-[#09090b] border border-zinc-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <HardDrive className="w-4 h-4 text-[#e07a3f]" />
                <span>Espelho Completo neste PC ({localStatus?.role || serverInfo?.role})</span>
              </div>
              <div className="flex items-center gap-3 text-[11px] font-mono text-zinc-400">
                {localStatus?.mirroredReleasesVersion && (
                  <span>/downloads espelhado: v{localStatus.mirroredReleasesVersion}</span>
                )}
                {localStatus?.lastSyncAt && (
                  <span>Último espelho: {new Date(localStatus.lastSyncAt).toLocaleString('pt-BR')}</span>
                )}
              </div>
            </div>

            {localStatus?.pairingRequired && (
              <form onSubmit={handlePairAdmin} className="flex flex-wrap items-center gap-2 p-3 rounded-lg bg-amber-950/25 border border-amber-800/60">
                <KeyRound className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="text-xs text-amber-200">
                  Informe a senha técnica do repositório para parear o espelho completo e /downloads neste PC Admin:
                </span>
                <input
                  type="password"
                  value={pairPwd}
                  onChange={(e) => setPairPwd(e.target.value)}
                  placeholder="Senha técnica do Portal"
                  className="px-2.5 py-1 rounded bg-black border border-zinc-700 text-xs text-zinc-100 w-48"
                  required
                />
                <button
                  type="submit"
                  disabled={pairBusy}
                  className="px-3 py-1 rounded bg-amber-500 hover:bg-amber-400 text-black text-xs font-semibold disabled:opacity-50"
                >
                  {pairBusy ? 'Pareando...' : 'Parear Admin'}
                </button>
              </form>
            )}
          </div>
        )}

        {/* Revisões do Servidor */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {[
            { label: 'Inventário & OLTs', val: revisions?.inventory },
            { label: 'Topologia & Mapa', val: revisions?.layout },
            { label: 'Cache Óptico', val: revisions?.cache },
            { label: 'Histórico ONUs', val: revisions?.onuTracker },
            { label: 'Auditoria', val: revisions?.audit },
            { label: 'Repositório /downloads', val: revisions?.releases }
          ].map((item) => (
            <div key={item.label} className="bg-[#09090b] border border-zinc-800 rounded-lg px-3 py-2">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500 truncate">{item.label}</div>
              <div className="text-xs font-mono text-zinc-200 mt-0.5 truncate">{item.val || '--'}</div>
            </div>
          ))}
        </div>

        {lastReconcileAt && (
          <div className="flex items-center gap-2 text-xs text-emerald-300 bg-emerald-950/20 border border-emerald-900/50 rounded-lg px-3 py-2">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>
              Última reconciliação pós-failover registrada em{' '}
              <strong className="font-mono">{new Date(lastReconcileAt).toLocaleString('pt-BR')}</strong>.
            </span>
          </div>
        )}

        {/* Tabela Detalhada de Nós Conectados */}
        <div className="bg-[#09090b] border border-zinc-800 rounded-xl overflow-hidden">
          <div className="px-4 py-2.5 border-b border-zinc-800 flex items-center justify-between text-xs font-semibold text-zinc-200">
            <span>Registro Detalhado de Estações</span>
            <span className="font-mono text-[10px] text-zinc-500">
              Servidor ativo: {serverInfo?.hostname || '--'} ({serverInfo?.ips?.[0] || '--'}:{serverInfo?.port || 18200})
            </span>
          </div>

          {nodes.length === 0 ? (
            <div className="p-8 text-center text-xs text-zinc-500 space-y-1">
              <Clock className="w-5 h-5 mx-auto text-zinc-600" />
              <p>Nenhuma estação reportou heartbeat recente nesta sessão do servidor.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-black text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
                  <tr>
                    <th className="py-2 px-3">Estado</th>
                    <th className="py-2 px-3">Papel</th>
                    <th className="py-2 px-3">Estação / IP</th>
                    <th className="py-2 px-3">Operador SSH / PC</th>
                    <th className="py-2 px-3">Versão</th>
                    <th className="py-2 px-3">Sincronia</th>
                    <th className="py-2 px-3">Último Sinal</th>
                    {canControlRemote && <th className="py-2 px-3 text-right">Ações</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900">
                  {nodes.map((node) => {
                    const isSelf = node.nodeId === myNodeId;
                    return (
                      <tr key={node.nodeId} className="hover:bg-zinc-900/50">
                        <td className="py-2 px-3 whitespace-nowrap">
                          {!node.online ? (
                            <span className="inline-flex items-center gap-1 text-zinc-500">
                              <WifiOff className="w-3.5 h-3.5" /> Ausente
                            </span>
                          ) : node.standby ? (
                            <span className="inline-flex items-center gap-1 text-amber-300">
                              <Moon className="w-3.5 h-3.5" /> Repouso
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-emerald-400">
                              <Wifi className="w-3.5 h-3.5" /> Online
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 uppercase font-mono text-[11px] text-zinc-200">{node.role}</td>
                        <td className="py-2 px-3">
                          <div className="font-medium text-zinc-100">{node.hostname}</div>
                          <div className="font-mono text-[10px] text-zinc-500">{node.ip || '--'}</div>
                        </td>
                        <td className="py-2 px-3">
                          <div className="font-mono text-zinc-200">{node.operatorUser || '--'}</div>
                          <div className="font-mono text-[10px] text-zinc-500">
                            {node.osUser ? `PC: ${node.osUser}` : '--'}
                            {node.sshSessionsCount ? ` • ${node.sshSessionsCount} SSH` : ''}
                          </div>
                        </td>
                        <td className="py-2 px-3 font-mono text-zinc-300">{node.appVersion || '--'}</td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          {node.role === 'admin' ? (
                            node.paired ? (
                              <span className="inline-flex items-center gap-1 text-emerald-300">
                                <CheckCircle2 className="w-3.5 h-3.5" /> Pareado
                                {node.mirroredReleasesVersion ? ` (v${node.mirroredReleasesVersion})` : ''}
                              </span>
                            ) : (
                              <span className="text-amber-300">Aguardando pareamento</span>
                            )
                          ) : (
                            <span className="text-zinc-400">
                              {node.lastSyncAt ? new Date(node.lastSyncAt).toLocaleTimeString('pt-BR') : 'Sincronizado'}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px] text-zinc-400">
                          {new Date(node.lastSeenAt).toLocaleTimeString('pt-BR')}
                        </td>
                        {canControlRemote && (
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {isSelf ? (
                              <span className="text-[10px] font-mono text-zinc-500">Estação atual</span>
                            ) : (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={actionBusyKey !== null}
                                  onClick={() =>
                                    void handleRemoteAction(
                                      node.nodeId,
                                      node.standby ? 'resume' : 'standby',
                                      node.hostname
                                    )
                                  }
                                  className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-200"
                                >
                                  {node.standby ? 'Retomar' : 'Repouso'}
                                </button>
                                <button
                                  type="button"
                                  disabled={actionBusyKey !== null}
                                  onClick={() => void handleRemoteAction(node.nodeId, 'logout', node.hostname)}
                                  className="px-2 py-1 rounded bg-rose-950/40 hover:bg-rose-900/50 border border-rose-700/50 text-[10px] text-rose-200"
                                >
                                  Deslogar
                                </button>
                                {node.operatorUser && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setUserFilterDraft(node.operatorUser || '');
                                      setSubTab('users');
                                    }}
                                    className="px-2 py-1 rounded bg-sky-950/40 hover:bg-sky-900/50 border border-sky-700/50 text-[10px] text-sky-200"
                                  >
                                    Perfil
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
          </>
        )}
      </div>
    </div>
  );
};
