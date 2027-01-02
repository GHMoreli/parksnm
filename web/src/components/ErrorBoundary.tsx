import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { redactClientText, reportFrontendTelemetry } from '../telemetry';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  stackTail: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
    stackTail: ''
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: redactClientText(error?.message || 'Erro inesperado de renderização.'),
      stackTail: redactClientText((error?.stack || '').split('\n').slice(0, 5).join('\n'))
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const msg = String(error?.message || '');
    if (/Failed to fetch dynamically imported module|ChunkLoadError|Importing a module script failed/i.test(msg)) {
      try {
        const last = Number(window.sessionStorage.getItem('pnm_chunk_reload_at') || '0');
        if (Date.now() - last > 30000) {
          window.sessionStorage.setItem('pnm_chunk_reload_at', String(Date.now()));
          window.location.reload();
          return;
        }
      } catch {}
    }
    reportFrontendTelemetry({
      component: 'react-boundary',
      eventType: 'REACT_RENDER_CRASH',
      level: 'fatal',
      message: error?.message || 'React ErrorBoundary crash',
      data: {
        stack: redactClientText(error?.stack || ''),
        componentStack: redactClientText(info?.componentStack || '')
      }
    });
  }

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="h-screen w-screen bg-[#09090b] text-zinc-100 flex items-center justify-center p-6">
        <div className="w-full max-w-lg rounded-2xl bg-[#111318] border border-rose-500/40 p-6 space-y-4 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/40 flex items-center justify-center text-rose-400 shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-sm font-semibold text-zinc-100">Falha na Interface ParksNM</h1>
              <p className="text-[11px] text-zinc-400">
                O erro foi registrado automaticamente na telemetria local/servidor com sigilo de credenciais.
              </p>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-black border border-zinc-800 font-mono text-xs text-rose-300 space-y-1.5 overflow-auto max-h-40">
            <div className="font-semibold">{this.state.message}</div>
            {this.state.stackTail && (
              <pre className="text-[10px] text-zinc-500 whitespace-pre-wrap">{this.state.stackTail}</pre>
            )}
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-xl bg-[#e07a3f] hover:brightness-110 text-white text-xs font-semibold flex items-center gap-2 transition"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Recarregar Painel</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
