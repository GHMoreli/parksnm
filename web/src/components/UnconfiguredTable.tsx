import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  Plus,
  Radio,
  RefreshCw,
  Search,
  X
} from 'lucide-react';
import { api } from '../api';
import { copyTextToClipboard } from '../utils/clipboard';
import { saveCsvToDownloads } from '../utils/csvExport';
import { useInteractionGuard } from '../hooks/useInteractionGuard';
import { useModalGuard } from '../hooks/useModalGuard';
import { DirtyBadge, ModalDiscardGuardBar } from './ModalDiscardGuardBar';
import { pickBestBridgePresetForModel, VOALLE_PROVISION_PRESETS } from '../scriptCatalog';
import type { OltDevice, OltRuntimeState, ProvisionPreset } from '../types';

export interface UnconfiguredRowItem {
  olt: OltDevice;
  iface: string;
  serial: string;
  model: string;
  collectedAt?: string | null;
}

interface UnconfiguredTableProps {
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  scopedOltId?: string | null;
  unconfiguredLastAt?: string | null;
  standby?: boolean;
  isBackupMode?: boolean;
  presets?: ProvisionPreset[];
  onProvision: (oltId: string, iface: string, serial: string, model?: string) => void;
  onRequestClearBlacklistAll?: (serial: string) => void;
  onRequestRemoveDuplicatesAll?: (serial: string, keepOltId?: string, keepIface?: string) => void;
}

