import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, ExternalLink, KeyRound, Loader2, RefreshCw } from 'lucide-react';
import type { ReleaseUpdateState, ServerInfo } from '../types';

function compareSemver(a: string, b: string): number {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export interface UpdateOverlayProps {
  updateState: ReleaseUpdateState | null;
  localAppVersion: string | null;
  serverInfo: ServerInfo | null;
  onApplyNow: (repoPassword?: string) => Promise<void> | void;
  onRetryCheck: () => Promise<void> | void;
  onDismissError?: () => void;
  onOpenPortal: () => void;
}

export const UpdateOverlay: React.FC<UpdateOverlayProps> = ({
  updateState,
  localAppVersion,
  serverInfo,
  onApplyNow,
  onRetryCheck,
  onDismissError,
  onOpenPortal
}) => {
  const [dismissedOptionalVer, setDismissedOptionalVer] = useState<string>('');
  const [countdown, setCountdown] = useState<number>(30);
  const [authPwd, setAuthPwd] = useState('');
  const [autoTriggeredVer, setAutoTriggeredVer] = useState<string>('');
  const [bridgeChecked, setBridgeChecked] = useState<boolean>(() => Boolean(window.pywebview?.api));

  useEffect(() => {
    if (window.pywebview?.api) {
      setBridgeChecked(true);
      return;
    }
    const onReady = () => setBridgeChecked(true);
    window.addEventListener('pywebviewready', onReady);
    const timer = window.setTimeout(() => setBridgeChecked(true), 1200);
    return () => {
      window.removeEventListener('pywebviewready', onReady);
      window.clearTimeout(timer);
    };
  }, []);

  const st = updateState?.status || 'idle';
  const latestVer = updateState?.latestVersion || '';
  const mandatory = Boolean(updateState?.mandatory);
  const needsAuth = Boolean(updateState?.needsAuth);
  const isInProgress = st === 'downloading' || st === 'verifying' || st === 'installing';

  // Fallback apenas para instaladores legados (< v2.7.0) que realmente nao possuem UpdateManager integrado
  const hasDesktopBridge = Boolean(window.pywebview?.api);
  const hasModernUpdater = typeof window.pywebview?.api?.get_update_status === 'function';
  const urlAppVer = (() => {
    try {
      return new URLSearchParams(window.location.search).get('appVer') || '';
    } catch {
      return '';
    }
  })();
  const effectiveLocalVer = localAppVersion || updateState?.currentVersion || urlAppVer || '';
  const minRequired = serverInfo?.minClientVersion || '';
  const isLegacyBlocked =
    bridgeChecked &&
    hasDesktopBridge &&
    !hasModernUpdater &&
    Boolean(minRequired) &&
    compareSemver(minRequired, '2.7.0') >= 0 &&
    (!effectiveLocalVer || compareSemver(effectiveLocalVer, minRequired) < 0) &&
    st !== 'downloading' &&
    st !== 'verifying' &&
    st !== 'installing' &&
    st !== 'available';

  useEffect(() => {
    if (st === 'available' && mandatory) {
      setCountdown(Math.max(5, Number(updateState?.countdownSec || 30)));
    }
  }, [st, mandatory, latestVer, updateState?.countdownSec]);

  useEffect(() => {
    if (st !== 'available' || !mandatory || needsAuth || updateState?.error) return;
    if (countdown <= 0) {
      if (latestVer && autoTriggeredVer !== latestVer) {
        setAutoTriggeredVer(latestVer);
        void onApplyNow();
      }
      return;
    }
    const timer = window.setTimeout(() => setCountdown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [st, mandatory, needsAuth, countdown, latestVer, autoTriggeredVer, onApplyNow]);

  if (isLegacyBlocked) {
    return (
      <div className="fixed inset-0 z-[100] bg-black/92 flex items-center justify-center p-2 sm:p-4">
        <div className="pnm-modal-box w-full max-w-md max-h-[calc(100vh-16px)] overflow-y-auto bg-[#09090b] border border-amber-500/45 rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-amber-500/15 border border-amber-500/40 flex items-center justify-center text-amber-400 shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">Atualização Obrigatória do Aplicativo</h2>
              <p className="text-[11px] text-zinc-400">
                Esta estação está usando um instalador antigo sem auto-update integrado.
              </p>
            </div>
          </div>
          <p className="text-xs text-zinc-300 leading-relaxed">
            O servidor exige no mínimo a versão <span className="font-mono text-amber-300">v{minRequired}</span>. Baixe o novo instalador simplificado no portal da rede (sem exigir senha de Administrador).
          </p>
          <button
            type="button"
            onClick={onOpenPortal}
            className="w-full py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-black text-xs font-semibold flex items-center justify-center gap-2 transition"
          >
            <ExternalLink className="w-4 h-4" />
            <span>Abrir Portal de Downloads (/downloads)</span>
          </button>
        </div>
      </div>
    );
  }

  if (isInProgress || st === 'error' || (st === 'available' && mandatory)) {
    const pct = Math.max(0, Math.min(100, Number(updateState?.progressPct || 0)));
    const dlMb = ((updateState?.downloadedBytes || 0) / (1024 * 1024)).toFixed(1);
    const totalMb = ((updateState?.totalBytes || 0) / (1024 * 1024)).toFixed(1);

    return (
      <div className="fixed inset-0 z-[100] bg-black/90 flex items-center justify-center p-2 sm:p-4">
        <div className="pnm-modal-box w-full max-w-md max-h-[calc(100vh-16px)] overflow-y-auto bg-[#09090b] border border-zinc-800 border-t-2 border-t-[#e07a3f] rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#e07a3f]/15 border border-[#e07a3f]/40 flex items-center justify-center text-[#e07a3f] shrink-0">
              {isInProgress ? <Loader2 className="w-5 h-5 animate-spin" /> : <Download className="w-5 h-5" />}
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                {st === 'error'
                  ? 'Falha ao Atualizar ParksNM'
                  : isInProgress
                  ? 'Atualizando ParksNM Automaticamente'
                  : 'Atualização Obrigatória Disponível'}
              </h2>
              <p className="text-[11px] font-mono text-zinc-400">
                v{updateState?.currentVersion} → v{latestVer || updateState?.minVersion}
              </p>
            </div>
          </div>

          {updateState?.changelog && (
            <div className="p-2.5 rounded-lg bg-black border border-zinc-800/90 text-[11px] text-zinc-300 whitespace-pre-wrap max-h-28 overflow-y-auto">
              {updateState.changelog}
            </div>
          )}

          {isInProgress && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>
                  {st === 'downloading'
                    ? `Baixando pacote (${dlMb}${Number(totalMb) > 0 ? ` / ${totalMb}` : ''} MB)...`
                    : st === 'verifying'
                    ? 'Verificando assinatura SHA-256...'
                    : 'Aplicando atualização e reiniciando...'}
                </span>
                <span className="font-mono text-zinc-200">{pct}%</span>
              </div>
              <div className="h-2 rounded-full bg-zinc-900 overflow-hidden border border-zinc-800">
                <div
                  className="h-full bg-[#e07a3f] transition-all duration-150"
                  style={{ width: `${st === 'verifying' || st === 'installing' ? 100 : pct}%` }}
                />
              </div>
            </div>
          )}

          {updateState?.error && (
            <div className="p-2.5 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200">
              {updateState.error}
            </div>
          )}

          {needsAuth && st === 'available' && (
            <div className="space-y-2">
              <label className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                Senha do Portal de Releases (requerida para Admin/Server)
              </label>
              <input
                type="password"
                value={authPwd}
                onChange={(e) => setAuthPwd(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && authPwd.trim()) void onApplyNow(authPwd.trim());
                }}
                placeholder="Digite a senha do repositório..."
                className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100"
              />
            </div>
          )}

          {st === 'available' && mandatory && !needsAuth && (
            <div className="flex items-center justify-between text-xs text-amber-300 bg-amber-950/30 border border-amber-500/35 rounded-lg px-3 py-2">
              <span>Atualização automática em</span>
              <span className="font-mono font-semibold">{countdown}s</span>
            </div>
          )}

          {(st === 'available' || st === 'error') && (
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void onApplyNow(authPwd.trim() || undefined)}
                className="flex-1 py-2.5 px-4 rounded-xl bg-[#e07a3f] hover:brightness-110 text-white text-xs font-semibold flex items-center justify-center gap-2 transition"
              >
                <Download className="w-4 h-4" />
                <span>{st === 'error' ? 'Tentar Novamente' : 'Atualizar Agora'}</span>
              </button>
              {st === 'error' && (
                <button
                  type="button"
                  onClick={onOpenPortal}
                  className="py-2.5 px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-amber-300 flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Portal</span>
                </button>
              )}
              {st === 'error' && (
                <button
                  type="button"
                  onClick={() => void onRetryCheck()}
                  className="py-2.5 px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-200 flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Checar</span>
                </button>
              )}
              {st === 'error' && !mandatory && onDismissError && (
                <button
                  type="button"
                  onClick={onDismissError}
                  className="py-2.5 px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-300"
                >
                  Fechar
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (st === 'available' && !mandatory && latestVer && dismissedOptionalVer !== latestVer) {
    return (
      <div className="px-3 py-1.5 bg-sky-950/60 border-b border-sky-500/40 flex items-center justify-between gap-2 text-xs shrink-0">
        <div className="flex items-center gap-2 text-sky-100">
          <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <span>
            Nova versão disponível: <strong className="font-mono">v{latestVer}</strong> (atual v{updateState?.currentVersion})
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void onApplyNow()}
            className="px-2.5 py-1 rounded bg-sky-500 hover:bg-sky-400 text-black font-semibold text-[11px]"
          >
            Atualizar Agora
          </button>
          <button
            type="button"
            onClick={() => setDismissedOptionalVer(latestVer)}
            className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 text-[11px]"
          >
            Depois
          </button>
        </div>
      </div>
    );
  }

  return null;
};
