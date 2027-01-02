import React, { useEffect, useState } from 'react';
import { KeyRound, Loader2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api, getOrInitLocalNodeId, isWebBrowserConsoleMode, setLocalNodeId } from '../api';
import type { ClientModeTag, OperatorSessionInfo, ServerInfo } from '../types';

interface OperatorLoginModalProps {
  open: boolean;
  oltsForLogin: { id: string; name: string; host: string; status: string }[];
  serverInfo?: ServerInfo | null;
  clientMode?: ClientModeTag;
  notice?: string | null;
  prefillUsername?: string;
  hasSavedCredentials?: boolean;
  onRetryAutoLogin?: () => Promise<void> | void;
  onSuccess: (operator: OperatorSessionInfo) => Promise<void> | void;
}

export const OperatorLoginModal: React.FC<OperatorLoginModalProps> = ({
  open,
  oltsForLogin,
  serverInfo,
  clientMode,
  notice,
  prefillUsername,
  hasSavedCredentials,
  onRetryAutoLogin,
  onSuccess
}) => {
  const [username, setUsername] = useState(prefillUsername || '');
  const [password, setPassword] = useState('');
  const [oltId, setOltId] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [conflictOperator, setConflictOperator] = useState<string | null>(null);
  const [wsIdentity, setWsIdentity] = useState<{
    hostname: string;
    osUser: string;
    role: string;
    lanIp: string;
  }>(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      return {
        hostname: p.get('wsHost') || '',
        osUser: p.get('wsUser') || '',
        role: '',
        lanIp: p.get('lanIp') || ''
      };
    } catch {
      return { hostname: '', osUser: '', role: '', lanIp: '' };
    }
  });

  useEffect(() => {
    if (!open) return;
    if (prefillUsername && !username) {
      setUsername(prefillUsername);
    }
    let alive = true;
    const syncIdentity = async () => {
      try {
        const [id, clSt] = await Promise.all([
          window.pywebview?.api?.get_workstation_identity?.().catch(() => null),
          window.pywebview?.api?.get_cluster_status?.().catch(() => null)
        ]);
        if (!alive) return;
        if (clSt?.nodeId) setLocalNodeId(clSt.nodeId);
        if (id) {
          setWsIdentity((prev) => ({
            hostname: id.hostname || prev.hostname,
            osUser: id.osUser || prev.osUser,
            role: id.role || prev.role,
            lanIp: id.lanIp || prev.lanIp
          }));
        }
      } catch {}
    };
    void syncIdentity();
    window.addEventListener('pywebviewready', syncIdentity);
    return () => {
      alive = false;
      window.removeEventListener('pywebviewready', syncIdentity);
    };
  }, [open]);

  if (!open) return null;

  const webConsoleActive = isWebBrowserConsoleMode();

  const inferOriginRole = (): string => {
    if (webConsoleActive) return 'web';
    if (wsIdentity.role) return wsIdentity.role;
    if (clientMode === 'backup' || serverInfo?.role === 'backup') return 'backup';
    if (clientMode === 'client' || clientMode === 'client-failover-admin') return 'client';
    if (clientMode === 'auto-disabled-admin' || clientMode === 'admin-failover') return 'admin';
    if (serverInfo?.role === 'server' && clientMode === 'admin-active') return 'server';
    return serverInfo?.role === 'server' ? 'server' : 'admin';
  };

  const submitLogin = async (forceTakeover = false) => {
    const cleanUser = username.trim();
    const cleanPass = password;
    if (!cleanUser || !cleanPass) {
      setErr('Informe seu usuário e senha SSH pessoais.');
      return;
    }
    setBusy(true);
    setErr(null);
    setConflictOperator(null);
    try {
      let host = wsIdentity.hostname;
      let osUser = wsIdentity.osUser;
      let lanIp = wsIdentity.lanIp;
      let resolvedRole = wsIdentity.role;
      let nodeId = getOrInitLocalNodeId();
      if (window.pywebview?.api) {
        try {
          const [id, clSt] = await Promise.all([
            !host || !lanIp ? window.pywebview.api.get_workstation_identity?.().catch(() => null) : Promise.resolve(null),
            window.pywebview.api.get_cluster_status?.().catch(() => null)
          ]);
          if (clSt?.nodeId) {
            setLocalNodeId(clSt.nodeId);
            nodeId = clSt.nodeId;
          }
          if (id) {
            host = id.hostname || host;
            osUser = id.osUser || osUser;
            lanIp = id.lanIp || lanIp;
            resolvedRole = id.role || resolvedRole;
          }
        } catch {}
      }
      const roleToSend =
        webConsoleActive
          ? 'web'
          : resolvedRole ||
            (clientMode === 'backup' || serverInfo?.role === 'backup'
              ? 'backup'
              : clientMode === 'client' || clientMode === 'client-failover-admin'
              ? 'client'
              : clientMode === 'auto-disabled-admin' || clientMode === 'admin-failover'
              ? 'admin'
              : serverInfo?.role === 'server'
              ? 'server'
              : 'admin');
      const res = await api.authLogin({
        username: cleanUser,
        password: cleanPass,
        oltId: oltId || undefined,
        workstationHost: host || undefined,
        workstationUser: osUser || undefined,
        workstationIp: lanIp || undefined,
        originRole: roleToSend,
        nodeId,
        rememberMe,
        forceTakeover
      });
      try {
        if (rememberMe) {
          await window.pywebview?.api?.save_local_operator?.(cleanUser, cleanPass, res.token, true);
        } else {
          await window.pywebview?.api?.clear_local_operator?.();
        }
      } catch {}
      setPassword('');
      await onSuccess(res.operator);
    } catch (error) {
      const apiErr = error as Error & { status?: number; code?: string; activeOperator?: string };
      if (apiErr.code === 'OPERATOR_SESSION_ACTIVE' && apiErr.activeOperator) {
        setConflictOperator(apiErr.activeOperator);
      }
      setErr(error instanceof Error ? error.message : 'Falha na autenticação SSH.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitLogin(false);
  };

  return (
    <div className="fixed inset-0 z-[90] bg-black/92 flex items-center justify-center p-2 sm:p-4">
      <form
        onSubmit={handleSubmit}
        className="pnm-modal-box w-full max-w-md max-h-[calc(100vh-16px)] overflow-y-auto bg-[#09090b] border border-zinc-800 border-t-2 border-t-[#e07a3f] rounded-2xl p-4 sm:p-6 space-y-4 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-black border border-zinc-800 flex items-center justify-center shrink-0 p-1">
              <img src="/parksnm-mark.png" alt="ParksNM" className="w-full h-full object-contain" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">Login SSH Pessoal Obrigatório</h2>
              <p className="text-[11px] text-zinc-400">
                Identificação individual auditada nas OLTs
              </p>
            </div>
          </div>
          <span className="text-xs font-bold tracking-tight shrink-0" style={{ color: 'var(--pnm-text-primary)' }}>
            Parks<span style={{ color: 'var(--pnm-accent)' }}>NM</span>
          </span>
        </div>

        <div className="p-3 rounded-lg bg-black border border-zinc-800/90 text-[11px] text-zinc-300 space-y-1.5 leading-relaxed">
          <div className="flex items-center gap-1.5 text-emerald-300 font-medium">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            <span>Sem conta SSH padrão para comandos</span>
          </div>
          <p className="text-zinc-400">
            Todas as alterações, scripts e sessões SSH serão executadas com as suas credenciais pessoais e registradas com seu usuário, IP e estação no Log de Auditoria.
          </p>
          {(wsIdentity.hostname || wsIdentity.osUser) && (
            <p className="font-mono text-[10px] text-zinc-500 pt-0.5">
              Estação: {wsIdentity.hostname || 'local'} {wsIdentity.osUser ? `• Usuário PC: ${wsIdentity.osUser}` : ''}
            </p>
          )}
        </div>

        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-[11px] text-zinc-400">Usuário SSH Pessoal</label>
            <input
              type="text"
              autoFocus
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="ex: joao.silva"
              className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100 font-mono focus:outline-none focus:border-[#e07a3f]"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[11px] text-zinc-400">Senha SSH Pessoal</label>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Sua senha SSH na OLT"
              className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-[#e07a3f]"
            />
          </div>

          {oltsForLogin.length > 0 && (
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">Validar credencial na OLT</label>
              <select
                value={oltId}
                onChange={(e) => setOltId(e.target.value)}
                className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-200 focus:outline-none focus:border-[#e07a3f]"
              >
                <option value="">Automático (primeira OLT acessível)</option>
                {oltsForLogin.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} ({o.host}){o.status === 'online' ? ' • Online' : o.status === 'offline' ? ' • Offline' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none pt-1">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="rounded border-zinc-700 bg-black accent-[#e07a3f]"
            />
            <span>Manter conectado neste PC</span>
          </label>
        </div>

        {notice && !err && (
          <div className="p-2.5 rounded-lg bg-amber-950/35 border border-amber-500/40 text-xs text-amber-200 flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>{notice}</span>
          </div>
        )}

        {err && (
          <div className="p-2.5 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200 space-y-2">
            <div className="flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{err}</span>
            </div>
            {conflictOperator && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void submitLogin(true)}
                className="w-full py-1.5 px-3 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-200 text-[11px] font-semibold transition"
              >
                Assumir Sessão (Encerrar Sessão Ativa de {conflictOperator})
              </button>
            )}
          </div>
        )}

        <div className="space-y-2">
          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 px-4 rounded-xl bg-[#e07a3f] hover:brightness-110 text-white text-xs font-semibold flex items-center justify-center gap-2 transition disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
            <span>{busy ? 'Validando na OLT via SSH...' : 'Entrar com Meu Usuário SSH'}</span>
          </button>
          {!webConsoleActive && hasSavedCredentials && onRetryAutoLogin && (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErr(null);
                try {
                  await onRetryAutoLogin();
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full py-2 px-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-xs font-medium flex items-center justify-center gap-2 transition disabled:opacity-50"
            >
              <span>Tentar Reconectar com Credencial Salva</span>
            </button>
          )}
        </div>
      </form>
    </div>
  );
};
