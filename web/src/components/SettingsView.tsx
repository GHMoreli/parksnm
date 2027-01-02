import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  KeyRound,
  Loader2,
  Palette,
  Radio,
  Save,
  Search,
  ServerCog,
  ShieldCheck,
  Star,
  Trash2,
  Upload,
  Users,
  Wifi
} from 'lucide-react';
import { api, isWebBrowserConsoleMode } from '../api';
import { copyTextToClipboard } from '../utils/clipboard';
import { fetchAndSaveToDownloads, saveCsvToDownloads } from '../utils/csvExport';
import { deriveDefaultOltAlias, formatOltLabel } from '../utils/oltDisplay';
import {
  RADIUS_SCALE,
  THEME_CATEGORY_LABELS,
  THEME_CATEGORY_ORDER,
  UNM_THEMES,
  exportThemeCssSnippet,
  type ThemeCategory
} from '../themes';
import type {
  AccessControlConfig,
  AlarmsConfig,
  AppConfig,
  AuditConfig,
  BackupScheduleConfig,
  ClusterConfig,
  KnownUserAccessStatus,
  KnownUserRecord,
  OltDevice,
  OperatorProfileName,
  OperatorSessionInfo,
  ServerInfo,
  SnmpTestResult
} from '../types';
import { InfoTip } from './InfoTip';
import { DirtyBadge } from './ModalDiscardGuardBar';
import { PresetsBulkManager } from './PresetsBulkManager';

