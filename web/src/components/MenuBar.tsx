import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Lock,
  LogOut,
  Menu,
  Palette,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  User,
  Link2
} from 'lucide-react';
import {
  THEME_CATEGORY_LABELS,
  THEME_CATEGORY_ORDER,
  UNM_THEMES,
  getParksTheme
} from '../themes';
import type {
  AdvancedSubTool,
  ClientModeTag,
  ConfMeta,
  OltDevice,
  OltRuntimeState,
  OperatorSessionInfo,
  ProgressiveSyncState,
  ServerInfo,
  WorkspaceTabKind
} from '../types';
import { InfoTip } from './InfoTip';
import { ParksBrandLogo } from './ParksBrandLogo';
import { fetchAndSaveToDownloads } from '../utils/csvExport';

export interface MenuBarProps {
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  selectedOltId: string | null;
  progressiveSync?: ProgressiveSyncState;
  meta: ConfMeta;
  serverInfo?: ServerInfo | null;
  clientMode?: ClientModeTag;
  theme: string;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  inspectorOpen: boolean;
  isSyncing: boolean;
  unconfCount: number;
  blacklistCount?: number;
  anomalyCount: number;
  confirmedOutagesCount?: number;
  possibleOutagesCount?: number;
  voalleConnected?: boolean;
  voalleCacheEntries?: number;
  onOpenMassOutageDrawer?: () => void;
  onOpenVoalleModal?: () => void;
  onOpenTab: (
    kind: WorkspaceTabKind,
    opts?: {
      oltId?: string;
      iface?: string;
      subTool?: AdvancedSubTool;
      operationsSubTab?: 'incidents' | 'alarms' | 'maintenance' | 'reports' | 'notes';
      clusterSubTab?: 'stations' | 'users';
      userFilter?: string;
    }
  ) => void;
  onOpenProvisionModal: () => void;
  onSaveStartup: (oltId: string) => void;
  onBackupConfig: (oltId: string) => void;
  onPingAll: () => void;
  onSync: () => void;
  onToggleProgressive: () => void;
  onRefreshProgressive: () => void;
  onOpenUnlock: () => void;
  onOpenFirstBoot: () => void;
  onOpenAddOlt: () => void;
  onOpenCtrlF: () => void;
  onOpenSsh: (oltId?: string) => void;
  onToggleInspector: () => void;
  onSelectTheme: (themeId: string) => void;
  onEnterStandby?: () => void;
  onRetryUpstream?: () => void;
  onOpenServerSwitch?: () => void;
  onOpenDownloadsPortal?: () => void;
  onCheckUpdates?: () => void;
  operator?: OperatorSessionInfo | null;
  onLogoutOperator?: () => void;
}

