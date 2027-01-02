import React, { useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Download,
  Play,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Wifi
} from 'lucide-react';
import { api } from '../api';
import { saveCsvToDownloads } from '../utils/csvExport';
import { extractCleanIpv4, getOnuScriptCompatibility, VOALLE_ONU_SCRIPTS } from '../scriptCatalog';
import type { OltDevice, OltRuntimeState } from '../types';

interface AutoInspectionViewProps {
  mode: 'inspection' | 'network-tools';
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  selectedOltId: string | null;
  onRefreshProgressive: () => void;
  onRequestOnuScript: (payload: {
    host: string;
    username: string;
    password: string;
    commands: string[];
    title: string;
    allowOnuReload?: boolean;
  }) => void;
}

export const AutoInspectionView: React.FC<AutoInspectionViewProps> = ({
  mode,
  olts,
  states,
  selectedOltId,
  onRefreshProgressive,
  onRequestOnuScript
}) => {
  // Network Tools state
  const defaultHost = olts.find((o) => o.id === selectedOltId)?.host || olts[0]?.host || '';
  const [diagHost, setDiagHost] = useState(defaultHost);
  const [diagOutput, setDiagOutput] = useState('');
  const [diagBusy, setDiagBusy] = useState(false);

  // Routed ONU Script state (Voalle Scripts #73, #88, #90, #91, #98, #99)
  const [onuModelFilter, setOnuModelFilter] = useState<'ALL' | 'Fiberlink 1100 (RGW)' | 'Fiberlink 2101 (RGW)'>('ALL');
  const [selectedScriptId, setSelectedScriptId] = useState<string>('voalle_88');
  const [onuHost, setOnuHost] = useState('10.1.10.2');
  const [pickedOnuLabel, setPickedOnuLabel] = useState('');
  const [onuFilterQuery, setOnuFilterQuery] = useState('');
  const [onuUser, setOnuUser] = useState('admin');
  const [onuPass, setOnuPass] = useState('admin');
  const [pppUser, setPppUser] = useState('cliente_pppoe');
  const [pppPass, setPppPass] = useState('');
  const [pppVlan, setPppVlan] = useState('30');
  const [dmzIp, setDmzIp] = useState('192.168.1.100');
  const [natRuleName, setNatRuleName] = useState('REDIR');
  const [sipUser, setSipUser] = useState('3534350000');
  const [sipPass, setSipPass] = useState('senha_sip');
  const [sipServer, setSipServer] = useState('201.131.71.194');
  const [includeReload, setIncludeReload] = useState(true);

  const onusWithIphost = useMemo(() => {
    const out: {
      key: string;
      oltName: string;
      iface: string;
      serial: string;
      alias: string;
      ip: string;
      cidr?: string;
      flow: string;
    }[] = [];
    const seen = new Set<string>();
    for (const o of olts) {
      const st = states[o.id];
      const pushRow = (iface: string, serial: string, alias: string, rawIp: string, cidr: string | undefined, flow: string) => {
        const ip = extractCleanIpv4(rawIp);
        if (!ip) return;
        const k = `${o.id}:${serial.toLowerCase()}`;
        if (seen.has(k)) return;
        seen.add(k);
        out.push({ key: k, oltName: o.name, iface, serial, alias, ip, cidr, flow });
      };
      for (const det of Object.values(st?.ponDetails || {})) {
        for (const u of det.onus || []) {
          pushRow(u.iface || det.iface, u.serial, u.alias || '', u.iphost || '', u.iphostCidr, u.flowProfile || '');
        }
      }
      for (const idx of st?.summary?.onuIndex || []) {
        pushRow(idx.iface, idx.serial, idx.alias || '', idx.iphost || '', idx.iphostCidr, idx.flowProfile || '');
      }
    }
    const q = onuFilterQuery.trim().toLowerCase();
    return (q
      ? out.filter((x) => `${x.oltName} ${x.iface} ${x.serial} ${x.alias} ${x.ip}`.toLowerCase().includes(q))
      : out
    ).slice(0, 60);
  }, [olts, states, onuFilterQuery]);

  const inspectionRows = useMemo(() => {
    return olts.map((o) => {
      const st = states[o.id];
      const sum = st?.summary;
      let act = 0;
      let ina = 0;
      let inv = 0;
      let tot = 0;
      let maxPortOnus = 0;
      for (const p of sum?.ponSummary || []) {
        act += p.act;
        ina += p.ina;
        inv += p.inv;
        tot += p.tot;
        if (p.tot > maxPortOnus) maxPortOnus = p.tot;
      }
      let critRx = 0;
      for (const det of Object.values(st?.ponDetails || {})) {
        critRx += det.stats?.criticalRx || 0;
      }
      const maxTemp =
        sum?.temperatures?.reduce((m, t) => (t.tempC > m ? t.tempC : m), 0) || null;
      const cpu = sum?.cpu.fiveSec ?? null;
      const ram = sum?.memory.usedPct ?? null;
      const issues: string[] = [];
      if (st?.status === 'offline') issues.push('OLT Offline');
      if (cpu !== null && cpu > 75) issues.push(`CPU alta (${cpu}%)`);
      if (ram !== null && ram > 85) issues.push(`RAM alta (${ram}%)`);
      if (maxTemp !== null && maxTemp > 65) issues.push(`Temp elevada (${maxTemp.toFixed(1)}°C)`);
      if (maxPortOnus > 95) issues.push(`Porta PON densa (${maxPortOnus} ONUs)`);
      if (critRx > 0) issues.push(`${critRx} ONUs RX crítico`);
      if (inv > 0) issues.push(`${inv} INVALIDs`);

      return {
        olt: o,
        status: st?.status || 'checking',
        latencyMs: st?.latencyMs ?? null,
        fw: sum?.version.systemVersion || '--',
        cpu,
        ram,
        maxTemp,
        act,
        ina,
        inv,
        tot,
        critRx,
        backupsCount: st?.backups?.length || 0,
        issues
      };
    });
  }, [olts, states]);

  const exportInspectionCsv = () => {
    void saveCsvToDownloads(
      'ParksNM_AutoInspecao_Rede',
      ['OLT', 'IP', 'Status', 'Latencia_ms', 'Firmware', 'CPU_Pct', 'RAM_Pct', 'MaxTemp_C', 'ACT', 'INA', 'INV', 'Total_ONUs', 'RX_Critico', 'Backups', 'Alertas'],
      inspectionRows.map((r) => [
        r.olt.name,
        r.olt.host,
        r.status,
        r.latencyMs ?? '',
        r.fw,
        r.cpu ?? '',
        r.ram ?? '',
        r.maxTemp ?? '',
        r.act,
        r.ina,
        r.inv,
        r.tot,
        r.critRx,
        r.backupsCount,
        r.issues.join('; ')
      ])
    );
  };

  const activeOnuScript =
    VOALLE_ONU_SCRIPTS.find((s) => s.id === selectedScriptId) || VOALLE_ONU_SCRIPTS[0];

  const rankedOnuScripts = useMemo(() => {
    return VOALLE_ONU_SCRIPTS.map((script) => ({
      script,
      compat: getOnuScriptCompatibility(script, onuModelFilter === 'ALL' ? '' : onuModelFilter)
    }));
  }, [onuModelFilter]);

  const recommendedOnuScripts = useMemo(
    () =>
      onuModelFilter === 'ALL'
        ? []
        : rankedOnuScripts.filter((x) => x.compat.level === 'recommended'),
    [rankedOnuScripts, onuModelFilter]
  );

  const otherOnuScripts = useMemo(
    () =>
      onuModelFilter === 'ALL'
        ? rankedOnuScripts
        : rankedOnuScripts.filter((x) => x.compat.level !== 'recommended'),
    [rankedOnuScripts, onuModelFilter]
  );

  const buildRoutedOnuCommands = (): string[] =>
    activeOnuScript.buildCommands({
      pppUser,
      pppPass,
      vlanId: pppVlan,
      dmzIp,
      natRuleName,
      sipUser,
      sipPass,
      sipServer,
      includeReload
    });

  if (mode === 'inspection') {
    return (
      <div className="h-full flex flex-col bg-black overflow-hidden">
        <div className="px-4 py-2.5 bg-[#09090b] border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span className="text-xs font-semibold text-zinc-100">
              Auto-Inspeção da Rede Unificada (UNM AutoInspection)
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onRefreshProgressive}
              className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" /> Varrer Todas OLTs/PONs
            </button>
            <button
              onClick={exportInspectionCsv}
              className="px-2.5 py-1 rounded bg-zinc-100 hover:bg-white text-black text-xs font-semibold flex items-center gap-1"
            >
              <Download className="w-3 h-3" /> Exportar Boletim CSV
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-4">
          <div className="rounded-xl bg-[#09090b] border border-zinc-800/80 overflow-hidden">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead className="bg-black text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
                <tr>
                  <th className="py-2.5 px-4">OLT</th>
                  <th className="py-2.5 px-3">IP / Latência</th>
                  <th className="py-2.5 px-2">FW</th>
                  <th className="py-2.5 px-2">CPU</th>
                  <th className="py-2.5 px-2">RAM</th>
                  <th className="py-2.5 px-2">Temp</th>
                  <th className="py-2.5 px-3">ONUs (ACT/INA/INV)</th>
                  <th className="py-2.5 px-2">RX Crít.</th>
                  <th className="py-2.5 px-2">Backups</th>
                  <th className="py-2.5 px-4">Diagnóstico</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-900">
                {inspectionRows.map((r) => (
                  <tr key={r.olt.id} className="hover:bg-zinc-900/50">
                    <td className="py-2 px-4 font-sans font-semibold text-zinc-100">{r.olt.name}</td>
                    <td className="py-2 px-3 text-zinc-300">
                      {r.olt.host} ({r.latencyMs != null ? `${r.latencyMs}ms` : r.status})
                    </td>
                    <td className="py-2 px-2 text-zinc-400">{r.fw}</td>
                    <td className="py-2 px-2 text-zinc-200">{r.cpu != null ? `${r.cpu}%` : '--'}</td>
                    <td className="py-2 px-2 text-zinc-200">{r.ram != null ? `${r.ram}%` : '--'}</td>
                    <td className="py-2 px-2 text-zinc-300">
                      {r.maxTemp != null ? `${r.maxTemp.toFixed(1)}°C` : '--'}
                    </td>
                    <td className="py-2 px-3">
                      <span className="text-emerald-400">{r.act}</span> /{' '}
                      <span className="text-rose-400">{r.ina}</span> /{' '}
                      <span className="text-amber-400">{r.inv}</span> ({r.tot})
                    </td>
                    <td className="py-2 px-2">
                      <span className={r.critRx > 0 ? 'text-rose-400 font-bold' : 'text-zinc-500'}>
                        {r.critRx}
                      </span>
                    </td>
                    <td className="py-2 px-2 text-zinc-400">{r.backupsCount}</td>
                    <td className="py-2 px-4 font-sans">
                      {r.issues.length === 0 ? (
                        <span className="text-emerald-400 inline-flex items-center gap-1 text-[11px]">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Saudável
                        </span>
                      ) : (
                        <span className="text-amber-300 text-[11px]">{r.issues.join(' • ')}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-black p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* Left: ICMP Ping & Traceroute */}
      <div className="p-4 rounded-xl bg-[#09090b] border border-zinc-800/80 flex flex-col space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
          <Wifi className="w-4 h-4 text-zinc-300" />
          <span>Diagnóstico ICMP Ping & Traceroute (UNM Tools)</span>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <input
            type="text"
            value={diagHost}
            onChange={(e) => setDiagHost(e.target.value)}
            placeholder="IP da OLT ou ONU (ex: 192.0.2.10)"
            className="flex-1 bg-black border border-zinc-800 rounded-lg px-3 py-1.5 font-mono text-zinc-100"
          />
          <button
            disabled={diagBusy}
            onClick={async () => {
              setDiagBusy(true);
              setDiagOutput(`Executando ping para ${diagHost}...\n`);
              try {
                const res = await api.toolPing(diagHost);
                setDiagOutput(res.output);
              } catch (err) {
                setDiagOutput(err instanceof Error ? err.message : String(err));
              } finally {
                setDiagBusy(false);
              }
            }}
            className="px-3 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black font-semibold flex items-center gap-1 disabled:opacity-40"
          >
            <Activity className="w-3.5 h-3.5" /> Ping (4x)
          </button>
          <button
            disabled={diagBusy}
            onClick={async () => {
              setDiagBusy(true);
              setDiagOutput(`Executando traceroute para ${diagHost}...\n`);
              try {
                const res = await api.toolTracert(diagHost);
                setDiagOutput(res.output);
              } catch (err) {
                setDiagOutput(err instanceof Error ? err.message : String(err));
              } finally {
                setDiagBusy(false);
              }
            }}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 flex items-center gap-1 disabled:opacity-40"
          >
            <Terminal className="w-3.5 h-3.5" /> Tracert
          </button>
        </div>

        <pre className="flex-1 min-h-[260px] rounded-lg bg-black border border-zinc-800 p-3 font-mono text-[11px] text-zinc-300 overflow-auto whitespace-pre-wrap">
          {diagOutput || 'Selecione um IP e clique em Ping ou Tracert.'}
        </pre>
      </div>

      {/* Right: Routed Parks ONU Configurator */}
      <div className="p-4 rounded-xl bg-[#09090b] border border-zinc-800/80 flex flex-col space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-zinc-100">
            Executar na ONU (SSH direto via IPHOST — separado da OLT)
          </span>
          <select
            value={onuModelFilter}
            onChange={(e) => {
              const next = e.target.value as typeof onuModelFilter;
              setOnuModelFilter(next);
              if (next !== 'ALL') {
                const match = VOALLE_ONU_SCRIPTS.find(
                  (s) => getOnuScriptCompatibility(s, next).level !== 'incompatible'
                );
                if (match && getOnuScriptCompatibility(activeOnuScript, next).level === 'incompatible') {
                  setSelectedScriptId(match.id);
                }
              }
            }}
            className="bg-black border border-zinc-800 rounded-md px-2 py-1 text-[11px] text-zinc-200"
          >
            <option value="ALL">Todos os modelos ONU</option>
            <option value="Fiberlink 1100 (RGW)">Parks Fiberlink 1100 (RGW)</option>
            <option value="Fiberlink 2101 (RGW)">Parks Fiberlink 2101 (RGW)</option>
          </select>
        </div>

        {/* Seletor rápido de ONU com IPHOST na rede */}
        <div className="p-2.5 rounded-lg bg-black border border-zinc-800 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">
              Puxar IP de Gerência (IPHOST) automático ({onusWithIphost.length})
            </span>
            {pickedOnuLabel && (
              <span className="text-[10px] font-mono text-emerald-300">{pickedOnuLabel}</span>
            )}
          </div>
          <div className="grid grid-cols-12 gap-1.5">
            <input
              type="text"
              value={onuFilterQuery}
              onChange={(e) => setOnuFilterQuery(e.target.value)}
              placeholder="Filtrar por serial, cliente ou IP..."
              className="col-span-5 bg-[#09090b] border border-zinc-800 rounded px-2 py-1 text-[11px] text-zinc-200"
            />
            <select
              value=""
              onChange={(e) => {
                const hit = onusWithIphost.find((x) => x.key === e.target.value);
                if (!hit) return;
                setOnuHost(hit.ip);
                setPickedOnuLabel(`${hit.oltName} ${hit.iface} • ${hit.serial} (${hit.ip})`);
                if (hit.alias) setPppUser(hit.alias);
              }}
              className="col-span-7 bg-[#09090b] border border-zinc-800 rounded px-2 py-1 text-[11px] font-mono text-zinc-200"
            >
              <option value="">
                {onusWithIphost.length > 0
                  ? `-- Escolha ONU com IPHOST (${onusWithIphost.length}) --`
                  : '-- Nenhuma ONU com IPHOST no cache atual --'}
              </option>
              {onusWithIphost.map((u) => (
                <option key={u.key} value={u.key}>
                  {u.ip} • {u.alias || u.serial} ({u.oltName} {u.iface})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="text-[11px] text-zinc-500">IP Gerência ONU</label>
            <input
              type="text"
              value={onuHost}
              onChange={(e) => {
                setOnuHost(e.target.value);
                setPickedOnuLabel('');
              }}
              className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
            />
          </div>
          <div>
            <label className="text-[11px] text-zinc-500">Usuário SSH ONU</label>
            <input
              type="text"
              value={onuUser}
              onChange={(e) => setOnuUser(e.target.value)}
              className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-zinc-100"
            />
          </div>
          <div>
            <label className="text-[11px] text-zinc-500">Senha SSH ONU</label>
            <input
              type="password"
              value={onuPass}
              onChange={(e) => setOnuPass(e.target.value)}
              className="w-full mt-1 bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-zinc-100"
            />
          </div>
        </div>

        {recommendedOnuScripts.length > 0 && (
          <div className="space-y-1">
            <div className="text-[10px] uppercase tracking-wider font-semibold text-emerald-400">
              Recomendados para {onuModelFilter}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {recommendedOnuScripts.map(({ script: sc }) => {
                const selected = sc.id === activeOnuScript.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => setSelectedScriptId(sc.id)}
                    className={`text-left px-2.5 py-2 rounded-lg border transition ${
                      selected
                        ? 'bg-zinc-900 border-emerald-500/60 text-zinc-100'
                        : 'bg-black border-zinc-800 text-zinc-300 hover:border-zinc-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-[11px] truncate">{sc.label}</span>
                      <span className="text-[10px] font-mono text-zinc-500 shrink-0">#{sc.voalleId}</span>
                    </div>
                    <div className="text-[10px] text-emerald-300 truncate mt-0.5">{sc.compatibleModels[0]}</div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="space-y-1">
          {recommendedOnuScripts.length > 0 && (
            <div className="text-[10px] uppercase tracking-wider font-semibold text-zinc-500">
              Outros Scripts na ONU
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {otherOnuScripts.map(({ script: sc, compat }) => {
              const selected = sc.id === activeOnuScript.id;
              return (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => setSelectedScriptId(sc.id)}
                  className={`text-left px-2.5 py-2 rounded-lg border transition ${
                    selected
                      ? 'bg-zinc-900 border-sky-500/60 text-zinc-100'
                      : compat.level === 'incompatible'
                      ? 'bg-black/60 border-zinc-900 text-zinc-500 opacity-75 hover:opacity-100 hover:border-zinc-700'
                      : 'bg-black border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-semibold text-[11px] truncate">{sc.label}</span>
                    <span className="text-[10px] font-mono text-zinc-500 shrink-0">#{sc.voalleId}</span>
                  </div>
                  <div className="text-[10px] text-zinc-500 truncate mt-0.5">{sc.compatibleModels[0]}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="text-[11px] text-zinc-400">{activeOnuScript.summaryHint}</div>

        {(activeOnuScript.id === 'voalle_88' || activeOnuScript.id === 'voalle_98') && (
          <div className="grid grid-cols-3 gap-2">
            <input
              type="text"
              value={pppUser}
              onChange={(e) => setPppUser(e.target.value)}
              placeholder="Usuário PPPoE"
              className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
            />
            <input
              type="text"
              value={pppPass}
              onChange={(e) => setPppPass(e.target.value)}
              placeholder="Senha PPPoE"
              className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
            />
            <input
              type="text"
              value={pppVlan}
              onChange={(e) => setPppVlan(e.target.value)}
              placeholder="VLAN (30)"
              className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
            />
          </div>
        )}

        {activeOnuScript.id === 'voalle_90' && (
          <div>
            <input
              type="text"
              value={dmzIp}
              onChange={(e) => setDmzIp(e.target.value)}
              placeholder="IP Destino DMZ (192.168.1.100)"
              className="w-full bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
            />
          </div>
        )}

        {activeOnuScript.id === 'voalle_91' && (
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-zinc-400">Regra NAT para remover:</span>
            {['REDIR', 'DMZ'].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setNatRuleName(r)}
                className={`px-2 py-1 rounded text-[11px] font-mono border ${
                  natRuleName === r
                    ? 'bg-zinc-800 border-zinc-600 text-zinc-100'
                    : 'bg-black border-zinc-800 text-zinc-400'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        )}

        {activeOnuScript.id === 'voalle_99' && (
          <div className="grid grid-cols-3 gap-2">
            <input
              type="text"
              value={sipUser}
              onChange={(e) => setSipUser(e.target.value)}
              placeholder="Usuário/Número SIP"
              className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
            />
            <input
              type="text"
              value={sipPass}
              onChange={(e) => setSipPass(e.target.value)}
              placeholder="Senha SIP"
              className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
            />
            <input
              type="text"
              value={sipServer}
              onChange={(e) => setSipServer(e.target.value)}
              placeholder="Servidor SIP"
              className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
            />
          </div>
        )}

        {activeOnuScript.id === 'voalle_73' && (
          <label className="flex items-center gap-2 text-[11px] text-amber-200 cursor-pointer">
            <input
              type="checkbox"
              checked={includeReload}
              onChange={(e) => setIncludeReload(e.target.checked)}
            />
            <span>Reiniciar a ONU ao concluir (&quot;reload&quot; + &quot;y&quot; apenas nesta ONU)</span>
          </label>
        )}

        <pre className="flex-1 max-h-44 rounded-lg bg-black border border-zinc-800 p-2.5 font-mono text-[10px] text-zinc-400 overflow-auto">
          {buildRoutedOnuCommands().join('\n')}
        </pre>

        <div className="flex justify-end">
          <button
            onClick={() =>
              onRequestOnuScript({
                host: onuHost,
                username: onuUser,
                password: onuPass,
                commands: buildRoutedOnuCommands(),
                title: `${activeOnuScript.label} (#${activeOnuScript.voalleId}) — ${onuHost}`,
                allowOnuReload: Boolean(activeOnuScript.supportsOnuReload && includeReload)
              })
            }
            className="px-3.5 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black font-semibold flex items-center gap-1.5"
          >
            <Play className="w-3.5 h-3.5" /> Revisar &amp; Enviar para ONU
          </button>
        </div>
      </div>
    </div>
  );
};
