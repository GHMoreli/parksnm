import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Download,
  Eye,
  MapPin,
  Radio,
  RefreshCw
} from 'lucide-react';
import type { OltDevice, OltRuntimeState, OpticalBand } from '../types';
import { InfoTip } from './InfoTip';
import { fetchAndSaveToDownloads, saveCsvToDownloads } from '../utils/csvExport';
import { api } from '../api';

interface OpticalPowerViewProps {
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  selectedOltId: string | null;
  onLocateOnu: (oltId: string, iface: string, serial?: string) => void;
  onInspectOnu: (oltId: string, serial: string, iface: string) => void;
  onCollectPonPort: (oltId: string, iface: string) => void;
}

function classifyOptical(status: string, powerLevelDbm: number | null): OpticalBand {
  if (/INACTIVE|INVALID/i.test(status) || powerLevelDbm === null) return 'inactive';
  if (powerLevelDbm < -28 || powerLevelDbm > -7) return 'critical';
  if (powerLevelDbm < -25.5) return 'warn';
  if (powerLevelDbm < -24) return 'good';
  return 'excellent';
}

export const OpticalPowerView: React.FC<OpticalPowerViewProps> = ({
  olts,
  states,
  selectedOltId,
  onLocateOnu,
  onInspectOnu,
  onCollectPonPort
}) => {
  const [oltFilter, setOltFilter] = useState<string>('ALL');
  const [subMode, setSubMode] = useState<'ports' | 'worst'>('ports');

  const analysis = useMemo(() => {
    const counts: Record<OpticalBand, number> = {
      excellent: 0,
      good: 0,
      warn: 0,
      critical: 0,
      inactive: 0
    };

    const portRows: {
      olt: OltDevice;
      iface: string;
      txSfp: number | null;
      rxSfp: number | null;
      tempC: number | null;
      act: number;
      ina: number;
      inv: number;
      criticalRx: number;
      avgRx: number | null;
      avgRssi: number | null;
    }[] = [];

    const measuredOnus: {
      olt: OltDevice;
      iface: string;
      onuIndex: number;
      serial: string;
      alias: string;
      status: string;
      rx: number;
      rssi: number | null;
      flowProfile: string;
    }[] = [];

    for (const o of olts) {
      if (oltFilter !== 'ALL' && o.id !== oltFilter) continue;
      const st = states[o.id];
      if (!st) continue;

      for (const [iface, det] of Object.entries(st.ponDetails || {})) {
        portRows.push({
          olt: o,
          iface,
          txSfp: det.sfpDetail?.txPowerDbm ?? null,
          rxSfp: det.sfpDetail?.rxPowerDbm ?? null,
          tempC: det.sfpDetail?.tempC ?? null,
          act: det.stats?.act ?? 0,
          ina: det.stats?.ina ?? 0,
          inv: det.stats?.inv ?? 0,
          criticalRx: det.stats?.criticalRx ?? 0,
          avgRx: det.stats?.avgPowerLevelDbm ?? null,
          avgRssi: det.stats?.avgRssiDbm ?? null
        });

        for (const u of det.onus || []) {
          const band = classifyOptical(u.status, u.powerLevelDbm);
          counts[band]++;
          if (u.powerLevelDbm !== null) {
            measuredOnus.push({
              olt: o,
              iface,
              onuIndex: u.onuIndex,
              serial: u.serial,
              alias: u.alias || '',
              status: u.status,
              rx: u.powerLevelDbm,
              rssi: u.rssiDbm,
              flowProfile: u.flowProfile || ''
            });
          }
        }
      }
    }

    measuredOnus.sort((a, b) => a.rx - b.rx);
    portRows.sort((a, b) => (b.criticalRx - a.criticalRx) || ((a.avgRx ?? 0) - (b.avgRx ?? 0)));

    const total =
      counts.excellent + counts.good + counts.warn + counts.critical + counts.inactive;

    return {
      counts,
      total,
      portRows,
      worstOnus: measuredOnus.slice(0, 150)
    };
  }, [olts, states, oltFilter]);

  const exportCsv = () => {
    if (subMode === 'ports') {
      void saveCsvToDownloads(
        'ParksNM_Optica_Portas_PON',
        ['OLT', 'Porta', 'SFP_TX_dBm', 'SFP_RX_dBm', 'SFP_Temp_C', 'ACT', 'INA', 'INV', 'Criticas', 'Media_RX_dBm', 'Media_RSSI_dBm'],
        analysis.portRows.map((p) => [
          p.olt.name,
          p.iface,
          p.txSfp ?? '',
          p.rxSfp ?? '',
          p.tempC ?? '',
          p.act,
          p.ina,
          p.inv,
          p.criticalRx,
          p.avgRx ?? '',
          p.avgRssi ?? ''
        ])
      );
    } else {
      void saveCsvToDownloads(
        'ParksNM_Ranking_Piores_Sinais',
        ['OLT', 'Porta', 'ID', 'Alias', 'Serial', 'Status', 'PowerLevel_dBm', 'RSSI_dBm', 'FlowProfile'],
        analysis.worstOnus.map((u) => [
          u.olt.name,
          u.iface,
          u.onuIndex,
          u.alias,
          u.serial,
          u.status,
          u.rx,
          u.rssi ?? '',
          u.flowProfile
        ])
      );
    }
  };

  const exportHtmlReport = () => {
    const url = api.getReportUrl('optical', 'html', {
      oltId: oltFilter !== 'ALL' ? oltFilter : undefined
    });
    void fetchAndSaveToDownloads(url, 'ParksNM_Relatorio_Optico', undefined, 'html');
  };

  return (
    <div className="h-full flex flex-col bg-black overflow-hidden">
      {/* Header Controls */}
      <div className="px-4 py-2.5 bg-[#09090b] border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <Activity className="w-4 h-4 text-emerald-400" />
            <span className="text-xs font-semibold text-zinc-100">Análise de Potência Óptica (UNM)</span>
          </div>

          <select
            value={oltFilter}
            onChange={(e) => setOltFilter(e.target.value)}
            className="bg-black border border-zinc-800 rounded-md px-2 py-1 text-xs text-zinc-300"
          >
            <option value="ALL">Todas OLTs ({olts.length})</option>
            {olts.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name} {o.id === selectedOltId ? '(Atual)' : ''}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-0.5 bg-black p-0.5 rounded-lg border border-zinc-800 text-xs">
            <button
              onClick={() => setSubMode('ports')}
              className={`px-2.5 py-1 rounded ${
                subMode === 'ports' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              Resumo por Porta PON ({analysis.portRows.length})
            </button>
            <button
              onClick={() => setSubMode('worst')}
              className={`px-2.5 py-1 rounded ${
                subMode === 'worst' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              Ranking Piores Sinais ({analysis.worstOnus.length})
            </button>
          </div>
        </div>

        <button
          onClick={exportCsv}
          className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 flex items-center gap-1"
        >
          <Download className="w-3 h-3" /> Exportar CSV
        </button>
        <button
          type="button"
          onClick={exportHtmlReport}
          title="Salvar relatório óptico HTML pronto para impressão/PDF na pasta Downloads"
          className="px-2.5 py-1.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 inline-flex items-center gap-1"
        >
          <Download className="w-3 h-3 text-emerald-400" /> Relatório HTML
        </button>
      </div>

      {/* Distribution Histogram Cards */}
      <div className="p-4 grid grid-cols-2 sm:grid-cols-5 gap-2.5 border-b border-zinc-900 bg-[#050507] shrink-0">
        {(
          [
            { key: 'excellent', label: 'Excelente (≥ -24 dBm)', cls: 'text-emerald-400', bar: 'bg-emerald-500' },
            { key: 'good', label: 'Bom (-25.5 a -24 dBm)', cls: 'text-emerald-300', bar: 'bg-emerald-700' },
            { key: 'warn', label: 'Atenção (-28 a -25.5 dBm)', cls: 'text-amber-300', bar: 'bg-amber-400' },
            { key: 'critical', label: 'Crítico (< -28 / > -7 dBm)', cls: 'text-rose-400', bar: 'bg-rose-500' },
            { key: 'inactive', label: 'INA / INV / Sem Sinal', cls: 'text-zinc-400', bar: 'bg-zinc-600' }
          ] as const
        ).map((b) => {
          const val = analysis.counts[b.key];
          const pct = analysis.total > 0 ? Math.round((val / analysis.total) * 1000) / 10 : 0;
          return (
            <div key={b.key} className="p-3 rounded-xl bg-[#09090b] border border-zinc-800/80">
              <div className="text-[10px] text-zinc-500">{b.label}</div>
              <div className="flex items-baseline justify-between mt-1 font-mono">
                <span className={`text-base font-bold ${b.cls}`}>{val}</span>
                <span className="text-[11px] text-zinc-500">{pct}%</span>
              </div>
              <div className="mt-2 h-1.5 rounded-full bg-black overflow-hidden">
                <div style={{ width: `${Math.min(100, pct)}%` }} className={`h-full ${b.bar}`} />
              </div>
            </div>
          );
        })}
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-auto">
        {subMode === 'ports' ? (
          analysis.portRows.length === 0 ? (
            <div className="h-64 flex flex-col items-center justify-center text-xs text-zinc-500">
              <Radio className="w-7 h-7 text-zinc-700 mb-2" />
              <span>Nenhuma porta GPON com leitura óptica em cache ainda.</span>
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-[#09090b] text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
                <tr>
                  <th className="py-2 px-4">OLT / Porta</th>
                  <th className="py-2 px-3"><InfoTip term="sfp"><span>SFP TX</span></InfoTip></th>
                  <th className="py-2 px-3"><InfoTip term="sfp"><span>SFP RX</span></InfoTip></th>
                  <th className="py-2 px-3"><InfoTip term="sfp"><span>Temp SFP</span></InfoTip></th>
                  <th className="py-2 px-3"><InfoTip term="act / ina / tot"><span>ONUs (ACT/INA/INV)</span></InfoTip></th>
                  <th className="py-2 px-3"><InfoTip term="power level"><span>RX Médio ONUs</span></InfoTip></th>
                  <th className="py-2 px-3"><InfoTip term="rssi"><span>RSSI Médio</span></InfoTip></th>
                  <th className="py-2 px-3">Críticas (&lt;-28)</th>
                  <th className="py-2 px-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-900 font-mono">
                {analysis.portRows.map((p) => (
                  <tr
                    key={`${p.olt.id}-${p.iface}`}
                    onDoubleClick={() => onLocateOnu(p.olt.id, p.iface)}
                    className="hover:bg-zinc-900/50 cursor-pointer"
                  >
                    <td className="py-2 px-4 font-semibold text-zinc-100">
                      {p.olt.name} • {p.iface}
                    </td>
                    <td className="py-2 px-3 text-emerald-400">
                      {p.txSfp !== null ? `${p.txSfp.toFixed(2)} dBm` : '--'}
                    </td>
                    <td className="py-2 px-3 text-zinc-300">
                      {p.rxSfp !== null ? `${p.rxSfp.toFixed(2)} dBm` : '--'}
                    </td>
                    <td className="py-2 px-3 text-zinc-400">
                      {p.tempC !== null ? `${p.tempC.toFixed(1)}°C` : '--'}
                    </td>
                    <td className="py-2 px-3">
                      <span className="text-emerald-400">{p.act}</span> /{' '}
                      <span className="text-rose-400">{p.ina}</span> /{' '}
                      <span className="text-amber-400">{p.inv}</span>
                    </td>
                    <td className="py-2 px-3 text-zinc-200">
                      {p.avgRx !== null ? `${p.avgRx.toFixed(2)} dBm` : '--'}
                    </td>
                    <td className="py-2 px-3 text-zinc-400">
                      {p.avgRssi !== null ? `${p.avgRssi.toFixed(2)} dBm` : '--'}
                    </td>
                    <td className="py-2 px-3">
                      {p.criticalRx > 0 ? (
                        <span className="px-2 py-0.5 rounded bg-rose-950/70 border border-rose-900 text-rose-300 text-[11px]">
                          {p.criticalRx} críticas
                        </span>
                      ) : (
                        <span className="text-zinc-500">0</span>
                      )}
                    </td>
                    <td className="py-2 px-4 text-right font-sans">
                      <div className="inline-flex items-center gap-1">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onCollectPonPort(p.olt.id, p.iface);
                          }}
                          className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-200 inline-flex items-center gap-1"
                        >
                          <RefreshCw className="w-3 h-3" /> Ler SSH
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onLocateOnu(p.olt.id, p.iface);
                          }}
                          className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-200"
                        >
                          Abrir Porta
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : analysis.worstOnus.length === 0 ? (
          <div className="h-64 flex flex-col items-center justify-center text-xs text-zinc-500">
            <AlertTriangle className="w-7 h-7 text-zinc-700 mb-2" />
            <span>Nenhuma ONU com sinal medido em cache.</span>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-[#09090b] text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
              <tr>
                <th className="py-2 px-4">#</th>
                <th className="py-2 px-3">OLT / Porta</th>
                <th className="py-2 px-2">ID</th>
                <th className="py-2 px-3">Alias (Cliente)</th>
                <th className="py-2 px-3">Serial</th>
                <th className="py-2 px-3"><InfoTip term="power level"><span>Power Level (RX ONU)</span></InfoTip></th>
                <th className="py-2 px-3"><InfoTip term="rssi"><span>RSSI (OLT RX)</span></InfoTip></th>
                <th className="py-2 px-3"><InfoTip term="flow profile"><span>Flow Profile</span></InfoTip></th>
                <th className="py-2 px-4 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-900 font-mono">
              {analysis.worstOnus.map((u, idx) => {
                const rxCls =
                  u.rx < -28 ? 'text-rose-400 font-bold' : u.rx < -25.5 ? 'text-amber-300' : 'text-emerald-400';
                return (
                  <tr
                    key={`${u.olt.id}-${u.iface}-${u.serial}`}
                    onDoubleClick={() => onLocateOnu(u.olt.id, u.iface, u.serial)}
                    className="hover:bg-zinc-900/50 cursor-pointer"
                  >
                    <td className="py-1.5 px-4 text-zinc-500">{idx + 1}</td>
                    <td className="py-1.5 px-3 text-zinc-200">
                      {u.olt.name} • {u.iface}
                    </td>
                    <td className="py-1.5 px-2 text-zinc-500">{u.onuIndex}</td>
                    <td className="py-1.5 px-3 font-sans text-zinc-100">{u.alias || '--'}</td>
                    <td className="py-1.5 px-3 text-zinc-300">{u.serial}</td>
                    <td className={`py-1.5 px-3 ${rxCls}`}>{u.rx.toFixed(2)} dBm</td>
                    <td className="py-1.5 px-3 text-zinc-400">
                      {u.rssi !== null ? `${u.rssi.toFixed(2)} dBm` : '--'}
                    </td>
                    <td className="py-1.5 px-3 text-zinc-400">{u.flowProfile || '--'}</td>
                    <td className="py-1.5 px-4 text-right font-sans">
                      <div className="inline-flex items-center gap-1">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onInspectOnu(u.olt.id, u.serial, u.iface);
                          }}
                          className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-200 inline-flex items-center gap-1"
                        >
                          <Eye className="w-3 h-3" /> Diag
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onLocateOnu(u.olt.id, u.iface, u.serial);
                          }}
                          className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-200 inline-flex items-center gap-1"
                        >
                          <MapPin className="w-3 h-3" /> Localizar
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
