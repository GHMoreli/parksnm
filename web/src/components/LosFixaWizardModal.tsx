import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Server,
  Wrench,
  X,
  XCircle
} from 'lucide-react';
import { api } from '../api';
import { copyTextToClipboard } from '../utils/clipboard';
import { VOALLE_PROVISION_PRESETS, rankProvisionPresets } from '../scriptCatalog';
import { formatOltLabel } from '../utils/oltDisplay';
import type { OltDevice, ProvisionPreset } from '../types';

interface LosFixaWizardModalProps {
  open: boolean;
  serial: string;
  olts: OltDevice[];
  presets?: ProvisionPreset[];
  onClose: () => void;
  onOpenInspect?: (oltId: string, serial: string, iface: string) => void;
  onCompleted?: () => void;
}

interface ProgressEventItem {
  phase: string;
  status: string;
  message: string;
  elapsedMs?: number;
}

export const LosFixaWizardModal: React.FC<LosFixaWizardModalProps> = ({
  open,
  serial,
  olts,
  presets,
  onClose,
  onOpenInspect,
  onCompleted
}) => {
  const catalogPresets = useMemo(
    () => (presets && presets.length > 0 ? presets : VOALLE_PROVISION_PRESETS),
    [presets]
  );

  const [running, setRunning] = useState(false);
  const [liveMsg, setLiveMsg] = useState<string>('');
  const [progressLog, setProgressLog] = useState<ProgressEventItem[]>([]);
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.resolveLosFixa>> | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Formulário de provisionamento guiado pós-sinal
  const [targetOltId, setTargetOltId] = useState('');
  const [targetIface, setTargetIface] = useState('');
  const [aliasInput, setAliasInput] = useState('');
  const [selectedPresetId, setSelectedPresetId] = useState(catalogPresets[0]?.id || 'voalle_70');
  const [flowProfile, setFlowProfile] = useState(catalogPresets[0]?.flowProfile || 'Bridge');
  const [vlanProfile, setVlanProfile] = useState(catalogPresets[0]?.vlanProfile || '_30');
  const [uniPort, setUniPort] = useState(catalogPresets[0]?.uniPort || '1');
  const [ethernetProfile, setEthernetProfile] = useState(catalogPresets[0]?.ethernetProfile || 'auto-on');
  const [mgmtIp, setMgmtIp] = useState('');
  const [mgmtMask, setMgmtMask] = useState('20');
  const [mgmtGw, setMgmtGw] = useState('192.0.2.1');

  const [provBusy, setProvBusy] = useState(false);
  const [provStatus, setProvStatus] = useState<{
    ok: boolean;
    text: string;
    activeStatus?: string;
    rxDbm?: number | null;
    rssiDbm?: number | null;
  } | null>(null);
  const [copiedCmds, setCopiedCmds] = useState(false);

  const startWorkflow = async () => {
    if (!serial) return;
    setRunning(true);
    setErrMsg(null);
    setResult(null);
    setProvStatus(null);
    setProgressLog([
      { phase: 'start', status: 'running', message: `Iniciando resolução completa de LOS Fixa para ${serial}...` }
    ]);
    setLiveMsg(`Varrendo OLTs para ${serial}...`);
    try {
      const res = await api.resolveLosFixa(serial, { saveConfig: true, waitMaxSec: 42 });
      setResult(res);
      if (res.discovered) {
        setTargetOltId(res.discovered.oltId);
        setTargetIface(res.discovered.iface);
      } else if (res.previousConfig?.oltId) {
        setTargetOltId(res.previousConfig.oltId);
        setTargetIface(res.previousConfig.iface || '');
      } else if (olts[0]) {
        setTargetOltId(olts[0].id);
      }

      if (res.previousConfig?.alias) {
        setAliasInput(res.previousConfig.alias);
      }
      if (res.previousConfig?.mgmtIp) {
        setMgmtIp(res.previousConfig.mgmtIp);
      }

      const detectedModel = res.discovered?.model || '';
      const ranked = rankProvisionPresets(catalogPresets, detectedModel);
      const prevFlow = res.previousConfig?.flowProfile || '';
      const matchedPreset =
        (prevFlow ? ranked.find((r) => r.preset.flowProfile.toLowerCase() === prevFlow.toLowerCase())?.preset : null) ||
        ranked[0]?.preset ||
        catalogPresets[0];

      if (matchedPreset) {
        setSelectedPresetId(matchedPreset.id);
        setFlowProfile(res.previousConfig?.flowProfile || matchedPreset.flowProfile);
        setVlanProfile(res.previousConfig?.vlanProfile || matchedPreset.vlanProfile);
        setUniPort(res.previousConfig?.uniPort || matchedPreset.uniPort);
        setEthernetProfile(res.previousConfig?.ethernetProfile || matchedPreset.ethernetProfile);
        if (matchedPreset.defaultMask) setMgmtMask(matchedPreset.defaultMask);
        if (matchedPreset.defaultGw) setMgmtGw(matchedPreset.defaultGw);
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Falha ao executar assistente de LOS Fixa.');
    } finally {
      setRunning(false);
    }
  };

  useEffect(() => {
    if (!open || !serial) return;
    void startWorkflow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, serial]);

  useEffect(() => {
    if (!open) return;
    const handler = (ev: Event) => {
      const det = (ev as CustomEvent<ProgressEventItem & { serial?: string }>).detail;
      if (!det || (det.serial && det.serial.toLowerCase() !== serial.toLowerCase())) return;
      setLiveMsg(det.message);
      setProgressLog((prev) => [...prev.slice(-24), det]);
    };
    window.addEventListener('parksnm-los-fixa-progress', handler);
    return () => window.removeEventListener('parksnm-los-fixa-progress', handler);
  }, [open, serial]);

  if (!open) return null;

  const selectedPreset = catalogPresets.find((p) => p.id === selectedPresetId) || catalogPresets[0];
  const discoveredOlt = olts.find((o) => o.id === (result?.discovered?.oltId || targetOltId));

  const applyPreset = (pid: string) => {
    setSelectedPresetId(pid);
    const p = catalogPresets.find((x) => x.id === pid);
    if (!p) return;
    setFlowProfile(p.flowProfile);
    setVlanProfile(p.vlanProfile);
    setUniPort(p.uniPort);
    setEthernetProfile(p.ethernetProfile);
    if (p.defaultMask) setMgmtMask(p.defaultMask);
    if (p.defaultGw) setMgmtGw(p.defaultGw);
  };

  const handleProvisionAndConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanAlias = aliasInput.trim();
    if (!targetOltId || !/^gpon\d+\/\d+$/i.test(targetIface.trim())) {
      setProvStatus({ ok: false, text: 'OLT e interface GPON (ex: gpon1/6) são obrigatórias.' });
      return;
    }
    if (!cleanAlias) {
      setProvStatus({ ok: false, text: 'Informe o Alias da ONU antes de provisionar.' });
      return;
    }
    setProvBusy(true);
    setProvStatus(null);
    try {
      const pr = await api.provisionOnu(targetOltId, {
        iface: targetIface.trim(),
        serial,
        alias: cleanAlias,
        flowProfile: flowProfile.trim() || 'Bridge',
        vlanProfile: vlanProfile.trim(),
        uniPort: uniPort.trim() || '1',
        ethernetProfile: ethernetProfile.trim() || 'auto-on',
        mgmtIp: selectedPreset?.requiresMgmtIp ? mgmtIp.trim() : '',
        mgmtMask: selectedPreset?.requiresMgmtIp ? mgmtMask.trim() : '',
        mgmtGw: selectedPreset?.requiresMgmtIp ? mgmtGw.trim() : '',
        isEdit: false,
        saveConfig: true
      });
      if (!pr.ok) {
        setProvStatus({ ok: false, text: pr.reason || 'Falha ao enviar provisionamento na OLT.' });
        return;
      }

      await api.collectPonPort(targetOltId, targetIface.trim()).catch(() => {});
      await new Promise((r) => setTimeout(r, 2500));
      const diag = await api.inspectOnu(targetOltId, serial, targetIface.trim(), false).catch(() => null);
      const sum = diag?.diagnostic?.summary;
      const stStr = sum?.status || 'PROVISIONADA';
      const isAct = /^ACTIVE/i.test(stStr);
      setProvStatus({
        ok: true,
        activeStatus: stStr,
        rxDbm: sum?.powerLevelDbm ?? null,
        rssiDbm: sum?.rssiDbm ?? null,
        text: isAct
          ? `ONU ACTIVE e confirmada em ${formatOltLabel(discoveredOlt)} (${targetIface})!`
          : `ONU provisionada em ${formatOltLabel(discoveredOlt)} (${targetIface}) — Estado atual: ${stStr}`
      });
      onCompleted?.();
    } catch (err) {
      setProvStatus({ ok: false, text: err instanceof Error ? err.message : 'Erro ao provisionar ONU.' });
    } finally {
      setProvBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-2 sm:p-4">
      <div className="pnm-modal-box w-full max-w-2xl max-h-[calc(100vh-16px)] flex flex-col bg-[#09090b] border border-zinc-800 border-t-2 border-t-[var(--pnm-accent)] rounded-xl shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between bg-black/60">
          <div className="flex items-center gap-2">
            <Wrench className="w-4 h-4 text-[var(--pnm-accent)]" />
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                Assistente Resolver LOS Fixa — <span className="font-mono text-[var(--pnm-accent)]">{serial}</span>
              </h3>
              <p className="text-[11px] text-zinc-400">
                Remove de todas as OLTs → Limpa todas Blacklists (multi-firmware) → Aguarda sinal → Provisiona e confirma ACTIVE
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={running || provBusy}
            onClick={onClose}
            className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* Progresso ao vivo */}
          <div className="p-3 rounded-lg bg-black border border-zinc-800 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-zinc-200 flex items-center gap-2">
                {running ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--pnm-accent)]" />
                ) : errMsg ? (
                  <XCircle className="w-4 h-4 text-rose-400" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                )}
                <span>{running ? liveMsg || 'Executando fluxo completo...' : errMsg ? 'Falha no fluxo' : 'Varredura & Desbloqueio Concluídos'}</span>
              </span>
              {!running && (
                <button
                  type="button"
                  onClick={() => void startWorkflow()}
                  className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" /> Executar Novamente
                </button>
              )}
            </div>

            {errMsg && (
              <div className="px-3 py-2 rounded bg-rose-950/40 border border-rose-500/40 text-rose-200">{errMsg}</div>
            )}

            <div className="space-y-1 max-h-32 overflow-y-auto font-mono text-[11px] text-zinc-400">
              {(result?.steps || progressLog).map((st, idx) => (
                <div key={idx} className="flex items-start gap-2">
                  <span className={st.status === 'done' ? 'text-emerald-400' : st.status === 'warn' ? 'text-amber-300' : 'text-sky-300'}>
                    {st.status === 'done' ? '✓' : st.status === 'warn' ? '!' : '•'}
                  </span>
                  <span>{st.message}</span>
                </div>
              ))}
            </div>

            {result && (
              <div className="flex flex-wrap gap-2 pt-1 border-t border-zinc-900 text-[11px] font-mono text-zinc-400">
                <span>Removida de: <strong className="text-zinc-200">{result.removedFrom.length}</strong> OLT(s)</span>
                <span>• Blacklists limpas: <strong className="text-zinc-200">{result.clearedBlacklists.length}</strong></span>
                <span>• Tempo: <strong className="text-zinc-200">{(result.durationMs / 1000).toFixed(1)}s</strong></span>
              </div>
            )}
          </div>

          {/* ONU Encontrada ACTIVE */}
          {result?.discovered?.foundIn === 'active' && (
            <div className="p-3.5 rounded-lg bg-emerald-950/25 border border-emerald-500/40 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-emerald-300 font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" /> ONU Já Subiu como ACTIVE!
                </span>
                {onOpenInspect && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenInspect(result.discovered!.oltId, serial, result.discovered!.iface);
                      onClose();
                    }}
                    className="px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-[11px] text-emerald-100 font-semibold"
                  >
                    Abrir Diagnóstico
                  </button>
                )}
              </div>
              <div className="font-mono text-[11px] text-zinc-200">
                {formatOltLabel(discoveredOlt)} • {result.discovered.iface} • Alias: {result.discovered.alias || result.previousConfig?.alias || '--'} • RX:{' '}
                {result.discovered.rxDbm ?? '--'} dBm • RSSI: {result.discovered.rssiDbm ?? '--'} dBm
              </div>
            </div>
          )}

          {/* ONU Pronta para Provisionar (ou Provisionamento Manual Pós-Busca) */}
          {result && result.discovered?.foundIn !== 'active' && (
            <form onSubmit={handleProvisionAndConfirm} className="p-3.5 rounded-lg bg-black border border-zinc-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-zinc-100">
                  {result.discovered ? (
                    <>
                      <Server className="w-4 h-4 text-emerald-400" />
                      <span>
                        Sinal detectado para provisionar em{' '}
                        <span className="text-[var(--pnm-accent)]">{formatOltLabel(discoveredOlt)}</span> ({result.discovered.iface})
                      </span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-4 h-4 text-amber-400" />
                      <span>Sinal ainda não apareceu automaticamente — selecione OLT/PON ou refaça a busca</span>
                    </>
                  )}
                </div>
                {result.discovered?.model && (
                  <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 font-mono text-[10px] text-sky-300">
                    {result.discovered.model}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[11px] text-zinc-400">OLT Alvo</label>
                  <select
                    value={targetOltId}
                    onChange={(e) => setTargetOltId(e.target.value)}
                    className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100"
                  >
                    <option value="">Selecione...</option>
                    {olts.map((o) => (
                      <option key={o.id} value={o.id}>
                        {formatOltLabel(o)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] text-zinc-400">Interface GPON</label>
                  <input
                    type="text"
                    value={targetIface}
                    onChange={(e) => setTargetIface(e.target.value)}
                    placeholder="Ex: gpon1/6"
                    className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-zinc-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[11px] text-zinc-400">
                    Alias da ONU {result.previousConfig?.alias ? `(anterior: ${result.previousConfig.alias})` : ''}
                  </label>
                  <input
                    type="text"
                    required
                    value={aliasInput}
                    onChange={(e) => setAliasInput(e.target.value)}
                    placeholder="Ex: mariasilva01"
                    className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-zinc-100"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-zinc-400">Perfil de Provisionamento (Preset)</label>
                  <select
                    value={selectedPresetId}
                    onChange={(e) => applyPreset(e.target.value)}
                    className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-100"
                  >
                    {catalogPresets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} ({p.flowProfile}{p.vlanProfile ? ` / ${p.vlanProfile}` : ''})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div>
                  <label className="text-[10px] text-zinc-500">Flow Profile</label>
                  <input
                    type="text"
                    value={flowProfile}
                    onChange={(e) => setFlowProfile(e.target.value)}
                    className="w-full mt-0.5 bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-200"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-500">VLAN Translation</label>
                  <input
                    type="text"
                    value={vlanProfile}
                    onChange={(e) => setVlanProfile(e.target.value)}
                    placeholder="(opcional)"
                    className="w-full mt-0.5 bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-200"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-500">UNI Port</label>
                  <input
                    type="text"
                    value={uniPort}
                    onChange={(e) => setUniPort(e.target.value)}
                    className="w-full mt-0.5 bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-200"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-500">Ethernet Profile</label>
                  <input
                    type="text"
                    value={ethernetProfile}
                    onChange={(e) => setEthernetProfile(e.target.value)}
                    className="w-full mt-0.5 bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-200"
                  />
                </div>
              </div>

              {selectedPreset?.requiresMgmtIp && (
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    value={mgmtIp}
                    onChange={(e) => setMgmtIp(e.target.value)}
                    placeholder="IP Gerência (ex: 10.1.3.45)"
                    className="bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100"
                  />
                  <input
                    type="text"
                    value={mgmtMask}
                    onChange={(e) => setMgmtMask(e.target.value)}
                    placeholder="Máscara (ex: 20)"
                    className="bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100"
                  />
                  <input
                    type="text"
                    value={mgmtGw}
                    onChange={(e) => setMgmtGw(e.target.value)}
                    placeholder="Gateway"
                    className="bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100"
                  />
                </div>
              )}

              {provStatus && (
                <div
                  className={`p-2.5 rounded border text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                    provStatus.ok
                      ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-200'
                      : 'bg-rose-950/35 border-rose-500/40 text-rose-200'
                  }`}
                >
                  <div>
                    <div className="font-semibold">{provStatus.text}</div>
                    {provStatus.ok && (
                      <div className="font-mono text-[10px] text-emerald-300 mt-0.5">
                        Status: {provStatus.activeStatus || '--'} • RX: {provStatus.rxDbm ?? '--'} dBm • RSSI:{' '}
                        {provStatus.rssiDbm ?? '--'} dBm
                      </div>
                    )}
                  </div>
                  {provStatus.ok && onOpenInspect && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenInspect(targetOltId, serial, targetIface.trim());
                        onClose();
                      }}
                      className="px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-[11px] font-semibold text-emerald-100"
                    >
                      Abrir Diagnóstico
                    </button>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="submit"
                  disabled={provBusy}
                  className="px-4 py-2 rounded-lg bg-[#e07a3f] hover:brightness-110 text-white font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {provBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{provBusy ? 'Provisionando e verificando sinal...' : 'Provisionar e Confirmar Sinal'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void startWorkflow()}
                  disabled={running || provBusy}
                  className="px-3 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 inline-flex items-center gap-1"
                >
                  <Search className="w-3.5 h-3.5" /> Rebuscar
                </button>
              </div>
            </form>
          )}

          {/* Comandos CLI executados (auditoria transparente) */}
          {result && result.executedCommands.length > 0 && (
            <div className="p-3 rounded-lg bg-black border border-zinc-800/80 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase tracking-wider text-zinc-500">
                  Comandos CLI Executados ({result.executedCommands.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void copyTextToClipboard(result.executedCommands.join('\n')).then((ok) => {
                      if (ok) {
                        setCopiedCmds(true);
                        setTimeout(() => setCopiedCmds(false), 1800);
                      }
                    });
                  }}
                  className="text-[10px] text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1"
                >
                  <ClipboardCopy className="w-3 h-3" /> {copiedCmds ? 'Copiado!' : 'Copiar CLI'}
                </button>
              </div>
              <pre className="text-[10px] font-mono text-zinc-300 overflow-x-auto max-h-28 whitespace-pre-wrap">
                {result.executedCommands.join('\n')}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
