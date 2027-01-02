import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Download,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Users
} from 'lucide-react';
import { api } from '../api';
import { fetchAndSaveToDownloads } from '../utils/csvExport';
import type { KnownUserAccessStatus, KnownUserRecord, OperatorProfileName } from '../types';

interface UsersManagementPanelProps {
  canEdit: boolean;
  initialFilter?: string;
}

const PROFILE_OPTIONS: { id: OperatorProfileName; label: string; activeCls: string }[] = [
  { id: 'operator', label: 'Comum', activeCls: 'bg-zinc-200 text-black border-white font-semibold' },
  { id: 'noc', label: 'NOC', activeCls: 'bg-emerald-500/25 text-emerald-200 border-emerald-500/60 font-semibold' },
  { id: 'admin', label: 'Admin', activeCls: 'bg-amber-500/25 text-amber-200 border-amber-500/60 font-semibold' },
  { id: 'readonly', label: 'RO', activeCls: 'bg-sky-500/20 text-sky-200 border-sky-500/50 font-semibold' }
];

export const UsersManagementPanel: React.FC<UsersManagementPanelProps> = ({
  canEdit,
  initialFilter = ''
}) => {
  const [users, setUsers] = useState<KnownUserRecord[]>([]);
  const [activeSessions, setActiveSessions] = useState<any[]>([]);
  const [whitelistMode, setWhitelistMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [search, setSearch] = useState(initialFilter);
  const [quickFilter, setQuickFilter] = useState<'all' | 'online' | 'admin' | 'noc' | 'operator' | 'blacklisted'>('all');

  const [showAdd, setShowAdd] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newProfile, setNewProfile] = useState<OperatorProfileName>('noc');
  const [newStatus, setNewStatus] = useState<KnownUserAccessStatus>('active');
  const [newNotes, setNewNotes] = useState('');

  const [editingNoteUser, setEditingNoteUser] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  useEffect(() => {
    if (initialFilter) setSearch(initialFilter);
  }, [initialFilter]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getAdminUsers();
      setUsers(Array.isArray(res.knownUsers) ? res.knownUsers : []);
      setActiveSessions(Array.isArray(res.activeSessions) ? res.activeSessions : []);
      if (typeof res.whitelistMode === 'boolean') setWhitelistMode(res.whitelistMode);
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Sem permissão para listar usuários.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (canEdit) {
      void loadUsers();
    } else {
      setLoading(false);
    }
  }, [canEdit, loadUsers]);

  const handleUpdateUser = async (
    username: string,
    payload: { accessStatus?: KnownUserAccessStatus; profile?: OperatorProfileName; notes?: string }
  ) => {
    if (!canEdit) return;
    setBusyKey(username);
    setMsg(null);
    try {
      const res = await api.setAdminUserAccess(username, payload);
      if (Array.isArray(res.knownUsers)) setUsers(res.knownUsers);
      if (Array.isArray(res.activeSessions)) setActiveSessions(res.activeSessions);
      setMsg({ ok: true, text: `Permissões de "${username}" atualizadas e aplicadas em tempo real.` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Falha ao atualizar usuário.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleWhitelistMode = async () => {
    if (!canEdit) return;
    setBusyKey('__whitelist__');
    setMsg(null);
    try {
      await api.setWhitelistMode(!whitelistMode);
      setWhitelistMode(!whitelistMode);
      setMsg({
        ok: true,
        text: !whitelistMode
          ? 'Modo Whitelist Estrito ATIVADO (apenas Whitelisted e Admin entram).'
          : 'Modo Whitelist Estrito DESATIVADO.'
      });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Erro ao alternar Whitelist.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const uname = newUsername.trim().toLowerCase();
    if (!uname) return;
    setBusyKey('__add__');
    setMsg(null);
    try {
      const res = await api.setAdminUserAccess(uname, {
        profile: newProfile,
        accessStatus: newStatus,
        notes: newNotes.trim()
      });
      if (Array.isArray(res.knownUsers)) setUsers(res.knownUsers);
      setNewUsername('');
      setNewNotes('');
      setShowAdd(false);
      setMsg({ ok: true, text: `Usuário "${uname}" pré-cadastrado como ${newProfile.toUpperCase()}.` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Erro ao pré-cadastrar usuário.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleKickUser = async (username: string) => {
    if (!canEdit) return;
    setBusyKey(`kick:${username}`);
    try {
      const r = await api.revokeAdminUserSessions(username);
      setMsg({ ok: true, text: `Sessões encerradas para "${username}": ${r.revokedCount}.` });
      await loadUsers();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Falha ao encerrar sessões.' });
    } finally {
      setBusyKey(null);
    }
  };

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (quickFilter === 'online' && !(u.activeSessionsCount > 0)) return false;
      if (quickFilter === 'admin' && u.profile !== 'admin') return false;
      if (quickFilter === 'noc' && u.profile !== 'noc') return false;
      if (quickFilter === 'operator' && u.profile !== 'operator' && u.profile !== 'field_tech') return false;
      if (quickFilter === 'blacklisted' && u.accessStatus !== 'blacklisted') return false;
      if (!q) return true;
      return `${u.username} ${u.displayName} ${u.lastClientIp || ''} ${u.lastWorkstationHost || ''} ${u.notes || ''}`
        .toLowerCase()
        .includes(q);
    });
  }, [users, search, quickFilter]);

  if (!canEdit) {
    return (
      <div className="bg-[#09090b] border border-zinc-800 rounded-xl p-6 text-center space-y-2">
        <ShieldAlert className="w-6 h-6 text-amber-400 mx-auto" />
        <div className="text-sm font-semibold text-zinc-100">Gestão de Usuários Restrita ao Admin / Servidor</div>
        <p className="text-xs text-zinc-400 max-w-md mx-auto">
          Seu perfil atual ({'NOC'}) tem acesso operacional completo e visualização do Cluster, mas alterações de permissões, blacklist e perfis de usuários pertencem ao Administrador.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Toolbar simplificada */}
      <div className="bg-[#09090b] border border-zinc-800 rounded-xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
            <Users className="w-4 h-4 text-sky-400" />
            <span>Gestão Rápida de Usuários &amp; Permissões ({users.length})</span>
            <span className="px-2 py-0.5 rounded bg-emerald-950/40 border border-emerald-700/50 font-mono text-[10px] text-emerald-300">
              {activeSessions.length} sessão(ões) ativa(s)
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              disabled={busyKey === '__whitelist__'}
              onClick={() => void handleToggleWhitelistMode()}
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 transition ${
                whitelistMode
                  ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-200'
                  : 'bg-black border-zinc-700 text-zinc-300 hover:bg-zinc-900'
              }`}
              title="Quando ativo, apenas usuários marcados como Whitelist ou Admin podem fazer login"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Whitelist Estrita: {whitelistMode ? 'ATIVA' : 'OFF'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAdd((v) => !v)}
              className="px-2.5 py-1 rounded-lg bg-[var(--pnm-accent)] text-[var(--pnm-accent-fg)] font-semibold text-[11px] flex items-center gap-1"
            >
              <UserPlus className="w-3.5 h-3.5" /> Pré-cadastrar
            </button>
            <button
              type="button"
              onClick={() => void fetchAndSaveToDownloads(api.getAdminUsersCsvUrl(), 'ParksNM_Usuarios', undefined, 'csv')}
              className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" /> CSV
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadUsers()}
              className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 flex items-center gap-1"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Atualizar
            </button>
          </div>
        </div>

        {/* Pré-cadastro Inline */}
        {showAdd && (
          <form onSubmit={handleAddUser} className="grid grid-cols-1 sm:grid-cols-6 gap-2 p-2.5 rounded-lg bg-black border border-zinc-800 text-xs items-center">
            <input
              type="text"
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              placeholder="Usuário SSH (ex: joao.noc)"
              className="sm:col-span-2 bg-[#09090b] border border-zinc-700 rounded px-2.5 py-1.5 font-mono text-zinc-100"
              required
            />
            <select
              value={newProfile}
              onChange={(e) => setNewProfile(e.target.value as OperatorProfileName)}
              className="bg-[#09090b] border border-zinc-700 rounded px-2 py-1.5 text-zinc-200"
            >
              <option value="operator">Comum</option>
              <option value="noc">NOC</option>
              <option value="admin">Admin</option>
              <option value="readonly">Somente Leitura</option>
            </select>
            <select
              value={newStatus}
              onChange={(e) => setNewStatus(e.target.value as KnownUserAccessStatus)}
              className="bg-[#09090b] border border-zinc-700 rounded px-2 py-1.5 text-zinc-200"
            >
              <option value="active">Ativo</option>
              <option value="whitelisted">Whitelist</option>
              <option value="blacklisted">Blacklist</option>
            </select>
            <input
              type="text"
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="Observação (opc.)"
              className="bg-[#09090b] border border-zinc-700 rounded px-2 py-1.5 text-zinc-200"
            />
            <button
              type="submit"
              disabled={busyKey === '__add__'}
              className="px-3 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-black font-semibold flex items-center justify-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Salvar
            </button>
          </form>
        )}

        {/* Busca + Filtros Rápidos */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar usuário, IP, PC ou observação..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-black border border-zinc-800 text-xs text-zinc-100"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            {(
              [
                { id: 'all', label: 'Todos' },
                { id: 'online', label: 'Online' },
                { id: 'admin', label: 'Admin' },
                { id: 'noc', label: 'NOC' },
                { id: 'operator', label: 'Comum' },
                { id: 'blacklisted', label: 'Blacklist' }
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setQuickFilter(f.id)}
                className={`px-2 py-1 rounded-lg border transition ${
                  quickFilter === f.id
                    ? 'bg-zinc-100 text-black border-white font-semibold'
                    : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {msg && (
          <div className={`text-[11px] font-mono px-2.5 py-1.5 rounded border ${msg.ok ? 'bg-emerald-950/30 border-emerald-700/50 text-emerald-300' : 'bg-rose-950/30 border-rose-700/50 text-rose-300'}`}>
            {msg.text}
          </div>
        )}
      </div>

      {/* Lista Simplificada de Usuários com edição em 1 clique */}
      <div className="bg-[#09090b] border border-zinc-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-black text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
              <tr>
                <th className="py-2 px-3">Colaborador / Estação</th>
                <th className="py-2 px-2">Perfil de Acesso (1 Clique)</th>
                <th className="py-2 px-2">Acesso / Lista</th>
                <th className="py-2 px-2">Observação</th>
                <th className="py-2 px-3 text-right">Sessão</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-900">
              {filteredUsers.map((u) => {
                const isBusy = busyKey === u.username;
                return (
                  <tr key={u.username} className="hover:bg-zinc-900/40">
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            u.activeSessionsCount > 0 ? 'bg-emerald-400' : 'bg-zinc-700'
                          }`}
                        />
                        <div>
                          <div className="font-mono font-semibold text-zinc-100 flex items-center gap-1.5">
                            <span>{u.username}</span>
                            {isBusy && <Loader2 className="w-3 h-3 animate-spin text-sky-400" />}
                          </div>
                          <div className="text-[10px] font-mono text-zinc-500">
                            {u.loginCount}x • {u.lastClientIp || '--'}
                            {u.lastWorkstationHost ? ` (${u.lastWorkstationHost})` : ''}
                            {u.lastLoginAt ? ` • ${new Date(u.lastLoginAt).toLocaleString('pt-BR')}` : ''}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="py-2 px-2 whitespace-nowrap">
                      <div className="inline-flex items-center gap-1 bg-black p-0.5 rounded-lg border border-zinc-800">
                        {PROFILE_OPTIONS.map((opt) => {
                          const active = u.profile === opt.id || (opt.id === 'operator' && u.profile === 'field_tech');
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleUpdateUser(u.username, { profile: opt.id })}
                              className={`px-2 py-0.5 rounded text-[10px] border transition ${
                                active
                                  ? opt.activeCls
                                  : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </td>

                    <td className="py-2 px-2 whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleUpdateUser(u.username, { accessStatus: 'whitelisted' })}
                          className={`px-2 py-0.5 rounded border text-[10px] ${
                            u.accessStatus === 'whitelisted'
                              ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-200 font-semibold'
                              : 'bg-black border-zinc-800 text-zinc-400 hover:text-emerald-300'
                          }`}
                        >
                          <UserCheck className="w-2.5 h-2.5 inline mr-0.5" />
                          Whitelist
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleUpdateUser(u.username, { accessStatus: 'active' })}
                          className={`px-2 py-0.5 rounded border text-[10px] ${
                            u.accessStatus === 'active'
                              ? 'bg-sky-500/20 border-sky-500/60 text-sky-200 font-semibold'
                              : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          Ativo
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleUpdateUser(u.username, { accessStatus: 'blacklisted' })}
                          className={`px-2 py-0.5 rounded border text-[10px] ${
                            u.accessStatus === 'blacklisted'
                              ? 'bg-rose-600/30 border-rose-500 text-rose-200 font-semibold'
                              : 'bg-black border-zinc-800 text-zinc-400 hover:text-rose-300'
                          }`}
                        >
                          Blacklist
                        </button>
                      </div>
                    </td>

                    <td className="py-2 px-2 min-w-[140px]">
                      {editingNoteUser === u.username ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={noteDraft}
                            onChange={(e) => setNoteDraft(e.target.value)}
                            className="w-28 bg-black border border-zinc-700 rounded px-1.5 py-0.5 text-[11px] text-zinc-100"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              void handleUpdateUser(u.username, { notes: noteDraft.trim() });
                              setEditingNoteUser(null);
                            }}
                            className="p-1 rounded bg-emerald-600 text-white"
                          >
                            <Check className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNoteUser(u.username);
                            setNoteDraft(u.notes || '');
                          }}
                          className="text-[11px] text-zinc-400 hover:text-zinc-200 truncate max-w-[160px] text-left"
                          title="Clique para editar observação"
                        >
                          {u.notes || '+ nota'}
                        </button>
                      )}
                    </td>

                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      {u.activeSessionsCount > 0 ? (
                        <button
                          type="button"
                          disabled={busyKey === `kick:${u.username}`}
                          onClick={() => void handleKickUser(u.username)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-950/40 hover:bg-rose-900/50 border border-rose-700/60 text-[10px] text-rose-200"
                        >
                          <LogOut className="w-3 h-3" /> Deslogar ({u.activeSessionsCount})
                        </button>
                      ) : (
                        <span className="text-[10px] font-mono text-zinc-600">offline</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {filteredUsers.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-xs text-zinc-500">
                    Nenhum usuário encontrado com o filtro atual.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Resumo compacto RBAC */}
      <div className="p-2.5 rounded-xl bg-black/70 border border-zinc-800/80 flex flex-wrap items-center gap-3 text-[10px] text-zinc-400">
        <Shield className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
        <span><strong className="text-zinc-200">Comum:</strong> rotina segura diária.</span>
        <span><strong className="text-emerald-300">NOC:</strong> migração, SSH, reparos, backup/restauração e visualização Cluster (nunca failover local).</span>
        <span><strong className="text-amber-300">Admin:</strong> controle total + gestão do servidor mesmo remoto.</span>
      </div>
    </div>
  );
};
