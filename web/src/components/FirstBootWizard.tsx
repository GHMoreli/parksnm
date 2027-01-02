import React, { useEffect, useState } from 'react';
import { Check, KeyRound, Lock, Palette, Plus, Radio, Server, ShieldCheck, Trash2, X } from 'lucide-react';
import {
  THEME_CATEGORY_LABELS,
  THEME_CATEGORY_ORDER,
  UNM_THEMES,
  applyThemeToDom
} from '../themes';
import { useModalGuard } from '../hooks/useModalGuard';
import { DirtyBadge, ModalDiscardGuardBar } from './ModalDiscardGuardBar';
import type { OltDevice, ServerInfo } from '../types';

interface FirstBootWizardProps {
  initialCityName: string;
  initialOlts: OltDevice[];
  currentTheme: string;
  initialPrimaryServerUrl?: string;
  initialServerAccountUser?: string;
  serverRole?: 'server' | 'admin' | 'backup';
  serverInfo?: ServerInfo | null;
  isBackupMode?: boolean;
  canCancel?: boolean;
  onCancel?: () => void;
  onChangeTheme: (themeId: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onConnectServer?: (url: string) => Promise<{ ok: boolean; error?: string }>;
  onRetryServer?: () => Promise<void>;
  onTestServerSsh?: (payload: {
    username: string;
    password: string;
  }) => Promise<{ ok: boolean; oltName?: string; oltHost?: string; message?: string }>;
  onComplete: (payload: {
    masterPassword: string;
    autoUnlock: boolean;
    cityName: string;
    universalUsername: string;
    universalPassword: string;
    snmpCommunity?: string;
    primaryServerUrl?: string;
    releasePortalPassword?: string;
    olts: { id?: string; name: string; host: string; port: number; originGroup?: string }[];
  }) => Promise<void>;
}

export const FirstBootWizard: React.FC<FirstBootWizardProps> = ({
  initialCityName,
  initialOlts,
  currentTheme,
  initialPrimaryServerUrl = '',
  initialServerAccountUser = '',
  serverRole,
  serverInfo,
  isBackupMode = false,
  canCancel = false,
  onCancel,
  onChangeTheme,
  onDirtyChange,
  onConnectServer,
  onRetryServer,
  onTestServerSsh,
  onComplete
}) => {
  const isServerSetup = serverRole === 'server';
  const [cityName, setCityName] = useState(initialCityName || 'Rede Unificada');
  const [masterPassword, setMasterPassword] = useState('');
  const [autoUnlock, setAutoUnlock] = useState(true);
  const [universalUsername, setUniversalUsername] = useState(initialServerAccountUser || '');
  const [universalPassword, setUniversalPassword] = useState('');
  const [sshTestBusy, setSshTestBusy] = useState(false);
  const [sshTestResult, setSshTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [releasePortalPassword, setReleasePortalPassword] = useState('');
  const [snmpCommunity, setSnmpCommunity] = useState('');
  const [primaryServerUrl, setPrimaryServerUrl] = useState(initialPrimaryServerUrl || '');
  const [quickServerUrl, setQuickServerUrl] = useState(initialPrimaryServerUrl || '');
  const [quickServerBusy, setQuickServerBusy] = useState(false);
  const [quickServerMsg, setQuickServerMsg] = useState<string | null>(null);
  const [olts, setOlts] = useState(
    initialOlts.map((o) => ({
      id: o.id,
      name: o.name,
      host: o.host,
      port: o.port || 22,
      originGroup: o.originGroup || 'Rede Unificada'
    }))
  );
  const [newOltName, setNewOltName] = useState('');
  const [newOltHost, setNewOltHost] = useState('');
  const [newOltPort, setNewOltPort] = useState('22');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAddRow = () => {
    if (!newOltName.trim() || !newOltHost.trim()) return;
    setOlts((prev) => [
      ...prev,
      {
        id: `olt-${Date.now()}`,
        name: newOltName.trim(),
        host: newOltHost.trim(),
        port: parseInt(newOltPort || '22', 10) || 22,
        originGroup: cityName
      }
    ]);
    setNewOltName('');
    setNewOltHost('');
    setNewOltPort('22');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const hasUniUser = Boolean(universalUsername.trim());
    const hasUniPass = Boolean(universalPassword.trim());
    if (hasUniUser !== hasUniPass) {
      setError(
        'Para cadastrar a conta SSH do servidor agora, preencha usuário e senha juntos (ou deixe ambos em branco).'
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onComplete({
        masterPassword: masterPassword.trim(),
        autoUnlock,
        cityName: cityName.trim() || 'Rede Unificada',
        universalUsername: universalUsername.trim(),
        universalPassword: universalPassword.trim(),
        ...(snmpCommunity.trim() ? { snmpCommunity: snmpCommunity.trim() } : {}),
        ...(primaryServerUrl.trim() ? { primaryServerUrl: primaryServerUrl.trim() } : {}),
        ...(releasePortalPassword.trim() ? { releasePortalPassword: releasePortalPassword.trim() } : {}),
        olts
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar configuração inicial');
      setBusy(false);
    }
  };

  const handleTestSshAccount = async () => {
    if (!onTestServerSsh) return;
    if (!universalUsername.trim() || !universalPassword) {
      setSshTestResult({ ok: false, text: 'Informe usuário e senha da conta SSH antes de testar.' });
      return;
    }
    setSshTestBusy(true);
    setSshTestResult(null);
    try {
      const res = await onTestServerSsh({
        username: universalUsername.trim(),
        password: universalPassword
      });
      setSshTestResult({
        ok: Boolean(res?.ok),
        text:
          res?.message ||
          (res?.ok
            ? `Autenticado em ${res.oltName || 'OLT'} (${res.oltHost || ''})`
            : 'Falha ao autenticar conta SSH na OLT.')
      });
    } catch (err) {
      setSshTestResult({
        ok: false,
        text: err instanceof Error ? err.message : 'Erro ao testar SSH na OLT.'
      });
    } finally {
      setSshTestBusy(false);
    }
  };

  const handleQuickConnect = async () => {
    const val = quickServerUrl.trim();
    if (!val || !onConnectServer || quickServerBusy) return;
    setQuickServerBusy(true);
    setQuickServerMsg(null);
    try {
      const res = await Promise.race([
        onConnectServer(val),
        new Promise<{ ok?: boolean; error?: string }>((_, reject) =>
          window.setTimeout(() => reject(new Error('Tempo limite excedido ao conectar ao servidor informado.')), 9000)
        )
      ]);
      if (!res?.ok) {
        setQuickServerMsg(res?.error || 'Servidor não respondeu na porta 18200.');
      }
    } catch (err) {
      setQuickServerMsg(err instanceof Error ? err.message : 'Falha ao conectar no servidor informado.');
    } finally {
      setQuickServerBusy(false);
    }
  };

  const isDirty =
    cityName.trim() !== (initialCityName || 'Rede Unificada').trim() ||
    primaryServerUrl.trim() !== (initialPrimaryServerUrl || '').trim() ||
    Boolean(
      masterPassword.trim() ||
        universalUsername.trim() ||
        universalPassword ||
        snmpCommunity.trim() ||
        newOltName.trim() ||
        newOltHost.trim()
    ) ||
    olts.length !== initialOlts.length;

  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => onDirtyChange?.(false);
  }, [isDirty, onDirtyChange]);

  const canCloseWizard = Boolean(canCancel && onCancel);

  const guard = useModalGuard({
    open: true,
    isDirty,
    busy,
    canClose: canCloseWizard,
    onClose: () => onCancel?.()
  });

  return (
    <div
      {...(canCloseWizard ? guard.backdropProps : {})}
      className="fixed inset-0 z-[80] bg-black/95 flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
    >
      <form
        {...(canCloseWizard ? guard.contentProps : {})}
        onSubmit={handleSubmit}
        className="pnm-modal-box w-full max-w-3xl max-h-[calc(100vh-16px)] overflow-y-auto bg-[#09090b] border border-zinc-800 rounded-2xl p-4 sm:p-6 space-y-5 shadow-2xl my-auto"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-800/80">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-black border border-zinc-800 flex items-center justify-center p-1 shrink-0">
              <img src="/parksnm-mark.png" alt="ParksNM" className="w-full h-full object-contain" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-base font-semibold text-zinc-100">
                  {isServerSetup
                    ? 'Setup Especializado — ParksNM Server'
                    : 'Bem-vindo ao ParksNM — Configuração Inicial'}
                </h1>
                {canCloseWizard && <DirtyBadge show={isDirty} />}
              </div>
              <p className="text-xs text-zinc-400">
                {isServerSetup
                  ? `Servidor Central LAN (${serverInfo?.ips?.[0] || window.location.hostname}:${serverInfo?.port || 18200} • Beacon UDP 18201): configure conta de serviço SSH, repositório /downloads e OLTs.`
                  : 'Configure a criptografia local dos seus dados, a credencial universal das OLTs Parks e seu tema visual.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <Palette className="w-3.5 h-3.5 text-zinc-400" />
            <select
              value={currentTheme}
              onChange={(e) => {
                applyThemeToDom(e.target.value);
                onChangeTheme(e.target.value);
              }}
              className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200"
            >
              {THEME_CATEGORY_ORDER.map((cat) => (
                <optgroup key={cat} label={THEME_CATEGORY_LABELS[cat]}>
                  {UNM_THEMES.filter((t) => t.category === cat).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label.replace(' (UNM)', '')} ({t.mode === 'light' ? 'Claro' : 'Escuro'})
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            {canCloseWizard && (
              <button
                type="button"
                disabled={busy}
                onClick={guard.requestClose}
                title="Fechar"
                className="p-1.5 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white ml-1"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {canCloseWizard && (
          <ModalDiscardGuardBar
            open={guard.confirmDiscardOpen}
            onCancel={guard.cancelDiscard}
            onConfirm={guard.confirmDiscard}
          />
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          {/* Block 1: Dedicated Server SSH Account (Optional) */}
          <div className="p-4 rounded-xl bg-black border border-zinc-800/90 space-y-3">
            <div className="flex items-center gap-2 font-semibold text-zinc-100">
              <KeyRound className="w-4 h-4 text-emerald-400" />
              <span>1. Conta SSH Dedicada do Servidor (Opcional — pode deixar em branco)</span>
            </div>
            <p className="text-[11px] text-zinc-400">
              Use apenas uma conta SSH exclusiva somente-leitura do servidor para coleta passiva. Deixe em branco se ela ainda será criada — você entrará normalmente com seu usuário SSH pessoal ao abrir o app.
            </p>
            <div>
              <label className="text-[11px] text-zinc-400">Nome da Cidade / Rede Unificada</label>
              <input
                type="text"
                required
                value={cityName}
                onChange={(e) => setCityName(e.target.value)}
                className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-3 py-1.5 text-zinc-100"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] text-zinc-400">Usuário SSH do Servidor (Opcional)</label>
                <input
                  type="text"
                  autoFocus
                  value={universalUsername}
                  onChange={(e) => setUniversalUsername(e.target.value)}
                  placeholder="Deixe em branco se ainda não criou"
                  className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-3 py-1.5 text-zinc-100 font-mono"
                />
              </div>
              <div>
                <label className="text-[11px] text-zinc-400">Senha SSH do Servidor (Opcional)</label>
                <input
                  type="password"
                  value={universalPassword}
                  onChange={(e) => setUniversalPassword(e.target.value)}
                  placeholder="Deixe em branco para criar depois"
                  className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-3 py-1.5 text-zinc-100 font-mono"
                />
              </div>
            </div>
            {onTestServerSsh && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={sshTestBusy || !universalUsername.trim() || !universalPassword}
                  onClick={() => void handleTestSshAccount()}
                  className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 disabled:opacity-50"
                >
                  {sshTestBusy ? 'Testando login SSH na OLT...' : 'Testar Login SSH na OLT'}
                </button>
                {sshTestResult && (
                  <span
                    className={`text-[11px] font-mono ${
                      sshTestResult.ok ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {sshTestResult.text}
                  </span>
                )}
              </div>
            )}
            {(isServerSetup || serverRole === 'admin') && (
              <div>
                <label className="text-[11px] text-zinc-400">
                  Senha Área Técnica do Portal /downloads (Opcional — mantém atual se vazio)
                </label>
                <input
                  type="password"
                  value={releasePortalPassword}
                  onChange={(e) => setReleasePortalPassword(e.target.value)}
                  placeholder="Defina a senha do Portal /downloads"
                  className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-3 py-1.5 text-zinc-100 font-mono"
                />
              </div>
            )}
            <div>
              <label className="text-[11px] text-zinc-400">Comunidade SNMP RO (Opcional — acelera CPU/ONU UDP)</label>
              <input
                type="password"
                value={snmpCommunity}
                onChange={(e) => setSnmpCommunity(e.target.value)}
                placeholder="Pode deixar em branco ou detectar depois em Configurações"
                className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-3 py-1.5 text-zinc-100 font-mono"
              />
            </div>
          </div>

          {/* Block 2: Local AES-256 Vault Encryption */}
          <div className="p-4 rounded-xl bg-black border border-zinc-800/90 space-y-3">
            <div className="flex items-center gap-2 font-semibold text-zinc-100">
              <Lock className="w-4 h-4 text-zinc-300" />
              <span>2. Criptografia Local dos Dados (AES-256)</span>
            </div>
            <p className="text-[11px] text-zinc-400">
              Defina uma senha para criptografar suas credenciais salvas no disco (<code>ParksNM-Data/config.json</code>).
            </p>
            <div>
              <label className="text-[11px] text-zinc-400">Senha de Criptografia do Cofre Local</label>
              <input
                type="password"
                value={masterPassword}
                onChange={(e) => setMasterPassword(e.target.value)}
                placeholder="Senha para criptografar seus dados..."
                className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-3 py-1.5 text-zinc-100"
              />
            </div>

            <label className="flex items-start gap-2 pt-1 cursor-pointer text-zinc-300">
              <input
                type="checkbox"
                checked={autoUnlock}
                onChange={(e) => setAutoUnlock(e.target.checked)}
                className="mt-0.5"
              />
              <span className="text-[11px]">
                <strong>Desbloqueio automático neste computador</strong> (criptografa os dados no disco, mas entra direto sem pedir senha ao abrir o ParksNM).
              </span>
            </label>
          </div>
        </div>

        {isBackupMode && onConnectServer && (
          <div className="p-3 rounded-xl bg-amber-950/30 border border-amber-500/40 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-amber-200 flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5 text-amber-400" />
                Nenhum Servidor ou Admin encontrado na rede (Backup Local)
              </span>
              {onRetryServer && (
                <button
                  type="button"
                  onClick={() => void onRetryServer()}
                  className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[11px] text-amber-100"
                >
                  Procurar na LAN
                </button>
              )}
            </div>
            <p className="text-[11px] text-amber-100/80">
              Se este PC for um <strong>Client</strong> e o Servidor já estiver rodando em outro IP/VLAN, conecte direto abaixo (ou conclua este assistente apenas para uso local em emergência):
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={quickServerUrl}
                onChange={(e) => setQuickServerUrl(e.target.value)}
                placeholder="Ex: 192.0.2.10:18200"
                className="flex-1 min-w-[200px] bg-black border border-zinc-800 rounded-lg px-3 py-1.5 font-mono text-xs text-zinc-100"
              />
              <button
                type="button"
                disabled={quickServerBusy || !quickServerUrl.trim()}
                onClick={() => void handleQuickConnect()}
                className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-black text-xs font-semibold disabled:opacity-50"
              >
                {quickServerBusy ? 'Conectando...' : 'Conectar ao Servidor'}
              </button>
            </div>
            {quickServerMsg && <p className="text-[11px] text-rose-300 font-mono">{quickServerMsg}</p>}
          </div>
        )}

        {/* Block 3: Server Principal (Opcional — Automático na LAN) */}
        <div className="p-3.5 rounded-xl bg-black border border-zinc-800/90 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-zinc-100 flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-sky-400" />
              Servidor Principal (Opcional — Descoberta Automática na LAN)
            </span>
            <span className="text-[11px] text-zinc-500">Pode preencher depois em Configurações / Clientes</span>
          </div>
          <input
            type="text"
            value={primaryServerUrl}
            onChange={(e) => setPrimaryServerUrl(e.target.value)}
            placeholder="Deixe em branco para descoberta automática na LAN ou informe http://IP-DO-SERVIDOR:18200"
            className="w-full bg-[#09090b] border border-zinc-800 rounded-lg px-3 py-1.5 font-mono text-xs text-zinc-100"
          />
        </div>

        {/* Block 4: Pre-loaded OLT Inventory */}
        <div className="p-4 rounded-xl bg-black border border-zinc-800/90 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-zinc-100">
              <Server className="w-4 h-4 text-zinc-300" />
              <span>3. Inventário de OLTs Parks ({olts.length} OLTs pré-cadastradas)</span>
            </div>
            <span className="text-[11px] text-zinc-500">
              Coleta passiva usa a conta dedicada do servidor (quando criada); comandos usam seu login SSH pessoal
            </span>
          </div>

          <div className="max-h-40 overflow-y-auto border border-zinc-800 rounded-lg divide-y divide-zinc-900">
            {olts.map((o, idx) => (
              <div key={o.id || idx} className="px-3 py-1.5 flex items-center justify-between font-mono text-[11px]">
                <div className="flex items-center gap-3">
                  <span className="font-semibold text-zinc-100 w-20">{o.name}</span>
                  <span className="text-zinc-300">
                    {o.host}:{o.port}
                  </span>
                  <span className="text-zinc-500 text-[10px]">{o.originGroup}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setOlts((prev) => prev.filter((_, i) => i !== idx))}
                  className="text-zinc-500 hover:text-rose-400"
                  title="Remover OLT"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <input
              type="text"
              value={newOltName}
              onChange={(e) => setNewOltName(e.target.value)}
              placeholder="Nome (ex: OLTC6)"
              className="bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1 text-zinc-100 w-36"
            />
            <input
              type="text"
              value={newOltHost}
              onChange={(e) => setNewOltHost(e.target.value)}
              placeholder="IP (ex: 192.0.2.10)"
              className="bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1 font-mono text-zinc-100 w-40"
            />
            <input
              type="number"
              value={newOltPort}
              onChange={(e) => setNewOltPort(e.target.value)}
              placeholder="22"
              className="bg-[#09090b] border border-zinc-800 rounded-lg px-2 py-1 font-mono text-zinc-100 w-20"
            />
            <button
              type="button"
              onClick={handleAddRow}
              className="px-3 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Anexar à Lista
            </button>
          </div>
        </div>

        {error && <p className="text-xs text-rose-400">{error}</p>}

        <div className="flex items-center justify-between pt-2">
          <span className="flex items-center gap-1.5 text-[11px] text-zinc-400">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            Proteção ativa contra comandos <code>reload</code> / <code>reset</code>
          </span>

          <div className="flex items-center gap-2">
            {canCloseWizard && (
              <button
                type="button"
                disabled={busy}
                onClick={guard.requestClose}
                className="px-4 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-300"
              >
                Cancelar
              </button>
            )}
            <button
              type="submit"
              disabled={busy}
              className="px-5 py-2 rounded-xl bg-zinc-100 hover:bg-white text-black text-xs font-semibold flex items-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              {busy ? 'Criptografando e Iniciando...' : 'Concluir & Iniciar ParksNM'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
