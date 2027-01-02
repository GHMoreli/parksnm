import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Download,
  FileDiff,
  FileSpreadsheet,
  HardDrive,
  Layers,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Terminal
} from 'lucide-react';
import { api } from '../api';
import { saveTextFileToDownloads } from '../utils/csvExport';
import type {
  AdvancedSubTool,
  ConfigDiffResponse,
  OltDevice,
  OltRuntimeState,
  OnuIndexEntry,
  ParksCliCatalogItem
} from '../types';

interface AdvancedToolsViewProps {
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  selectedOltId: string | null;
  initialSubTool?: AdvancedSubTool;
  onRequestBatchExec: (
    oltId: string,
    title: string,
    description: string,
    commands: string[],
    opts?: { riskLevel?: 'safe' | 'moderate' | 'high'; autoBackupDefault?: boolean; allowPortBounce?: boolean }
  ) => void;
  onBackupConfig: (oltId: string) => Promise<void>;
}

export const AdvancedToolsView: React.FC<AdvancedToolsViewProps> = ({
  olts,
  states,
  selectedOltId,
  initialSubTool,
  onRequestBatchExec,
  onBackupConfig
}) => {
  const [subTool, setSubTool] = useState<AdvancedSubTool>(initialSubTool || 'migration');

  useEffect(() => {
    if (initialSubTool) setSubTool(initialSubTool);
  }, [initialSubTool]);

  const defaultOltId = selectedOltId || olts[0]?.id || '';

  // 1. PON / ONU Migration State
  const [migSrcOltId, setMigSrcOltId] = useState(defaultOltId);
  const [migSrcIface, setMigSrcIface] = useState('gpon1/1');
  const [migDstOltId, setMigDstOltId] = useState(defaultOltId);
  const [migDstIface, setMigDstIface] = useState('gpon1/2');
  const [migSerialFilter, setMigSerialFilter] = useState('');
  const [migRemoveFromSrc, setMigRemoveFromSrc] = useState(true);

  // 2. Batch CSV / Profile Rename State
  const [batchOltId, setBatchOltId] = useState(defaultOltId);
  const [csvText, setCsvText] = useState('');
  const [batchIface, setBatchIface] = useState('ALL');
  const [batchNewFlow, setBatchNewFlow] = useState('');
  const [batchNewVlan, setBatchNewVlan] = useState('');

  // 3. Profiles Compare State
  const [cmpOltA, setCmpOltA] = useState(olts[0]?.id || '');
  const [cmpOltB, setCmpOltB] = useState(olts[1]?.id || olts[0]?.id || '');

  // 4. Backup Diff State
  const [diffOltId, setDiffOltId] = useState(defaultOltId);
  const [fileA, setFileA] = useState('');
  const [fileB, setFileB] = useState('');
  const [contentA, setContentA] = useState<string | null>(null);
  const [contentB, setContentB] = useState<string | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);

  // 4b. Contingency Restore from Backup State
  const [restoreScope, setRestoreScope] = useState<'iface' | 'onu'>('iface');
  const [restoreIface, setRestoreIface] = useState('gpon1/1');
  const [restoreSerial, setRestoreSerial] = useState('');
  const [restoreSaveFlash, setRestoreSaveFlash] = useState(false);
  const [restoreAutoBackup, setRestoreAutoBackup] = useState(true);
  const [restorePreview, setRestorePreview] = useState<any | null>(null);
  const [restoreConfirmText, setRestoreConfirmText] = useState('');
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // 5. Parks CLI Risk Console State
  const [cliOltId, setCliOltId] = useState(defaultOltId);
  const [cliCatalog, setCliCatalog] = useState<ParksCliCatalogItem[]>([]);
  const [selectedCatalogId, setSelectedCatalogId] = useState<string>('');
  const [cliIface, setCliIface] = useState('gpon1/1');
  const [cliSerial, setCliSerial] = useState('');
  const [cliCommandsText, setCliCommandsText] = useState('show gpon onu summary');
  const [cliAllowPortBounce, setCliAllowPortBounce] = useState(false);
  const [cliAutoBackup, setCliAutoBackup] = useState(false);
  const [cliConfirmText, setCliConfirmText] = useState('');
  const [cliBusy, setCliBusy] = useState(false);
  const [cliOutput, setCliOutput] = useState<string>('');
  const [cliStatusMsg, setCliStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (subTool !== 'cli' || cliCatalog.length > 0) return;
    api
      .getParksCliCatalog()
      .then((res) => {
        if (Array.isArray(res?.catalog)) setCliCatalog(res.catalog);
      })
      .catch(() => {});
  }, [subTool, cliCatalog.length]);

  // Migration candidates
  const migCandidates = useMemo(() => {
    const sum = states[migSrcOltId]?.summary;
    const list = (sum?.onuIndex || []).filter((u) => u.iface === migSrcIface);
    const q = migSerialFilter.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (u) => u.serial.toLowerCase().includes(q) || (u.alias || '').toLowerCase().includes(q)
    );
  }, [states, migSrcOltId, migSrcIface, migSerialFilter]);

  const buildMigrationCommands = (entries: OnuIndexEntry[]) => {
    const sameOlt = migSrcOltId === migDstOltId;
    const cmds: string[] = ['conf t'];
    if (sameOlt && migRemoveFromSrc) {
      cmds.push(`interface ${migSrcIface}`);
      for (const u of entries) {
        cmds.push(`no onu ${u.serial}`);
      }
      cmds.push('exit');
    }
    cmds.push(`interface ${migDstIface}`);
    for (const u of entries) {
      cmds.push(`onu add serial-number ${u.serial}`);
      if (u.iphost) cmds.push(`onu ${u.serial} ip address ${u.iphost}`);
      if (u.flowProfile) cmds.push(`onu ${u.serial} flow-profile ${u.flowProfile}`);
      for (const [uni, vp] of Object.entries(u.vlanProfiles || {})) {
        if (vp) cmds.push(`onu ${u.serial} vlan-translation-profile ${vp} uni-port ${uni}`);
      }
      for (const [uni, ep] of Object.entries(u.ethernetProfiles || {})) {
        if (ep) cmds.push(`onu ${u.serial} ethernet-profile ${ep} uni-port ${uni}`);
      }
      if (u.alias) cmds.push(`onu ${u.serial} alias ${u.alias}`);
    }
    cmds.push('end');
    cmds.push('copy running-config startup-config');
    return cmds;
  };

  // CSV Batch Parser (`serial,alias` or `serial;alias`)
  const parsedCsvMatches = useMemo(() => {
    const sum = states[batchOltId]?.summary;
    const idxMap = new Map<string, OnuIndexEntry>();
    for (const u of sum?.onuIndex || []) {
      idxMap.set(u.serial.toLowerCase(), u);
    }

    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const matched: { serial: string; iface: string; oldAlias: string; newAlias: string }[] = [];
    const unmatched: string[] = [];

    for (const line of lines) {
      const parts = line.split(/[,;\t]+/).map((p) => p.trim());
      if (parts.length < 2) continue;
      const ser = parts[0].toLowerCase();
      const newAlias = parts[1].replace(/\s+/g, '_');
      if (ser === 'serial' || !newAlias) continue;
      const found = idxMap.get(ser);
      if (found) {
        matched.push({
          serial: found.serial,
          iface: found.iface,
          oldAlias: found.alias || '',
          newAlias
        });
      } else {
        unmatched.push(parts[0]);
      }
    }
    return { matched, unmatched };
  }, [csvText, states, batchOltId]);

  // Backup Diff Loader
  const diffBackups = states[diffOltId]?.backups || [];
  const [serverDiff, setServerDiff] = useState<ConfigDiffResponse | null>(null);

  useEffect(() => {
    if (diffBackups.length >= 2) {
      setFileA((prev) => (diffBackups.some((b) => b.filename === prev) ? prev : diffBackups[1].filename));
      setFileB((prev) => (diffBackups.some((b) => b.filename === prev) ? prev : diffBackups[0].filename));
    } else if (diffBackups.length === 1) {
      setFileA(diffBackups[0].filename);
      setFileB(diffBackups[0].filename);
    } else {
      setFileA('');
      setFileB('');
    }
  }, [diffOltId, diffBackups.length]);

  const handleLoadDiff = async () => {
    if (!diffOltId || !fileA || !fileB) return;
    setDiffLoading(true);
    setServerDiff(null);
    try {
      const apiDiff = await api.getOltConfigDiff(diffOltId, fileA, fileB);
      if (apiDiff?.ok) {
        setServerDiff(apiDiff);
        return;
      }
    } catch {
      // Fallback to raw content comparison
    }
    try {
      const [resA, resB] = await Promise.all([
        api.getBackupContent(diffOltId, fileA),
        api.getBackupContent(diffOltId, fileB)
      ]);
      setContentA(resA.content);
      setContentB(resB.content);
    } finally {
      setDiffLoading(false);
    }
  };

  const diffLines = useMemo(() => {
    if (serverDiff?.lines) {
      return serverDiff.lines.map((l) => ({
        type: l.type === 'eq' ? ('same' as const) : l.type,
        text: l.text
      }));
    }
    if (contentA === null || contentB === null) return [];
    const linesA = contentA.split(/\r?\n/);
    const linesB = contentB.split(/\r?\n/);
    const setA = new Set(linesA);
    const setB = new Set(linesB);

    const out: { type: 'same' | 'add' | 'del' | 'sep'; text: string }[] = [];
    for (const l of linesA) {
      if (!setB.has(l)) out.push({ type: 'del', text: l });
    }
    for (const l of linesB) {
      if (!setA.has(l)) out.push({ type: 'add', text: l });
      else out.push({ type: 'same', text: l });
    }
    return out;
  }, [serverDiff, contentA, contentB]);

  return (
    <div className="h-full flex flex-col bg-black overflow-hidden">
      {/* Sub-navigation bar */}
      <div className="px-4 py-2 bg-[#09090b] border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-2">
        <div className="pnm-toolbar bg-black p-0.5 rounded-lg border border-zinc-800">
          <button
            onClick={() => setSubTool('migration')}
            className={`pnm-ctrl-sm rounded ${
              subTool === 'migration' ? 'bg-zinc-800 text-zinc-100 font-semibold' : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            <ArrowLeftRight className="w-3.5 h-3.5" /> Migração PON / ONU
          </button>
          <button
            onClick={() => setSubTool('batch')}
            className={`pnm-ctrl-sm rounded ${
              subTool === 'batch' ? 'bg-zinc-800 text-zinc-100 font-semibold' : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" /> Lote &amp; Importação CSV
          </button>
          <button
            onClick={() => setSubTool('profiles-compare')}
            className={`pnm-ctrl-sm rounded ${
              subTool === 'profiles-compare' ? 'bg-zinc-800 text-zinc-100 font-semibold' : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            <Layers className="w-3.5 h-3.5" /> Comparador de Profiles
          </button>
          <button
            onClick={() => setSubTool('backup-diff')}
            className={`pnm-ctrl-sm rounded ${
              subTool === 'backup-diff' ? 'bg-zinc-800 text-zinc-100 font-semibold' : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            <FileDiff className="w-3.5 h-3.5" /> Backups &amp; Contingência
          </button>
          <button
            onClick={() => setSubTool('cli')}
            className={`pnm-ctrl-sm rounded ${
              subTool === 'cli' ? 'bg-zinc-800 text-zinc-100 font-semibold' : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            <Terminal className="w-3.5 h-3.5 text-emerald-400" /> Reparos &amp; CLI Parks
          </button>
        </div>
      </div>

      {/* 1. MIGRATION TOOL (PonShiftTopComponent) */}
      {subTool === 'migration' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <div className="p-4 rounded-xl bg-[#09090b] border border-zinc-800/80 space-y-3">
            <div className="text-xs font-semibold text-zinc-100">
              Assistente de Migração de Porta PON / ONU (UNM PonShift)
            </div>
            <div className="grid grid-cols-1 md:grid-cols-5 gap-3 text-xs">
              <div>
                <label className="text-[11px] text-zinc-500">OLT Origem</label>
                <select
                  value={migSrcOltId}
                  onChange={(e) => setMigSrcOltId(e.target.value)}
                  className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-zinc-100"
                >
                  {olts.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[11px] text-zinc-500">Porta Origem</label>
                <select
                  value={migSrcIface}
                  onChange={(e) => setMigSrcIface(e.target.value)}
                  className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                >
                  {Array.from({ length: 16 }, (_, i) => `gpon1/${i + 1}`).map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[11px] text-zinc-500">OLT Destino</label>
                <select
                  value={migDstOltId}
                  onChange={(e) => setMigDstOltId(e.target.value)}
                  className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-zinc-100"
                >
                  {olts.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[11px] text-zinc-500">Porta Destino</label>
                <select
                  value={migDstIface}
                  onChange={(e) => setMigDstIface(e.target.value)}
                  className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                >
                  {Array.from({ length: 16 }, (_, i) => `gpon1/${i + 1}`).map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[11px] text-zinc-500">Filtrar Serial/Alias (opcional)</label>
                <input
                  type="text"
                  value={migSerialFilter}
                  onChange={(e) => setMigSerialFilter(e.target.value)}
                  placeholder="Vazio = porta toda"
                  className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={migRemoveFromSrc}
                  onChange={(e) => setMigRemoveFromSrc(e.target.checked)}
                />
                <span>Desprovisionar da porta origem (no onu) quando na mesma OLT</span>
              </label>

              <div className="flex items-center gap-2 flex-wrap">
                {migCandidates.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const rollbackLines = [
                        '! Rollback sugerido para migracao PON',
                        'conf t',
                        `interface ${migDstIface}`,
                        ...migCandidates.map((u) => `no onu ${u.serial}`),
                        'exit',
                        `interface ${migSrcIface}`,
                        ...migCandidates.flatMap((u) => [
                          `onu add serial-number ${u.serial}`,
                          ...(u.flowProfile ? [`onu ${u.serial} flow-profile ${u.flowProfile}`] : []),
                          ...(u.alias ? [`onu ${u.serial} alias ${u.alias}`] : [])
                        ]),
                        'end'
                      ].join('\r\n');
                      void saveTextFileToDownloads(
                        `ParksNM_Rollback_${migSrcIface.replace('/', '-')}.txt`,
                        rollbackLines,
                        'text/plain;charset=utf-8'
                      );
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-200 flex items-center gap-1"
                  >
                    <Download className="w-3.5 h-3.5 text-sky-400" /> Script Rollback
                  </button>
                )}
                <button
                  disabled={
                    migCandidates.length === 0 ||
                    (migSrcOltId === migDstOltId && migSrcIface === migDstIface)
                  }
                  onClick={() => {
                    const cmds = buildMigrationCommands(migCandidates);
                    onRequestBatchExec(
                      migDstOltId,
                      `Migrar ${migCandidates.length} ONUs (${migSrcIface} -> ${migDstIface})`,
                      `Confirma a migração de ${migCandidates.length} ONUs para ${migDstIface}? Recomenda-se backup prévio ativo.`,
                      cmds,
                      { riskLevel: 'high', autoBackupDefault: true }
                    );
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
                >
                  <Play className="w-3.5 h-3.5" /> Revisar &amp; Migrar ({migCandidates.length} ONUs)
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl bg-[#09090b] border border-zinc-800/80 p-4">
            <div className="text-xs font-semibold text-zinc-300 mb-2">
              ONUs Selecionadas para Migração ({migCandidates.length})
            </div>
            {migCandidates.length === 0 ? (
              <div className="text-xs text-zinc-500 py-6 text-center">
                Nenhuma ONU no índice de {migSrcIface}. Clique em Atualizar Resumo na OLT Origem se necessário.
              </div>
            ) : (
              <div className="max-h-80 overflow-y-auto border border-zinc-800 rounded-lg">
                <table className="w-full text-left border-collapse text-xs font-mono">
                  <thead className="sticky top-0 bg-black text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
                    <tr>
                      <th className="py-2 px-3">ID</th>
                      <th className="py-2 px-3">Serial</th>
                      <th className="py-2 px-3">Alias</th>
                      <th className="py-2 px-3">Flow Profile</th>
                      <th className="py-2 px-3">VLAN</th>
                      <th className="py-2 px-3">Destino</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900">
                    {migCandidates.map((u) => (
                      <tr key={u.serial}>
                        <td className="py-1.5 px-3 text-zinc-500">{u.onuIndex}</td>
                        <td className="py-1.5 px-3 text-zinc-100">{u.serial}</td>
                        <td className="py-1.5 px-3 font-sans text-zinc-200">{u.alias || '--'}</td>
                        <td className="py-1.5 px-3 text-zinc-300">{u.flowProfile || '--'}</td>
                        <td className="py-1.5 px-3 text-zinc-400">
                          {Object.values(u.vlanProfiles || {}).join(' ') || '--'}
                        </td>
                        <td className="py-1.5 px-3 text-emerald-400">{migDstIface}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 2. BATCH EDIT & CSV IMPORT (BatchModifyNameTopComponent / ImportOnuNameExcelTopComponent) */}
      {subTool === 'batch' && (
        <div className="flex-1 overflow-y-auto p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Left: CSV Alias Import */}
          <div className="p-4 rounded-xl bg-[#09090b] border border-zinc-800/80 space-y-3 flex flex-col">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-100">
                Importar Aliases via CSV / Lista (Serial,Alias)
              </span>
              <select
                value={batchOltId}
                onChange={(e) => setBatchOltId(e.target.value)}
                className="bg-black border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-200"
              >
                {olts.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>

            <textarea
              rows={7}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={'Cole linhas no formato:\nprks00be6f1f,joao_silva\nprks00b93e21,maria_santos'}
              className="w-full bg-black border border-zinc-800 rounded-lg p-2.5 text-xs font-mono text-zinc-200 focus:outline-none focus:border-zinc-600"
            />

            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-400 font-mono">
                Encontradas no índice:{' '}
                <strong className="text-emerald-400">{parsedCsvMatches.matched.length}</strong> • Não
                localizadas: <strong className="text-rose-400">{parsedCsvMatches.unmatched.length}</strong>
              </span>
              <button
                disabled={parsedCsvMatches.matched.length === 0}
                onClick={() => {
                  const byIface = new Map<string, typeof parsedCsvMatches.matched>();
                  for (const m of parsedCsvMatches.matched) {
                    const arr = byIface.get(m.iface) || [];
                    arr.push(m);
                    byIface.set(m.iface, arr);
                  }
                  const cmds: string[] = ['conf t'];
                  for (const [iface, items] of byIface.entries()) {
                    cmds.push(`interface ${iface}`);
                    for (const it of items) {
                      cmds.push(`onu ${it.serial} alias ${it.newAlias}`);
                    }
                    cmds.push('exit');
                  }
                  cmds.push('end', 'copy running-config startup-config');
                  onRequestBatchExec(
                    batchOltId,
                    `Atualizar ${parsedCsvMatches.matched.length} Aliases via CSV`,
                    'Confirma a gravação dos novos aliases nas respectivas portas GPON?',
                    cmds
                  );
                }}
                className="px-3 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black font-semibold disabled:opacity-40"
              >
                Aplicar {parsedCsvMatches.matched.length} Aliases
              </button>
            </div>
          </div>

          {/* Right: Batch Profile Update on Port */}
          <div className="p-4 rounded-xl bg-[#09090b] border border-zinc-800/80 space-y-3">
            <div className="text-xs font-semibold text-zinc-100">
              Padronizar Flow / VLAN Profile em Lote na Porta
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div>
                <label className="text-[11px] text-zinc-500">Porta GPON</label>
                <select
                  value={batchIface}
                  onChange={(e) => setBatchIface(e.target.value)}
                  className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2 py-1.5 font-mono text-zinc-100"
                >
                  {Array.from({ length: 16 }, (_, i) => `gpon1/${i + 1}`).map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[11px] text-zinc-500">Novo Flow Profile</label>
                <select
                  value={batchNewFlow}
                  onChange={(e) => setBatchNewFlow(e.target.value)}
                  className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2 py-1.5 font-mono text-zinc-100"
                >
                  <option value="">-- Manter atual --</option>
                  {(states[batchOltId]?.summary?.flowProfileNames || []).map((fp) => (
                    <option key={fp} value={fp}>
                      {fp}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[11px] text-zinc-500">Novo VLAN Profile (UNI 1)</label>
                <select
                  value={batchNewVlan}
                  onChange={(e) => setBatchNewVlan(e.target.value)}
                  className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2 py-1.5 font-mono text-zinc-100"
                >
                  <option value="">-- Manter atual --</option>
                  {(states[batchOltId]?.summary?.vlanProfileNames || []).map((vp) => (
                    <option key={vp} value={vp}>
                      {vp}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                disabled={!batchNewFlow && !batchNewVlan}
                onClick={() => {
                  const targets = (states[batchOltId]?.summary?.onuIndex || []).filter(
                    (u) => u.iface === batchIface
                  );
                  if (targets.length === 0) return;
                  const cmds: string[] = ['conf t', `interface ${batchIface}`];
                  for (const u of targets) {
                    if (batchNewFlow) cmds.push(`onu ${u.serial} flow-profile ${batchNewFlow}`);
                    if (batchNewVlan)
                      cmds.push(`onu ${u.serial} vlan-translation-profile ${batchNewVlan} uni-port 1`);
                  }
                  cmds.push('end', 'copy running-config startup-config');
                  onRequestBatchExec(
                    batchOltId,
                    `Aplicar Profile em Lote (${batchIface} • ${targets.length} ONUs)`,
                    `Confirma a alteração de profile nas ${targets.length} ONUs de ${batchIface}?`,
                    cmds
                  );
                }}
                className="px-3.5 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black text-xs font-semibold disabled:opacity-40"
              >
                Revisar & Aplicar na Porta
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3. PROFILES COMPARE (TemplateCompareTopComponent) */}
      {subTool === 'profiles-compare' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <div className="p-3.5 rounded-xl bg-[#09090b] border border-zinc-800/80 flex flex-wrap items-center gap-4 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-zinc-400">OLT Referência (A):</span>
              <select
                value={cmpOltA}
                onChange={(e) => setCmpOltA(e.target.value)}
                className="bg-black border border-zinc-800 rounded px-2.5 py-1 text-zinc-100"
              >
                {olts.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-zinc-400">OLT Comparada (B):</span>
              <select
                value={cmpOltB}
                onChange={(e) => setCmpOltB(e.target.value)}
                className="bg-black border border-zinc-800 rounded px-2.5 py-1 text-zinc-100"
              >
                {olts.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
            {[
              { title: 'Flow Profiles', key: 'flowProfileNames' as const },
              { title: 'VLAN Translation Profiles', key: 'vlanProfileNames' as const }
            ].map((sec) => {
              const listA = states[cmpOltA]?.summary?.[sec.key] || [];
              const listB = states[cmpOltB]?.summary?.[sec.key] || [];
              const allNames = Array.from(new Set([...listA, ...listB])).sort();

              return (
                <div key={sec.key} className="rounded-xl bg-[#09090b] border border-zinc-800/80 p-4">
                  <div className="font-semibold text-zinc-100 mb-2">{sec.title}</div>
                  <table className="w-full text-left border-collapse font-mono text-xs">
                    <thead className="bg-black text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
                      <tr>
                        <th className="py-2 px-3">Nome do Profile</th>
                        <th className="py-2 px-3">{olts.find((o) => o.id === cmpOltA)?.name || 'OLT A'}</th>
                        <th className="py-2 px-3">{olts.find((o) => o.id === cmpOltB)?.name || 'OLT B'}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-900">
                      {allNames.map((name) => {
                        const inA = listA.includes(name);
                        const inB = listB.includes(name);
                        return (
                          <tr key={name}>
                            <td className="py-1.5 px-3 text-zinc-100">{name}</td>
                            <td className="py-1.5 px-3">
                              {inA ? (
                                <span className="text-emerald-400 inline-flex items-center gap-1">
                                  <CheckCircle2 className="w-3 h-3" /> Presente
                                </span>
                              ) : (
                                <span className="text-rose-400">Ausente</span>
                              )}
                            </td>
                            <td className="py-1.5 px-3">
                              {inB ? (
                                <span className="text-emerald-400 inline-flex items-center gap-1">
                                  <CheckCircle2 className="w-3 h-3" /> Presente
                                </span>
                              ) : (
                                <span className="text-rose-400">Ausente</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 4. BACKUP DIFF VIEW (CompareConfigFileAction) */}
      {subTool === 'backup-diff' && (
        <div className="flex-1 flex flex-col min-h-0 p-4 space-y-3 overflow-hidden">
          <div className="p-3.5 rounded-xl bg-[#09090b] border border-zinc-800/80 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={diffOltId}
                onChange={(e) => {
                  setDiffOltId(e.target.value);
                  setContentA(null);
                  setContentB(null);
                  setServerDiff(null);
                }}
                className="bg-black border border-zinc-800 rounded px-2.5 py-1 text-zinc-100"
              >
                {olts.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} ({states[o.id]?.backups?.length || 0} backups)
                  </option>
                ))}
              </select>

              <select
                value={fileA}
                onChange={(e) => setFileA(e.target.value)}
                className="bg-black border border-zinc-800 rounded px-2.5 py-1 font-mono text-zinc-300"
              >
                <option value="">-- Backup Base (A) --</option>
                {diffBackups.map((b) => (
                  <option key={b.filename} value={b.filename}>
                    {b.filename}
                  </option>
                ))}
              </select>

              <select
                value={fileB}
                onChange={(e) => setFileB(e.target.value)}
                className="bg-black border border-zinc-800 rounded px-2.5 py-1 font-mono text-zinc-300"
              >
                <option value="">-- Backup Comparado (B) --</option>
                {diffBackups.map((b) => (
                  <option key={b.filename} value={b.filename}>
                    {b.filename}
                  </option>
                ))}
              </select>

              <button
                onClick={handleLoadDiff}
                disabled={!fileA || !fileB || diffLoading}
                className="px-3 py-1 rounded bg-zinc-100 hover:bg-white text-black font-semibold disabled:opacity-40"
              >
                {diffLoading ? 'Comparando...' : 'Comparar Backups'}
              </button>
              {diffLines.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const text = diffLines
                      .map((d) =>
                        d.type === 'add'
                          ? `+ ${d.text}`
                          : d.type === 'del'
                          ? `- ${d.text}`
                          : d.type === 'sep'
                          ? d.text
                          : `  ${d.text}`
                      )
                      .join('\r\n');
                    const oltName = olts.find((o) => o.id === diffOltId)?.name || diffOltId;
                    void saveTextFileToDownloads(`ParksNM_Diff_${oltName}.txt`, text, 'text/plain;charset=utf-8');
                  }}
                  className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 flex items-center gap-1"
                >
                  <Download className="w-3 h-3 text-emerald-400" /> Exportar Diff (TXT)
                </button>
              )}
            </div>

            {serverDiff && (
              <div className="flex items-center gap-2 font-mono text-[11px]">
                <span className="text-emerald-400">+{serverDiff.addedLines}</span>
                <span className="text-rose-400">-{serverDiff.removedLines}</span>
                <span className="text-zinc-500">={serverDiff.unchangedLines}</span>
              </div>
            )}

            <button
              disabled={backupBusy || !diffOltId}
              onClick={async () => {
                setBackupBusy(true);
                try {
                  await onBackupConfig(diffOltId);
                } finally {
                  setBackupBusy(false);
                }
              }}
              className="px-3 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 flex items-center gap-1 disabled:opacity-40"
            >
              <HardDrive className="w-3.5 h-3.5" />
              {backupBusy ? 'Coletando...' : 'Gerar Novo Backup Agora'}
            </button>
          </div>

          <div className="flex-1 rounded-xl bg-[#09090b] border border-zinc-800/80 overflow-y-auto p-3 font-mono text-[11px]">
            {diffLines.length === 0 ? (
              <div className="h-full flex items-center justify-center text-zinc-500 font-sans text-xs">
                Selecione dois backups de running-config e clique em Comparar Backups (ou gere um novo backup).
              </div>
            ) : (
              <div className="space-y-0.5">
                {diffLines.map((d, idx) => (
                  <div
                    key={idx}
                    className={`px-2 py-0.5 rounded whitespace-pre-wrap ${
                      d.type === 'add'
                        ? 'bg-emerald-950/40 text-emerald-300'
                        : d.type === 'del'
                        ? 'bg-rose-950/40 text-rose-300'
                        : d.type === 'sep'
                        ? 'bg-zinc-900/70 text-zinc-400 italic text-center'
                        : 'text-zinc-500'
                    }`}
                  >
                    {d.type === 'add' ? '+ ' : d.type === 'del' ? '- ' : d.type === 'sep' ? '' : '  '}
                    {d.text}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Contingency Section Restore */}
          <div className="p-3.5 rounded-xl bg-[#09090b] border border-zinc-800/80 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Contingência — Restaurar Seção do Backup A ({fileA || 'selecione Backup A acima'})</span>
              </div>
              <span className="px-2 py-0.5 rounded bg-rose-950/50 border border-rose-700/60 font-mono text-[10px] text-rose-300">
                ALTO RISCO • Backup Prévio Automático
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={restoreScope}
                onChange={(e) => {
                  setRestoreScope(e.target.value as 'iface' | 'onu');
                  setRestorePreview(null);
                }}
                className="bg-black border border-zinc-800 rounded px-2 py-1 text-zinc-200"
              >
                <option value="iface">Porta PON inteira</option>
                <option value="onu">ONU específica (por Serial)</option>
              </select>
              <input
                type="text"
                value={restoreIface}
                onChange={(e) => setRestoreIface(e.target.value)}
                placeholder="Ex.: gpon1/1"
                className="w-28 bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-zinc-200"
              />
              {restoreScope === 'onu' && (
                <input
                  type="text"
                  value={restoreSerial}
                  onChange={(e) => setRestoreSerial(e.target.value)}
                  placeholder="Serial (ex.: prks00aabbcc)"
                  className="w-44 bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-zinc-200"
                />
              )}
              <button
                type="button"
                disabled={!fileA || !diffOltId || restoreBusy}
                onClick={async () => {
                  setRestoreBusy(true);
                  setRestoreMsg(null);
                  try {
                    const prev = await api.previewOltRestore(diffOltId, {
                      filename: fileA,
                      scope: restoreScope,
                      iface: restoreIface.trim(),
                      serial: restoreSerial.trim()
                    });
                    setRestorePreview(prev);
                  } catch (err) {
                    setRestoreMsg({ ok: false, text: err instanceof Error ? err.message : 'Falha ao gerar pré-visualização.' });
                    setRestorePreview(null);
                  } finally {
                    setRestoreBusy(false);
                  }
                }}
                className="px-3 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-200 font-medium disabled:opacity-40"
              >
                Pré-visualizar Restauração
              </button>
            </div>
            {restorePreview && (
              <div className="p-2.5 rounded-lg bg-black border border-amber-800/50 space-y-2">
                <div className="text-[11px] text-amber-200">{restorePreview.impactSummary}</div>
                <pre className="max-h-28 overflow-y-auto text-[10px] font-mono text-zinc-300 whitespace-pre-wrap">
                  {(restorePreview.commands || []).join('\n')}
                </pre>
                <div className="flex flex-wrap items-center gap-3 text-[11px]">
                  <label className="flex items-center gap-1.5 text-zinc-300">
                    <input
                      type="checkbox"
                      checked={restoreAutoBackup}
                      onChange={(e) => setRestoreAutoBackup(e.target.checked)}
                    />
                    Backup automático prévio (recomendado)
                  </label>
                  <label className="flex items-center gap-1.5 text-zinc-300">
                    <input
                      type="checkbox"
                      checked={restoreSaveFlash}
                      onChange={(e) => setRestoreSaveFlash(e.target.checked)}
                    />
                    Salvar na Flash após restaurar
                  </label>
                  <input
                    type="text"
                    value={restoreConfirmText}
                    onChange={(e) => setRestoreConfirmText(e.target.value)}
                    placeholder="Digite CONFIRMAR"
                    className="w-32 bg-[#09090b] border border-rose-700/60 rounded px-2 py-1 font-mono text-zinc-100"
                  />
                  <button
                    type="button"
                    disabled={restoreBusy || restoreConfirmText.trim().toUpperCase() !== 'CONFIRMAR'}
                    onClick={async () => {
                      setRestoreBusy(true);
                      setRestoreMsg(null);
                      try {
                        const res = await api.restoreOltConfig(diffOltId, {
                          filename: fileA,
                          scope: restoreScope,
                          iface: restoreIface.trim(),
                          serial: restoreSerial.trim(),
                          saveConfig: restoreSaveFlash,
                          autoBackupBefore: restoreAutoBackup,
                          confirmedRisk: true
                        });
                        setRestoreConfirmText('');
                        setRestoreMsg({
                          ok: Boolean(res.ok),
                          text: `Restauração aplicada (${res.executedCommands?.length || 0} comandos)${res.preBackupFilename ? ` • Pre-backup: ${res.preBackupFilename}` : ''}.`
                        });
                      } catch (err) {
                        setRestoreMsg({ ok: false, text: err instanceof Error ? err.message : 'Erro ao aplicar restauração.' });
                      } finally {
                        setRestoreBusy(false);
                      }
                    }}
                    className="px-3 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white font-semibold disabled:opacity-40"
                  >
                    Aplicar Restauração (Contingência)
                  </button>
                </div>
              </div>
            )}
            {restoreMsg && (
              <div className={`text-[11px] font-mono ${restoreMsg.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                {restoreMsg.text}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 5. PARKS CLI CONSOLE BY RISK */}
      {subTool === 'cli' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="rounded-xl bg-[#09090b] border border-zinc-800/80 p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-emerald-400" />
                <span>Catálogo Parks Fiberlink (NOC/Admin)</span>
              </div>
              <div className="space-y-1.5 max-h-[420px] overflow-y-auto pr-1">
                {cliCatalog.map((item) => {
                  const selected = selectedCatalogId === item.id;
                  const riskCls =
                    item.riskLevel === 'high'
                      ? 'bg-rose-950/60 border-rose-700/60 text-rose-300'
                      : item.riskLevel === 'moderate'
                      ? 'bg-amber-950/50 border-amber-700/60 text-amber-300'
                      : 'bg-emerald-950/50 border-emerald-700/60 text-emerald-300';
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSelectedCatalogId(item.id);
                        setCliAllowPortBounce(Boolean(item.allowPortBounce));
                        setCliAutoBackup(item.riskLevel === 'high');
                        setCliConfirmText('');
                        setCliCommandsText(
                          item.commands
                            .map((c) => c.replace(/\{iface\}/g, cliIface.trim() || 'gpon1/1').replace(/\{serial\}/g, cliSerial.trim() || 'prks00000000'))
                            .join('\n')
                        );
                      }}
                      className={`w-full text-left p-2.5 rounded-lg border transition space-y-1 ${
                        selected ? 'bg-zinc-900 border-[var(--pnm-accent)]' : 'bg-black/70 border-zinc-800 hover:border-zinc-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-zinc-100">{item.title}</span>
                        <span className={`px-1.5 py-0.5 rounded border font-mono text-[9px] uppercase shrink-0 ${riskCls}`}>
                          {item.riskLevel === 'high' ? 'ALTO RISCO' : item.riskLevel === 'moderate' ? 'MODERADO' : 'SEGURO'}
                        </span>
                      </div>
                      <p className="text-[11px] text-zinc-400">{item.description}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-2 rounded-xl bg-[#09090b] border border-zinc-800/80 p-3.5 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="text-[11px] text-zinc-500">OLT Alvo</label>
                  <select
                    value={cliOltId}
                    onChange={(e) => setCliOltId(e.target.value)}
                    className="w-full mt-1 bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100"
                  >
                    {olts.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.alias ? `${o.alias} (${o.name})` : o.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] text-zinc-500">Interface PON (se aplicável)</label>
                  <input
                    type="text"
                    value={cliIface}
                    onChange={(e) => setCliIface(e.target.value)}
                    placeholder="gpon1/1"
                    className="w-full mt-1 bg-black border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-zinc-100"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-zinc-500">Serial ONU (se aplicável)</label>
                  <input
                    type="text"
                    value={cliSerial}
                    onChange={(e) => setCliSerial(e.target.value)}
                    placeholder="prks..."
                    className="w-full mt-1 bg-black border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-zinc-100"
                  />
                </div>
              </div>

              <div>
                <label className="text-[11px] text-zinc-500">Comandos CLI Parks (1 por linha — reload/erase bloqueados permanentemente)</label>
                <textarea
                  rows={5}
                  value={cliCommandsText}
                  onChange={(e) => setCliCommandsText(e.target.value)}
                  className="w-full mt-1 bg-black border border-zinc-800 rounded-lg p-2.5 font-mono text-[11px] text-zinc-100"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3 text-[11px]">
                  <label className="flex items-center gap-1.5 text-zinc-300">
                    <input
                      type="checkbox"
                      checked={cliAutoBackup}
                      onChange={(e) => setCliAutoBackup(e.target.checked)}
                    />
                    Backup automático antes
                  </label>
                  <label className="flex items-center gap-1.5 text-zinc-300">
                    <input
                      type="checkbox"
                      checked={cliAllowPortBounce}
                      onChange={(e) => setCliAllowPortBounce(e.target.checked)}
                    />
                    Permitir reset PON (shutdown/no shutdown em interface)
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={cliConfirmText}
                    onChange={(e) => setCliConfirmText(e.target.value)}
                    placeholder="CONFIRMAR (se alto risco)"
                    className="w-40 bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100"
                  />
                  <button
                    type="button"
                    disabled={cliBusy || !cliCommandsText.trim()}
                    onClick={async () => {
                      setCliBusy(true);
                      setCliStatusMsg(null);
                      const cmds = cliCommandsText
                        .split(/\r?\n/)
                        .map((s) => s.trim())
                        .filter(Boolean);
                      try {
                        const res = await api.createMaintenanceJob({
                          type: 'cli_script_mass',
                          title: `Script em Massa (${olts.length} OLTs)`,
                          commands: cmds,
                          oltIds: olts.map((o) => o.id),
                          iface: cliIface.trim(),
                          serial: cliSerial.trim(),
                          autoBackupBefore: cliAutoBackup,
                          allowPortBounce: cliAllowPortBounce,
                          runImmediately: true
                        });
                        setCliStatusMsg({
                          ok: res.job?.status !== 'failed',
                          text: res.job?.resultSummary || 'Script executado em massa nas OLTs.'
                        });
                      } catch (err) {
                        setCliStatusMsg({ ok: false, text: err instanceof Error ? err.message : 'Falha na execução em massa.' });
                      } finally {
                        setCliBusy(false);
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#e07a3f]/20 hover:bg-[#e07a3f]/30 border border-[#e07a3f]/50 text-zinc-100 text-[11px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
                    title="Executar estes comandos CLI em TODAS as OLTs com registro em Manutenções"
                  >
                    <Layers className="w-3.5 h-3.5" />
                    Rodar em Todas OLTs
                  </button>
                  <button
                    type="button"
                    disabled={cliBusy || !cliOltId || !cliCommandsText.trim()}
                    onClick={async () => {
                      setCliBusy(true);
                      setCliStatusMsg(null);
                      const cmds = cliCommandsText
                        .split(/\r?\n/)
                        .map((s) => s.trim())
                        .filter(Boolean);
                      try {
                        const res = await api.execParksCli(cliOltId, {
                          commands: cmds,
                          iface: cliIface.trim(),
                          serial: cliSerial.trim(),
                          allowPortBounce: cliAllowPortBounce,
                          autoBackupBefore: cliAutoBackup,
                          confirmedRisk: cliConfirmText.trim().toUpperCase() === 'CONFIRMAR'
                        });
                        setCliOutput(res.raw || res.output || '');
                        setCliStatusMsg({
                          ok: Boolean(res.ok),
                          text: `Executado (${res.risk?.riskLevel || 'safe'})${res.preBackupFilename ? ` • Backup: ${res.preBackupFilename}` : ''}`
                        });
                      } catch (err) {
                        setCliStatusMsg({ ok: false, text: err instanceof Error ? err.message : 'Falha ao executar CLI Parks.' });
                      } finally {
                        setCliBusy(false);
                      }
                    }}
                    className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-black font-semibold flex items-center gap-1.5 disabled:opacity-40"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {cliBusy ? 'Executando...' : 'Executar CLI'}
                  </button>
                </div>
              </div>

              {cliStatusMsg && (
                <div className={`flex items-center gap-1.5 text-[11px] font-mono ${cliStatusMsg.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{cliStatusMsg.text}</span>
                </div>
              )}

              <pre className="h-56 overflow-y-auto p-3 rounded-lg bg-black border border-zinc-800 font-mono text-[11px] text-zinc-200 whitespace-pre-wrap">
                {cliOutput || 'Saída do comando aparecerá aqui...'}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