interface SettingsViewProps {
  config: AppConfig;
  olts: OltDevice[];
  serverInfo?: ServerInfo | null;
  currentTheme: string;
  onSelectTheme: (themeId: string) => void;
  onOpenFirstBoot: () => void;
  onImportOlts: (
    items: { name: string; host: string; port?: number; originGroup?: string; username?: string; password?: string }[]
  ) => Promise<void>;
  onSaveConfig: (patch: {
    cityName?: string;
    pingIntervalSec?: number;
    autoRefreshMin?: number;
    idleTimeoutMin?: number;
    unconfRefreshSec?: number;
    snmpEnabled?: boolean;
    snmpCommunity?: string;
    clearSnmpCommunity?: boolean;
    snmpPollSec?: number;
    sharedCacheDir?: string;
    cluster?: Partial<ClusterConfig>;
    customRepoUrl?: string;
    releasePortalPassword?: string;
    audit?: Partial<AuditConfig>;
    accessControl?: Partial<AccessControlConfig>;
    alarms?: Partial<AlarmsConfig> & {
      telegramBotToken?: string;
      clearTelegramBotToken?: boolean;
      webhookUrl?: string;
      clearWebhookUrl?: boolean;
    };
    backupSchedule?: Partial<BackupScheduleConfig>;
    universalUsername?: string;
    universalPassword?: string;
    clearUniversalPassword?: boolean;
  }) => Promise<void>;
  onSaveOverride: (
    oltId: string,
    payload: {
      customUsername?: string;
      customPassword?: string;
      clearCustomPassword?: boolean;
      customSnmpCommunity?: string;
      clearCustomSnmpCommunity?: boolean;
      notes?: string;
    }
  ) => Promise<void>;
  onDeleteOlt: (id: string) => Promise<void>;
  onPresetsChanged?: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  isClientRole?: boolean;
  isAdminUser?: boolean;
  isNocOrAdmin?: boolean;
  operator?: OperatorSessionInfo | null;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  config,
  olts,
  serverInfo,
  currentTheme,
  onSelectTheme,
  onOpenFirstBoot,
  onImportOlts,
  onSaveConfig,
  onSaveOverride,
  onDeleteOlt,
  onPresetsChanged,
  onDirtyChange,
  isClientRole = false,
  isAdminUser,
  isNocOrAdmin = false,
  operator = null
}) => {
  const canManageServerSettings = typeof isAdminUser === 'boolean' ? isAdminUser : !isClientRole;
  const canManageOperationalSettings = Boolean(isNocOrAdmin) || canManageServerSettings;
  const isWebConsole = isWebBrowserConsoleMode();
  const [nocAlarmsSaving, setNocAlarmsSaving] = useState(false);
  const [cityName, setCityName] = useState(config.cityName || 'Rede Unificada');
  const [pingIntervalSec, setPingIntervalSec] = useState(config.pingIntervalSec);
  const [autoRefreshMin, setAutoRefreshMin] = useState(config.autoRefreshMin ?? 5);
  const [idleTimeoutMin, setIdleTimeoutMin] = useState(config.idleTimeoutMin ?? 30);
  const [unconfRefreshSec, setUnconfRefreshSec] = useState(config.unconfRefreshSec ?? 180);
  const [snmpEnabled, setSnmpEnabled] = useState(config.snmpEnabled !== false);
  const [snmpPollSec, setSnmpPollSec] = useState(config.snmpPollSec ?? 45);
  const [snmpCommunity, setSnmpCommunity] = useState('');
  const [snmpBusy, setSnmpBusy] = useState<'detect' | 'test' | null>(null);
  const [snmpResults, setSnmpResults] = useState<SnmpTestResult[] | null>(null);
  const [snmpMsg, setSnmpMsg] = useState<string | null>(null);
  const [sharedCacheDir, setSharedCacheDir] = useState(config.sharedCacheDir || '');
  const [primaryServerUrl, setPrimaryServerUrl] = useState(config.cluster?.primaryServerUrl || '');
  const [adminUrl, setAdminUrl] = useState(config.cluster?.adminUrl || '');
  const [adminHost, setAdminHost] = useState(config.cluster?.adminHost || '');
  const [adminIp, setAdminIp] = useState(config.cluster?.adminIp || '');
  const [adminMac, setAdminMac] = useState(config.cluster?.adminMac || '');
  const [customRepoUrl, setCustomRepoUrl] = useState(config.releaseRepo?.customRepoUrl || '');
  const [releasePortalPassword, setReleasePortalPassword] = useState('');
  const [updateCheckMsg, setUpdateCheckMsg] = useState<string | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [retentionDays, setRetentionDays] = useState(config.audit?.retentionDays ?? 30);
  const [sessionIdleMin, setSessionIdleMin] = useState(config.audit?.sessionIdleMin ?? 480);
  const [blockUniversalAsOperator, setBlockUniversalAsOperator] = useState(
    config.audit?.blockUniversalAsOperator !== false
  );
  const [defaultProfile, setDefaultProfile] = useState<OperatorProfileName>(
    config.accessControl?.defaultProfile || 'operator'
  );
  const [whitelistMode, setWhitelistMode] = useState<boolean>(
    Boolean(config.accessControl?.whitelistMode)
  );
  const [operatorProfilesText, setOperatorProfilesText] = useState(() =>
    Object.entries(config.accessControl?.userProfiles || config.accessControl?.operatorProfiles || {})
      .map(([u, p]) => `${u}=${p}`)
      .join('\n')
  );
  const [alarmsEnabled, setAlarmsEnabled] = useState(Boolean(config.alarms?.enabled));
  const [oltDownAlert, setOltDownAlert] = useState(config.alarms?.oltDownAlert !== false);
  const [ponMassDropThreshold, setPonMassDropThreshold] = useState(config.alarms?.ponMassDropThreshold ?? 5);
  const [criticalRxDbm, setCriticalRxDbm] = useState(config.alarms?.criticalRxDbm ?? -27);
  const [telegramChatId, setTelegramChatId] = useState(config.alarms?.telegramChatId || '');
  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [backupScheduleEnabled, setBackupScheduleEnabled] = useState(Boolean(config.backupSchedule?.enabled));
  const [backupIntervalHours, setBackupIntervalHours] = useState(config.backupSchedule?.intervalHours ?? 24);
  const [apiKeys, setApiKeys] = useState<Array<{
    id: string;
    name: string;
    keyPrefix: string;
    scopes: string[];
    rateLimitRpm: number;
    createdBy: string;
    createdAt: string;
    lastUsedAt?: string | null;
    expiresAt?: string | null;
    revokedAt?: string | null;
  }>>([]);
  const [apiKeysLoaded, setApiKeysLoaded] = useState(false);
  const [apiKeyBusy, setApiKeyBusy] = useState(false);
  const [apiKeyName, setApiKeyName] = useState('');
  const [apiKeyRpm, setApiKeyRpm] = useState(120);
  const [apiKeyScopes, setApiKeyScopes] = useState<string[]>(['read:inventory', 'read:telemetry', 'read:alerts', 'read:findings']);
  const [apiKeyCreatedPlain, setApiKeyCreatedPlain] = useState<string | null>(null);
  const [apiKeyMsg, setApiKeyMsg] = useState<string | null>(null);

  const ALL_API_SCOPES = [
    'read:inventory',
    'read:telemetry',
    'read:alerts',
    'write:alerts',
    'read:findings',
    'write:findings',
    'read:annotations',
    'write:annotations',
    'read:diagnostics',
    'write:onu',
    'write:maintenance'
  ];

  const loadApiKeys = async () => {
    setApiKeyBusy(true);
    try {
      const res = await api.listApiKeys();
      if (res?.ok && Array.isArray(res.items)) {
        setApiKeys(res.items);
        setApiKeysLoaded(true);
        setApiKeyMsg(null);
      }
    } catch (err) {
      setApiKeyMsg(err instanceof Error ? err.message : 'Sem permissão ou falha ao carregar API keys.');
    } finally {
      setApiKeyBusy(false);
    }
  };

  const toggleApiScope = (scope: string) => {
    setApiKeyScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));
  };
  const [backupMaxRetain, setBackupMaxRetain] = useState(config.backupSchedule?.maxRetain ?? 15);
  const [rolloutPercent, setRolloutPercent] = useState(100);
  const [rollbackVersion, setRollbackVersion] = useState('');
  const [rolloutMsg, setRolloutMsg] = useState<string | null>(null);
  const [configBackups, setConfigBackups] = useState<{ filename: string; sizeBytes: number; mtime: string }[]>([]);
  const [adminUsers, setAdminUsers] = useState<{ username: string; profile: OperatorProfileName; activeSessionsCount: number }[]>([]);
  const [knownUsers, setKnownUsers] = useState<KnownUserRecord[]>([]);
  const [adminSessions, setAdminSessions] = useState<any[]>([]);
  const [oltAliasesDraft, setOltAliasesDraft] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const o of olts) map[o.id] = o.alias || '';
    return map;
  });
  const [aliasesBusy, setAliasesBusy] = useState(false);
  const [aliasesMsg, setAliasesMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [adminParityBusy, setAdminParityBusy] = useState(false);
  const [adminParityMsg, setAdminParityMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [oltSshResults, setOltSshResults] = useState<any[] | null>(null);
  const [universalUsername, setUniversalUsername] = useState(config.universalUsername || '');
  const [universalPassword, setUniversalPassword] = useState('');
  const [serverSshTestBusy, setServerSshTestBusy] = useState(false);
  const [serverSshTestMsg, setServerSshTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [savedGeneral, setSavedGeneral] = useState(false);

  const [editOltId, setEditOltId] = useState(olts[0]?.id || '');
  const selectedOlt = olts.find((o) => o.id === editOltId);
  const [ovUser, setOvUser] = useState('');
  const [ovUserBaseline, setOvUserBaseline] = useState('');
  const [ovPass, setOvPass] = useState('');
  const [ovSnmpComm, setOvSnmpComm] = useState('');
  const [ovSaved, setOvSaved] = useState(false);

  const [bulkCsv, setBulkCsv] = useState('');
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const [themeCatFilter, setThemeCatFilter] = useState<'all' | 'fav' | ThemeCategory>('all');
  const [themeModeFilter, setThemeModeFilter] = useState<'all' | 'dark' | 'light'>('all');
  const [themeSearch, setThemeSearch] = useState('');
  const [themePageLimit, setThemePageLimit] = useState(24);
  const [copiedThemeCssId, setCopiedThemeCssId] = useState<string | null>(null);
  const [favThemeIds, setFavThemeIds] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('parksnm_favorite_themes');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.map(String) : ['Parks_Atelier', 'TurboX_Dark', 'TurboX_Light'];
    } catch {
      return ['Parks_Atelier', 'TurboX_Dark', 'TurboX_Light'];
    }
  });
  const toggleFavTheme = (id: string) => {
    setFavThemeIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [id, ...prev];
      try {
        window.localStorage.setItem('parksnm_favorite_themes', JSON.stringify(next));
      } catch {}
      return next;
    });
  };
  const qTheme = themeSearch.trim().toLowerCase();
  const filteredThemes = UNM_THEMES.filter((t) => {
    if (themeModeFilter !== 'all' && t.mode !== themeModeFilter) return false;
    if (themeCatFilter === 'fav') {
      if (!favThemeIds.includes(t.id)) return false;
    } else if (themeCatFilter !== 'all' && t.category !== themeCatFilter) {
      return false;
    }
    if (!qTheme) return true;
    return (
      t.label.toLowerCase().includes(qTheme) ||
      t.id.toLowerCase().includes(qTheme) ||
      t.tagline.toLowerCase().includes(qTheme) ||
      t.desk.toLowerCase().includes(qTheme) ||
      t.bg.toLowerCase().includes(qTheme) ||
      t.accent.toLowerCase().includes(qTheme) ||
      t.accent2.toLowerCase().includes(qTheme)
    );
  });
  const visibleThemes = filteredThemes.slice(0, themePageLimit);

  const parseOperatorProfilesMap = (): Record<string, OperatorProfileName> => {
    const out: Record<string, OperatorProfileName> = {};
    for (const line of operatorProfilesText.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean || !clean.includes('=')) continue;
      const [user, prof] = clean.split('=').map((s) => s.trim().toLowerCase());
      if (
        user &&
        (prof === 'admin' || prof === 'noc' || prof === 'operator' || prof === 'field_tech' || prof === 'readonly')
      ) {
        out[user] = prof;
      }
    }
    return out;
  };

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSaveConfig({
      cityName,
      pingIntervalSec: Number(pingIntervalSec),
      autoRefreshMin: Number(autoRefreshMin),
      idleTimeoutMin: Number(idleTimeoutMin),
      unconfRefreshSec: Number(unconfRefreshSec),
      snmpEnabled,
      snmpPollSec: Number(snmpPollSec),
      ...(snmpCommunity.trim() ? { snmpCommunity: snmpCommunity.trim() } : {}),
      sharedCacheDir,
      cluster: {
        primaryServerUrl: primaryServerUrl.trim(),
        adminUrl: adminUrl.trim(),
        adminHost: adminHost.trim(),
        adminIp: adminIp.trim(),
        adminMac: adminMac.trim()
      },
      customRepoUrl: customRepoUrl.trim(),
      ...(releasePortalPassword.trim() ? { releasePortalPassword: releasePortalPassword.trim() } : {}),
      audit: {
        retentionDays: Number(retentionDays),
        sessionIdleMin: Number(sessionIdleMin),
        blockUniversalAsOperator
      },
      accessControl: {
        defaultProfile,
        whitelistMode,
        userProfiles: parseOperatorProfilesMap()
      },
      alarms: {
        enabled: alarmsEnabled,
        oltDownAlert,
        ponMassDropThreshold: Number(ponMassDropThreshold),
        criticalRxDbm: Number(criticalRxDbm),
        telegramChatId: telegramChatId.trim(),
        ...(telegramBotToken.trim() ? { telegramBotToken: telegramBotToken.trim() } : {}),
        ...(webhookUrl.trim() ? { webhookUrl: webhookUrl.trim() } : {})
      },
      backupSchedule: {
        enabled: backupScheduleEnabled,
        intervalHours: Number(backupIntervalHours),
        maxRetain: Number(backupMaxRetain)
      },
      universalUsername,
      ...(universalPassword ? { universalPassword } : {}),
      ...(!universalUsername.trim() && !universalPassword ? { clearUniversalPassword: true } : {})
    });
    setUniversalPassword('');
    setSnmpCommunity('');
    setReleasePortalPassword('');
    setTelegramBotToken('');
    setWebhookUrl('');
    setSavedGeneral(true);
    setTimeout(() => setSavedGeneral(false), 2000);
  };

  const handleClearServerAccount = async () => {
    setUniversalUsername('');
    setUniversalPassword('');
    setServerSshTestMsg(null);
    await onSaveConfig({
      universalUsername: '',
      clearUniversalPassword: true
    });
    setSavedGeneral(true);
    setTimeout(() => setSavedGeneral(false), 2000);
  };

  const refreshAdminParityState = async () => {
    setAdminParityBusy(true);
    try {
      const [bkRes, usrRes] = await Promise.all([
        api.getConfigBackups().catch(() => ({ ok: false, backups: [] })),
        api.getAdminUsers().catch(() => ({ ok: false, users: [], knownUsers: [], activeSessions: [] }))
      ]);
      setConfigBackups((bkRes as any).backups || []);
      setAdminUsers((usrRes as any).users || []);
      setKnownUsers((usrRes as any).knownUsers || []);
      setAdminSessions((usrRes as any).activeSessions || []);
      if (typeof (usrRes as any).whitelistMode === 'boolean') {
        setWhitelistMode(Boolean((usrRes as any).whitelistMode));
      }
    } finally {
      setAdminParityBusy(false);
    }
  };

  useEffect(() => {
    setOltAliasesDraft((prev) => {
      const next: Record<string, string> = { ...prev };
      for (const o of olts) {
        if (next[o.id] === undefined) next[o.id] = o.alias || '';
      }
      return next;
    });
  }, [olts]);

  useEffect(() => {
    if (canManageServerSettings) {
      void refreshAdminParityState();
    }
  }, [canManageServerSettings]);

  const handleSaveOltAliases = async (applyDefaults = false) => {
    setAliasesBusy(true);
    setAliasesMsg(null);
    try {
      const res = await api.saveOltAliases(
        applyDefaults ? { applyDefaults: true } : { aliases: oltAliasesDraft }
      );
      if (res?.aliases) {
        setOltAliasesDraft((prev) => ({ ...prev, ...res.aliases }));
      } else if (res?.olts) {
        const next: Record<string, string> = {};
        for (const o of res.olts) next[o.id] = o.alias || '';
        setOltAliasesDraft(next);
      }
      await onPresetsChanged?.();
      setAliasesMsg({
        ok: true,
        text: applyDefaults
          ? 'Aliases padrão aplicadas (SITE-A, SITE-B, SITE-C, SITE-E, SITE-D).'
          : 'Aliases das OLTs salvas.'
      });
    } catch (err) {
      setAliasesMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Falha ao salvar aliases das OLTs.'
      });
    } finally {
      setAliasesBusy(false);
    }
  };

  const handleSetKnownUserAccess = async (
    username: string,
    payload: { accessStatus?: KnownUserAccessStatus; profile?: OperatorProfileName }
  ) => {
    setAdminParityBusy(true);
    setAdminParityMsg(null);
    try {
      const res = await api.setAdminUserAccess(username, payload);
      if (Array.isArray(res.knownUsers)) setKnownUsers(res.knownUsers);
      if (Array.isArray(res.users)) setAdminUsers(res.users);
      if (Array.isArray(res.activeSessions)) setAdminSessions(res.activeSessions);
      setAdminParityMsg({
        ok: true,
        text: `Registro de "${username}" atualizado.`
      });
    } catch (err) {
      setAdminParityMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Falha ao atualizar usuário.'
      });
    } finally {
      setAdminParityBusy(false);
    }
  };

  const handleTestServerSsh = async () => {
    if (!universalUsername.trim() || !universalPassword) {
      setServerSshTestMsg({ ok: false, text: 'Informe usuário e senha para testar o SSH do Servidor.' });
      return;
    }
    setServerSshTestBusy(true);
    setServerSshTestMsg(null);
    try {
      const res = await api.testServerSsh({
        username: universalUsername.trim(),
        password: universalPassword
      });
      setServerSshTestMsg({
        ok: Boolean(res?.ok),
        text:
          res?.message ||
          (res?.ok
            ? `Autenticado em ${res.oltName || 'OLT'} (${res.oltHost || ''})`
            : 'Falha ao validar SSH na OLT.')
      });
    } catch (err) {
      setServerSshTestMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Erro ao testar SSH do servidor.'
      });
    } finally {
      setServerSshTestBusy(false);
    }
  };

  const handleAutodetectSnmp = async () => {
    setSnmpBusy('detect');
    setSnmpMsg(null);
    try {
      const res = await api.autodetectSnmp();
      setSnmpResults(res.perOlt || []);
      setSnmpMsg(`Detectadas ${res.detectedCount}/${res.totalTested} OLTs via SNMP (restante segue via SSH CLI).`);
    } catch (err) {
      setSnmpMsg(err instanceof Error ? err.message : 'Falha na detecção SNMP');
    } finally {
      setSnmpBusy(null);
    }
  };

  const handleTestSnmp = async () => {
    setSnmpBusy('test');
    setSnmpMsg(null);
    try {
      const res = await api.testSnmp(snmpCommunity.trim() ? { community: snmpCommunity.trim() } : {});
      setSnmpResults(res.results || []);
      const okCnt = (res.results || []).filter((r) => r.ok).length;
      setSnmpMsg(`Teste SNMP: ${okCnt}/${res.results?.length || 0} OLTs responderam na porta UDP/161.`);
    } catch (err) {
      setSnmpMsg(err instanceof Error ? err.message : 'Falha ao testar SNMP');
    } finally {
      setSnmpBusy(null);
    }
  };

  const handleSaveOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editOltId) return;
    await onSaveOverride(editOltId, {
      customUsername: ovUser,
      ...(ovPass ? { customPassword: ovPass } : {}),
      ...(ovSnmpComm.trim() ? { customSnmpCommunity: ovSnmpComm.trim() } : {})
    });
    setOvUserBaseline(ovUser);
    setOvPass('');
    setOvSnmpComm('');
    setOvSaved(true);
    setTimeout(() => setOvSaved(false), 2000);
  };

  const handleExportOltsCsv = () => {
    void saveCsvToDownloads(
      'ParksNM_Inventario_OLTs',
      ['Nome', 'Alias', 'IP', 'Porta', 'Grupo'],
      olts.map((o) => [o.name, o.alias || '', o.host, o.port, o.originGroup || ''])
    );
  };

  const handleBulkImport = async () => {
    const lines = bulkCsv
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const items: { name: string; host: string; port?: number; originGroup?: string }[] = [];
    for (const line of lines) {
      const parts = line.split(/[,;\t]+/).map((p) => p.replace(/^"|"$/g, '').trim());
      if (parts.length < 2 || parts[0].toLowerCase() === 'nome') continue;
      items.push({
        name: parts[0],
        host: parts[1],
        port: parseInt(parts[2] || '22', 10) || 22,
        originGroup: parts[3] || cityName
      });
    }
    if (items.length === 0) return;
    await onImportOlts(items);
    setBulkCsv('');
    setImportMsg(`${items.length} OLTs importadas/atualizadas!`);
    setTimeout(() => setImportMsg(null), 2500);
  };

  const hasUnsavedChanges =
    cityName !== (config.cityName || 'Rede Unificada') ||
    Number(pingIntervalSec) !== config.pingIntervalSec ||
    Number(autoRefreshMin) !== (config.autoRefreshMin ?? 5) ||
    Number(idleTimeoutMin) !== (config.idleTimeoutMin ?? 30) ||
    Number(unconfRefreshSec) !== (config.unconfRefreshSec ?? 180) ||
    snmpEnabled !== (config.snmpEnabled !== false) ||
    Number(snmpPollSec) !== (config.snmpPollSec ?? 45) ||
    sharedCacheDir !== (config.sharedCacheDir || '') ||
    primaryServerUrl !== (config.cluster?.primaryServerUrl || '') ||
    adminUrl !== (config.cluster?.adminUrl || '') ||
    adminHost !== (config.cluster?.adminHost || '') ||
    adminIp !== (config.cluster?.adminIp || '') ||
    adminMac !== (config.cluster?.adminMac || '') ||
    customRepoUrl !== (config.releaseRepo?.customRepoUrl || '') ||
    Number(retentionDays) !== (config.audit?.retentionDays ?? 30) ||
    Number(sessionIdleMin) !== (config.audit?.sessionIdleMin ?? 480) ||
    blockUniversalAsOperator !== (config.audit?.blockUniversalAsOperator !== false) ||
    defaultProfile !== (config.accessControl?.defaultProfile || 'operator') ||
    whitelistMode !== Boolean(config.accessControl?.whitelistMode) ||
    operatorProfilesText !==
      Object.entries(config.accessControl?.userProfiles || config.accessControl?.operatorProfiles || {})
        .map(([u, p]) => `${u}=${p}`)
        .join('\n') ||
    alarmsEnabled !== Boolean(config.alarms?.enabled) ||
    oltDownAlert !== (config.alarms?.oltDownAlert !== false) ||
    Number(ponMassDropThreshold) !== (config.alarms?.ponMassDropThreshold ?? 5) ||
    Number(criticalRxDbm) !== (config.alarms?.criticalRxDbm ?? -27) ||
    telegramChatId !== (config.alarms?.telegramChatId || '') ||
    backupScheduleEnabled !== Boolean(config.backupSchedule?.enabled) ||
    Number(backupIntervalHours) !== (config.backupSchedule?.intervalHours ?? 24) ||
    Number(backupMaxRetain) !== (config.backupSchedule?.maxRetain ?? 15) ||
    universalUsername.trim() !== (config.universalUsername || '').trim() ||
    Boolean(
      universalPassword ||
        releasePortalPassword.trim() ||
        snmpCommunity.trim() ||
        telegramBotToken.trim() ||
        webhookUrl.trim() ||
        ovUser !== ovUserBaseline ||
        ovPass ||
        ovSnmpComm.trim() ||
        bulkCsv.trim()
    );

  const hasNocAlarmChanges =
    alarmsEnabled !== Boolean(config.alarms?.enabled) ||
    oltDownAlert !== (config.alarms?.oltDownAlert !== false) ||
    Number(ponMassDropThreshold) !== (config.alarms?.ponMassDropThreshold ?? 5) ||
    Number(criticalRxDbm) !== (config.alarms?.criticalRxDbm ?? -27) ||
    telegramChatId !== (config.alarms?.telegramChatId || '') ||
    Boolean(telegramBotToken.trim() || webhookUrl.trim());

  const handleSaveNocAlarms = async (e: React.FormEvent) => {
    e.preventDefault();
    setNocAlarmsSaving(true);
    try {
      await onSaveConfig({
        alarms: {
          enabled: alarmsEnabled,
          oltDownAlert,
          ponMassDropThreshold: Number(ponMassDropThreshold),
          criticalRxDbm: Number(criticalRxDbm),
          telegramChatId: telegramChatId.trim(),
          ...(telegramBotToken.trim() ? { telegramBotToken: telegramBotToken.trim() } : {}),
          ...(webhookUrl.trim() ? { webhookUrl: webhookUrl.trim() } : {})
        }
      });
      setTelegramBotToken('');
      setWebhookUrl('');
      setSavedGeneral(true);
      setTimeout(() => setSavedGeneral(false), 2000);
    } finally {
      setNocAlarmsSaving(false);
    }
  };

  useEffect(() => {
    onDirtyChange?.(
      canManageServerSettings
        ? hasUnsavedChanges
        : canManageOperationalSettings
        ? hasNocAlarmChanges
        : false
    );
    return () => onDirtyChange?.(false);
  }, [canManageServerSettings, canManageOperationalSettings, hasUnsavedChanges, hasNocAlarmChanges, onDirtyChange]);

  const activeProfileLabel =
    operator?.profile === 'admin'
      ? 'Admin'
      : operator?.profile === 'noc'
      ? 'NOC'
      : operator?.profile === 'readonly'
      ? 'Somente Leitura (RO)'
      : operator?.profile === 'field_tech'
      ? 'Técnico de Campo'
      : 'Operador (Comum)';

  return (
    <div className="h-full overflow-y-auto bg-black p-4 space-y-4">
      {!canManageServerSettings ? (
        <>
        <div className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-200">
              <ShieldCheck className="w-4 h-4 text-sky-400" />
              <span>
                {isWebConsole
                  ? `Console Web (${activeProfileLabel}) — Preferências & Operação`
                  : `Estação Cliente (${activeProfileLabel}) — Preferências Locais & Atualizações`}
              </span>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded border border-sky-500/35 bg-sky-500/10 text-sky-300">
              Conectado a: {serverInfo?.hostname || window.location.hostname} (v{serverInfo?.version || '3.9.5'})
            </span>
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            {canManageOperationalSettings
              ? 'Perfil NOC ativo: você pode editar padrões de provisionamento (Presets) e configurações operacionais de alarmes diretamente aqui. Configurações de OLTs, conta SSH do Servidor, usuários e Chaves de API (/api/v1/*) permanecem restritas ao perfil Admin.'
              : 'As configurações globais de OLTs, conta SSH do Servidor, retenção de auditoria e controle de sessões são administradas centralmente pelo Administrador. Nesta sessão ficam disponíveis suas preferências locais de tema visual, inspetor e ações operacionais permitidas ao seu perfil.'}
          </p>
          <div className="pnm-toolbar pt-1">
            <button
              type="button"
              onClick={() => {
                if (window.pywebview?.api?.open_downloads_portal) {
                  void window.pywebview.api.open_downloads_portal();
                } else {
                  window.open('/downloads', '_blank');
                }
              }}
              className="pnm-ctrl-sm bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200"
            >
              <Download className="w-3.5 h-3.5 text-amber-400" />
              <span>Abrir Portal de Downloads (/downloads)</span>
            </button>
            {window.pywebview?.api?.check_for_updates && (
              <button
                type="button"
                disabled={checkingUpdates}
                onClick={async () => {
                  setCheckingUpdates(true);
                  setUpdateCheckMsg(null);
                  try {
                    const st = await window.pywebview?.api?.check_for_updates?.('');
                    if (st) {
                      window.dispatchEvent(new CustomEvent('parksnm-update-state', { detail: st }));
                    }
                    if (st?.status === 'available') {
                      setUpdateCheckMsg(`Nova versão disponível: v${st.latestVersion}`);
                    } else if (st?.status === 'up_to_date') {
                      setUpdateCheckMsg(`Aplicativo atualizado (v${st.currentVersion}).`);
                    } else {
                      setUpdateCheckMsg('Nenhum repositório alcançável no momento.');
                    }
                  } finally {
                    setCheckingUpdates(false);
                  }
                }}
                className="pnm-ctrl-sm bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 disabled:opacity-50"
              >
                {checkingUpdates ? 'Verificando...' : 'Verificar Atualizações Agora'}
              </button>
            )}
            {updateCheckMsg && <span className="text-[11px] text-zinc-300 font-mono">{updateCheckMsg}</span>}
          </div>
        </div>
        {canManageOperationalSettings && (
          <>
            <form
              onSubmit={handleSaveNocAlarms}
              className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-200">
                  <Radio className="w-4 h-4 text-rose-400" />
                  <span>Alarmes Ativos (Telegram / Webhook) — Operação NOC</span>
                </div>
                <button
                  type="submit"
                  disabled={nocAlarmsSaving}
                  className="pnm-ctrl-sm bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50"
                >
                  {savedGeneral ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
                  <span>{savedGeneral ? 'Salvo' : nocAlarmsSaving ? 'Salvando...' : 'Salvar Alarmes'}</span>
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-[11px]">
                <label className="flex items-center gap-1.5 text-zinc-300">
                  <input type="checkbox" checked={alarmsEnabled} onChange={(e) => setAlarmsEnabled(e.target.checked)} />
                  <span>Alarmes ativos</span>
                </label>
                <label className="flex items-center gap-1.5 text-zinc-300">
                  <input type="checkbox" checked={oltDownAlert} onChange={(e) => setOltDownAlert(e.target.checked)} />
                  <span>Alertar OLT Offline</span>
                </label>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div>
                  <label className="text-[10px] text-zinc-400">Queda PON (ONUs)</label>
                  <input
                    type="number"
                    min={2}
                    max={128}
                    value={ponMassDropThreshold}
                    onChange={(e) => setPonMassDropThreshold(Number(e.target.value))}
                    className="w-full bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-xs text-zinc-100"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-400">RX Crítico (dBm)</label>
                  <input
                    type="number"
                    step="0.5"
                    max={-15}
                    min={-35}
                    value={criticalRxDbm}
                    onChange={(e) => setCriticalRxDbm(Number(e.target.value))}
                    className="w-full bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-xs text-zinc-100"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-400">Telegram Bot Token</label>
                  <input
                    type="password"
                    value={telegramBotToken}
                    onChange={(e) => setTelegramBotToken(e.target.value)}
                    placeholder={config.alarms?.hasTelegramBotToken ? '••••••' : 'Opcional'}
                    className="w-full bg-black border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-400">Telegram Chat ID</label>
                  <input
                    type="text"
                    value={telegramChatId}
                    onChange={(e) => setTelegramChatId(e.target.value)}
                    placeholder="Chat ID"
                    className="w-full bg-black border border-zinc-800 rounded px-2 py-1 font-mono text-xs text-zinc-100"
                  />
                </div>
              </div>
              <input
                type="password"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder={config.alarms?.hasWebhookUrl ? 'Webhook HTTPS: ••••••' : 'URL Webhook HTTP(S) (opcional)'}
                className="w-full bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-zinc-100"
              />
            </form>
            <PresetsBulkManager
              presets={config.presets || []}
              presetsCustomized={config.presetsCustomized}
              onPresetsChanged={onPresetsChanged || (() => {})}
            />
          </>
        )}
        </>
      ) : (
        <>
          {hasUnsavedChanges && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-amber-500/45 bg-amber-950/30">
          <DirtyBadge
            show={hasUnsavedChanges}
            label="Configurações alteradas — clique em Salvar para aplicar"
          />
          <span className="text-[11px] text-amber-200/80 hidden sm:inline">
            Mudanças não salvas serão avisadas caso tente fechar esta aba.
          </span>
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Universal Settings & Credentials */}
        <form
          onSubmit={handleSaveGeneral}
          className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">
              <Users className="w-4 h-4 text-zinc-400" />
              <span>Rede Unificada & Credencial Universal</span>
            </div>
            <button
              type="button"
              onClick={onOpenFirstBoot}
              className="px-2.5 py-1 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300 flex items-center gap-1"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" /> Assistente Inicial / Cofre AES-256
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-zinc-400">Nome da Cidade / Rede</label>
              <input
                type="text"
                value={cityName}
                onChange={(e) => setCityName(e.target.value)}
                className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-100"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-zinc-400">Intervalo Ping Passivo (s)</label>
              <input
                type="number"
                min={15}
                max={300}
                value={pingIntervalSec}
                onChange={(e) => setPingIntervalSec(Number(e.target.value))}
                className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-100"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-zinc-400">Atualização Automática (min)</label>
              <select
                value={autoRefreshMin}
                onChange={(e) => setAutoRefreshMin(Number(e.target.value))}
                className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-100"
              >
                <option value={3}>A cada 3 minutos</option>
                <option value={5}>A cada 5 minutos (Padrão)</option>
                <option value={10}>A cada 10 minutos</option>
                <option value={15}>A cada 15 minutos</option>
                <option value={30}>A cada 30 minutos</option>
                <option value={0}>Desativada (manual)</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-zinc-400">Repouso por Inatividade (min)</label>
              <select
                value={idleTimeoutMin}
                onChange={(e) => setIdleTimeoutMin(Number(e.target.value))}
                className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-100"
              >
                <option value={10}>10 minutos</option>
                <option value={15}>15 minutos</option>
                <option value={30}>30 minutos (Padrão)</option>
                <option value={60}>60 minutos</option>
                <option value={0}>Desativado</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-zinc-400">
                <InfoTip term="atualização automática">
                  <span>Atualização Desprov. (s)</span>
                </InfoTip>
              </label>
              <select
                value={unconfRefreshSec}
                onChange={(e) => setUnconfRefreshSec(Number(e.target.value))}
                className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-100"
              >
                <option value={60}>60 segundos</option>
                <option value={180}>180 segundos (Padrão)</option>
                <option value={300}>5 minutos</option>
                <option value={600}>10 minutos</option>
                <option value={0}>Desativada</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-zinc-400">
                <InfoTip term="snmp">
                  <span>Intervalo SNMP (s)</span>
                </InfoTip>
              </label>
              <input
                type="number"
                min={15}
                max={600}
                value={snmpPollSec}
                onChange={(e) => setSnmpPollSec(Number(e.target.value))}
                className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-100"
              />
            </div>
          </div>

          {/* SNMP Telemetry Box */}
          <div className="p-3 rounded-lg bg-black border border-zinc-800/80 space-y-2.5">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <label className="flex items-center gap-2 text-xs font-medium text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={snmpEnabled}
                  onChange={(e) => setSnmpEnabled(e.target.checked)}
                />
                <Wifi className="w-3.5 h-3.5 text-sky-400" />
                <InfoTip term="snmp">
                  <span>Coleta Rápida via SNMP (UDP/161)</span>
                </InfoTip>
              </label>
              {config.hasSnmpCommunity && (
                <span className="text-[10px] text-emerald-400 font-mono">Comunidade RO salva (AES-256)</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                value={snmpCommunity}
                onChange={(e) => setSnmpCommunity(e.target.value)}
                placeholder={config.hasSnmpCommunity ? '•••••••• (manter comunidade RO)' : 'Comunidade SNMP RO (opcional)'}
                className="flex-1 min-w-[180px] bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-zinc-100 font-mono"
              />
              {config.hasSnmpCommunity && (
                <button
                  type="button"
                  onClick={() => onSaveConfig({ clearSnmpCommunity: true })}
                  className="px-2.5 py-1.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-400"
                >
                  Limpar
                </button>
              )}
              <button
                type="button"
                disabled={snmpBusy !== null}
                onClick={handleAutodetectSnmp}
                className="px-2.5 py-1.5 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-[11px] text-sky-300 font-medium inline-flex items-center gap-1 disabled:opacity-50"
              >
                {snmpBusy === 'detect' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Radio className="w-3 h-3" />}
                <span>Detectar SNMP</span>
              </button>
              <button
                type="button"
                disabled={snmpBusy !== null}
                onClick={handleTestSnmp}
                className="px-2.5 py-1.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 inline-flex items-center gap-1 disabled:opacity-50"
              >
                {snmpBusy === 'test' && <Loader2 className="w-3 h-3 animate-spin" />}
                <span>Testar SNMP</span>
              </button>
            </div>
            {snmpMsg && <div className="text-[11px] text-sky-300">{snmpMsg}</div>}
            {snmpResults && snmpResults.length > 0 && (
              <div className="max-h-28 overflow-y-auto border border-zinc-800 rounded p-2 grid grid-cols-2 sm:grid-cols-3 gap-1.5 font-mono text-[10px]">
                {snmpResults.map((r) => (
                  <div
                    key={r.oltId}
                    className={`px-2 py-1 rounded border flex items-center justify-between gap-1 ${
                      r.ok
                        ? 'bg-emerald-950/25 border-emerald-500/30 text-emerald-300'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                    }`}
                  >
                    <span className="truncate font-semibold">{r.oltName}</span>
                    <span>{r.ok ? `${r.latencyMs ?? 1}ms${r.usedOverride ? '*' : ''}` : 'SSH CLI'}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1">
            <label className="text-xs text-zinc-400">Cache Compartilhado na Rede (Opcional)</label>
            <input
              type="text"
              value={sharedCacheDir}
              onChange={(e) => setSharedCacheDir(e.target.value)}
              placeholder="\\SERVIDOR\ParksNM-Cache"
              className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-1.5 font-mono text-xs text-zinc-100"
            />
            <p className="text-[11px] text-zinc-500">
              Opcional: se vários PCs apontarem a mesma pasta de rede, os dados carregados por um são reaproveitados automaticamente pelos demais.
            </p>
          </div>

          <div className="p-3 rounded-lg bg-black border border-zinc-800/80 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-medium text-zinc-200 flex items-center gap-1.5">
                <ServerCog className="w-3.5 h-3.5 text-sky-400" /> Cluster &amp; Failover (Servidor → Admin → Backup)
              </span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-zinc-800 bg-[#09090b] text-zinc-300">
                Perfil:{' '}
                {serverInfo?.pollingProfile === 'server'
                  ? 'Servidor Dedicado — Cache Compartilhado'
                  : serverInfo?.pollingProfile === 'backup'
                  ? 'Backup — Sob Demanda (1 OLT/PON)'
                  : 'Admin — Failover LAN'}
              </span>
            </div>
            <p className="text-[11px] text-zinc-500">
              Define o endereço do Servidor principal e os dados do PC Admin para failover automático dos Clientes (e volta automática quando o Servidor retornar).
            </p>
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">URL Servidor Principal (opcional se na mesma LAN)</label>
              <input
                type="text"
                value={primaryServerUrl}
                onChange={(e) => setPrimaryServerUrl(e.target.value)}
                placeholder="http://10.1.0.50:18200"
                className="w-full bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-xs text-zinc-100"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">URL Failover Admin</label>
                <input
                  type="text"
                  value={adminUrl}
                  onChange={(e) => setAdminUrl(e.target.value)}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">Hostname Admin</label>
                <input
                  type="text"
                  value={adminHost}
                  onChange={(e) => setAdminHost(e.target.value)}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">IP LAN Admin</label>
                <input
                  type="text"
                  value={adminIp}
                  onChange={(e) => setAdminIp(e.target.value)}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">MAC Address Admin</label>
                <input
                  type="text"
                  value={adminMac}
                  onChange={(e) => setAdminMac(e.target.value)}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-black border border-zinc-800/80 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-medium text-zinc-200 flex items-center gap-1.5">
                <Download className="w-3.5 h-3.5 text-amber-400" /> Repositório Web &amp; Atualizações
              </span>
              <button
                type="button"
                onClick={() => {
                  if (window.pywebview?.api?.open_downloads_portal) {
                    void window.pywebview.api.open_downloads_portal();
                  } else {
                    window.open('/downloads', '_blank');
                  }
                }}
                className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200"
              >
                Abrir Portal Web (/downloads)
              </button>
            </div>
            <p className="text-[11px] text-zinc-500">
              Link público para Clientes:{' '}
              <span className="font-mono text-zinc-300">
                {serverInfo?.primaryServerActiveUrl
                  ? `${serverInfo.primaryServerActiveUrl}/downloads`
                  : serverInfo?.ips?.[0]
                  ? `http://${serverInfo.ips[0]}:${serverInfo.port || 18200}/downloads`
                  : `${window.location.origin}/downloads`}
              </span>{' '}
              (fallback Admin: <span className="font-mono text-zinc-300">{config.cluster?.adminUrl ? `${config.cluster.adminUrl}/downloads` : 'espelho Admin pareado'}</span>).
            </p>
            {serverInfo?.role === 'admin' && serverInfo?.repoDisabledByPrimaryServer && (
              <div className="px-2.5 py-2 rounded border border-amber-500/40 bg-amber-950/30 text-[11px] text-amber-200">
                Repositório <code>/downloads</code> local do Admin desativado automaticamente porque o Servidor Principal ({serverInfo.primaryServerActiveUrl || 'LAN'}) está ativo. Ele reativa automaticamente caso o Servidor saia do ar.
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">Senha Portal (Server &amp; Admin)</label>
                <input
                  type="password"
                  value={releasePortalPassword}
                  onChange={(e) => setReleasePortalPassword(e.target.value)}
                  placeholder={config.releaseRepo?.hasCustomPassword ? '•••••••• (manter customizada)' : 'Definir/alterar senha do Portal /downloads'}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-zinc-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">URL Repositório Customizada (opcional)</label>
                <input
                  type="text"
                  value={customRepoUrl}
                  onChange={(e) => setCustomRepoUrl(e.target.value)}
                  placeholder="http://<IP-SERVIDOR>:18200"
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
            </div>
            {window.pywebview?.api?.check_for_updates && (
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  disabled={checkingUpdates}
                  onClick={async () => {
                    setCheckingUpdates(true);
                    setUpdateCheckMsg(null);
                    try {
                      const st = await window.pywebview?.api?.check_for_updates?.(customRepoUrl.trim());
                      if (st) {
                        window.dispatchEvent(new CustomEvent('parksnm-update-state', { detail: st }));
                      }
                      if (st?.status === 'available') {
                        setUpdateCheckMsg(`Nova versão disponível: v${st.latestVersion}`);
                      } else if (st?.status === 'up_to_date') {
                        setUpdateCheckMsg(`Aplicativo atualizado (v${st.currentVersion}).`);
                      } else {
                        setUpdateCheckMsg('Nenhum repositório alcançável no momento.');
                      }
                    } finally {
                      setCheckingUpdates(false);
                    }
                  }}
                  className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 disabled:opacity-50"
                >
                  {checkingUpdates ? 'Verificando...' : 'Verificar Atualizações Agora'}
                </button>
                {updateCheckMsg && <span className="text-[11px] text-zinc-300 font-mono">{updateCheckMsg}</span>}
              </div>
            )}
          </div>

          <div className="p-3 rounded-lg bg-black border border-zinc-800/80 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-zinc-200 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-amber-400" /> Auditoria &amp; Retenção de Logs
              </span>
            </div>
            <p className="text-[11px] text-zinc-500">
              Define por quantos dias os logs de auditoria por usuário permanecem gravados no servidor antes da expiração automática e o tempo de sessão SSH pessoal.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">Expiração / Retenção no Servidor (dias: 7–365)</label>
                <input
                  type="number"
                  min={7}
                  max={365}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value))}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">Inatividade da Sessão Pessoal (min: 15–1440)</label>
                <input
                  type="number"
                  min={15}
                  max={1440}
                  value={sessionIdleMin}
                  onChange={(e) => setSessionIdleMin(Number(e.target.value))}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={blockUniversalAsOperator}
                onChange={(e) => setBlockUniversalAsOperator(e.target.checked)}
              />
              <span>Bloquear login usando a conta SSH padrão do servidor (exige usuário SSH individual)</span>
            </label>
          </div>

          {/* Controle de Acesso (Perfis) & Canário / Rollback */}
          <div className="p-3 rounded-lg bg-black border border-zinc-800/80 space-y-2.5">
            <div className="text-xs font-medium text-zinc-200 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-sky-400" /> Perfis de Acesso &amp; Distribuição de Versão
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">Perfil Padrão para Operadores</label>
                <select
                  value={defaultProfile}
                  onChange={(e) => setDefaultProfile(e.target.value as OperatorProfileName)}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-zinc-100"
                >
                  <option value="operator">Usuário Comum / Operador Padrão (Rotina Segura)</option>
                  <option value="noc">NOC (Operação Avançada/CLI/Manutenção — Sem Failover)</option>
                  <option value="field_tech">Técnico de Campo (Somente Leitura — bloqueia escrita)</option>
                  <option value="readonly">Somente Leitura (Bloqueia alterações e CLI)</option>
                  <option value="admin">Administrador Completo</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">Perfis por Usuário (usuario=perfil, 1 por linha)</label>
                <textarea
                  rows={2}
                  value={operatorProfilesText}
                  onChange={(e) => setOperatorProfilesText(e.target.value)}
                  placeholder="joao=readonly&#10;maria=operator"
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-100"
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-[11px] text-zinc-300 pt-1">
              <input
                type="checkbox"
                checked={whitelistMode}
                onChange={(e) => setWhitelistMode(e.target.checked)}
              />
              <span>Modo Whitelist Estrito (permitir login apenas para usuários marcados como Whitelisted ou Admin)</span>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-2 border-t border-zinc-900 text-[10px]">
              <div className="p-2 rounded bg-[#09090b] border border-zinc-800/80">
                <div className="font-semibold text-zinc-200">Comum (operator/ro)</div>
                <div className="text-zinc-500 mt-0.5">Rotina segura diária. Sem CLI/SSH avançado, sem migração, sem servidor.</div>
              </div>
              <div className="p-2 rounded bg-emerald-950/15 border border-emerald-800/50">
                <div className="font-semibold text-emerald-300">NOC (Manual)</div>
                <div className="text-zinc-400 mt-0.5">Migração, SSH, reparos, backups/restauração e Cluster. Nunca assume failover local.</div>
              </div>
              <div className="p-2 rounded bg-amber-950/15 border border-amber-800/50">
                <div className="font-semibold text-amber-300">Admin (Incondicional)</div>
                <div className="text-zinc-400 mt-0.5">100% operacional + gestão RBAC/servidor mesmo conectado remotamente.</div>
              </div>
              <div className="p-2 rounded bg-sky-950/15 border border-sky-800/50">
                <div className="font-semibold text-sky-300">Servidor (Autônomo)</div>
                <div className="text-zinc-400 mt-0.5">Gestão local completa via UI ou SSH headless (parksnm-ctl).</div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-zinc-900">
              <div className="flex items-center gap-2">
                <label className="text-[11px] text-zinc-400 whitespace-nowrap">Canário %:</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={rolloutPercent}
                  onChange={(e) => setRolloutPercent(Number(e.target.value))}
                  className="w-20 bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-xs text-zinc-100"
                />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.setReleaseRollout({ rolloutPercent });
                      setRolloutMsg(`Canário ajustado para ${rolloutPercent}% das estações.`);
                    } catch (err) {
                      setRolloutMsg(err instanceof Error ? err.message : 'Erro ao atualizar canário.');
                    }
                  }}
                  className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200"
                >
                  Aplicar Canário
                </button>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={rollbackVersion}
                  onChange={(e) => setRollbackVersion(e.target.value)}
                  placeholder="Rollback (ex: 3.4.0)"
                  className="flex-1 bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-xs text-zinc-100"
                />
                <button
                  type="button"
                  onClick={async () => {
                    if (!rollbackVersion.trim()) return;
                    try {
                      const r = await api.rollbackRelease(rollbackVersion.trim());
                      setRolloutMsg(`Versão v${r.version} restaurada no repositório ativo.`);
                    } catch (err) {
                      setRolloutMsg(err instanceof Error ? err.message : 'Falha no rollback.');
                    }
                  }}
                  className="px-2 py-1 rounded bg-amber-950/40 hover:bg-amber-900/40 border border-amber-700/60 text-[11px] text-amber-200"
                >
                  Rollback
                </button>
              </div>
            </div>
            {rolloutMsg && <div className="text-[11px] font-mono text-emerald-300">{rolloutMsg}</div>}
          </div>

          {/* Chaves de API Pública (/api/v1/*) */}
          <div className="p-3 rounded-lg bg-black border border-zinc-800/80 space-y-2.5">
            <div className="text-xs font-medium text-zinc-200 flex items-center justify-between gap-2 flex-wrap">
              <span className="flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-cyan-400" /> Chaves de API Pública (<span className="font-mono text-cyan-300">/api/v1/*</span>)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void copyTextToClipboard(`${window.location.origin}/api/v1/openapi.json`)}
                  className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-300"
                >
                  Copiar URL OpenAPI
                </button>
                <button
                  type="button"
                  onClick={() => void loadApiKeys()}
                  disabled={apiKeyBusy}
                  className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-cyan-300"
                >
                  {apiKeyBusy ? 'Carregando...' : apiKeysLoaded ? 'Atualizar Chaves' : 'Carregar Chaves'}
                </button>
              </div>
            </div>
            <div className="text-[10px] text-zinc-500">
              Chaves <span className="font-mono text-zinc-300">pnm_ro_*</span> e <span className="font-mono text-zinc-300">pnm_rw_*</span> ficam isoladas em <span className="font-mono text-zinc-300">/api/v1/*</span> (bloqueio HTTP 403 em SSH/CLI livre e rotas administrativas). Somente hash SHA-256 é armazenado.
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={apiKeyName}
                onChange={(e) => setApiKeyName(e.target.value)}
                placeholder="Nome (ex: Grafana, Zabbix, Bot)"
                className="sm:col-span-2 bg-[#09090b] border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100"
              />
              <div className="flex items-center gap-1.5">
                <label className="text-[10px] text-zinc-400 whitespace-nowrap">RPM:</label>
                <input
                  type="number"
                  min={10}
                  max={2000}
                  value={apiKeyRpm}
                  onChange={(e) => setApiKeyRpm(Number(e.target.value) || 120)}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-xs text-zinc-100"
                />
              </div>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
              <span className="text-zinc-500">Presets:</span>
              <button
                type="button"
                onClick={() => setApiKeyScopes(['read:inventory', 'read:telemetry', 'read:alerts', 'read:findings', 'read:annotations'])}
                className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200"
              >
                Leitura Completa
              </button>
              <button
                type="button"
                onClick={() => setApiKeyScopes(['read:inventory', 'read:telemetry', 'read:alerts', 'read:findings', 'write:alerts'])}
                className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-amber-200"
              >
                NOC / Alertas
              </button>
              <button
                type="button"
                onClick={() => setApiKeyScopes([...ALL_API_SCOPES])}
                className="px-2 py-0.5 rounded bg-rose-950/40 hover:bg-rose-900/40 border border-rose-700/60 text-rose-200"
              >
                Integração Total (+ONU)
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {ALL_API_SCOPES.map((sc) => {
                const active = apiKeyScopes.includes(sc);
                const isWrite = sc.startsWith('write:');
                return (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => toggleApiScope(sc)}
                    className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${
                      active
                        ? isWrite
                          ? 'bg-rose-950/60 border-rose-500/60 text-rose-200'
                          : 'bg-cyan-950/60 border-cyan-500/60 text-cyan-200'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    {sc}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={apiKeyBusy || !apiKeyName.trim() || apiKeyScopes.length === 0}
                onClick={async () => {
                  setApiKeyBusy(true);
                  setApiKeyCreatedPlain(null);
                  try {
                    const out = await api.createApiKey({
                      name: apiKeyName.trim(),
                      scopes: apiKeyScopes,
                      rateLimitRpm: apiKeyRpm
                    });
                    if (out?.ok && out.plainKey) {
                      setApiKeyCreatedPlain(out.plainKey);
                      setApiKeyName('');
                      setApiKeyMsg(`Chave "${out.item.name}" criada com sucesso. Copie agora — não será exibida novamente.`);
                      await loadApiKeys();
                    }
                  } catch (err) {
                    setApiKeyMsg(err instanceof Error ? err.message : 'Erro ao criar chave.');
                  } finally {
                    setApiKeyBusy(false);
                  }
                }}
                className="px-3 py-1 rounded bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-black font-semibold text-xs"
              >
                Gerar Nova Chave
              </button>
              {apiKeyMsg && <span className="text-[10px] font-mono text-amber-300">{apiKeyMsg}</span>}
            </div>
            {apiKeyCreatedPlain && (
              <div className="p-2.5 rounded bg-emerald-950/30 border border-emerald-500/50 space-y-1.5">
                <div className="text-[10px] text-emerald-300 font-semibold">Nova chave (exibida uma única vez):</div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 px-2 py-1 rounded bg-black border border-emerald-800/60 font-mono text-[11px] text-emerald-200 break-all">
                    {apiKeyCreatedPlain}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyTextToClipboard(apiKeyCreatedPlain)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-black text-[11px] font-semibold whitespace-nowrap"
                  >
                    <Copy className="w-3 h-3" /> Copiar
                  </button>
                </div>
              </div>
            )}
            {apiKeys.length > 0 && (
              <div className="max-h-56 overflow-auto rounded border border-zinc-800/80 divide-y divide-zinc-800/70">
                {apiKeys.map((k) => {
                  const revoked = Boolean(k.revokedAt);
                  return (
                    <div key={k.id} className="p-2 flex items-center justify-between gap-2 text-[10px] bg-[#09090b]">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-zinc-100">{k.name}</span>
                          <code className="px-1 rounded bg-zinc-900 border border-zinc-800 font-mono text-zinc-300">{k.keyPrefix}...</code>
                          <span className="font-mono text-zinc-500">{k.rateLimitRpm} rpm</span>
                          {revoked ? (
                            <span className="px-1 rounded bg-rose-950/60 border border-rose-700/50 text-rose-300">Revogada</span>
                          ) : (
                            <span className="px-1 rounded bg-emerald-950/50 border border-emerald-700/50 text-emerald-300">Ativa</span>
                          )}
                        </div>
                        <div className="font-mono text-zinc-500 truncate">{k.scopes.join(', ')}</div>
                      </div>
                      {!revoked && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.revokeApiKey(k.id);
                              await loadApiKeys();
                            } catch (err) {
                              setApiKeyMsg(err instanceof Error ? err.message : 'Erro ao revogar chave.');
                            }
                          }}
                          className="px-2 py-0.5 rounded bg-rose-950/50 hover:bg-rose-900/60 border border-rose-700/60 text-rose-200 whitespace-nowrap"
                        >
                          Revogar
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Alarmes & Backup Automático Running-Config */}
          <div className="p-3 rounded-lg bg-black border border-zinc-800/80 space-y-2.5">
            <div className="text-xs font-medium text-zinc-200 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5 text-rose-400" /> Alarmes Ativos (Telegram / Webhook) &amp; Backup OLT
              </span>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const r = await api.getConfigBackups();
                    setConfigBackups(r.backups || []);
                  } catch {}
                }}
                className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[10px] text-zinc-300"
              >
                Snapshots config ({configBackups.length})
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
              <label className="flex items-center gap-1.5 text-zinc-300">
                <input type="checkbox" checked={alarmsEnabled} onChange={(e) => setAlarmsEnabled(e.target.checked)} />
                <span>Alarmes ativos</span>
              </label>
              <label className="flex items-center gap-1.5 text-zinc-300">
                <input type="checkbox" checked={oltDownAlert} onChange={(e) => setOltDownAlert(e.target.checked)} />
                <span>Alertar OLT Offline</span>
              </label>
              <label className="flex items-center gap-1.5 text-zinc-300">
                <input
                  type="checkbox"
                  checked={backupScheduleEnabled}
                  onChange={(e) => setBackupScheduleEnabled(e.target.checked)}
                />
                <span>Backup auto OLT</span>
              </label>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div>
                <label className="text-[10px] text-zinc-400">Queda PON (ONUs)</label>
                <input
                  type="number"
                  min={2}
                  max={128}
                  value={ponMassDropThreshold}
                  onChange={(e) => setPonMassDropThreshold(Number(e.target.value))}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-xs text-zinc-100"
                />
              </div>
              <div>
                <label className="text-[10px] text-zinc-400">RX Crítico (dBm)</label>
                <input
                  type="number"
                  step="0.5"
                  max={-15}
                  min={-35}
                  value={criticalRxDbm}
                  onChange={(e) => setCriticalRxDbm(Number(e.target.value))}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-xs text-zinc-100"
                />
              </div>
              <div>
                <label className="text-[10px] text-zinc-400">Intervalo Backup (h)</label>
                <input
                  type="number"
                  min={1}
                  max={168}
                  value={backupIntervalHours}
                  onChange={(e) => setBackupIntervalHours(Number(e.target.value))}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-xs text-zinc-100"
                />
              </div>
              <div>
                <label className="text-[10px] text-zinc-400">Retenção Backups</label>
                <input
                  type="number"
                  min={3}
                  max={100}
                  value={backupMaxRetain}
                  onChange={(e) => setBackupMaxRetain(Number(e.target.value))}
                  className="w-full bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-xs text-zinc-100"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="password"
                value={telegramBotToken}
                onChange={(e) => setTelegramBotToken(e.target.value)}
                placeholder={config.alarms?.hasTelegramBotToken ? 'Token Bot Telegram: ••••••' : 'Token Bot Telegram (opcional)'}
                className="bg-[#09090b] border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100"
              />
              <input
                type="text"
                value={telegramChatId}
                onChange={(e) => setTelegramChatId(e.target.value)}
                placeholder="Telegram Chat ID"
                className="bg-[#09090b] border border-zinc-800 rounded px-2 py-1 font-mono text-xs text-zinc-100"
              />
              <input
                type="password"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder={config.alarms?.hasWebhookUrl ? 'Webhook HTTPS: ••••••' : 'URL Webhook HTTP(S) (opcional)'}
                className="bg-[#09090b] border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100"
              />
            </div>
            {configBackups.length > 0 && (
              <div className="text-[10px] font-mono text-zinc-400 max-h-16 overflow-y-auto">
                Últimos snapshots config.json: {configBackups.slice(0, 4).map((b) => b.filename).join(', ')}
              </div>
            )}
          </div>

          <div className="p-3 rounded-lg bg-black border border-zinc-800/80 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-zinc-200 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-zinc-400" /> Conta SSH Dedicada do Servidor (Coleta Passiva Somente-Leitura)
              </span>
              {config.universalUsername && config.hasUniversalPassword ? (
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-emerald-400 font-mono">
                    Ativa: {config.universalUsername} (AES-256)
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleClearServerAccount()}
                    className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-rose-950/50 border border-zinc-700 hover:border-rose-700/60 text-[10px] text-zinc-300 hover:text-rose-200 transition"
                  >
                    Limpar / Deixar em Branco
                  </button>
                </div>
              ) : (
                <span className="text-[10px] text-amber-300 font-mono">Em branco (aguardando criação)</span>
              )}
            </div>
            <p className="text-[11px] text-zinc-500">
              Separada da sua conta pessoal. Enquanto permanecer em branco, a coleta automática SSH do servidor aguarda cadastro, mas Ping/SNMP e todas as consultas e comandos funcionam normalmente com a sua sessão SSH pessoal.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={universalUsername}
                onChange={(e) => setUniversalUsername(e.target.value)}
                placeholder="Ex: parksnm-srv (deixe em branco se ainda não criou)"
                className="bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-zinc-100"
              />
              <input
                type="password"
                value={universalPassword}
                onChange={(e) => setUniversalPassword(e.target.value)}
                placeholder={
                  config.hasUniversalPassword ? '•••••••• (manter ou limpar acima)' : 'Senha da conta dedicada do servidor'
                }
                className="bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-zinc-100"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={serverSshTestBusy || !universalUsername.trim() || !universalPassword}
                onClick={() => void handleTestServerSsh()}
                className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 disabled:opacity-50"
              >
                {serverSshTestBusy ? 'Testando SSH...' : 'Testar SSH do Servidor'}
              </button>
              {serverSshTestMsg && (
                <span
                  className={`text-[11px] font-mono ${
                    serverSshTestMsg.ok ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {serverSshTestMsg.text}
                </span>
              )}
            </div>
          </div>

          {/* Paridade Administrativa do Servidor (Snapshots Config, SQLite, Sessões e Diagnóstico SSH) */}
          <div className="p-3 rounded-lg bg-black border border-zinc-800/80 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-zinc-200 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-zinc-400" /> Controle Remoto Total do Servidor (Paridade SSH)
              </span>
              <button
                type="button"
                disabled={adminParityBusy}
                onClick={() => void refreshAdminParityState()}
                className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-300 disabled:opacity-50"
              >
                {adminParityBusy ? 'Sincronizando...' : 'Atualizar Estado'}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={adminParityBusy}
                onClick={async () => {
                  setAdminParityBusy(true);
                  setAdminParityMsg(null);
                  try {
                    const res = await api.createAdminConfigBackup('admin-ui');
                    setConfigBackups(res.backups || []);
                    setAdminParityMsg({
                      ok: true,
                      text: `Snapshot criado: ${res.backup?.filename || 'config.json'}`
                    });
                  } catch (err) {
                    setAdminParityMsg({
                      ok: false,
                      text: err instanceof Error ? err.message : 'Erro ao criar snapshot.'
                    });
                  } finally {
                    setAdminParityBusy(false);
                  }
                }}
                className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 disabled:opacity-50"
              >
                Criar Snapshot Config
              </button>
              <button
                type="button"
                disabled={adminParityBusy}
                onClick={async () => {
                  setAdminParityBusy(true);
                  setAdminParityMsg(null);
                  try {
                    const res = await api.createAdminSqliteBackup();
                    setAdminParityMsg({
                      ok: true,
                      text: `Backup SQLite gerado: ${res.filename} (${Math.round((res.sizeBytes || 0) / 1024)} KB)`
                    });
                  } catch (err) {
                    setAdminParityMsg({
                      ok: false,
                      text: err instanceof Error ? err.message : 'Erro ao gerar backup SQLite.'
                    });
                  } finally {
                    setAdminParityBusy(false);
                  }
                }}
                className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 disabled:opacity-50"
              >
                Backup SQLite
              </button>
              <button
                type="button"
                disabled={adminParityBusy}
                onClick={async () => {
                  setAdminParityBusy(true);
                  setAdminParityMsg(null);
                  try {
                    const res = await api.testAdminOltSsh({ collectSummary: false });
                    setOltSshResults(res.results || []);
                    const okCount = (res.results || []).filter((r: any) => r.ok).length;
                    setAdminParityMsg({
                      ok: okCount > 0,
                      text: `SSH somente leitura: ${okCount}/${res.results?.length || 0} OLTs OK`
                    });
                  } catch (err) {
                    setAdminParityMsg({
                      ok: false,
                      text: err instanceof Error ? err.message : 'Erro ao testar SSH nas OLTs.'
                    });
                  } finally {
                    setAdminParityBusy(false);
                  }
                }}
                className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 disabled:opacity-50"
              >
                Testar SSH OLTs (Somente Leitura)
              </button>
            </div>
            {adminParityMsg && (
              <div className={`text-[11px] font-mono ${adminParityMsg.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                {adminParityMsg.text}
              </div>
            )}
            {configBackups.length > 0 && (
              <div className="space-y-1 pt-1 border-t border-zinc-900">
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">Snapshots Restauráveis</div>
                <div className="space-y-1 max-h-24 overflow-y-auto">
                  {configBackups.slice(0, 6).map((b) => (
                    <div key={b.filename} className="flex items-center justify-between gap-2 text-[10px] font-mono text-zinc-300">
                      <span className="truncate">{b.filename}</span>
                      <button
                        type="button"
                        disabled={adminParityBusy}
                        onClick={async () => {
                          if (!window.confirm(`Restaurar configuração do snapshot ${b.filename}?`)) return;
                          setAdminParityBusy(true);
                          try {
                            const r = await api.restoreAdminConfigBackup(b.filename);
                            setAdminParityMsg({
                              ok: true,
                              text: `Configuração restaurada de ${r.restoredFrom || b.filename}.`
                            });
                            await onPresetsChanged?.();
                          } catch (err) {
                            setAdminParityMsg({
                              ok: false,
                              text: err instanceof Error ? err.message : 'Falha ao restaurar snapshot.'
                            });
                          } finally {
                            setAdminParityBusy(false);
                          }
                        }}
                        className="px-2 py-0.5 rounded bg-amber-950/40 hover:bg-amber-900/40 border border-amber-700/60 text-amber-200 shrink-0"
                      >
                        Restaurar
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
              <div className="space-y-1.5 pt-2 border-t border-zinc-900">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-400 font-semibold">
                    Registro Permanente de Usuários ({knownUsers.length}) • Sessões Ativas ({adminSessions.length})
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void fetchAndSaveToDownloads(
                        api.getAdminUsersCsvUrl(),
                        'ParksNM_Usuarios_Registrados',
                        undefined,
                        'csv'
                      )
                    }
                    className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-300 inline-flex items-center gap-1"
                  >
                    <Download className="w-3 h-3" /> Exportar Usuários (CSV)
                  </button>
                </div>
                {knownUsers.length > 0 ? (
                  <div className="border border-zinc-800/80 rounded-lg overflow-hidden bg-[#09090b] max-h-56 overflow-y-auto">
                    <table className="w-full text-left border-collapse text-[10px]">
                      <thead className="bg-black text-zinc-500 uppercase border-b border-zinc-800/80">
                        <tr>
                          <th className="py-1.5 px-2">Usuário</th>
                          <th className="py-1.5 px-2">Perfil</th>
                          <th className="py-1.5 px-2">Status</th>
                          <th className="py-1.5 px-2">Logins / IP</th>
                          <th className="py-1.5 px-2 text-right">Acesso</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-900/90">
                        {knownUsers.map((u) => {
                          const statusBadge =
                            u.accessStatus === 'whitelisted'
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                              : u.accessStatus === 'blacklisted'
                                ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                                : u.accessStatus === 'suspended'
                                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                  : 'bg-sky-500/15 border-sky-500/40 text-sky-300';
                          return (
                            <tr key={u.username} className="hover:bg-zinc-900/40">
                              <td className="py-1.5 px-2 font-mono text-zinc-100">
                                <div>{u.username}</div>
                                <div className="text-[9px] text-zinc-500">
                                  {(u.activeSessionsCount || 0) > 0 ? `${u.activeSessionsCount} ativa` : 'offline'}
                                  {u.lastLoginAt ? ` • ${new Date(u.lastLoginAt).toLocaleString('pt-BR')}` : ''}
                                </div>
                              </td>
                              <td className="py-1.5 px-2">
                                <select
                                  value={u.profile}
                                  disabled={adminParityBusy}
                                  onChange={(e) =>
                                    void handleSetKnownUserAccess(u.username, {
                                      profile: e.target.value as OperatorProfileName
                                    })
                                  }
                                  className="bg-black border border-zinc-800 rounded px-1.5 py-0.5 text-[10px] text-zinc-200"
                                >
                                  <option value="operator">operator (Comum)</option>
                                  <option value="noc">noc</option>
                                  <option value="field_tech">field_tech</option>
                                  <option value="readonly">readonly</option>
                                  <option value="admin">admin</option>
                                </select>
                              </td>
                              <td className="py-1.5 px-2">
                                <span className={`px-1.5 py-0.5 rounded border font-mono uppercase ${statusBadge}`}>
                                  {u.accessStatus}
                                </span>
                              </td>
                              <td className="py-1.5 px-2 font-mono text-zinc-400">
                                {u.loginCount}x • {u.lastClientIp || '--'}
                              </td>
                              <td className="py-1.5 px-2 text-right">
                                <div className="inline-flex items-center gap-1">
                                  {u.profile !== 'admin' && (
                                    <button
                                      type="button"
                                      disabled={adminParityBusy}
                                      onClick={() =>
                                        void handleSetKnownUserAccess(u.username, {
                                          profile: u.profile === 'noc' ? 'operator' : 'noc'
                                        })
                                      }
                                      className={`px-1.5 py-0.5 rounded border disabled:opacity-40 ${
                                        u.profile === 'noc'
                                          ? 'bg-amber-950/40 hover:bg-amber-900/50 border-amber-700/60 text-amber-300'
                                          : 'bg-sky-950/40 hover:bg-sky-900/50 border-sky-700/60 text-sky-300'
                                      }`}
                                      title={u.profile === 'noc' ? 'Revogar perfil NOC (voltar para Comum)' : 'Atribuir perfil NOC manualmente'}
                                    >
                                      {u.profile === 'noc' ? 'Revogar NOC' : 'Atribuir NOC'}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={adminParityBusy || u.accessStatus === 'whitelisted'}
                                    onClick={() => void handleSetKnownUserAccess(u.username, { accessStatus: 'whitelisted' })}
                                    className="px-1.5 py-0.5 rounded bg-emerald-950/40 hover:bg-emerald-900/50 border border-emerald-800/60 text-emerald-300 disabled:opacity-40"
                                  >
                                    Whitelist
                                  </button>
                                  <button
                                    type="button"
                                    disabled={adminParityBusy || u.accessStatus === 'active'}
                                    onClick={() => void handleSetKnownUserAccess(u.username, { accessStatus: 'active' })}
                                    className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 disabled:opacity-40"
                                  >
                                    Ativo
                                  </button>
                                  <button
                                    type="button"
                                    disabled={adminParityBusy || u.accessStatus === 'blacklisted'}
                                    onClick={() => void handleSetKnownUserAccess(u.username, { accessStatus: 'blacklisted' })}
                                    className="px-1.5 py-0.5 rounded bg-rose-950/40 hover:bg-rose-900/50 border border-rose-800/60 text-rose-300 disabled:opacity-40"
                                  >
                                    Blacklist
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="text-[10px] text-zinc-500">
                    Nenhum usuário registrado ainda nesta base SQLite.
                  </div>
                )}
              </div>
            {adminSessions.length > 0 && (
              <div className="space-y-1 pt-1 border-t border-zinc-900">
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                  Sessões Ativas ({adminSessions.length}) • Perfis Configurados ({adminUsers.length})
                </div>
                <div className="space-y-1 max-h-24 overflow-y-auto">
                  {adminSessions.map((s) => (
                    <div key={s.tokenPrefix} className="flex items-center justify-between gap-2 text-[10px] font-mono text-zinc-300">
                      <span className="truncate">
                        {s.username} ({s.profile}) • {s.clientIp}
                      </span>
                      <button
                        type="button"
                        disabled={adminParityBusy}
                        onClick={async () => {
                          if (!window.confirm(`Encerrar sessão de ${s.username}?`)) return;
                          setAdminParityBusy(true);
                          try {
                            const res = await api.revokeAdminSessions({ tokenPrefix: s.tokenPrefix });
                            setAdminSessions(res.activeSessions || []);
                            setAdminParityMsg({ ok: true, text: `Sessão de ${s.username} encerrada.` });
                          } catch (err) {
                            setAdminParityMsg({
                              ok: false,
                              text: err instanceof Error ? err.message : 'Falha ao encerrar sessão.'
                            });
                          } finally {
                            setAdminParityBusy(false);
                          }
                        }}
                        className="px-2 py-0.5 rounded bg-rose-950/40 hover:bg-rose-900/40 border border-rose-800/60 text-rose-200 shrink-0"
                      >
                        Encerrar Sessão
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {oltSshResults && oltSshResults.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 pt-1 border-t border-zinc-900 max-h-28 overflow-y-auto text-[10px] font-mono">
                {oltSshResults.map((r) => (
                  <div
                    key={r.oltId}
                    className={`px-2 py-0.5 rounded border ${
                      r.ok
                        ? 'bg-emerald-950/20 border-emerald-900/50 text-emerald-300'
                        : 'bg-rose-950/20 border-rose-900/50 text-rose-300'
                    }`}
                  >
                    {r.oltName}: {r.ok ? `OK (${r.latencyMs}ms)` : r.reason}
                  </div>
                ))}
              </div>
            )}
          </div>

          <button
            type="submit"
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-100 hover:bg-white text-black text-xs font-semibold"
          >
            {savedGeneral ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
            {savedGeneral ? 'Salvo!' : 'Salvar Configurações'}
          </button>
        </form>

        {/* Per-OLT Aliases + Credential Override + CSV Import/Export */}
        <div className="space-y-4">
          <div className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">
                <ServerCog className="w-4 h-4 text-sky-400" />
                <span>Aliases / Renomeação Amigável das OLTs</span>
              </div>
              <button
                type="button"
                disabled={aliasesBusy}
                onClick={() => void handleSaveOltAliases(true)}
                className="px-2.5 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-[11px] text-sky-200 disabled:opacity-50"
              >
                Aplicar Padrão (OLTC→SITE-A, OLTS→SITE-B, OLTE→SITE-C, OLTN→SITE-E, OLTMV→SITE-D)
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-60 overflow-y-auto pr-1">
              {olts.map((o) => (
                <div key={o.id} className="flex items-center gap-2 bg-black border border-zinc-800/80 rounded-lg px-2.5 py-1.5">
                  <div className="min-w-[82px]">
                    <div className="text-[11px] font-mono font-semibold text-zinc-200">{o.name}</div>
                    <div className="text-[9px] font-mono text-zinc-500">{o.host}</div>
                  </div>
                  <input
                    type="text"
                    value={oltAliasesDraft[o.id] ?? ''}
                    onChange={(e) =>
                      setOltAliasesDraft((prev) => ({
                        ...prev,
                        [o.id]: e.target.value
                      }))
                    }
                    placeholder={deriveDefaultOltAlias(o.name) || 'Alias (ex: SITE-A 1)'}
                    className="flex-1 min-w-0 bg-[#09090b] border border-zinc-800 rounded px-2 py-1 text-[11px] text-zinc-100 focus:outline-none focus:border-zinc-600"
                  />
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={aliasesBusy}
                onClick={() => void handleSaveOltAliases(false)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black text-xs font-semibold disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{aliasesBusy ? 'Salvando...' : 'Salvar Aliases'}</span>
              </button>
              {aliasesMsg && (
                <span className={`text-[11px] font-mono ${aliasesMsg.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                  {aliasesMsg.text}
                </span>
              )}
            </div>
          </div>

          <form
            onSubmit={handleSaveOverride}
            className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">
                <ServerCog className="w-4 h-4 text-zinc-400" />
                <span>Credencial Específica por OLT</span>
              </div>
              <button
                type="button"
                onClick={handleExportOltsCsv}
                className="px-2 py-1 rounded bg-black hover:bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300 flex items-center gap-1"
              >
                <Download className="w-3 h-3" /> Exportar OLTs (CSV)
              </button>
            </div>

            <select
              value={editOltId}
              onChange={(e) => {
                const id = e.target.value;
                setEditOltId(id);
                const found = olts.find((o) => o.id === id);
                const nextOvUser = found?.username || '';
                setOvUser(nextOvUser);
                setOvUserBaseline(nextOvUser);
                setOvPass('');
              }}
              className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-100"
            >
              {olts.map((o) => (
                <option key={o.id} value={o.id}>
                  {formatOltLabel(o)} ({o.host}:{o.port}) — Fonte: {o.credSource}
                </option>
              ))}
            </select>

            {selectedOlt && (
              <>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    value={ovUser}
                    onChange={(e) => setOvUser(e.target.value)}
                    placeholder={`Usuário (${selectedOlt.username || 'universal'})`}
                    className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-zinc-100"
                  />
                  <input
                    type="password"
                    value={ovPass}
                    onChange={(e) => setOvPass(e.target.value)}
                    placeholder="Nova senha SSH específica"
                    className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-zinc-100"
                  />
                  <input
                    type="password"
                    value={ovSnmpComm}
                    onChange={(e) => setOvSnmpComm(e.target.value)}
                    placeholder={selectedOlt.hasCustomSnmpCommunity ? 'SNMP RO: ••••••' : 'SNMP RO específica'}
                    className="bg-black border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-zinc-100 font-mono"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="submit"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-xs font-medium"
                  >
                    {ovSaved ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Save className="w-3.5 h-3.5" />}
                    {ovSaved ? 'Atualizado!' : 'Salvar Credencial da OLT'}
                  </button>

                  <button
                    type="button"
                    onClick={() => onDeleteOlt(selectedOlt.id)}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-950/30 hover:bg-rose-950/50 border border-rose-900/50 text-rose-300 text-xs"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Remover OLT
                  </button>
                </div>
              </>
            )}
          </form>

          {/* Bulk CSV Import */}
          <div className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4 space-y-2.5 text-xs">
            <div className="font-semibold text-zinc-200 flex items-center gap-1.5">
              <Upload className="w-3.5 h-3.5 text-zinc-400" /> Importar Lista de OLTs (CSV: Nome,IP,Porta,Grupo)
            </div>
            <textarea
              rows={3}
              value={bulkCsv}
              onChange={(e) => setBulkCsv(e.target.value)}
              placeholder={'OLT-CENTRO,192.0.2.10,22,CENTRO\nOLT-SUL,192.0.2.11,22,SUL'}
              className="w-full bg-black border border-zinc-800 rounded-lg p-2 font-mono text-[11px] text-zinc-200"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-emerald-400">{importMsg || ''}</span>
              <button
                type="button"
                disabled={!bulkCsv.trim()}
                onClick={handleBulkImport}
                className="px-3 py-1 rounded-lg bg-zinc-100 hover:bg-white text-black font-semibold disabled:opacity-40"
              >
                Importar OLTs
              </button>
            </div>
          </div>
        </div>
      </div>
        {canManageServerSettings && (
          <PresetsBulkManager
            presets={config.presets || []}
            presetsCustomized={config.presetsCustomized}
            onPresetsChanged={onPresetsChanged || (() => {})}
          />
        )}
        </>
      )}

      {/* Galeria de Temas & Identidade Visual (Leve & Paginada — 244 temas) */}
      <div className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">
            <Palette className="w-4 h-4 text-zinc-400" />
            <span>Galeria de Temas ({filteredThemes.length}/{UNM_THEMES.length})</span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={themeSearch}
                onChange={(e) => {
                  setThemeSearch(e.target.value);
                  setThemePageLimit(24);
                }}
                placeholder="Buscar tema ou #HEX (ex: TurboX, Obsidiana)..."
                className="h-7 pl-7 pr-2.5 w-56 sm:w-64 rounded-lg bg-black border border-zinc-800 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-600"
              />
            </div>

            <div className="flex items-center gap-1 bg-black border border-zinc-800 rounded-lg p-0.5">
              {(
                [
                  { key: 'all', label: 'Todos' },
                  { key: 'dark', label: 'Dark' },
                  { key: 'light', label: 'Light' }
                ] as const
              ).map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => {
                    setThemeModeFilter(m.key);
                    setThemePageLimit(24);
                  }}
                  className={`px-2 py-0.5 rounded transition ${
                    themeModeFilter === m.key ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 bg-black border border-zinc-800 rounded-lg p-1 text-[11px]">
          <button
            type="button"
            onClick={() => {
              setThemeCatFilter('all');
              setThemePageLimit(24);
            }}
            className={`px-2 py-0.5 rounded transition ${
              themeCatFilter === 'all' ? 'bg-zinc-100 text-black font-medium' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Todos ({UNM_THEMES.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setThemeCatFilter('fav');
              setThemePageLimit(48);
            }}
            className={`px-2 py-0.5 rounded inline-flex items-center gap-1 transition ${
              themeCatFilter === 'fav' ? 'bg-amber-400 text-black font-medium' : 'text-amber-300/90 hover:text-amber-200'
            }`}
          >
            <Star className="w-3 h-3" /> Favoritos ({favThemeIds.length})
          </button>
          {THEME_CATEGORY_ORDER.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => {
                setThemeCatFilter(cat);
                setThemePageLimit(24);
              }}
              className={`px-2 py-0.5 rounded transition ${
                themeCatFilter === cat ? 'bg-zinc-100 text-black font-medium' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {THEME_CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
          {visibleThemes.map((t) => {
            const active = t.id === currentTheme;
            const isFav = favThemeIds.includes(t.id);
            const scale = RADIUS_SCALE[t.radius];
            return (
              <div
                key={t.id}
                role="button"
                tabIndex={0}
                onClick={() => onSelectTheme(t.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectTheme(t.id);
                  }
                }}
                style={{
                  contentVisibility: 'auto',
                  containIntrinsicSize: '126px',
                  ...(active
                    ? { borderColor: 'var(--pnm-accent)', boxShadow: '0 0 0 1px var(--pnm-accent-border)' }
                    : {})
                }}
                className={`p-2.5 rounded-xl border text-left transition flex flex-col gap-2 cursor-pointer ${
                  active ? 'bg-zinc-900' : 'border-zinc-800 bg-black hover:border-zinc-700'
                }`}
              >
                <div
                  data-preview-radius="1"
                  style={{
                    backgroundColor: t.desk,
                    border: `1px solid ${t.borderStrong}`,
                    borderRadius: scale.md,
                    borderTop: `2.5px solid ${t.accent}`,
                    padding: '6px 8px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="text-[11px] font-semibold truncate"
                      style={{ color: t.fg, fontFamily: t.fontUi }}
                    >
                      {t.label.replace(' (UNM)', '')}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <span className="w-2.5 h-2.5 rounded-full border border-black/20" style={{ backgroundColor: t.desk }} title={`BG ${t.desk}`} />
                      <span className="w-2.5 h-2.5 rounded-full border border-black/20" style={{ backgroundColor: t.bg }} title={`Superfície ${t.bg}`} />
                      <span className="w-2.5 h-2.5 rounded-full border border-black/20" style={{ backgroundColor: t.accent }} title={`Acento 1 ${t.accent}`} />
                      <span className="w-2.5 h-2.5 rounded-full border border-black/20" style={{ backgroundColor: t.accent2 }} title={`Acento 2 ${t.accent2}`} />
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="h-2.5 flex-1 rounded-sm" style={{ backgroundColor: t.bg, border: `1px solid ${t.border}` }} />
                    <span className="h-2.5 w-8 rounded-sm" style={{ backgroundColor: t.accent }} />
                    <span className="h-2.5 w-5 rounded-sm" style={{ backgroundColor: t.accent2 }} />
                  </div>
                </div>

                <div className="text-[10px] text-zinc-400 truncate" title={t.tagline}>
                  {t.tagline}
                </div>

                <div className="flex items-center justify-between gap-1 text-[9px] font-mono">
                  <div className="flex items-center gap-1 text-zinc-500 min-w-0">
                    <span className="px-1 rounded border border-zinc-800 bg-[#09090b]">
                      {t.mode === 'light' ? 'Light' : 'Dark'}
                    </span>
                    <span className="px-1 rounded border border-zinc-800 bg-[#09090b] truncate">
                      {t.chrome}/{t.radius}
                    </span>
                    {active && (
                      <span
                        style={{ backgroundColor: t.accent, color: t.accentFg }}
                        className="px-1 rounded font-semibold inline-flex items-center gap-0.5"
                      >
                        <Check className="w-2.5 h-2.5" /> Ativo
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => {
                        void copyTextToClipboard(exportThemeCssSnippet(t));
                        setCopiedThemeCssId(t.id);
                        window.setTimeout(() => setCopiedThemeCssId((cur) => (cur === t.id ? null : cur)), 1600);
                      }}
                      title="Copiar variáveis CSS (:root) para reutilizar em outros apps"
                      className="px-1.5 h-5 rounded border border-zinc-800 bg-[#09090b] hover:bg-zinc-800 text-zinc-300 inline-flex items-center gap-0.5"
                    >
                      {copiedThemeCssId === t.id ? <Check className="w-2.5 h-2.5 text-emerald-400" /> : <Copy className="w-2.5 h-2.5" />}
                      <span>{copiedThemeCssId === t.id ? 'OK' : 'CSS'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleFavTheme(t.id)}
                      title={isFav ? 'Remover dos favoritos' : 'Favoritar tema'}
                      className={`p-1 rounded border border-zinc-800 bg-[#09090b] hover:bg-zinc-800 ${
                        isFav ? 'text-amber-400' : 'text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      <Star className={`w-2.5 h-2.5 ${isFav ? 'fill-amber-400' : ''}`} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {filteredThemes.length > themePageLimit && (
          <div className="flex items-center justify-center pt-1">
            <button
              type="button"
              onClick={() => setThemePageLimit((n) => n + 24)}
              className="h-7 px-3 rounded-lg border border-zinc-700 bg-black hover:bg-zinc-900 text-[11px] text-zinc-200 font-medium"
            >
              Mostrar mais temas ({visibleThemes.length} de {filteredThemes.length})
            </button>
          </div>
        )}

        {filteredThemes.length === 0 && (
          <div className="text-center py-6 text-xs text-zinc-500">
            Nenhum tema encontrado para "{themeSearch}".
          </div>
        )}
      </div>

      {/* Sobre / Versão Final v4.0.0 — Open Source */}
      <div className="bg-[#09090b] border border-amber-500/30 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="text-xs font-semibold text-amber-300">
            ParksNM v4.0.0 — Versão Final (Projeto Encerrado • Código Aberto MIT)
          </div>
          <p className="text-[11px] text-zinc-400">
            Este projeto foi finalizado na versão 4.0.0 e não receberá suporte oficial nem atualizações posteriores. Código aberto disponível em{' '}
            <a
              href="https://github.com/GHMoreli/parksnm"
              target="_blank"
              rel="noreferrer"
              className="text-sky-400 hover:underline font-mono"
            >
              github.com/GHMoreli/parksnm
            </a>
            .
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent('parksnm-open-eol-notice'))}
          className="h-7 px-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] text-amber-200 shrink-0"
        >
          Ver Aviso Oficial
        </button>
      </div>
    </div>
  );
};
