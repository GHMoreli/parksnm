import React from 'react';
import {
  Activity,
  Cpu,
  Globe,
  HardDrive,
  Plus,
  Radio,
  RefreshCw,
  Server,
  Terminal,
  Thermometer,
  Wifi,
  X
} from 'lucide-react';
import type {
  InspectorTarget,
  OltDevice,
  OltRuntimeState,
  ProgressiveSyncState,
  WorkspaceTabKind
} from '../types';
import { InfoTip } from './InfoTip';
import { FreshnessBadge } from './FreshnessBadge';
import { formatOltLabel } from '../utils/oltDisplay';

interface InspectorPanelProps {
  cityName: string;
  target: InspectorTarget;
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  progressiveSync?: ProgressiveSyncState;
  onClose: () => void;
  onOpenTab: (kind: WorkspaceTabKind, opts?: { oltId?: string; iface?: string }) => void;
  onCollectSummary: (oltId: string) => void;
  onCollectPonPort: (oltId: string, iface: string) => void;
  onProvisionOnu: (oltId: string, iface: string) => void;
  onPingOlt: (oltId: string) => void;
  onOpenSsh: (oltId: string) => void;
  isDrawer?: boolean;
}

function fmtKbps(kbps: number) {
  if (kbps >= 1000000) return `${(kbps / 1000000).toFixed(2)} Gbps`;
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)} Mbps`;
  return `${kbps} Kbps`;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  cityName,
  target,
  olts,
  states,
  progressiveSync,
  onClose,
  onOpenTab,
  onCollectSummary,
  onCollectPonPort,
  onProvisionOnu,
  onPingOlt,
  onOpenSsh,
  isDrawer = false
}) => {
  const renderContent = () => {
    if (target.kind === 'city') {
      let online = 0;
      let act = 0;
      let ina = 0;
      let inv = 0;
      let tot = 0;
      let unconf = 0;
      let rxKbps = 0;
      let txKbps = 0;

      for (const o of olts) {
        const st = states[o.id];
        if (!st) continue;
        if (st.status === 'online' || st.status === 'degraded') online++;
        for (const p of st.summary?.ponSummary || []) {
          act += p.act;
          ina += p.ina;
          inv += p.inv;
          tot += p.tot;
        }
        unconf += st.summary?.unconfiguredOnus?.length || 0;
        for (const iface of st.summary?.interfaces || []) {
          if (/^(?:10?giga-ethernet|giga-ethernet)/i.test(iface.iface) && iface.lineProtocol === 'up') {
            rxKbps += iface.inputRateKbps;
            txKbps += iface.outputRateKbps;
          }
        }
      }

      return (
        <div className="space-y-3 text-xs">
          <div className="flex items-center gap-2 pb-2 border-b border-zinc-800/80">
            <Globe className="w-4 h-4 text-zinc-300" />
            <div>
              <div className="font-semibold text-zinc-100">{cityName}</div>
              <div className="text-[10px] text-zinc-500">Escopo Cidade Unificada</div>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <FreshnessBadge timestamp={progressiveSync?.lastCompletedAt} label="Sync" compact />
            <FreshnessBadge timestamp={progressiveSync?.unconfiguredLastAt} label="Desprov." compact />
          </div>

          <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
            <div className="p-2 rounded bg-black border border-zinc-800/80">
              <div className="text-[10px] text-zinc-500">OLTs Online</div>
              <div className="text-emerald-400 font-semibold">
                {online} / {olts.length}
              </div>
            </div>
            <div className="p-2 rounded bg-black border border-zinc-800/80">
              <div className="text-[10px] text-zinc-500">Desprov.</div>
              <div className="text-amber-300 font-semibold">{unconf}</div>
            </div>
            <div className="p-2 rounded bg-black border border-zinc-800/80 col-span-2">
              <div className="text-[10px] text-zinc-500">ONUs Totais</div>
              <div className="text-zinc-200 mt-0.5">
                <strong className="text-emerald-400">{act}</strong> ACT •{' '}
                <strong className="text-rose-400">{ina}</strong> INA •{' '}
                <strong className="text-amber-400">{inv}</strong> INV ({tot})
              </div>
            </div>
            <div className="p-2 rounded bg-black border border-zinc-800/80 col-span-2">
              <div className="text-[10px] text-zinc-500">Uplink Agregado</div>
              <div className="text-zinc-200 mt-0.5">
                ↓ {fmtKbps(rxKbps)} • ↑ {fmtKbps(txKbps)}
              </div>
            </div>
          </div>

          {progressiveSync?.active && (
            <div className="p-2 rounded bg-black border border-zinc-800/80 font-mono text-[10px] text-zinc-400">
              Carga Progressiva: <strong className="text-zinc-100">{progressiveSync.percent}%</strong>{' '}
              {progressiveSync.currentOltName ? `(${progressiveSync.currentOltName})` : ''}
            </div>
          )}

          <div className="pt-1 space-y-1.5">
            <button
              onClick={() => onOpenTab('global-query')}
              className="w-full py-1.5 px-2.5 rounded bg-zinc-100 hover:bg-white text-black font-semibold text-xs"
            >
              Consulta Global ONUs
            </button>
            <button
              onClick={() => onOpenTab('global-anomalies')}
              className="w-full py-1.5 px-2.5 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-200 text-xs"
            >
              Ver Anomalias Ópticas
            </button>
          </div>
        </div>
      );
    }

    const olt = olts.find((o) => o.id === target.oltId);
    const st = olt ? states[olt.id] : undefined;
    const sum = st?.summary;
    if (!olt) {
      return <div className="text-xs text-zinc-500">Selecione um objeto na árvore ou topologia.</div>;
    }

    if (target.kind === 'olt') {
      let act = 0;
      let ina = 0;
      let inv = 0;
      let tot = 0;
      for (const p of sum?.ponSummary || []) {
        act += p.act;
        ina += p.ina;
        inv += p.inv;
        tot += p.tot;
      }

      return (
        <div className="space-y-3 text-xs">
          <div className="flex items-center justify-between pb-2 border-b border-zinc-800/80">
            <div className="min-w-0">
              <div className="font-semibold text-zinc-100 truncate">{formatOltLabel(olt)}</div>
              <div className="text-[10px] font-mono text-zinc-500">
                {olt.host}:{olt.port} • {st?.latencyMs != null ? `${st.latencyMs}ms` : st?.status || '--'}
              </div>
            </div>
            <Server className="w-4 h-4 text-zinc-400 shrink-0" />
          </div>

          <div className="space-y-1.5 text-[11px] font-mono">
            <div className="p-2 rounded bg-black border border-zinc-800/80 space-y-1">
              <div className="text-[10px] text-zinc-500">Hardware / FW</div>
              <div className="text-zinc-200 truncate">{sum?.inventory.productId || 'Sem resumo em cache'}</div>
              <div className="text-[10px] text-zinc-400">
                FW {sum?.version.systemVersion || '--'} • SN {sum?.inventory.hwSerial || '--'}
              </div>
              <div className="flex flex-wrap gap-1 pt-1">
                <FreshnessBadge timestamp={st?.summary?.collectedAt} label="Resumo" compact />
                <FreshnessBadge timestamp={st?.lastCheckAt} label="Ping" compact />
                {st?.snmp?.lastPollAt && <FreshnessBadge timestamp={st.snmp.lastPollAt} label="SNMP" compact />}
              </div>
            </div>

            {sum && (
              <>
                <div className="grid grid-cols-2 gap-1.5">
                  <div className="p-2 rounded bg-black border border-zinc-800/80">
                    <div className="text-[10px] text-zinc-500 flex items-center gap-1">
                      <Cpu className="w-3 h-3" />
                      <InfoTip term="cpu 5s" value={sum.cpu.fiveSec}>
                        <span>CPU (5s)</span>
                      </InfoTip>
                    </div>
                    <div className="text-zinc-100 font-semibold">{sum.cpu.fiveSec ?? '--'}%</div>
                  </div>
                  <div className="p-2 rounded bg-black border border-zinc-800/80">
                    <div className="text-[10px] text-zinc-500 flex items-center gap-1">
                      <HardDrive className="w-3 h-3" />
                      <InfoTip term="memória" value={sum.memory.usedPct}>
                        <span>RAM</span>
                      </InfoTip>
                    </div>
                    <div className="text-zinc-100 font-semibold">{sum.memory.usedPct ?? '--'}%</div>
                  </div>
                </div>

                <div className="p-2 rounded bg-black border border-zinc-800/80">
                  <div className="text-[10px] text-zinc-500">
                    <InfoTip term="act / ina / tot">
                      <span>ONUs / Desprov.</span>
                    </InfoTip>
                  </div>
                  <div className="text-zinc-200 mt-0.5">
                    <strong className="text-emerald-400">{act}</strong>/
                    <strong className="text-rose-400">{ina}</strong>/
                    <strong className="text-amber-400">{inv}</strong> ({tot}) • Desprov:{' '}
                    <strong className="text-zinc-100">{sum.unconfiguredOnus.length}</strong>
                  </div>
                </div>

                {sum.temperatures.length > 0 && (
                  <div className="p-2 rounded bg-black border border-zinc-800/80">
                    <div className="text-[10px] text-zinc-500 flex items-center gap-1">
                      <Thermometer className="w-3 h-3" />
                      <InfoTip term="temperatura">
                        <span>Temp / Fans</span>
                      </InfoTip>
                    </div>
                    <div className="text-zinc-300 mt-0.5">
                      {sum.temperatures.slice(0, 2).map((t) => `${t.tempC.toFixed(0)}°C`).join(' / ')} • Fans:{' '}
                      {sum.fanModuleStatus || `${sum.fans.length}`}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="grid grid-cols-2 gap-1.5 pt-1">
            <button
              onClick={() => onOpenTab('olt-shelf', { oltId: olt.id })}
              className="py-1.5 px-2 rounded bg-zinc-100 hover:bg-white text-black font-semibold text-[11px]"
            >
              Chassi
            </button>
            <button
              onClick={() => onOpenTab('olt-onus', { oltId: olt.id })}
              className="py-1.5 px-2 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-200 text-[11px]"
            >
              ONUs
            </button>
            <button
              onClick={() => onCollectSummary(olt.id)}
              className="py-1.5 px-2 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-300 text-[11px] flex items-center justify-center gap-1"
            >
              <RefreshCw className="w-3 h-3" /> Ler SSH
            </button>
            <button
              onClick={() => onPingOlt(olt.id)}
              className="py-1.5 px-2 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-300 text-[11px] flex items-center justify-center gap-1"
            >
              <Wifi className="w-3 h-3" /> Ping
            </button>
            <button
              onClick={() => onOpenSsh(olt.id)}
              className="col-span-2 py-1.5 px-2 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-300 text-[11px] flex items-center justify-center gap-1"
            >
              <Terminal className="w-3 h-3" /> Terminal SSH ({olt.name})
            </button>
          </div>
        </div>
      );
    }

    if (target.kind === 'pon') {
      const ponRow = sum?.ponSummary?.find((p) => p.iface === target.iface);
      const ponDet = st?.ponDetails?.[target.iface];
      const ifaceStats = ponDet?.ifaceStats || sum?.interfaces?.find((i) => i.iface === target.iface);
      const sfpSummary = sum?.sfps?.find((s) => s.iface === target.iface);
      const sfpDet = ponDet?.sfpDetail;

      return (
        <div className="space-y-3 text-xs">
          <div className="flex items-center justify-between pb-2 border-b border-zinc-800/80">
            <div>
              <div className="font-semibold text-zinc-100 font-mono">
                {olt.name} • {target.iface}
              </div>
              <div className="text-[10px] text-zinc-500">Porta GPON</div>
            </div>
            <Radio className="w-4 h-4 text-zinc-400" />
          </div>

          <div className="space-y-1.5 font-mono text-[11px]">
            <div className="p-2 rounded bg-black border border-zinc-800/80">
              <div className="text-[10px] text-zinc-500">
                <InfoTip term="act / ina / tot">
                  <span>Resumo ONUs</span>
                </InfoTip>
              </div>
              <div className="text-zinc-200 mt-0.5">
                <strong className="text-emerald-400">{ponRow?.act ?? 0}</strong> ACT •{' '}
                <strong className="text-rose-400">{ponRow?.ina ?? 0}</strong> INA •{' '}
                <strong className="text-amber-400">{ponRow?.inv ?? 0}</strong> INV ({ponRow?.tot ?? 0})
              </div>
              {ponDet?.stats && (
                <div className="text-[10px] text-zinc-400 mt-1">
                  RX Médio: {ponDet.stats.avgPowerLevelDbm?.toFixed(2) ?? '--'} dBm • Críticas:{' '}
                  <strong className={ponDet.stats.criticalRx > 0 ? 'text-rose-400' : 'text-zinc-300'}>
                    {ponDet.stats.criticalRx}
                  </strong>
                </div>
              )}
            </div>

            <div className="p-2 rounded bg-black border border-zinc-800/80">
              <div className="text-[10px] text-zinc-500">
                <InfoTip term="sfp">
                  <span>Módulo SFP PON</span>
                </InfoTip>
              </div>
              {sfpDet ? (
                <div className="space-y-0.5 mt-0.5 text-[10px] text-zinc-300">
                  <div>
                    {sfpDet.vendorName || '--'} • {sfpDet.pn || '--'}
                  </div>
                  <div>SN: {sfpDet.sn || '--'}</div>
                  <div>
                    TX {sfpDet.txPowerDbm ?? '--'} dBm • RX {sfpDet.rxPowerDbm ?? '--'} dBm
                  </div>
                  <div>
                    {sfpDet.tempC != null ? `${sfpDet.tempC.toFixed(1)}°C` : '--'} •{' '}
                    {sfpDet.voltageV != null ? `${sfpDet.voltageV.toFixed(2)}V` : '--'}
                  </div>
                </div>
              ) : sfpSummary ? (
                <div className="text-[10px] text-zinc-400 mt-0.5">
                  PN {sfpSummary.pn || '--'} • {sfpSummary.tempC.toFixed(1)}°C • {sfpSummary.status}
                </div>
              ) : (
                <div className="text-[10px] text-zinc-500 mt-0.5">Clique em Ler Porta SSH</div>
              )}
            </div>

            {ifaceStats && (
              <div className="p-2 rounded bg-black border border-zinc-800/80 text-[10px] text-zinc-300">
                <div className="text-zinc-500">Tráfego Interface</div>
                <div>
                  Status: {ifaceStats.adminStatus}/{ifaceStats.lineProtocol} ({ifaceStats.speed || '--'})
                </div>
                <div>
                  ↓ {fmtKbps(ifaceStats.inputRateKbps)} • ↑ {fmtKbps(ifaceStats.outputRateKbps)}
                </div>
              </div>
            )}
          </div>

          <div className="space-y-1.5 pt-1">
            <button
              onClick={() => onOpenTab('olt-onus', { oltId: olt.id, iface: target.iface })}
              className="w-full py-1.5 px-2.5 rounded bg-zinc-100 hover:bg-white text-black font-semibold text-[11px]"
            >
              Abrir ONUs de {target.iface}
            </button>
            <button
              onClick={() => onCollectPonPort(olt.id, target.iface)}
              className="w-full py-1.5 px-2.5 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-200 text-[11px] flex items-center justify-center gap-1"
            >
              <RefreshCw className="w-3 h-3" /> Ler Sinais & MACs (SSH)
            </button>
            <button
              onClick={() => onProvisionOnu(olt.id, target.iface)}
              className="w-full py-1.5 px-2.5 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-300 text-[11px] flex items-center justify-center gap-1"
            >
              <Plus className="w-3 h-3" /> Provisionar ONU aqui
            </button>
          </div>
        </div>
      );
    }

    // Uplink target
    const upStats = sum?.interfaces?.find((i) => i.iface === target.iface);
    return (
      <div className="space-y-3 text-xs">
        <div className="flex items-center justify-between pb-2 border-b border-zinc-800/80">
          <div>
            <div className="font-semibold text-zinc-100 font-mono">
              {olt.name} • {target.iface}
            </div>
            <div className="text-[10px] text-zinc-500">Interface Ethernet / Uplink</div>
          </div>
          <Activity className="w-4 h-4 text-zinc-400" />
        </div>

        {upStats ? (
          <div className="space-y-1.5 font-mono text-[10px] text-zinc-300">
            <div className="p-2 rounded bg-black border border-zinc-800/80 space-y-0.5">
              <div>
                Admin / Link:{' '}
                <strong className={upStats.lineProtocol === 'up' ? 'text-emerald-400' : 'text-zinc-500'}>
                  {upStats.adminStatus} / {upStats.lineProtocol}
                </strong>
              </div>
              <div>Speed: {upStats.speed || '--'}</div>
              <div>MTU: {upStats.mtu ?? '--'}</div>
              <div>MAC: {upStats.hwAddr || '--'}</div>
              <div>Up for: {upStats.upFor || '--'}</div>
            </div>
            <div className="p-2 rounded bg-black border border-zinc-800/80 space-y-0.5">
              <div className="text-zinc-500">Taxas & Contadores</div>
              <div>
                RX: {fmtKbps(upStats.inputRateKbps)} ({upStats.inputPps} pps)
              </div>
              <div>
                TX: {fmtKbps(upStats.outputRateKbps)} ({upStats.outputPps} pps)
              </div>
              <div>Carga RX/TX: {upStats.rxLoadPct}% / {upStats.txLoadPct}%</div>
              <div>
                Erros RX/TX: {upStats.inputErrors} / {upStats.outputErrors} • Drop: {upStats.inputDropped}
              </div>
            </div>
          </div>
        ) : (
          <div className="text-zinc-500">Sem telemetria desta interface em cache.</div>
        )}
      </div>
    );
  };

  return (
    <aside
      style={{
        width: isDrawer ? 'min(304px, 88vw)' : 'var(--pnm-inspector-w)',
        backgroundColor: 'var(--pnm-bg-surface)',
        borderColor: 'var(--pnm-border-default)'
      }}
      className={`${
        isDrawer ? 'fixed inset-y-0 right-0 z-50 shadow-2xl pnm-drawer-right' : 'shrink-0'
      } border-l flex flex-col overflow-hidden`}
    >
      <div
        style={{
          backgroundColor: 'var(--pnm-bg-shell)',
          borderColor: 'var(--pnm-border-default)'
        }}
        className="h-8 px-3 border-b flex items-center justify-between shrink-0"
      >
        <span
          className="text-[10px] font-semibold uppercase tracking-wider"
          style={{ color: 'var(--pnm-text-secondary)' }}
        >
          Inspetor Rápido
        </span>
        <button
          type="button"
          onClick={onClose}
          title="Fechar Painel Inspetor"
          className="pnm-pill p-1 rounded text-[var(--pnm-text-muted)] hover:text-[var(--pnm-text-primary)]"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-3">{renderContent()}</div>
    </aside>
  );
};