function formatAgePt(iso: string | null | undefined): string {
  if (!iso) return '--';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '--';
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export const UnconfiguredTable: React.FC<UnconfiguredTableProps> = ({
  olts,
  states,
  scopedOltId,
  unconfiguredLastAt,
  standby = false,
  isBackupMode = false,
  presets,
  onProvision,
  onRequestClearBlacklistAll,
  onRequestRemoveDuplicatesAll
}) => {
  const [textFilter, setTextFilter] = useState('');
  const [oltFilter, setOltFilter] = useState('ALL');
  const [modelFilter, setModelFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState<'newest' | 'olt' | 'iface' | 'serial'>('newest');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [selected, setSelected] = useState<Record<string, boolean>>({});

  const availablePresets = presets && presets.length > 0 ? presets : VOALLE_PROVISION_PRESETS;
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchPresetId, setBatchPresetId] = useState('AUTO_BY_MODEL');
  const [batchSaveConfig, setBatchSaveConfig] = useState(true);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchResults, setBatchResults] = useState<{ key: string; label: string; ok: boolean; msg: string }[]>([]);

  const firstSeenRef = useRef<Map<string, number>>(new Map());
  const autoRefreshedRef = useRef(false);

  const batchDirty =
    batchModalOpen &&
    batchResults.length === 0 &&
    (batchPresetId !== 'AUTO_BY_MODEL' || !batchSaveConfig);

  const batchGuard = useModalGuard({
    open: batchModalOpen,
    isDirty: batchDirty,
    busy: batchRunning,
    onClose: () => setBatchModalOpen(false)
  });

  useInteractionGuard('unconf-batch-provision', batchModalOpen, 'global');

  // Auto-refresh unconfigured list if stale (>45s) on tab activation (skipped in global backup mode)
  useEffect(() => {
    if (standby || autoRefreshedRef.current || (isBackupMode && !scopedOltId)) return;
    const ts = unconfiguredLastAt ? Date.parse(unconfiguredLastAt) : NaN;
    if (Number.isNaN(ts) || Date.now() - ts > 45000) {
      autoRefreshedRef.current = true;
      setRefreshing(true);
      api
        .refreshUnconfiguredAll(scopedOltId || undefined)
        .then((res) => {
          if (res && !res.ok && res.message) setRefreshNotice(res.message);
        })
        .catch(() => {})
        .finally(() => setRefreshing(false));
    }
  }, [standby, unconfiguredLastAt, isBackupMode, scopedOltId]);

  // Cross-OLT lookup maps for BLACKLIST and ALREADY PROVISIONED badges
  const crossRef = useMemo(() => {
    const blMap = new Map<string, { oltName: string; cause: string }>();
    const provMap = new Map<string, { oltName: string; iface: string }>();
    for (const o of olts) {
      const sum = states[o.id]?.summary;
      if (!sum) continue;
      for (const b of sum.blacklist || []) {
        if (b.serial) blMap.set(b.serial.toLowerCase(), { oltName: o.name, cause: b.cause || 'BLOQUEADA' });
      }
      for (const u of sum.onuIndex || []) {
        if (u.serial) provMap.set(u.serial.toLowerCase(), { oltName: o.name, iface: u.iface });
      }
      for (const [iface, det] of Object.entries(states[o.id]?.ponDetails || {})) {
        for (const u of det.onus || []) {
          if (u.serial && !provMap.has(u.serial.toLowerCase())) {
            provMap.set(u.serial.toLowerCase(), { oltName: o.name, iface });
          }
        }
      }
    }
    return { blMap, provMap };
  }, [olts, states]);

  const rawRows = useMemo(() => {
    const list: (UnconfiguredRowItem & {
      key: string;
      vendor: string;
      firstSeenTs: number;
      isNew: boolean;
      blacklist?: { oltName: string; cause: string };
      provisioned?: { oltName: string; iface: string };
    })[] = [];

    const targetOlts = scopedOltId ? olts.filter((o) => o.id === scopedOltId) : olts;
    const now = Date.now();
    for (const o of targetOlts) {
      const sum = states[o.id]?.summary;
      const colAt = sum?.unconfCollectedAt || sum?.collectedAt || unconfiguredLastAt || null;
      for (const u of sum?.unconfiguredOnus || []) {
        const key = `${o.id}|${u.iface}|${u.serial}`;
        if (!firstSeenRef.current.has(key)) {
          firstSeenRef.current.set(key, now);
        }
        const seenTs = firstSeenRef.current.get(key) || now;
        const sl = u.serial.toLowerCase();
        list.push({
          key,
          olt: o,
          iface: u.iface,
          serial: u.serial,
          model: u.model || '--',
          collectedAt: colAt,
          vendor: u.serial.slice(0, 4).toUpperCase(),
          firstSeenTs: seenTs,
          isNew: now - seenTs < 180000,
          blacklist: crossRef.blMap.get(sl),
          provisioned: crossRef.provMap.get(sl)
        });
      }
    }
    return list;
  }, [olts, states, scopedOltId, unconfiguredLastAt, crossRef]);

  const models = useMemo(() => {
    return Array.from(new Set(rawRows.map((r) => r.model).filter((m) => m && m !== '--'))).sort();
  }, [rawRows]);

  const filtered = useMemo(() => {
    const q = textFilter.trim().toLowerCase();
    const out = rawRows.filter((r) => {
      if (!scopedOltId && oltFilter !== 'ALL' && r.olt.id !== oltFilter) return false;
      if (modelFilter !== 'ALL' && r.model !== modelFilter) return false;
      if (q) {
        const hay = `${r.olt.name} ${r.iface} ${r.serial} ${r.model} ${r.vendor}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    out.sort((a, b) => {
      if (sortBy === 'newest') return b.firstSeenTs - a.firstSeenTs || a.olt.name.localeCompare(b.olt.name);
      if (sortBy === 'olt') return a.olt.name.localeCompare(b.olt.name) || a.iface.localeCompare(b.iface);
      if (sortBy === 'iface') return a.iface.localeCompare(b.iface) || a.serial.localeCompare(b.serial);
      return a.serial.localeCompare(b.serial);
    });
    return out;
  }, [rawRows, textFilter, oltFilter, modelFilter, sortBy, scopedOltId]);

  const selectedRows = useMemo(() => filtered.filter((r) => selected[r.key]), [filtered, selected]);
  const allVisibleSelected = filtered.length > 0 && selectedRows.length === filtered.length;

  const handleManualRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshNotice(null);
    try {
      const targetOlt = scopedOltId || (isBackupMode && oltFilter !== 'ALL' ? oltFilter : undefined);
      const res = await api.refreshUnconfiguredAll(targetOlt);
      if (res && !res.ok && res.message) {
        setRefreshNotice(res.message);
      }
    } catch {
    } finally {
      setRefreshing(false);
    }
  };

  const handleCopy = (txt: string, key: string) => {
    void copyTextToClipboard(txt).then((ok) => {
      if (!ok) return;
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((p) => (p === key ? null : p)), 1500);
    });
  };

  const runBatchProvision = async () => {
    const manualPreset = availablePresets.find((p) => p.id === batchPresetId) || availablePresets[0];
    if (selectedRows.length === 0) return;
    setBatchRunning(true);
    setBatchResults([]);
    const results: { key: string; label: string; ok: boolean; msg: string }[] = [];
    for (const row of selectedRows) {
      const preset =
        batchPresetId === 'AUTO_BY_MODEL'
          ? pickBestBridgePresetForModel(availablePresets, row.model, row.serial)
          : manualPreset;
      try {
        const res = await api.provisionOnu(row.olt.id, {
          iface: row.iface,
          serial: row.serial,
          flowProfile: preset.flowProfile,
          vlanProfile: preset.vlanProfile,
          uniPort: preset.uniPort || '1',
          ethernetProfile: preset.ethernetProfile,
          isEdit: false,
          saveConfig: batchSaveConfig
        });
        results.push({
          key: row.key,
          label: `${row.olt.name} ${row.iface} • ${row.serial} (${preset.label})`,
          ok: Boolean(res.ok),
          msg: res.ok ? 'Provisionada' : res.reason || 'Falha'
        });
      } catch (err) {
        results.push({
          key: row.key,
          label: `${row.olt.name} ${row.iface} • ${row.serial}`,
          ok: false,
          msg: err instanceof Error ? err.message : 'Erro SSH'
        });
      }
      setBatchResults([...results]);
    }
    setSelected({});
    setBatchRunning(false);
  };

  return (
    <div className="space-y-3">
      {refreshNotice && (
        <div className="px-3 py-2 rounded-lg bg-amber-950/35 border border-amber-500/40 text-xs text-amber-200 flex items-center justify-between gap-2">
          <span>{refreshNotice}</span>
          <button type="button" onClick={() => setRefreshNotice(null)} className="text-[11px] text-amber-300 hover:text-white">
            Fechar
          </button>
        </div>
      )}
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#09090b] border border-zinc-800 rounded-xl p-2.5">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
          <div className="relative flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={textFilter}
              onChange={(e) => setTextFilter(e.target.value)}
              placeholder="Filtrar serial, porta, fabricante ou modelo..."
              className="w-full bg-black border border-zinc-800 rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-zinc-600"
            />
          </div>

          {!scopedOltId && (
            <select
              value={oltFilter}
              onChange={(e) => setOltFilter(e.target.value)}
              className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200"
            >
              <option value="ALL">Todas OLTs ({olts.length})</option>
              {olts.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          )}

          {models.length > 0 && (
            <select
              value={modelFilter}
              onChange={(e) => setModelFilter(e.target.value)}
              className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200"
            >
              <option value="ALL">Todos Modelos</option>
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'newest' | 'olt' | 'iface' | 'serial')}
            className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-300"
          >
            <option value="newest">Mais recentes primeiro</option>
            <option value="olt">Ordenar por OLT</option>
            <option value="iface">Ordenar por Porta</option>
            <option value="serial">Ordenar por Serial</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          {unconfiguredLastAt && (
            <span className="text-[11px] font-mono text-zinc-500">
              Atualizado há {formatAgePt(unconfiguredLastAt)}
            </span>
          )}
          {selectedRows.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setBatchResults([]);
                setBatchModalOpen(true);
              }}
              className="px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-xs font-semibold text-sky-200 inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Provisionar selecionadas ({selectedRows.length})</span>
            </button>
          )}
          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={() =>
              void saveCsvToDownloads(
                'ParksNM_ONUs_Desprovisionadas',
                ['OLT', 'Host', 'Porta', 'Serial', 'Modelo', 'DetectadaEm'],
                filtered.map((r) => [r.olt.name, r.olt.host, r.iface, r.serial, r.model || '', r.collectedAt || ''])
              )
            }
            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 inline-flex items-center gap-1.5 disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5 text-zinc-400" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={handleManualRefresh}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-sky-400' : 'text-zinc-400'}`} />
            <span>{refreshing ? 'Atualizando...' : 'Atualizar Desprov.'}</span>
          </button>
        </div>
      </div>

      {/* Empty or Data Table */}
      {filtered.length === 0 ? (
        <div className="h-56 flex flex-col items-center justify-center text-xs text-zinc-500 border border-zinc-800 rounded-xl bg-[#09090b]">
          <Radio className="w-8 h-8 text-zinc-700 mb-2" />
          <span>
            {rawRows.length > 0
              ? 'Nenhuma ONU desprovisionada corresponde aos filtros aplicados.'
              : 'Nenhuma ONU desprovisionada encontrada no momento.'}
          </span>
        </div>
      ) : (
        <div className="border border-zinc-800 rounded-xl overflow-hidden bg-[#09090b]">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-black text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
              <tr>
                <th className="py-2.5 px-3 w-8">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={(e) => {
                      const next: Record<string, boolean> = {};
                      if (e.target.checked) {
                        for (const r of filtered) next[r.key] = true;
                      }
                      setSelected(next);
                    }}
                  />
                </th>
                {!scopedOltId && <th className="py-2.5 px-3">OLT</th>}
                <th className="py-2.5 px-3">Porta GPON</th>
                <th className="py-2.5 px-3">Serial</th>
                <th className="py-2.5 px-3">Modelo / Script Sugerido</th>
                <th className="py-2.5 px-3">Alertas & Visto há</th>
                <th className="py-2.5 px-4 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-900">
              {filtered.map((r) => {
                const recScript = pickBestBridgePresetForModel(availablePresets, r.model, r.serial);
                return (
                <tr key={r.key} className="hover:bg-zinc-900/50">
                  <td className="py-2 px-3">
                    <input
                      type="checkbox"
                      checked={Boolean(selected[r.key])}
                      onChange={(e) => setSelected((prev) => ({ ...prev, [r.key]: e.target.checked }))}
                    />
                  </td>
                  {!scopedOltId && <td className="py-2 px-3 font-semibold text-zinc-200">{r.olt.name}</td>}
                  <td className="py-2 px-3 font-mono text-sky-300">{r.iface}</td>
                  <td className="py-2 px-3 font-mono text-zinc-100">
                    <div className="flex items-center gap-1.5">
                      <span>{r.serial}</span>
                      <button
                        type="button"
                        onClick={() => handleCopy(r.serial, r.key)}
                        className="text-zinc-500 hover:text-zinc-200"
                        title="Copiar serial"
                      >
                        {copiedKey === r.key ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  </td>
                  <td className="py-2 px-3 font-mono text-zinc-400">
                    <div className="flex items-center flex-wrap gap-1.5">
                      <span>{r.model}</span>
                      <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[10px] text-zinc-400">
                        {r.vendor}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 font-sans text-[10px] text-emerald-300">
                        {recScript.label}
                      </span>
                    </div>
                  </td>
                  <td className="py-2 px-3">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {r.isNew && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[10px] font-semibold text-emerald-300">
                          NOVA
                        </span>
                      )}
                      {r.blacklist && (
                        <span
                          title={`${r.blacklist.oltName}: ${r.blacklist.cause}`}
                          className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/45 text-[10px] font-semibold text-rose-200 inline-flex items-center gap-1"
                        >
                          <Ban className="w-2.5 h-2.5" /> BLACKLIST ({r.blacklist.cause})
                        </span>
                      )}
                      {r.provisioned && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-medium text-amber-200 inline-flex items-center gap-1">
                          <AlertTriangle className="w-2.5 h-2.5" /> JÁ PROVISIONADA EM {r.provisioned.oltName}{' '}
                          {r.provisioned.iface}
                        </span>
                      )}
                      <span className="text-[10px] font-mono text-zinc-500">visto há {formatAgePt(r.collectedAt)}</span>
                    </div>
                  </td>
                  <td className="py-2 px-4 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {r.blacklist && onRequestClearBlacklistAll && (
                        <button
                          type="button"
                          onClick={() => onRequestClearBlacklistAll(r.serial)}
                          className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-[10px] font-semibold text-rose-200"
                          title="Remover este serial da Blacklist em todas as OLTs"
                        >
                          Limpar Blacklist
                        </button>
                      )}
                      {r.provisioned && onRequestRemoveDuplicatesAll && (
                        <button
                          type="button"
                          onClick={() => onRequestRemoveDuplicatesAll(r.serial, r.olt.id, r.iface)}
                          className="px-2 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[10px] font-semibold text-amber-200"
                          title="Remover cadastro antigo nas outras OLTs (#74)"
                        >
                          Limpar OLT Antiga
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onProvision(r.olt.id, r.iface, r.serial, r.model)}
                        className="px-2.5 py-1 rounded bg-zinc-100 hover:bg-white text-black text-[11px] font-semibold inline-flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" /> Provisionar
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Batch Provision Modal */}
      {batchModalOpen && (
        <div
          {...batchGuard.backdropProps}
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-2 sm:p-4"
        >
          <div
            {...batchGuard.contentProps}
            className="pnm-modal-box w-full max-w-lg max-h-[calc(100vh-16px)] overflow-y-auto bg-[#09090b] border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100 flex-wrap">
                <span>Provisionar {selectedRows.length} ONU(s) selecionadas</span>
                <DirtyBadge show={batchDirty} />
              </div>
              <button
                type="button"
                disabled={batchRunning}
                onClick={batchGuard.requestClose}
                className="text-zinc-500 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <ModalDiscardGuardBar
              open={batchGuard.confirmDiscardOpen}
              onCancel={batchGuard.cancelDiscard}
              onConfirm={batchGuard.confirmDiscard}
            />

            <div className="space-y-2 text-xs">
              <div>
                <label className="text-[11px] text-zinc-500">Script Voalle para o lote</label>
                <select
                  value={batchPresetId}
                  disabled={batchRunning}
                  onChange={(e) => setBatchPresetId(e.target.value)}
                  className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-zinc-100"
                >
                  <option value="AUTO_BY_MODEL">
                    Automático por modelo (cada ONU recebe seu script Voalle compatível)
                  </option>
                  {availablePresets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label} (Flow: {p.flowProfile || '-'} | VLAN: {p.vlanProfile || '-'})
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={batchRunning}
                  checked={batchSaveConfig}
                  onChange={(e) => setBatchSaveConfig(e.target.checked)}
                />
                <span>Salvar na memória (copy running-config startup-config)</span>
              </label>

              <div className="p-2.5 rounded-lg bg-black border border-zinc-800 max-h-40 overflow-y-auto space-y-1 font-mono text-[11px] text-zinc-300">
                {batchResults.length > 0
                  ? batchResults.map((res) => (
                      <div key={res.key} className="flex items-center justify-between gap-2">
                        <span className="truncate">{res.label}</span>
                        <span className={res.ok ? 'text-emerald-400 flex items-center gap-1' : 'text-rose-400'}>
                          {res.ok && <CheckCircle2 className="w-3 h-3" />}
                          {res.msg}
                        </span>
                      </div>
                    ))
                  : selectedRows.map((row) => {
                      const chosen =
                        batchPresetId === 'AUTO_BY_MODEL'
                          ? pickBestBridgePresetForModel(availablePresets, row.model, row.serial)
                          : availablePresets.find((p) => p.id === batchPresetId) || availablePresets[0];
                      return (
                        <div key={row.key}>
                          • {row.olt.name} {row.iface} → {row.serial} ({row.model}) ⇒{' '}
                          <span className="text-emerald-300">{chosen?.label}</span>
                        </div>
                      );
                    })}
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={batchRunning}
                onClick={batchGuard.requestClose}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-300"
              >
                {batchResults.length > 0 && !batchRunning ? 'Fechar' : 'Cancelar'}
              </button>
              {batchResults.length === 0 && (
                <button
                  type="button"
                  disabled={batchRunning}
                  onClick={runBatchProvision}
                  className="px-4 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  {batchRunning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{batchRunning ? 'Provisionando...' : 'Executar Lote'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