interface MenuEntry {
  label: string;
  shortcut?: string;
  divider?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export const MenuBar: React.FC<MenuBarProps> = ({
  olts,
  states,
  selectedOltId,
  progressiveSync,
  meta,
  serverInfo,
  clientMode,
  theme,
  sidebarOpen = true,
  onToggleSidebar,
  inspectorOpen,
  isSyncing,
  unconfCount,
  blacklistCount = 0,
  anomalyCount,
  onOpenTab,
  onOpenProvisionModal,
  onSaveStartup,
  onBackupConfig,
  onPingAll,
  onSync,
  onToggleProgressive,
  onRefreshProgressive,
  onOpenUnlock,
  onOpenFirstBoot,
  onOpenAddOlt,
  onOpenCtrlF,
  onOpenSsh,
  onToggleInspector,
  onSelectTheme,
  onEnterStandby,
  onRetryUpstream,
  onOpenServerSwitch,
  onOpenDownloadsPortal,
  onCheckUpdates,
  operator,
  onLogoutOperator,
  confirmedOutagesCount = 0,
  possibleOutagesCount = 0,
  voalleConnected = false,
  voalleCacheEntries = 0,
  onOpenMassOutageDrawer,
  onOpenVoalleModal
}) => {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [themeModeFilter, setThemeModeFilter] = useState<'all' | 'dark' | 'light'>('all');
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const targetOltId = selectedOltId || olts[0]?.id || null;
  const onlineCount = olts.filter((o) => states[o.id]?.status === 'online' || states[o.id]?.status === 'degraded').length;
  const offlineCount = olts.filter((o) => states[o.id]?.status === 'offline').length;
  const protectedOlts = olts.filter((o) => states[o.id]?.overload?.state === 'protected');
  const formatEta = (sec: number) => (sec >= 60 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${sec}s`);
  const currentThemeObj = getParksTheme(theme);

  const isWebMode = typeof window !== 'undefined' && !(window as any).pywebview?.api;
  const isClientRole =
    isWebMode ||
    clientMode === 'client' ||
    clientMode === 'client-failover-admin' ||
    String(operator?.originRole || '').toLowerCase() === 'client' ||
    String(operator?.originRole || '').toLowerCase() === 'web';
  const isAdminUser =
    Boolean(operator?.canManageServer || operator?.isAdmin || operator?.profile === 'admin') ||
    (!isWebMode && !isClientRole && Boolean(operator) && (!operator?.profile || operator.profile === 'admin'));
  const isNocOrAdmin =
    Boolean(operator?.canUseAdvancedTools || operator?.isNoc || operator?.profile === 'noc') || isAdminUser;
  const canSeeCluster = isAdminUser || isNocOrAdmin || !isClientRole;

  const menus: { key: string; label: string; items: MenuEntry[] }[] = [
    {
      key: 'sistema',
      label: 'Sistema',
      items: [
        ...(isAdminUser ? [{ label: 'Anexar Nova OLT...', onClick: onOpenAddOlt }] : []),
        { label: 'Atualizar OLTs e PONs', onClick: onRefreshProgressive },
        { label: 'Atualizar Lista de OLTs', onClick: onSync },
        ...(onEnterStandby
          ? [{ label: 'Entrar em Repouso (Pausar Conexões)', onClick: onEnterStandby, divider: true }]
          : []),
        ...(isAdminUser
          ? [
              {
                label:
                  serverInfo?.role === 'server'
                    ? 'Setup Especializado do Servidor...'
                    : 'Assistente de Configuração Inicial...',
                onClick: onOpenFirstBoot,
                divider: true
              }
            ]
          : []),
        ...(meta.needsCustomMaster && isAdminUser
          ? [{ label: 'Desbloquear Cofre Criptografado', onClick: onOpenUnlock }]
          : []),
        ...(onOpenServerSwitch
          ? [{ label: 'Conectar / Trocar Servidor...', onClick: onOpenServerSwitch, divider: true }]
          : []),
        {
          label: 'Portal de Downloads (/downloads)',
          onClick: () => (onOpenDownloadsPortal ? onOpenDownloadsPortal() : window.open('/downloads', '_blank')),
          divider: !onOpenServerSwitch
        },
        ...(onCheckUpdates ? [{ label: 'Verificar Atualizações...', onClick: onCheckUpdates }] : []),
        {
          label: 'Enviar / Exportar Pacote Diagnóstico...',
          onClick: () =>
            void fetchAndSaveToDownloads(
              '/api/telemetry/diagnostic-bundle',
              'ParksNM_Diagnostico_Completo',
              { method: 'POST', body: JSON.stringify({ limit: 500 }) },
              'json'
            )
        },
        ...(canSeeCluster
          ? [{ label: 'Cluster, Nós & Sincronização', onClick: () => onOpenTab('cluster-nodes', { clusterSubTab: 'stations' }), divider: true }]
          : []),
        ...(isAdminUser
          ? [
              { label: 'Gestão Simplificada de Usuários (Cluster)', onClick: () => onOpenTab('cluster-nodes', { clusterSubTab: 'users' }) },
              { label: 'Telemetria & Saúde (Diagnóstico)', onClick: () => onOpenTab('telemetry') }
            ]
          : []),
        { label: 'Log de Auditoria (Usuários)', onClick: () => onOpenTab('audit-logs'), divider: !canSeeCluster },
        { label: 'Configurações & Temas UNM2000', onClick: () => onOpenTab('settings') }
      ]
    },
    {
      key: 'rede',
      label: 'Rede',
      items: [
        { label: 'Topologia Principal (Canvas)', onClick: () => onOpenTab('topology') },
        { label: 'Consulta Global ONUs (Cidade)', onClick: () => onOpenTab('global-query'), divider: true },
        { label: 'Tabela Global de MACs & VLANs', onClick: () => onOpenTab('global-macs') },
        { label: 'Análise de Potência Óptica', onClick: () => onOpenTab('optical-analysis') },
        { label: `Desprovisionadas Geral (${unconfCount})`, onClick: () => onOpenTab('global-unauth') },
        { label: `Blacklist Geral (${blacklistCount})`, onClick: () => onOpenTab('global-blacklist') },
        { label: `Anomalias & Duplicadas (${anomalyCount})`, onClick: () => onOpenTab('global-anomalies') },
        {
          label: 'Incidentes, Alarmes & Relatórios',
          onClick: () => onOpenTab('operations', { operationsSubTab: 'incidents' }),
          divider: true
        },
        { label: 'Status, Latência & Downtime', onClick: () => onOpenTab('performance') },
        { label: 'Auto-Inspeção & Boletim Executivo', onClick: () => onOpenTab('auto-inspection') },
        { label: 'Auditoria de Usuários & Comandos SSH', onClick: () => onOpenTab('audit-logs') },
        { label: 'Ping ICMP (Todas OLTs)', onClick: onPingAll, divider: true },
        {
          label: inspectorOpen ? 'Ocultar Painel Inspetor' : 'Mostrar Painel Inspetor',
          onClick: onToggleInspector
        }
      ]
    },
    {
      key: 'servicos',
      label: 'Serviços',
      items: [
        {
          label: 'Provisionar Nova ONU...',
          disabled: !targetOltId,
          onClick: onOpenProvisionModal
        },
        {
          label: 'Gerenciar ONUs & Sinais (OLT)',
          disabled: !targetOltId,
          divider: true,
          onClick: () => targetOltId && onOpenTab('olt-onus', { oltId: targetOltId })
        },
        {
          label: 'Desprovisionadas da OLT',
          disabled: !targetOltId,
          onClick: () => targetOltId && onOpenTab('olt-unauth', { oltId: targetOltId })
        },
        {
          label: 'Abrir Chassi / Faceplate',
          disabled: !targetOltId,
          onClick: () => targetOltId && onOpenTab('olt-shelf', { oltId: targetOltId })
        },
        {
          label: 'Profiles, VLANs & Blacklist',
          disabled: !targetOltId,
          onClick: () => targetOltId && onOpenTab('olt-profiles', { oltId: targetOltId })
        },
        {
          label: 'Tráfego & Histórico de Backups',
          disabled: !targetOltId,
          onClick: () => targetOltId && onOpenTab('olt-traffic', { oltId: targetOltId })
        },
        ...(isNocOrAdmin
          ? [
              {
                label: 'Migração PON / ONU (PonShift)',
                divider: true,
                onClick: () => onOpenTab('advanced-tools', { subTool: 'migration' })
              },
              {
                label: 'Edição em Lote & CSV',
                onClick: () => onOpenTab('advanced-tools', { subTool: 'batch' })
              },
              {
                label: 'Comparador de Profiles',
                onClick: () => onOpenTab('advanced-tools', { subTool: 'profiles-compare' })
              },
              {
                label: 'Diff & Contingência de Backups',
                onClick: () => onOpenTab('advanced-tools', { subTool: 'backup-diff' })
              },
              {
                label: 'Reparos & Console CLI Parks (Risco)',
                onClick: () => onOpenTab('advanced-tools', { subTool: 'cli' })
              },
              {
                label: 'Salvar na Flash (copy r s)',
                disabled: !targetOltId,
                divider: true,
                onClick: () => targetOltId && onSaveStartup(targetOltId)
              },
              {
                label: 'Gerar Backup running-config agora',
                disabled: !targetOltId,
                onClick: () => targetOltId && onBackupConfig(targetOltId)
              }
            ]
          : [])
      ]
    },
    {
      key: 'ferramentas',
      label: 'Ferramentas',
      items: [
        { label: 'Busca Global / Progressiva', shortcut: 'Ctrl+F', onClick: onOpenCtrlF },
        ...(isNocOrAdmin
          ? [
              {
                label: 'Cliente Terminal SSH Universal',
                divider: true,
                onClick: () => onOpenSsh(targetOltId || undefined)
              }
            ]
          : []),
        { label: 'Tabela Global de MAC Address', onClick: () => onOpenTab('global-macs') },
        {
          label: 'Ping, Tracert & Scripts ONU Roteada',
          onClick: () => onOpenTab('network-tools')
        },
        {
          label: progressiveSync?.paused ? 'Retomar Carga Progressiva' : 'Pausar Carga Progressiva',
          onClick: onToggleProgressive,
          divider: true
        }
      ]
    }
  ];

  return (
    <header
      ref={barRef}
      className="pnm-menubar relative z-40 flex flex-col shrink-0 select-none"
    >
      {/* Topbar Única de Precisão */}
      <div
        className="px-2 flex items-center justify-between gap-1.5 max-w-full"
        style={{ height: 'var(--pnm-topbar-h)' }}
      >
        {/* Esquerda: Sidebar toggle + Marca + Menus Limpos */}
        <div className="flex items-center gap-1 min-w-0 shrink-0">
          {onToggleSidebar && (
            <button
              type="button"
              onClick={onToggleSidebar}
              title={sidebarOpen ? 'Ocultar Árvore de Rede' : 'Mostrar Árvore de Rede'}
              className={`pnm-btn p-1 shrink-0 ${
                sidebarOpen
                  ? 'text-[var(--pnm-text-primary)]'
                  : 'text-[var(--pnm-text-secondary)]'
              }`}
              style={
                sidebarOpen
                  ? {
                      backgroundColor: 'var(--pnm-bg-selected)',
                      borderColor: 'var(--pnm-border-focus)'
                    }
                  : undefined
              }
            >
              <PanelLeft className="w-3.5 h-3.5" />
            </button>
          )}

          <div className="flex items-center gap-1.5 pr-1 shrink-0">
            <ParksBrandLogo
              size="sm"
              showWordmark
              compactWordmark
              version={`v${serverInfo?.version || '3.6.0'}`}
            />
          </div>

          {/* Mobile/Compact Unified Menu (<640px) */}
          <div className="relative sm:hidden shrink-0">
            <button
              type="button"
              onClick={() => setOpenMenu(openMenu === '__compact__' ? null : '__compact__')}
              className="pnm-btn px-2 py-0.5 text-[11px] flex items-center gap-1"
            >
              <Menu className="w-3.5 h-3.5" />
              <span>Menu</span>
            </button>
            {openMenu === '__compact__' && (
              <div
                style={{
                  backgroundColor: 'var(--pnm-bg-surface)',
                  borderColor: 'var(--pnm-border-strong)'
                }}
                className="pnm-dropdown-clamp fixed left-2 top-10 z-[70] w-[min(19rem,calc(100vw-16px))] max-h-[calc(100vh-52px)] overflow-y-auto border rounded-xl shadow-2xl p-1.5 space-y-2"
              >
                {menus.map((m) => (
                  <div key={m.key} className="space-y-0.5">
                    <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--pnm-text-muted)] flex items-center gap-1">
                      <ChevronRight className="w-3 h-3" />
                      <span>{m.label}</span>
                    </div>
                    {m.items.map((it, idx) => (
                      <button
                        key={idx}
                        type="button"
                        disabled={it.disabled}
                        onClick={() => {
                          setOpenMenu(null);
                          it.onClick();
                        }}
                        className="w-full px-3 py-1.5 text-left rounded flex items-center justify-between gap-2 text-[11px] text-[var(--pnm-text-primary)] hover:bg-[var(--pnm-bg-elevated)] disabled:opacity-40"
                      >
                        <span className="truncate">{it.label}</span>
                        {it.shortcut && (
                          <span className="font-mono text-[9px] text-[var(--pnm-text-muted)]">{it.shortcut}</span>
                        )}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Desktop Menus (>=640px) */}
          <nav className="hidden sm:flex items-center gap-0.5 text-[11px] shrink-0">
            {menus.map((m) => {
              const isOpen = openMenu === m.key;
              return (
                <div key={m.key} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setOpenMenu(isOpen ? null : m.key)}
                    onMouseEnter={() => {
                      if (openMenu && openMenu !== m.key && openMenu !== 'themes') setOpenMenu(m.key);
                    }}
                    style={
                      isOpen
                        ? {
                            backgroundColor: 'var(--pnm-bg-hover)',
                            color: 'var(--pnm-text-primary)'
                          }
                        : undefined
                    }
                    className={`pnm-pill px-2 py-1 rounded transition whitespace-nowrap ${
                      isOpen
                        ? 'font-medium'
                        : 'text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)] hover:bg-[var(--pnm-bg-elevated)]'
                    }`}
                  >
                    {m.label}
                  </button>

                  {isOpen && (
                    <div
                      style={{
                        backgroundColor: 'var(--pnm-bg-surface)',
                        borderColor: 'var(--pnm-border-strong)'
                      }}
                      className="pnm-dropdown-clamp absolute left-0 top-full mt-1 z-[70] min-w-[252px] border rounded-lg shadow-2xl py-1"
                    >
                      {m.items.map((it, idx) => (
                        <React.Fragment key={idx}>
                          {it.divider && (
                            <div
                              className="my-1 border-t"
                              style={{ borderColor: 'var(--pnm-border-default)' }}
                            />
                          )}
                          <button
                            type="button"
                            disabled={it.disabled}
                            onClick={() => {
                              setOpenMenu(null);
                              it.onClick();
                            }}
                            className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-3 text-[11px] text-[var(--pnm-text-primary)] hover:bg-[var(--pnm-bg-elevated)] disabled:opacity-40 disabled:pointer-events-none transition-colors"
                          >
                            <span className="truncate">{it.label}</span>
                            {it.shortcut && (
                              <span className="font-mono pnm-num text-[10px] text-[var(--pnm-text-muted)] shrink-0">
                                {it.shortcut}
                              </span>
                            )}
                          </button>
                        </React.Fragment>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
        </div>

        {/* Centro: Busca Global Estilo Spotlight */}
        <div className="flex-1 min-w-0 flex justify-center overflow-hidden px-1">
          <button
            type="button"
            onClick={onOpenCtrlF}
            title="Busca Global / Progressiva (Ctrl+F)"
            style={{
              backgroundColor: 'var(--pnm-bg-canvas)',
              borderColor: 'var(--pnm-border-default)',
              color: 'var(--pnm-text-secondary)'
            }}
            className="pnm-pill w-full max-w-[340px] min-w-0 h-[26px] px-2 rounded-md border hover:border-[var(--pnm-border-strong)] flex items-center justify-center sm:justify-between gap-1.5 text-[11px] overflow-hidden"
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <Search className="w-3 h-3 shrink-0" style={{ color: 'var(--pnm-text-muted)' }} />
              <span className="hidden lg:inline truncate text-[var(--pnm-text-muted)]">
                Localizar ONU, serial, OLT...
              </span>
            </span>
            <kbd
              style={{
                backgroundColor: 'var(--pnm-bg-elevated)',
                borderColor: 'var(--pnm-border-default)',
                color: 'var(--pnm-text-secondary)'
              }}
              className="hidden sm:inline px-1.5 py-0.2 rounded border text-[9px] font-mono shrink-0"
            >
              Ctrl+F
            </kbd>
          </button>
        </div>

        {/* Direita: Pílulas de Estado Compactas sem Quebra de Linha */}
        <div className="flex items-center gap-1.5 shrink-0">
          {protectedOlts.length > 0 && (
            <InfoTip term="sobrecarga" showIcon={false}>
              <button
                type="button"
                onClick={() => onOpenTab('operations', { operationsSubTab: 'incidents' })}
                title={`Sobrecarga detectada — proteção ativa: ${protectedOlts
                  .map((o) => `${o.name} (${states[o.id]?.overload?.reason || 'carga'})`)
                  .join(' • ')}`}
                style={{
                  backgroundColor: 'var(--pnm-critical-soft)',
                  borderColor: 'var(--pnm-critical-border)',
                  color: 'var(--pnm-critical)'
                }}
                className="pnm-pill hidden md:inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-mono pnm-num text-[10px] whitespace-nowrap"
              >
                <ShieldAlert className="w-3 h-3" />
                <span>{protectedOlts.length}</span>
              </button>
            </InfoTip>
          )}

          {meta.needsCustomMaster && isAdminUser && (
            <button
              type="button"
              onClick={onOpenUnlock}
              title="Desbloquear Cofre Local AES-256"
              style={{
                backgroundColor: 'var(--pnm-warn-soft)',
                borderColor: 'var(--pnm-warn-border)',
                color: 'var(--pnm-warn)'
              }}
              className="pnm-pill inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-mono whitespace-nowrap"
            >
              <Lock className="w-3 h-3" />
              <span className="hidden xl:inline">Cofre</span>
            </button>
          )}

          {(() => {
            const isRemoteHost =
              typeof window !== 'undefined' &&
              window.location.hostname !== '127.0.0.1' &&
              window.location.hostname !== 'localhost';
            const badgeAction = onOpenServerSwitch || onRetryUpstream;
            let dot = 'var(--pnm-ok)';
            let soft = 'var(--pnm-ok-soft)';
            let brd = 'var(--pnm-ok-border)';
            let fg = 'var(--pnm-ok)';
            let text = 'Admin Local';
            let tip = 'Instância Admin local isolada — clique para configurar Servidor';
            let onClickFn: (() => void) | undefined = badgeAction;

            if (serverInfo?.role === 'backup' || clientMode === 'backup') {
              dot = 'var(--pnm-critical)';
              soft = 'var(--pnm-critical-soft)';
              brd = 'var(--pnm-critical-border)';
              fg = 'var(--pnm-critical)';
              text = 'Tier 3 • Contingência';
              tip = 'Backup Local (Sob Demanda) — Clique para conectar ao Servidor';
            } else if (clientMode === 'client-failover-admin') {
              dot = 'var(--pnm-warn)';
              soft = 'var(--pnm-warn-soft)';
              brd = 'var(--pnm-warn-border)';
              fg = 'var(--pnm-warn)';
              text = `Tier 2 • Failover → ${serverInfo?.hostname || 'Admin'}`;
              tip = `Servidor principal offline — Failover ao Admin (${serverInfo?.hostname || 'Admin'})`;
            } else if (clientMode === 'auto-disabled-admin') {
              text = 'Tier 1 • LAN Standby';
              tip = `Servidor ${serverInfo?.hostname || 'LAN'} detectado — Admin em Standby`;
            } else if (
              clientMode === 'client' ||
              (serverInfo?.role === 'server' &&
                isRemoteHost &&
                clientMode !== 'server-console' &&
                clientMode !== 'server-setup')
            ) {
              dot = 'var(--pnm-good)';
              soft = 'var(--pnm-good-soft)';
              brd = 'var(--pnm-good-border)';
              fg = 'var(--pnm-good)';
              text = `Tier 1 • ${serverInfo?.hostname || 'Servidor'}`;
              tip = `Conectado ao servidor ${serverInfo?.hostname || window.location.hostname}. Clique para trocar.`;
            } else if (serverInfo?.role === 'server') {
              const cnt = serverInfo.connectedNodesCount ?? serverInfo.clientsCount ?? 0;
              text = `Tier 1 • Servidor (${cnt})`;
              tip = `Rodando em Servidor (${serverInfo.ips?.join(', ') || '0.0.0.0'}:${serverInfo.port})`;
              onClickFn = () => (canSeeCluster ? onOpenTab('cluster-nodes') : badgeAction?.());
            } else if (
              clientMode === 'admin-failover' ||
              clientMode === 'admin-active' ||
              (serverInfo?.role === 'admin' && serverInfo?.servingLan)
            ) {
              dot = 'var(--pnm-warn)';
              soft = 'var(--pnm-warn-soft)';
              brd = 'var(--pnm-warn-border)';
              fg = 'var(--pnm-warn)';
              text = 'Tier 2 • Admin Ativo';
              tip = `Admin ativo servindo clientes na LAN (${serverInfo?.ips?.join(', ') || '0.0.0.0'}:${serverInfo?.port ?? 18200})`;
            } else {
              dot = 'var(--pnm-text-muted)';
              soft = 'var(--pnm-bg-canvas)';
              brd = 'var(--pnm-border-default)';
              fg = 'var(--pnm-text-secondary)';
            }

            return (
              <button
                type="button"
                onClick={onClickFn}
                title={tip}
                style={{ backgroundColor: soft, borderColor: brd, color: fg }}
                className="pnm-pill hidden md:inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-mono max-w-[175px] truncate whitespace-nowrap"
              >
                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: dot }} />
                <span className="truncate">{text}</span>
              </button>
            );
          })()}

          <div
            style={{
              backgroundColor: 'var(--pnm-bg-canvas)',
              borderColor: 'var(--pnm-border-default)'
            }}
            className="flex items-center gap-1.5 px-2 py-0.5 rounded border font-mono pnm-num text-[10px] shrink-0"
          >
            <span className="flex items-center gap-1 font-medium" style={{ color: 'var(--pnm-ok)' }} title="OLTs Online">
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--pnm-ok)' }} />
              {onlineCount}
            </span>
            <span style={{ color: 'var(--pnm-text-muted)' }}>/</span>
            <span
              className="flex items-center gap-1 font-medium"
              style={{ color: offlineCount > 0 ? 'var(--pnm-critical)' : 'var(--pnm-text-muted)' }}
              title="OLTs Offline"
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: offlineCount > 0 ? 'var(--pnm-critical)' : 'var(--pnm-offline)' }}
              />
              {offlineCount}
            </span>
          </div>

          {onOpenVoalleModal && (
            <button
              type="button"
              onClick={onOpenVoalleModal}
              title={
                voalleConnected
                  ? `Voalle ERP conectado (${voalleCacheEntries} registros em cache)`
                  : `Conectar sessão pessoal Voalle ERP (${voalleCacheEntries} registros em cache)`
              }
              style={{
                backgroundColor: voalleConnected ? 'var(--pnm-ok-soft)' : 'var(--pnm-bg-canvas)',
                borderColor: voalleConnected ? 'var(--pnm-ok-border)' : 'var(--pnm-border-default)',
                color: voalleConnected ? 'var(--pnm-ok)' : 'var(--pnm-text-secondary)'
              }}
              className="pnm-ctrl-sm hidden md:inline-flex border font-mono pnm-num"
            >
              <Link2 className="w-3 h-3 shrink-0" />
              <span>{voalleConnected ? 'Voalle' : `Voalle (${voalleCacheEntries})`}</span>
            </button>
          )}

          {operator && (
            <div
              style={{
                backgroundColor: 'var(--pnm-bg-canvas)',
                borderColor: 'var(--pnm-border-default)'
              }}
              className="hidden sm:flex items-center gap-1 pl-2 pr-1 py-0.5 rounded border text-[10px] font-mono shrink-0"
            >
              <User className="w-3 h-3 shrink-0" style={{ color: 'var(--pnm-accent)' }} />
              <span
                className="hidden lg:inline max-w-[92px] truncate"
                style={{ color: 'var(--pnm-text-primary)' }}
                title={`Operador SSH: ${operator.username}`}
              >
                {operator.username}
              </span>
              {operator.profile && (
                <span
                  style={{
                    backgroundColor:
                      operator.profile === 'admin'
                        ? 'var(--pnm-warn-soft)'
                        : operator.profile === 'noc'
                        ? 'var(--pnm-ok-soft)'
                        : 'var(--pnm-bg-elevated)',
                    borderColor:
                      operator.profile === 'admin'
                        ? 'var(--pnm-warn-border)'
                        : operator.profile === 'noc'
                        ? 'var(--pnm-ok-border)'
                        : 'var(--pnm-border-default)',
                    color:
                      operator.profile === 'admin'
                        ? 'var(--pnm-warn)'
                        : operator.profile === 'noc'
                        ? 'var(--pnm-ok)'
                        : 'var(--pnm-text-secondary)'
                  }}
                  className="px-1 py-0.2 rounded border text-[9px] font-semibold"
                >
                  {operator.profile === 'readonly'
                    ? 'RO'
                    : operator.profile === 'field_tech'
                    ? 'CMP'
                    : operator.profile === 'noc'
                    ? 'NOC'
                    : operator.profile === 'admin'
                    ? 'ADM'
                    : 'OP'}
                </span>
              )}
              {onLogoutOperator && (
                <button
                  type="button"
                  onClick={onLogoutOperator}
                  title="Trocar usuário / Encerrar sessão SSH pessoal"
                  className="p-0.5 rounded text-[var(--pnm-text-muted)] hover:text-[var(--pnm-critical)] transition-colors shrink-0"
                >
                  <LogOut className="w-3 h-3" />
                </button>
              )}
            </div>
          )}

          {/* Theme Switcher */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setOpenMenu(openMenu === 'themes' ? null : 'themes')}
              title={`Tema atual: ${currentThemeObj.label} — ${currentThemeObj.tagline}`}
              style={{
                backgroundColor: 'var(--pnm-bg-canvas)',
                borderColor: 'var(--pnm-border-default)',
                color: 'var(--pnm-text-primary)'
              }}
              className="pnm-pill flex items-center gap-1.5 px-2 py-0.5 rounded border hover:border-[var(--pnm-border-strong)] text-[10px]"
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: currentThemeObj.accent }}
              />
              <Palette className="w-3 h-3 shrink-0 sm:hidden" style={{ color: 'var(--pnm-text-secondary)' }} />
              <span className="hidden xl:inline max-w-[105px] truncate font-medium">
                {currentThemeObj.label.replace(' (UNM)', '')}
              </span>
            </button>

            {openMenu === 'themes' && (
              <div
                style={{
                  backgroundColor: 'var(--pnm-bg-surface)',
                  borderColor: 'var(--pnm-border-strong)'
                }}
                className="pnm-dropdown-clamp absolute right-0 top-full mt-1 z-[70] w-[min(20rem,calc(100vw-16px))] max-h-[min(440px,calc(100vh-52px))] flex flex-col overflow-hidden border rounded-xl shadow-2xl"
              >
                <div
                  style={{
                    backgroundColor: 'var(--pnm-bg-shell)',
                    borderColor: 'var(--pnm-border-default)'
                  }}
                  className="px-2.5 py-2 border-b flex items-center justify-between gap-2 shrink-0"
                >
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { key: 'all', label: 'Todos' },
                        { key: 'dark', label: 'Escuros' },
                        { key: 'light', label: 'Claros' }
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.key}
                        type="button"
                        onClick={() => setThemeModeFilter(f.key)}
                        style={
                          themeModeFilter === f.key
                            ? {
                                backgroundColor: 'var(--pnm-accent)',
                                color: 'var(--pnm-accent-fg)'
                              }
                            : undefined
                        }
                        className={`px-2 py-0.5 rounded text-[10px] font-medium transition ${
                          themeModeFilter === f.key
                            ? ''
                            : 'text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)] hover:bg-[var(--pnm-bg-elevated)]'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onOpenTab('settings');
                      setOpenMenu(null);
                    }}
                    className="pnm-btn text-[10px] font-mono px-2 py-0.5"
                  >
                    Galeria ({UNM_THEMES.length})
                  </button>
                </div>

                <div className="overflow-y-auto p-1.5 space-y-2">
                  {THEME_CATEGORY_ORDER.map((cat) => {
                    const allInCat = UNM_THEMES.filter(
                      (t) => t.category === cat && (themeModeFilter === 'all' || t.mode === themeModeFilter)
                    );
                    if (allInCat.length === 0) return null;
                    const items = allInCat.slice(0, 12);
                    return (
                      <div key={cat} className="space-y-0.5">
                        <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--pnm-text-muted)] flex items-center justify-between">
                          <span>{THEME_CATEGORY_LABELS[cat]}</span>
                          <span className="font-mono pnm-num text-[9px]">
                            {items.length < allInCat.length ? `${items.length}/${allInCat.length}` : allInCat.length}
                          </span>
                        </div>
                        {items.map((t) => {
                          const active = t.id === currentThemeObj.id;
                          return (
                            <button
                              key={t.id}
                              type="button"
                              onClick={() => {
                                onSelectTheme(t.id);
                                setOpenMenu(null);
                              }}
                              style={
                                active
                                  ? {
                                      borderColor: 'var(--pnm-accent-border)',
                                      backgroundColor: 'var(--pnm-accent-soft)'
                                    }
                                  : undefined
                              }
                              className={`w-full px-2 py-1.5 rounded-lg border text-left flex items-center justify-between gap-2 transition ${
                                active
                                  ? 'text-[var(--pnm-text-primary)]'
                                  : 'border-transparent text-[var(--pnm-text-secondary)] hover:bg-[var(--pnm-bg-elevated)]'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <div
                                  className="flex items-center rounded overflow-hidden border shrink-0"
                                  style={{ borderColor: 'var(--pnm-border-strong)' }}
                                >
                                  <span className="w-2 h-4" style={{ backgroundColor: t.desk }} />
                                  <span className="w-2 h-4" style={{ backgroundColor: t.bg }} />
                                  <span className="w-1.5 h-4" style={{ backgroundColor: t.border }} />
                                  <span className="w-2 h-4" style={{ backgroundColor: t.accent }} />
                                </div>
                                <div className="min-w-0">
                                  <div className="text-[11px] font-medium truncate">
                                    {t.label.replace(' (UNM)', '')}
                                  </div>
                                  <div className="text-[9px] text-[var(--pnm-text-muted)] truncate">{t.tagline}</div>
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span
                                  style={{
                                    backgroundColor: 'var(--pnm-bg-canvas)',
                                    borderColor: 'var(--pnm-border-default)',
                                    color: 'var(--pnm-text-secondary)'
                                  }}
                                  className="text-[9px] font-mono px-1.5 py-0.5 rounded border"
                                >
                                  {t.badge}
                                </span>
                                {active && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: t.accent }} />}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {isAdminUser && (
            <button
              type="button"
              onClick={onOpenAddOlt}
              title="Anexar nova OLT à rede unificada"
              className="pnm-btn-primary hidden lg:inline-flex items-center gap-1 px-2 py-1 text-[10px] whitespace-nowrap"
            >
              <Plus className="w-3 h-3" />
              <span>OLT</span>
            </button>
          )}

          <button
            type="button"
            onClick={onRefreshProgressive}
            title="Sincronizar OLTs agora"
            className="pnm-btn p-1 shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                isSyncing || (progressiveSync?.active && !progressiveSync?.paused)
                  ? 'animate-spin text-[var(--pnm-accent)]'
                  : 'text-[var(--pnm-text-secondary)]'
              }`}
            />
          </button>

          <button
            type="button"
            onClick={onToggleInspector}
            title={inspectorOpen ? 'Ocultar Painel Inspetor' : 'Mostrar Painel Inspetor'}
            style={
              inspectorOpen
                ? {
                    backgroundColor: 'var(--pnm-bg-selected)',
                    borderColor: 'var(--pnm-border-focus)',
                    color: 'var(--pnm-text-primary)'
                  }
                : undefined
            }
            className="pnm-btn p-1 shrink-0 text-[var(--pnm-text-secondary)]"
          >
            <PanelRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Faixa Fixa em Fluxo do Carregamento das OLTs (Apenas durante carga ativa) */}
      {progressiveSync?.active && (
        <div
          data-testid="olt-loading-strip"
          style={{
            backgroundColor: 'var(--pnm-bg-shell)',
            borderColor: 'var(--pnm-border-subtle)'
          }}
          className="relative z-10 h-6 px-3 border-t flex items-center justify-between gap-3 overflow-hidden"
        >
          <div
            className="absolute inset-y-0 left-0 pointer-events-none transition-all duration-300"
            style={{
              width: `${Math.min(100, Math.max(0, progressiveSync.percent || 0))}%`,
              backgroundColor: 'var(--pnm-accent-soft)'
            }}
          />
          <div className="relative z-10 flex items-center gap-2 min-w-0 text-[10px] font-mono pnm-num text-[var(--pnm-text-primary)]">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${progressiveSync.paused ? '' : 'pnm-led-pulse'}`}
              style={{
                backgroundColor: progressiveSync.paused ? 'var(--pnm-warn)' : 'var(--pnm-accent)'
              }}
            />
            <span className="truncate">
              {progressiveSync.paused
                ? `Carga das OLTs pausada (${progressiveSync.percent}%)`
                : `Carregando OLTs: ${progressiveSync.percent}%${
                    progressiveSync.phase === 'ports' ? ' (PON)' : ''
                  }${progressiveSync.currentOltName ? ` • ${progressiveSync.currentOltName}` : ''}${
                    progressiveSync.etaSec && progressiveSync.etaSec > 0
                      ? ` • ~${formatEta(progressiveSync.etaSec)}`
                      : ''
                  }`}
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleProgressive}
            className="pnm-btn relative z-10 shrink-0 whitespace-nowrap inline-flex items-center gap-1 px-2 py-0.5 text-[10px]"
          >
            {progressiveSync.paused ? (
              <>
                <Play className="w-2.5 h-2.5" style={{ color: 'var(--pnm-ok)' }} />
                <span>Retomar</span>
              </>
            ) : (
              <>
                <Pause className="w-2.5 h-2.5" style={{ color: 'var(--pnm-warn)' }} />
                <span>Pausar</span>
              </>
            )}
          </button>
        </div>
      )}
    </header>
  );
};
