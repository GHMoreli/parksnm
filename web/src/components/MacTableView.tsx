import React, { useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  MapPin,
  RefreshCw,
  Search
} from 'lucide-react';
import type { OltDevice, OltRuntimeState } from '../types';
import { saveCsvToDownloads } from '../utils/csvExport';

interface MacTableViewProps {
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  selectedOltId: string | null;
  onLocateOnu: (oltId: string, iface: string, serial: string) => void;
  onInspectOnu: (oltId: string, serial: string, iface: string) => void;
  onCollectPonPort: (oltId: string, iface: string) => void;
}

interface GlobalMacRow {
  olt: OltDevice;
  iface: string;
  mac: string;
  vlan: string;
  gemPort: string;
  serial: string;
  alias: string;
  flowProfile: string;
  rxDbm: number | null;
  isStatic: boolean;
}

export const MacTableView: React.FC<MacTableViewProps> = ({
  olts,
  states,
  selectedOltId,
  onLocateOnu,
  onInspectOnu,
  onCollectPonPort
}) => {
  const [query, setQuery] = useState('');
  const [oltFilter, setOltFilter] = useState<string>('ALL');
  const [vlanFilter, setVlanFilter] = useState<string>('ALL');
  const [page, setPage] = useState(1);
  const [scanOltId, setScanOltId] = useState<string>(selectedOltId || olts[0]?.id || '');
  const [scanIface, setScanIface] = useState<string>('gpon1/1');

  const { allMacs, vlans } = useMemo(() => {
    const list: GlobalMacRow[] = [];
    const vlanSet = new Set<string>();

    for (const o of olts) {
      const st = states[o.id];
      if (!st) continue;
      for (const [iface, det] of Object.entries(st.ponDetails || {})) {
        const onuBySerial = new Map<string, (typeof det.onus)[number]>();
        for (const u of det.onus || []) {
          onuBySerial.set(u.serial.toLowerCase(), u);
        }

        const sourceMacs =
          det.macTable && det.macTable.length > 0
            ? det.macTable
            : (det.onus || []).flatMap((u) => u.macs || []);

        for (const m of sourceMacs) {
          if (m.vlan) vlanSet.add(m.vlan);
          const owner = onuBySerial.get((m.serial || '').toLowerCase());
          list.push({
            olt: o,
            iface,
            mac: m.mac,
            vlan: m.vlan || '--',
            gemPort: m.gemPort || '--',
            serial: m.serial,
            alias: owner?.alias || '',
            flowProfile: owner?.flowProfile || '',
            rxDbm: owner?.powerLevelDbm ?? null,
            isStatic: Boolean(m.isStatic)
          });
        }
      }
    }

    return {
      allMacs: list,
      vlans: Array.from(vlanSet).sort((a, b) => Number(a) - Number(b))
    };
  }, [olts, states]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const qHex = q.replace(/[:.-]/g, '');
    return allMacs.filter((r) => {
      if (oltFilter !== 'ALL' && r.olt.id !== oltFilter) return false;
      if (vlanFilter !== 'ALL' && r.vlan !== vlanFilter) return false;
      if (q) {
        const macHex = r.mac.toLowerCase().replace(/[:.-]/g, '');
        if (
          !r.mac.toLowerCase().includes(q) &&
          !(qHex.length >= 3 && macHex.includes(qHex)) &&
          !r.serial.toLowerCase().includes(q) &&
          !r.alias.toLowerCase().includes(q) &&
          !r.iface.toLowerCase().includes(q) &&
          !r.vlan.toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [allMacs, query, oltFilter, vlanFilter]);

  const PAGE_SIZE = 100;
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const exportCsv = () => {
    if (filtered.length === 0) return;
    void saveCsvToDownloads(
      'ParksNM_Tabela_MAC_Global',
      ['OLT', 'Porta', 'MAC', 'VLAN', 'GEM_Port', 'Serial_ONU', 'Alias', 'FlowProfile', 'RX_dBm', 'Tipo'],
      filtered.map((r) => [
        r.olt.name,
        r.iface,
        r.mac,
        r.vlan,
        r.gemPort,
        r.serial,
        r.alias,
        r.flowProfile,
        r.rxDbm ?? '',
        r.isStatic ? 'STATIC' : 'DYNAMIC'
      ])
    );
  };

  return (
    <div className="h-full flex flex-col bg-black overflow-hidden">
      {/* Toolbar */}
      <div className="px-4 py-2.5 bg-[#09090b] border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-2" />
            <input
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Buscar MAC (AA:BB ou aabb), Serial, Alias, Porta..."
              className="bg-black border border-zinc-800 rounded-md pl-7 pr-2.5 py-1 text-xs text-zinc-200 w-64 focus:outline-none focus:border-zinc-600 font-mono"
            />
          </div>

          <select
            value={oltFilter}
            onChange={(e) => {
              setOltFilter(e.target.value);
              setPage(1);
            }}
            className="bg-black border border-zinc-800 rounded-md px-2 py-1 text-xs text-zinc-300"
          >
            <option value="ALL">Todas OLTs ({olts.length})</option>
            {olts.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>

          <select
            value={vlanFilter}
            onChange={(e) => {
              setVlanFilter(e.target.value);
              setPage(1);
            }}
            className="bg-black border border-zinc-800 rounded-md px-2 py-1 text-xs text-zinc-300"
          >
            <option value="ALL">Todas VLANs</option>
            {vlans.map((v) => (
              <option key={v} value={v}>
                VLAN {v}
              </option>
            ))}
          </select>
        </div>

        {/* Live PON MAC Refresh */}
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            value={scanOltId}
            onChange={(e) => setScanOltId(e.target.value)}
            className="bg-black border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-300"
          >
            {olts.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          <select
            value={scanIface}
            onChange={(e) => setScanIface(e.target.value)}
            className="bg-black border border-zinc-800 rounded px-2 py-1 text-xs font-mono text-zinc-300"
          >
            {Array.from({ length: 16 }, (_, i) => `gpon1/${i + 1}`).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <button
            onClick={() => scanOltId && onCollectPonPort(scanOltId, scanIface)}
            className="px-2.5 py-1 rounded bg-zinc-100 hover:bg-white text-black text-xs font-semibold flex items-center gap-1"
          >
            <RefreshCw className="w-3 h-3" /> Ler MACs da Porta
          </button>
          <button
            onClick={exportCsv}
            disabled={filtered.length === 0}
            className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 flex items-center gap-1 disabled:opacity-40"
          >
            <Download className="w-3 h-3" /> CSV ({filtered.length})
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="flex-1 overflow-auto">
        {paged.length === 0 ? (
          <div className="h-64 flex flex-col items-center justify-center text-xs text-zinc-500">
            <Search className="w-7 h-7 text-zinc-700 mb-2" />
            <span>Nenhum endereço MAC encontrado para o filtro selecionado.</span>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-[#09090b] text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
              <tr>
                <th className="py-2 px-3">Endereço MAC</th>
                <th className="py-2 px-2">VLAN</th>
                <th className="py-2 px-2">GEM Port</th>
                <th className="py-2 px-3">OLT / Porta</th>
                <th className="py-2 px-3">Serial ONU</th>
                <th className="py-2 px-3">Alias (Cliente)</th>
                <th className="py-2 px-3">Flow Profile</th>
                <th className="py-2 px-3">Sinal RX</th>
                <th className="py-2 px-3 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-900 font-mono">
              {paged.map((r, idx) => (
                <tr
                  key={`${r.olt.id}-${r.iface}-${r.mac}-${idx}`}
                  onDoubleClick={() => onLocateOnu(r.olt.id, r.iface, r.serial)}
                  className="hover:bg-zinc-900/50 cursor-pointer"
                >
                  <td className="py-1.5 px-3 font-semibold text-zinc-100">{r.mac}</td>
                  <td className="py-1.5 px-2 text-emerald-400">{r.vlan}</td>
                  <td className="py-1.5 px-2 text-zinc-400">{r.gemPort}</td>
                  <td className="py-1.5 px-3 text-zinc-300">
                    {r.olt.name} • {r.iface}
                  </td>
                  <td className="py-1.5 px-3 text-zinc-200">{r.serial}</td>
                  <td className="py-1.5 px-3 font-sans text-zinc-100">{r.alias || '--'}</td>
                  <td className="py-1.5 px-3 text-zinc-400">{r.flowProfile || '--'}</td>
                  <td className="py-1.5 px-3 text-zinc-300">
                    {r.rxDbm !== null ? `${r.rxDbm.toFixed(2)} dBm` : '--'}
                  </td>
                  <td className="py-1.5 px-3 text-right font-sans">
                    <div className="inline-flex items-center gap-1">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onInspectOnu(r.olt.id, r.serial, r.iface);
                        }}
                        title="Inspecionar ONU"
                        className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-200 inline-flex items-center gap-1"
                      >
                        <Eye className="w-3 h-3" /> Diag
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onLocateOnu(r.olt.id, r.iface, r.serial);
                        }}
                        title="Localizar na Porta GPON"
                        className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-200 inline-flex items-center gap-1"
                      >
                        <MapPin className="w-3 h-3" /> Porta
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination Footer */}
      <div className="px-4 py-1.5 bg-[#09090b] border-t border-zinc-800/80 flex items-center justify-between text-[11px] font-mono text-zinc-400">
        <span>
          Página {safePage} de {totalPages} • {filtered.length} MACs em cache
        </span>
        <div className="flex items-center gap-1">
          <button
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="p-1 rounded bg-black border border-zinc-800 hover:bg-zinc-900 disabled:opacity-40"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="p-1 rounded bg-black border border-zinc-800 hover:bg-zinc-900 disabled:opacity-40"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
