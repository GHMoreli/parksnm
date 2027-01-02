import React from 'react';
import { AlertTriangle, Check, ExternalLink, Github, Palette, ShieldCheck, Sparkles } from 'lucide-react';

export const EOL_NOTICE_STORAGE_KEY = 'parksnm_eol_v400_seen';

export interface FinalReleaseNoticeModalProps {
  open: boolean;
  onAcknowledge: () => void;
}

export const FinalReleaseNoticeModal: React.FC<FinalReleaseNoticeModalProps> = ({ open, onAcknowledge }) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[95] bg-black/85 flex items-center justify-center p-4">
      <div className="pnm-modal-box w-full max-w-xl max-h-[calc(100vh-28px)] overflow-y-auto bg-[#09090b] border border-amber-500/45 border-t-2 border-t-amber-400 rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5 text-amber-300" />
          </div>
          <div className="space-y-1 min-w-0">
            <h2 className="text-base font-semibold text-zinc-100 leading-tight">
              ParksNM v4.0.0 — Versão Final (Encerramento Oficial)
            </h2>
            <p className="text-[11px] font-mono text-amber-300/90 uppercase tracking-wider">
              Aviso de Descontinuação • Código Aberto MIT
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3.5 text-xs text-amber-100/90 leading-relaxed space-y-2">
          <p>
            O desenvolvimento oficial do <strong>ParksNM</strong> foi <strong>finalizado na versão 4.0.0</strong>. A partir desta release:
          </p>
          <ul className="list-disc pl-5 space-y-1 text-amber-100/85">
            <li>
              <strong>Não haverá suporte técnico posterior</strong> nem novas atualizações oficiais, correções ou releases futuras.
            </li>
            <li>
              Esta versão pode continuar operando normalmente em produção por tempo indeterminado no seu ambiente local/LAN.
            </li>
            <li>
              O projeto completo (versões limpas <strong>Client</strong>, <strong>Admin</strong> e <strong>Server</strong>) está publicado como{' '}
              <strong>open source (licença MIT)</strong> para uso, estudo e manutenção independente pela comunidade.
            </li>
          </ul>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
          <div className="rounded-lg border border-zinc-800 bg-black p-2.5 space-y-1">
            <div className="flex items-center gap-1.5 text-emerald-400 font-semibold">
              <ShieldCheck className="w-3.5 h-3.5" /> SQLite V5 Enxuto
            </div>
            <p className="text-zinc-400 leading-snug">
              Sem dupla gravação óptica, retenção automática de alarmes/incidentes e zero falso <span className="font-mono">olt_unreachable</span>.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-black p-2.5 space-y-1">
            <div className="flex items-center gap-1.5 text-sky-400 font-semibold">
              <Palette className="w-3.5 h-3.5" /> 244 Temas
            </div>
            <p className="text-zinc-400 leading-snug">
              Inclui <strong>TurboX Dark/Light</strong>, <strong>Obsidiana &amp; Cobre</strong>, busca rápida, favoritos e cópia de tokens CSS.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-black p-2.5 space-y-1">
            <div className="flex items-center gap-1.5 text-amber-300 font-semibold">
              <Sparkles className="w-3.5 h-3.5" /> Rotina N1 &amp; NOC
            </div>
            <p className="text-zinc-400 leading-snug">
              Paridade total no <span className="font-mono">/web</span>, API v1 (45 rotas), gráficos com tooltips ajustados e relógio único leve.
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-black p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-zinc-300 min-w-0">
            <Github className="w-4 h-4 text-zinc-400 shrink-0" />
            <span className="truncate font-mono text-[11px]">https://github.com/GHMoreli/parksnm</span>
          </div>
          <a
            href="https://github.com/GHMoreli/parksnm"
            target="_blank"
            rel="noreferrer"
            className="h-7 px-2.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-100 inline-flex items-center gap-1 shrink-0"
          >
            <span>Abrir GitHub</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>

        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={onAcknowledge}
            className="h-9 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-black text-xs font-semibold inline-flex items-center gap-1.5 transition"
          >
            <Check className="w-4 h-4" />
            <span>Entendi — Continuar para o ParksNM v4.0.0</span>
          </button>
        </div>
      </div>
    </div>
  );
};
