import React, { useMemo, useState } from 'react';
import {
  CheckSquare,
  Copy,
  Download,
  Edit3,
  Layers,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Search,
  Square,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import { api } from '../api';
import { saveCsvToDownloads, saveTextFileToDownloads } from '../utils/csvExport';
import type { ProvisionPreset } from '../types';

interface PresetsBulkManagerProps {
  presets: ProvisionPreset[];
  presetsCustomized?: boolean;
  onPresetsChanged: () => Promise<void> | void;
}

export const PresetsBulkManager: React.FC<PresetsBulkManagerProps> = ({
  presets,
  presetsCustomized,
  onPresetsChanged
}) => {
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Bulk patch toggles & values
  const [applyVlan, setApplyVlan] = useState(false);
  const [bulkVlan, setBulkVlan] = useState('');
  const [applyFlow, setApplyFlow] = useState(false);
  const [bulkFlow, setBulkFlow] = useState('');
  const [applyEth, setApplyEth] = useState(false);
  const [bulkEth, setBulkEth] = useState('auto-on');
  const [applyUni, setApplyUni] = useState(false);
  const [bulkUni, setBulkUni] = useState('1');
  const [applyModeTag, setApplyModeTag] = useState(false);
  const [bulkModeTag, setBulkModeTag] = useState('Bridge');
  const [applyMgmtIp, setApplyMgmtIp] = useState(false);
  const [bulkMgmtIp, setBulkMgmtIp] = useState(false);
  const [applyMask, setApplyMask] = useState(false);
  const [bulkMask, setBulkMask] = useState('20');
  const [applyGw, setApplyGw] = useState(false);
  const [bulkGw, setBulkGw] = useState('192.0.2.1');
  const [bulkAddModels, setBulkAddModels] = useState('');

  // Single editor / creator
  const [editing, setEditing] = useState<ProvisionPreset | null>(null);
  const [editModelsText, setEditModelsText] = useState('');

  // JSON import modal
  const [importOpen, setImportOpen] = useState(false);
  const [importJsonText, setImportJsonText] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return presets;
    return presets.filter((p) => {
      const hay = [
        p.id,
        p.voalleId ? `#${p.voalleId}` : '',
        p.label,
        p.flowProfile,
        p.vlanProfile,
        p.ethernetProfile,
        p.modeTag,
        ...(p.compatibleModels || [])
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [presets, search]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allVisibleSelected = filtered.length > 0 && filtered.every((p) => selectedSet.has(p.id));

  const toggleId = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAllVisible = () => {
    if (allVisibleSelected) {
      const vis = new Set(filtered.map((p) => p.id));
      setSelectedIds((prev) => prev.filter((id) => !vis.has(id)));
    } else {
      const merged = new Set(selectedIds);
      filtered.forEach((p) => merged.add(p.id));
      setSelectedIds(Array.from(merged));
    }
  };

  const runBulkAction = async (
    payload: Parameters<typeof api.bulkPresets>[0],
    successText: string,
    clearSelection = false
  ) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await api.bulkPresets(payload);
      if (clearSelection) setSelectedIds([]);
      setStatusMsg({
        ok: true,
        text: `${successText} (${res.affectedCount} padrão(ões) • sincronizado para Admin e Clientes)`
      });
      await onPresetsChanged();
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Falha na manutenção de padrões.'
      });
    } finally {
      setBusy(false);
    }
  };

  const handleApplyBulkPatch = async () => {
    if (selectedIds.length === 0) return;
    const patch: NonNullable<Parameters<typeof api.bulkPresets>[0]['patch']> = {};
    if (applyVlan) patch.vlanProfile = bulkVlan.trim();
    if (applyFlow) patch.flowProfile = bulkFlow.trim();
    if (applyEth) patch.ethernetProfile = bulkEth.trim() || 'auto-on';
    if (applyUni) patch.uniPort = bulkUni.trim() || '1';
    if (applyModeTag) patch.modeTag = bulkModeTag.trim();
    if (applyMgmtIp) patch.requiresMgmtIp = bulkMgmtIp;
    if (applyMask) patch.defaultMask = bulkMask.trim();
    if (applyGw) patch.defaultGw = bulkGw.trim();
    const addedModels = bulkAddModels
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (addedModels.length > 0) patch.addCompatibleModels = addedModels;

    if (Object.keys(patch).length === 0) {
      setStatusMsg({ ok: false, text: 'Marque ao menos um campo para aplicar em massa.' });
      return;
    }
    await runBulkAction(
      { action: 'patch', ids: selectedIds, patch },
      'Alterações em massa aplicadas'
    );
  };

  const handleOpenNew = () => {
    setEditing({
      id: `custom_${Date.now().toString(36)}`,
      label: '',
      flowProfile: 'Bridge',
      vlanProfile: '_30',
      uniPort: '1',
      ethernetProfile: 'auto-on',
      modeTag: 'Bridge',
      compatibleModels: []
    });
    setEditModelsText('');
  };

  const handleOpenEdit = (preset: ProvisionPreset) => {
    setEditing({ ...preset });
    setEditModelsText((preset.compatibleModels || []).join(', '));
  };

  const handleSaveSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || !editing.label.trim()) {
      setStatusMsg({ ok: false, text: 'Informe o nome do padrão.' });
      return;
    }
    const item: ProvisionPreset = {
      ...editing,
      id: editing.id.trim() || `custom_${Date.now().toString(36)}`,
      label: editing.label.trim(),
      flowProfile: (editing.flowProfile || '').trim(),
      vlanProfile: (editing.vlanProfile || '').trim(),
      uniPort: String(editing.uniPort || '1').trim() || '1',
      ethernetProfile: String(editing.ethernetProfile || 'auto-on').trim() || 'auto-on',
      modeTag: (editing.modeTag || '').trim(),
      compatibleModels: editModelsText
        .split(/[\n,;]+/)
        .map((m) => m.trim())
        .filter(Boolean)
    };
    setEditing(null);
    await runBulkAction({ action: 'upsert', items: [item] }, `Padrão "${item.label}" salvo`);
  };

  const handleExportJson = () => {
    void saveTextFileToDownloads(
      `parksnm-padroes-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(presets, null, 2),
      'application/json;charset=utf-8'
    );
  };

  const handleExportCsv = () => {
    void saveCsvToDownloads(
      'ParksNM_Catalogo_Padroes',
      ['ID', 'Rotulo', 'Modo', 'FlowProfile', 'VlanProfile', 'EthernetProfile', 'UniPort', 'ExigeIPMgmt', 'ModelosCompativeis'],
      presets.map((p) => [
        p.id,
        p.label,
        p.modeTag || '',
        p.flowProfile,
        p.vlanProfile,
        p.ethernetProfile,
        p.uniPort,
        p.requiresMgmtIp ? 'Sim' : 'Não',
        (p.compatibleModels || []).join('; ')
      ])
    );
  };

  const handleImportJson = async () => {
    try {
      const parsed = JSON.parse(importJsonText);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        setStatusMsg({ ok: false, text: 'Cole um array JSON válido contendo ao menos 1 padrão.' });
        return;
      }
      setImportOpen(false);
      setImportJsonText('');
      await runBulkAction({ action: 'replace', presets: parsed }, 'Lista de padrões importada', true);
    } catch {
      setStatusMsg({ ok: false, text: 'JSON inválido ao importar padrões.' });
    }
  };

  return (
    <div className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-200">
            <Layers className="w-4 h-4 text-[#e07a3f]" />
            <span>Manutenção em Massa de Padrões de Provisionamento ({presets.length})</span>
            {presetsCustomized && (
              <span className="px-1.5 py-0.5 rounded bg-amber-950/50 border border-amber-500/40 text-[10px] text-amber-300 font-normal normal-case">
                Customizado
              </span>
            )}
          </div>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Edite VLAN, Flow Profile, Ethernet Profile, Porta UNI ou modelos em vários padrões simultaneamente. As alterações sincronizam automaticamente com Admin e Clientes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={handleOpenNew}
            className="px-2.5 py-1.5 rounded-lg bg-[#e07a3f] hover:brightness-110 text-white font-semibold flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> Novo Padrão
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="px-2.5 py-1.5 rounded-lg bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-200 flex items-center gap-1"
          >
            <Download className="w-3.5 h-3.5" /> Exportar JSON
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="px-2.5 py-1.5 rounded-lg bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-200 flex items-center gap-1"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" /> CSV
          </button>
          <button
            type="button"
            onClick={() => setImportOpen((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-200 flex items-center gap-1"
          >
            <Upload className="w-3.5 h-3.5" /> Importar JSON
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void runBulkAction({ action: 'reset_defaults' }, 'Catálogo padrão restaurado', true)
            }
            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 flex items-center gap-1 disabled:opacity-50"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Restaurar Originais
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`px-3 py-2 rounded-lg border text-xs ${
            statusMsg.ok
              ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-200'
              : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {importOpen && (
        <div className="p-3 rounded-lg bg-black border border-zinc-800 space-y-2 text-xs">
          <div className="flex items-center justify-between text-zinc-300 font-medium">
            <span>Importar Lista de Padrões (JSON)</span>
            <button type="button" onClick={() => setImportOpen(false)} className="text-zinc-500 hover:text-zinc-200">
              <X className="w-4 h-4" />
            </button>
          </div>
          <textarea
            rows={4}
            value={importJsonText}
            onChange={(e) => setImportJsonText(e.target.value)}
            placeholder='[{"id":"voalle_70","label":"Parks 100 - Bridge","flowProfile":"Bridge","vlanProfile":"_30","uniPort":"1","ethernetProfile":"auto-on","modeTag":"Bridge","compatibleModels":["Fiberlink 100"]}]'
            className="w-full bg-[#09090b] border border-zinc-800 rounded p-2 font-mono text-[11px] text-zinc-200"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => void handleImportJson()}
              disabled={busy || !importJsonText.trim()}
              className="px-3 py-1.5 rounded bg-zinc-100 hover:bg-white text-black font-semibold disabled:opacity-50"
            >
              Aplicar JSON Importado
            </button>
          </div>
        </div>
      )}

      {/* Barra de Filtro + Seleção */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrar padrões por nome, #ID, VLAN, Flow, Ethernet ou modelo de ONU..."
            className="w-full bg-black border border-zinc-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-zinc-100"
          />
        </div>
        <div className="flex items-center gap-2 text-[11px]">
          <button
            type="button"
            onClick={toggleAllVisible}
            className="px-2.5 py-1 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-300"
          >
            {allVisibleSelected ? 'Desmarcar Visíveis' : `Selecionar Todos (${filtered.length})`}
          </button>
          {selectedIds.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="px-2 py-1 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-400"
            >
              Limpar ({selectedIds.length})
            </button>
          )}
        </div>
      </div>

      {/* Painel de Ação em Massa quando há itens selecionados */}
      {selectedIds.length > 0 && (
        <div className="p-3 rounded-xl bg-black border border-[#e07a3f]/45 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[#e07a3f]">
              Edição em Massa • {selectedIds.length} padrão(ões) selecionado(s)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runBulkAction(
                    { action: 'duplicate', ids: selectedIds },
                    'Padrões duplicados'
                  )
                }
                className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 flex items-center gap-1 disabled:opacity-50"
              >
                <Copy className="w-3 h-3" /> Duplicar Selecionados
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runBulkAction(
                    { action: 'delete', ids: selectedIds },
                    'Padrões removidos',
                    true
                  )
                }
                className="px-2.5 py-1 rounded bg-rose-950/50 hover:bg-rose-900/60 border border-rose-700/50 text-rose-200 flex items-center gap-1 disabled:opacity-50"
              >
                <Trash2 className="w-3 h-3" /> Excluir Selecionados
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <label className="p-2 rounded bg-[#09090b] border border-zinc-800 space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                <input type="checkbox" checked={applyVlan} onChange={(e) => setApplyVlan(e.target.checked)} />
                Alterar VLAN Profile
              </span>
              <input
                type="text"
                disabled={!applyVlan}
                value={bulkVlan}
                onChange={(e) => setBulkVlan(e.target.value)}
                placeholder="Ex: _30 ou vazio"
                className="w-full bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100 disabled:opacity-40"
              />
            </label>

            <label className="p-2 rounded bg-[#09090b] border border-zinc-800 space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                <input type="checkbox" checked={applyFlow} onChange={(e) => setApplyFlow(e.target.checked)} />
                Alterar Flow Profile
              </span>
              <input
                type="text"
                disabled={!applyFlow}
                value={bulkFlow}
                onChange={(e) => setBulkFlow(e.target.value)}
                placeholder="Ex: Bridge"
                className="w-full bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100 disabled:opacity-40"
              />
            </label>

            <label className="p-2 rounded bg-[#09090b] border border-zinc-800 space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                <input type="checkbox" checked={applyEth} onChange={(e) => setApplyEth(e.target.checked)} />
                Alterar Ethernet Profile
              </span>
              <input
                type="text"
                disabled={!applyEth}
                value={bulkEth}
                onChange={(e) => setBulkEth(e.target.value)}
                placeholder="auto-on"
                className="w-full bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100 disabled:opacity-40"
              />
            </label>

            <label className="p-2 rounded bg-[#09090b] border border-zinc-800 space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                <input type="checkbox" checked={applyUni} onChange={(e) => setApplyUni(e.target.checked)} />
                Alterar Porta UNI / Perfil
              </span>
              <div className="grid grid-cols-2 gap-1">
                <input
                  type="text"
                  disabled={!applyUni}
                  value={bulkUni}
                  onChange={(e) => setBulkUni(e.target.value)}
                  placeholder="1"
                  className="bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100 disabled:opacity-40"
                />
                <div className="flex items-center gap-1">
                  <input type="checkbox" checked={applyModeTag} onChange={(e) => setApplyModeTag(e.target.checked)} title="Alterar Tag" />
                  <input
                    type="text"
                    disabled={!applyModeTag}
                    value={bulkModeTag}
                    onChange={(e) => setBulkModeTag(e.target.value)}
                    placeholder="Bridge"
                    className="w-full bg-black border border-zinc-800 rounded px-1.5 py-1 text-[11px] text-zinc-100 disabled:opacity-40"
                  />
                </div>
              </div>
            </label>

            <label className="p-2 rounded bg-[#09090b] border border-zinc-800 space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                <input type="checkbox" checked={applyMask} onChange={(e) => setApplyMask(e.target.checked)} />
                Alterar Máscara Padrão
              </span>
              <input
                type="text"
                disabled={!applyMask}
                value={bulkMask}
                onChange={(e) => setBulkMask(e.target.value)}
                placeholder="20"
                className="w-full bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100 disabled:opacity-40"
              />
            </label>

            <label className="p-2 rounded bg-[#09090b] border border-zinc-800 space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                <input type="checkbox" checked={applyGw} onChange={(e) => setApplyGw(e.target.checked)} />
                Alterar Gateway Padrão
              </span>
              <input
                type="text"
                disabled={!applyGw}
                value={bulkGw}
                onChange={(e) => setBulkGw(e.target.value)}
                placeholder="192.0.2.1"
                className="w-full bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100 disabled:opacity-40"
              />
            </label>

            <label className="p-2 rounded bg-[#09090b] border border-zinc-800 space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                <input type="checkbox" checked={applyMgmtIp} onChange={(e) => setApplyMgmtIp(e.target.checked)} />
                Exigir IP de Gerência
              </span>
              <select
                disabled={!applyMgmtIp}
                value={bulkMgmtIp ? 'yes' : 'no'}
                onChange={(e) => setBulkMgmtIp(e.target.value === 'yes')}
                className="w-full bg-black border border-zinc-800 rounded px-2 py-1 text-[11px] text-zinc-100 disabled:opacity-40"
              >
                <option value="yes">Sim (exige IP /20)</option>
                <option value="no">Não (dispensa IP)</option>
              </select>
            </label>

            <div className="p-2 rounded bg-[#09090b] border border-zinc-800 space-y-1">
              <span className="text-[11px] text-zinc-300 block">Adicionar Modelos Compatíveis</span>
              <input
                type="text"
                value={bulkAddModels}
                onChange={(e) => setBulkAddModels(e.target.value)}
                placeholder="Ex: EG8145X6, Fiberlink 1100B"
                className="w-full bg-black border border-zinc-800 rounded px-2 py-1 text-[11px] text-zinc-100"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleApplyBulkPatch()}
              className="px-4 py-1.5 rounded-lg bg-[#e07a3f] hover:brightness-110 text-white font-semibold flex items-center gap-1.5 disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>Aplicar Alterações nos {selectedIds.length} Padrão(ões) Selecionados</span>
            </button>
          </div>
        </div>
      )}

      {/* Tabela de Padrões */}
      <div className="overflow-x-auto border border-zinc-800/80 rounded-xl bg-black">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-zinc-800 text-[10px] uppercase text-zinc-500">
              <th className="p-2.5 w-8">
                <button type="button" onClick={toggleAllVisible} className="text-zinc-400 hover:text-zinc-100">
                  {allVisibleSelected ? <CheckSquare className="w-4 h-4 text-[#e07a3f]" /> : <Square className="w-4 h-4" />}
                </button>
              </th>
              <th className="p-2.5">Padrão</th>
              <th className="p-2.5">Perfil</th>
              <th className="p-2.5">Flow Profile</th>
              <th className="p-2.5">VLAN</th>
              <th className="p-2.5">UNI / Eth</th>
              <th className="p-2.5">Modelos Compatíveis</th>
              <th className="p-2.5 text-right">Ações</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((p) => {
              const checked = selectedSet.has(p.id);
              return (
                <tr
                  key={p.id}
                  className={`border-b border-zinc-900/90 hover:bg-zinc-900/40 ${checked ? 'bg-[#e07a3f]/10' : ''}`}
                >
                  <td className="p-2.5">
                    <button type="button" onClick={() => toggleId(p.id)} className="text-zinc-400 hover:text-zinc-100">
                      {checked ? <CheckSquare className="w-4 h-4 text-[#e07a3f]" /> : <Square className="w-4 h-4" />}
                    </button>
                  </td>
                  <td className="p-2.5">
                    <div className="font-medium text-zinc-100 flex items-center gap-1.5">
                      {p.voalleId ? (
                        <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 font-mono text-[10px] text-amber-300">
                          #{p.voalleId}
                        </span>
                      ) : null}
                      <span>{p.label}</span>
                    </div>
                    <div className="text-[10px] font-mono text-zinc-500">{p.id}</div>
                  </td>
                  <td className="p-2.5">
                    <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[10px] text-zinc-300">
                      {p.modeTag || 'Padrão'}
                    </span>
                    {p.requiresMgmtIp && (
                      <div className="text-[10px] text-sky-400 font-mono mt-0.5">
                        IP /{p.defaultMask || '20'} {p.defaultGw || ''}
                      </div>
                    )}
                  </td>
                  <td className="p-2.5 font-mono text-[11px] text-zinc-200">{p.flowProfile || '—'}</td>
                  <td className="p-2.5 font-mono text-[11px] text-emerald-300">{p.vlanProfile || '(sem VLAN)'}</td>
                  <td className="p-2.5 font-mono text-[11px] text-zinc-300">
                    UNI {p.uniPort || '1'} • {p.ethernetProfile || 'auto-on'}
                  </td>
                  <td className="p-2.5 text-[11px] text-zinc-400 max-w-[260px] truncate" title={(p.compatibleModels || []).join(', ')}>
                    {(p.compatibleModels || []).join(', ') || '—'}
                  </td>
                  <td className="p-2.5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(p)}
                      className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-[11px] inline-flex items-center gap-1"
                    >
                      <Edit3 className="w-3 h-3" /> Editar
                    </button>
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={8} className="p-6 text-center text-zinc-500">
                  Nenhum padrão encontrado para o filtro informado.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Modal de Edição Individual / Novo Padrão */}
      {editing && (
        <div className="fixed inset-0 z-[95] bg-black/85 flex items-center justify-center p-2 sm:p-4">
          <form
            onSubmit={handleSaveSingle}
            className="pnm-modal-box w-full max-w-lg max-h-[calc(100vh-16px)] overflow-y-auto bg-[#09090b] border border-zinc-800 border-t-2 border-t-[#e07a3f] rounded-2xl p-4 sm:p-5 space-y-3 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">
                {presets.some((x) => x.id === editing.id) ? `Editar Padrão: ${editing.label}` : 'Novo Padrão de Provisionamento'}
              </h3>
              <button type="button" onClick={() => setEditing(null)} className="text-zinc-500 hover:text-zinc-200">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="sm:col-span-2 space-y-1">
                <label className="text-[11px] text-zinc-400">Nome do Padrão</label>
                <input
                  type="text"
                  required
                  value={editing.label}
                  onChange={(e) => setEditing({ ...editing, label: e.target.value })}
                  className="w-full bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">ID do Preset (opcional)</label>
                <input
                  type="number"
                  value={editing.voalleId || ''}
                  onChange={(e) =>
                    setEditing({ ...editing, voalleId: e.target.value ? Number(e.target.value) : undefined })
                  }
                  className="w-full bg-black border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-zinc-100"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">Flow Profile</label>
                <input
                  type="text"
                  value={editing.flowProfile}
                  onChange={(e) => setEditing({ ...editing, flowProfile: e.target.value })}
                  className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 font-mono text-zinc-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">VLAN Profile</label>
                <input
                  type="text"
                  value={editing.vlanProfile}
                  onChange={(e) => setEditing({ ...editing, vlanProfile: e.target.value })}
                  className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 font-mono text-zinc-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">Ethernet</label>
                <input
                  type="text"
                  value={editing.ethernetProfile}
                  onChange={(e) => setEditing({ ...editing, ethernetProfile: e.target.value })}
                  className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 font-mono text-zinc-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">Porta UNI</label>
                <input
                  type="text"
                  value={editing.uniPort}
                  onChange={(e) => setEditing({ ...editing, uniPort: e.target.value })}
                  className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 font-mono text-zinc-100"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">Tag / Tipo</label>
                <input
                  type="text"
                  value={editing.modeTag || ''}
                  onChange={(e) => setEditing({ ...editing, modeTag: e.target.value })}
                  placeholder="Bridge / Router"
                  className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 text-zinc-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">Máscara IP</label>
                <input
                  type="text"
                  value={editing.defaultMask || ''}
                  onChange={(e) => setEditing({ ...editing, defaultMask: e.target.value })}
                  placeholder="20"
                  className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 font-mono text-zinc-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">Gateway IP</label>
                <input
                  type="text"
                  value={editing.defaultGw || ''}
                  onChange={(e) => setEditing({ ...editing, defaultGw: e.target.value })}
                  placeholder="192.0.2.1"
                  className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 font-mono text-zinc-100"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(editing.requiresMgmtIp)}
                onChange={(e) => setEditing({ ...editing, requiresMgmtIp: e.target.checked })}
              />
              <span>Exigir IP de gerência ao provisionar</span>
            </label>

            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">Modelos compatíveis (separados por vírgula)</label>
              <input
                type="text"
                value={editModelsText}
                onChange={(e) => setEditModelsText(e.target.value)}
                placeholder="Fiberlink 100, Fiberlink 1100"
                className="w-full bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">Resumo / Dica</label>
              <input
                type="text"
                value={editing.summaryHint || ''}
                onChange={(e) => setEditing({ ...editing, summaryHint: e.target.value })}
                className="w-full bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-lg bg-[#e07a3f] hover:brightness-110 text-white font-semibold"
              >
                Salvar Padrão
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
