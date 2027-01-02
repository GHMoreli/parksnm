import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Router,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
  Wrench,
  X
} from 'lucide-react';
import { api } from '../api';
import { useInteractionGuard } from '../hooks/useInteractionGuard';
import { useModalGuard } from '../hooks/useModalGuard';
import { DirtyBadge, ModalDiscardGuardBar } from './ModalDiscardGuardBar';
import {
  COMMON_MODEL_OPTIONS,
  detectModelFamily,
  extractCleanIpv4,
  getPresetCompatibility,
  pickBestBridgePresetForModel,
  rankProvisionPresets,
  VOALLE_PROVISION_PRESETS
} from '../scriptCatalog';
import type { OltDevice, OltRuntimeState, ParksSummary, ProvisionPreset, SearchOnuCard } from '../types';

export type OnuActionMode = 'provision' | 'edit' | 'replace' | 'clone';

export interface OnuActionRequest {
  mode: OnuActionMode;
  oltId: string;
  iface: string;
  serial: string;
  model?: string;
  alias?: string;
  flowProfile?: string;
  vlanProfile?: string;
  uniPort?: string;
  ethernetProfile?: string;
  iphost?: string;
}

interface OnuActionModalProps {
  request: OnuActionRequest | null;
  olts?: OltDevice[];
  states?: Record<string, OltRuntimeState>;
  summary: ParksSummary | null | undefined;
  presets?: ProvisionPreset[];
  onOpenPon?: (oltId: string, iface: string, serial?: string) => void;
  onSavePresets?: (next: ProvisionPreset[]) => void;
  onRequestEnableOnu?: (oltId: string, iface: string, serial: string) => void;
  onRequestRemoveDuplicatesAll?: (serial: string, keepOltId?: string, keepIface?: string) => void;
  onRequestClearBlacklistAll?: (serial: string) => void;
  onOpenOnuScriptsModal?: (oltId: string, serial: string, iface: string) => void;
  onRequestMoveAndProvision?: (payload: {
    oldOltId: string;
    oldOltName: string;
    oldIface: string;
    oldSerial: string;
    newProvision: {
      oltId: string;
      iface: string;
      serial: string;
      model?: string;
      alias: string;
      flowProfile: string;
      vlanProfile: string;
      uniPort: string;
      ethernetProfile: string;
      mgmtIp: string;
      mgmtMask: string;
      mgmtGw: string;
      saveConfig: boolean;
      commands: string[];
    };
  }) => void;
  onClose: () => void;
  onReviewConfirm: (payload: {
    mode: OnuActionMode;
    oltId: string;
    iface: string;
    serial: string;
    newSerial: string;
    model?: string;
    alias: string;
    flowProfile: string;
    vlanProfile: string;
    uniPort: string;
    ethernetProfile: string;
    mgmtIp: string;
    mgmtMask: string;
    mgmtGw: string;
    saveConfig: boolean;
    commands: string[];
    diff?: { label: string; before: string; after: string }[];
  }) => void;
}

const PRESET_BY_MODEL_KEY = 'parksnm.presetByModel.v3';

interface SavedModelPreset {
  presetId?: string;
  flowProfile: string;
  vlanProfile: string;
  uniPort: string;
  ethernetProfile: string;
  label?: string;
}

function readModelPresetMap(): Record<string, SavedModelPreset> {
  try {
    const raw = localStorage.getItem(PRESET_BY_MODEL_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveModelPreset(model: string, preset: SavedModelPreset) {
  const clean = model.trim();
  if (!clean || clean === '--') return;
  try {
    const map = readModelPresetMap();
    map[clean] = preset;
    localStorage.setItem(PRESET_BY_MODEL_KEY, JSON.stringify(map));
  } catch {}
}

function normalizeSerialInput(v: string): string {
  return String(v || '').replace(/[\s:.-]/g, '').toLowerCase();
}

export const OnuActionModal: React.FC<OnuActionModalProps> = ({
  request,
  olts = [],
  states,
  summary,
  presets,
  onOpenPon,
  onSavePresets,
  onRequestEnableOnu,
  onRequestRemoveDuplicatesAll,
  onRequestClearBlacklistAll,
  onOpenOnuScriptsModal,
  onRequestMoveAndProvision,
  onClose,
  onReviewConfirm
}) => {
  const activePresets = presets && presets.length > 0 ? presets : VOALLE_PROVISION_PRESETS;
  const [targetOltId, setTargetOltId] = useState('');
  const [iface, setIface] = useState('gpon1/1');
  const [serial, setSerial] = useState('');
  const [newSerial, setNewSerial] = useState('');
  const [alias, setAlias] = useState('');
  const [manualModel, setManualModel] = useState('');
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [flowProfile, setFlowProfile] = useState('');
  const [vlanProfile, setVlanProfile] = useState('');
  const [uniPort, setUniPort] = useState('1');
  const [ethernetProfile, setEthernetProfile] = useState('auto-on');
  const [mgmtIp, setMgmtIp] = useState('');
  const [mgmtMask, setMgmtMask] = useState('20');
  const [mgmtGw, setMgmtGw] = useState('192.0.2.1');
  const [saveConfig, setSaveConfig] = useState(true);
  const [otherScriptsOpen, setOtherScriptsOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);

  const [preflightCard, setPreflightCard] = useState<SearchOnuCard | null>(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [locateBusy, setLocateBusy] = useState(false);
  const [dupAliasHits, setDupAliasHits] = useState<string[]>([]);
  const [restoredModelHint, setRestoredModelHint] = useState<string | null>(null);

  const userTouchedProfileRef = useRef(false);
  const userTouchedLocationRef = useRef(false);
  const userTouchedModelRef = useRef(false);
  const aliasInputRef = useRef<HTMLInputElement | null>(null);
  const baselineRef = useRef<{
    targetOltId: string;
    iface: string;
    serial: string;
    newSerial: string;
    alias: string;
    manualModel: string;
    selectedPresetId: string;
    flowProfile: string;
    vlanProfile: string;
    uniPort: string;
    ethernetProfile: string;
    mgmtIp: string;
    mgmtMask: string;
    mgmtGw: string;
    saveConfig: boolean;
  } | null>(null);

  useInteractionGuard('onu-action-modal', Boolean(request), 'global');

  const applyPreset = (pr: ProvisionPreset, fromUser = true) => {
    if (fromUser) userTouchedProfileRef.current = true;
    const nextUni = pr.uniPort || '1';
    const nextEth = pr.ethernetProfile || 'auto-on';
    setSelectedPresetId(pr.id);
    setFlowProfile(pr.flowProfile);
    setVlanProfile(pr.vlanProfile);
    setUniPort(nextUni);
    setEthernetProfile(nextEth);
    if (pr.defaultMask && !mgmtIp.trim()) setMgmtMask(pr.defaultMask);
    if (pr.defaultGw && !mgmtIp.trim()) setMgmtGw(pr.defaultGw);
    if (!fromUser && baselineRef.current) {
      baselineRef.current.selectedPresetId = pr.id;
      baselineRef.current.flowProfile = pr.flowProfile;
      baselineRef.current.vlanProfile = pr.vlanProfile;
      baselineRef.current.uniPort = nextUni;
      baselineRef.current.ethernetProfile = nextEth;
      if (pr.defaultMask && !mgmtIp.trim()) baselineRef.current.mgmtMask = pr.defaultMask;
      if (pr.defaultGw && !mgmtIp.trim()) baselineRef.current.mgmtGw = pr.defaultGw;
    }
    setFormErr(null);
  };

  useEffect(() => {
    if (!request) {
      baselineRef.current = null;
      return;
    }
    userTouchedProfileRef.current = false;
    userTouchedLocationRef.current = Boolean(request.iface);
    userTouchedModelRef.current = false;
    setFormErr(null);
    setOtherScriptsOpen(false);

    const reqOlt = request.oltId || olts[0]?.id || '';
    const reqIface = request.iface || 'gpon1/1';
    const initSerial = request.mode === 'clone' ? '' : normalizeSerialInput(request.serial || '');
    const reqModel = request.model && request.model !== '--' ? request.model : '';
    const initAlias = request.mode === 'clone' ? '' : request.alias || '';
    const initIp = extractCleanIpv4(request.iphost);

    setTargetOltId(reqOlt);
    setIface(reqIface);
    setSerial(initSerial);
    setNewSerial('');
    setAlias(initAlias);
    setManualModel(reqModel);
    setMgmtIp(initIp);
    setMgmtMask('20');
    setMgmtGw('192.0.2.1');
    setSaveConfig(true);
    setPreflightCard(null);
    setDupAliasHits([]);
    setRestoredModelHint(null);

    if (request.mode === 'edit' || request.mode === 'clone' || request.mode === 'replace') {
      const f = request.flowProfile || 'Bridge';
      const v = request.vlanProfile ?? '';
      const u = request.uniPort || '1';
      const eth = request.ethernetProfile ?? 'auto-on';
      setFlowProfile(f);
      setVlanProfile(v);
      setUniPort(u);
      setEthernetProfile(eth);
      const matched = activePresets.find((p) => p.flowProfile === f && p.vlanProfile === v);
      const pid = matched?.id || '';
      setSelectedPresetId(pid);
      setAdvancedOpen(!matched);
      baselineRef.current = {
        targetOltId: reqOlt,
        iface: reqIface,
        serial: initSerial,
        newSerial: '',
        alias: initAlias,
        manualModel: reqModel,
        selectedPresetId: pid,
        flowProfile: f,
        vlanProfile: v,
        uniPort: u,
        ethernetProfile: eth,
        mgmtIp: initIp,
        mgmtMask: '20',
        mgmtGw: '192.0.2.1',
        saveConfig: true
      };
    } else {
      const best = pickBestBridgePresetForModel(activePresets, reqModel, initSerial);
      const nextMask = best.defaultMask && !initIp.trim() ? best.defaultMask : '20';
      const nextGw = best.defaultGw && !initIp.trim() ? best.defaultGw : '192.0.2.1';
      baselineRef.current = {
        targetOltId: reqOlt,
        iface: reqIface,
        serial: initSerial,
        newSerial: '',
        alias: initAlias,
        manualModel: reqModel,
        selectedPresetId: best.id,
        flowProfile: best.flowProfile,
        vlanProfile: best.vlanProfile,
        uniPort: best.uniPort || '1',
        ethernetProfile: best.ethernetProfile || 'auto-on',
        mgmtIp: initIp,
        mgmtMask: nextMask,
        mgmtGw: nextGw,
        saveConfig: true
      };
      applyPreset(best, false);
      setAdvancedOpen(false);
    }

    if (initSerial && request.mode === 'provision') {
      window.setTimeout(() => aliasInputRef.current?.focus(), 60);
    }
  }, [request]);

  const effectiveOltId = targetOltId || request?.oltId || '';
  const effectiveSummary = (effectiveOltId ? states?.[effectiveOltId]?.summary : null) || summary;

  const activeSerial = request
    ? request.mode === 'replace'
      ? normalizeSerialInput(newSerial)
      : normalizeSerialInput(serial)
    : '';

  const detectedCardModel = preflightCard?.model && preflightCard.model !== '--' ? preflightCard.model : '';
  const effectiveModel = manualModel || detectedCardModel || (request?.model && request.model !== '--' ? request.model : '');
  const detectedFamily = useMemo(
    () => detectModelFamily(effectiveModel, activeSerial),
    [effectiveModel, activeSerial]
  );

  // Live serial pre-flight (300ms debounce)
  useEffect(() => {
    if (!request || activeSerial.length < 6) {
      setPreflightCard(null);
      setPreflightLoading(false);
      return;
    }
    let cancelled = false;
    setPreflightLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchBySerial(activeSerial);
        if (cancelled) return;
        const card = res.card || null;
        setPreflightCard(card);
        if (card) {
          // Auto-puxa IPHOST se ainda não estiver preenchido manualmente
          const cardIp = extractCleanIpv4(card.iphost);
          if (cardIp) {
            setMgmtIp((prev) => {
              if (!prev) {
                if (baselineRef.current && !baselineRef.current.mgmtIp) baselineRef.current.mgmtIp = cardIp;
                return cardIp;
              }
              return prev;
            });
            if (card.iphostCidr) {
              setMgmtMask((prev) => {
                if (prev === '20') {
                  if (baselineRef.current && baselineRef.current.mgmtMask === '20') {
                    baselineRef.current.mgmtMask = card.iphostCidr || '20';
                  }
                  return card.iphostCidr || '20';
                }
                return prev;
              });
            }
            if (card.iphostGw) {
              setMgmtGw((prev) => {
                if (prev === '192.0.2.1') {
                  if (baselineRef.current && baselineRef.current.mgmtGw === '192.0.2.1') {
                    baselineRef.current.mgmtGw = card.iphostGw || '192.0.2.1';
                  }
                  return card.iphostGw || '192.0.2.1';
                }
                return prev;
              });
            }
          }
          if (request.mode === 'provision') {
            if (!userTouchedLocationRef.current && card.unconfigured.length > 0) {
              const firstUnconf = card.unconfigured[0];
              if (firstUnconf.oltId) {
                setTargetOltId(firstUnconf.oltId);
                if (baselineRef.current) baselineRef.current.targetOltId = firstUnconf.oltId;
              }
              if (firstUnconf.iface) {
                setIface(firstUnconf.iface);
                if (baselineRef.current) baselineRef.current.iface = firstUnconf.iface;
              }
            }
            const cardModel = card.model && card.model !== '--' ? card.model : '';
            if (cardModel && !userTouchedModelRef.current) {
              setManualModel(cardModel);
              if (baselineRef.current) baselineRef.current.manualModel = cardModel;
            }
            const effMod = cardModel || manualModel;
            if (!userTouchedProfileRef.current && !request.flowProfile) {
              const saved = effMod ? readModelPresetMap()[effMod] : undefined;
              if (saved && activePresets.some((p) => p.id === saved.presetId || p.flowProfile === saved.flowProfile)) {
                const matched = saved.presetId ? activePresets.find((p) => p.id === saved.presetId) : null;
                if (matched) applyPreset(matched, false);
                else {
                  const nextUni = saved.uniPort || '1';
                  const nextEth = saved.ethernetProfile || 'auto-on';
                  setFlowProfile(saved.flowProfile);
                  setVlanProfile(saved.vlanProfile);
                  setUniPort(nextUni);
                  setEthernetProfile(nextEth);
                  if (baselineRef.current) {
                    baselineRef.current.flowProfile = saved.flowProfile;
                    baselineRef.current.vlanProfile = saved.vlanProfile;
                    baselineRef.current.uniPort = nextUni;
                    baselineRef.current.ethernetProfile = nextEth;
                  }
                }
                setRestoredModelHint(effMod);
              } else if (effMod || /^fhtt|^hwtc/i.test(activeSerial)) {
                const best = pickBestBridgePresetForModel(activePresets, effMod, activeSerial);
                applyPreset(best, false);
              }
            }
          }
        }
      } catch {
        if (!cancelled) setPreflightCard(null);
      } finally {
        if (!cancelled) setPreflightLoading(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [request, activeSerial]);

  // Duplicate alias check across OLTs (300ms debounce)
  useEffect(() => {
    const cleanAlias = alias.trim();
    if (!request || cleanAlias.length < 3) {
      setDupAliasHits([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchOnus(cleanAlias, 15);
        if (cancelled) return;
        const hits: string[] = [];
        for (const c of res.cards || []) {
          if (
            c.alias.trim().toLowerCase() === cleanAlias.toLowerCase() &&
            normalizeSerialInput(c.serial) !== activeSerial &&
            c.where.oltName
          ) {
            hits.push(`${c.where.oltName} ${c.where.iface} (${c.serial})`);
          }
        }
        setDupAliasHits(hits);
      } catch {
        if (!cancelled) setDupAliasHits([]);
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [request, alias, activeSerial]);

  const ponOccupancy = useMemo(() => {
    const ponSum = effectiveSummary?.ponSummary?.find((p) => p.iface === iface);
    const ponDet = effectiveOltId ? states?.[effectiveOltId]?.ponDetails?.[iface] : undefined;
    return {
      tot: ponSum?.tot ?? null,
      act: ponSum?.act ?? null,
      avgRx: ponDet?.stats?.avgPowerLevelDbm ?? null
    };
  }, [effectiveSummary, states, effectiveOltId, iface]);

  const rankedPresets = useMemo(
    () => rankProvisionPresets(activePresets, effectiveModel, activeSerial),
    [activePresets, effectiveModel, activeSerial]
  );

  const hasKnownModel = Boolean(effectiveModel || /^fhtt|^hwtc/i.test(activeSerial));
  const recommendedPresets = useMemo(
    () => (hasKnownModel ? rankedPresets.filter((x) => x.compat.level === 'recommended') : rankedPresets),
    [rankedPresets, hasKnownModel]
  );
  const otherPresets = useMemo(
    () => (hasKnownModel ? rankedPresets.filter((x) => x.compat.level !== 'recommended') : []),
    [rankedPresets, hasKnownModel]
  );

  const selectedPreset = activePresets.find((p) => p.id === selectedPresetId) || null;
  const requiresMgmtIpNow = Boolean(selectedPreset?.requiresMgmtIp);

  const isDirty = useMemo(() => {
    const b = baselineRef.current;
    if (!request || !b) return false;
    return (
      targetOltId !== b.targetOltId ||
      iface !== b.iface ||
      serial !== b.serial ||
      newSerial !== b.newSerial ||
      alias !== b.alias ||
      manualModel !== b.manualModel ||
      selectedPresetId !== b.selectedPresetId ||
      flowProfile !== b.flowProfile ||
      vlanProfile !== b.vlanProfile ||
      uniPort !== b.uniPort ||
      ethernetProfile !== b.ethernetProfile ||
      mgmtIp !== b.mgmtIp ||
      mgmtMask !== b.mgmtMask ||
      mgmtGw !== b.mgmtGw ||
      saveConfig !== b.saveConfig
    );
  }, [
    request,
    targetOltId,
    iface,
    serial,
    newSerial,
    alias,
    manualModel,
    selectedPresetId,
    flowProfile,
    vlanProfile,
    uniPort,
    ethernetProfile,
    mgmtIp,
    mgmtMask,
    mgmtGw,
    saveConfig
  ]);

  const guard = useModalGuard({
    open: Boolean(request),
    isDirty,
    onClose
  });

  if (!request) return null;

  const flowNames = Array.from(
    new Set([
      ...(effectiveSummary?.flowProfileNames || []),
      ...(flowProfile ? [flowProfile] : []),
      'Bridge',
      'router_vlan30_onu_101',
      'router_dados_voip',
      'router_vlan30',
      'bridge_dados_voip'
    ])
  ).filter(Boolean);

  const vlanNames = Array.from(
    new Set([
      ...(effectiveSummary?.vlanProfileNames || []),
      ...(vlanProfile ? [vlanProfile] : []),
      '_30',
      '_30_novo',
      '_30_voip',
      '_30R'
    ])
  ).filter(Boolean);

  const ethNames = Array.from(
    new Set([
      ...(effectiveSummary?.ethernetProfiles?.map((e) => e.name) || []),
      ...(ethernetProfile ? [ethernetProfile] : []),
      'auto-on',
      'f-1g',
      'f-100m'
    ])
  ).filter(Boolean);

  const buildPreviewCommands = () => {
    const targetSer = request.mode === 'replace' ? normalizeSerialInput(newSerial) : normalizeSerialInput(serial);
    const cmds = ['conf t', `interface ${iface}`];
    if (request.mode === 'replace') {
      cmds.push(`no onu ${request.serial}`);
      cmds.push(`onu add serial-number ${targetSer}`);
    } else if (request.mode !== 'edit') {
      cmds.push(`onu add serial-number ${targetSer}`);
    }
    const cleanIp = extractCleanIpv4(mgmtIp);
    if (cleanIp) cmds.push(`onu ${targetSer} ip address ${cleanIp}/${mgmtMask || '20'} gw ${mgmtGw || '192.0.2.1'}`);
    if (flowProfile.trim()) cmds.push(`onu ${targetSer} flow-profile ${flowProfile.trim()}`);
    if (vlanProfile.trim()) cmds.push(`onu ${targetSer} vlan-translation-profile ${vlanProfile.trim()} uni-port ${uniPort || '1'}`);
    if (ethernetProfile.trim()) cmds.push(`onu ${targetSer} ethernet-profile ${ethernetProfile.trim()} uni-port ${uniPort || '1'}`);
    if (alias.trim()) cmds.push(`onu ${targetSer} alias ${alias.trim()}`);
    cmds.push('end');
    if (saveConfig) cmds.push('copy running-config startup-config');
    return cmds;
  };

  const flowDetail = effectiveSummary?.flowProfiles?.find((f) => f.name === flowProfile);
  const vlanDetail = effectiveSummary?.vlanProfiles?.find((v) => v.name === vlanProfile);
  const ethDetail = effectiveSummary?.ethernetProfiles?.find((e) => e.name === ethernetProfile);

  const title =
    request.mode === 'edit'
      ? `Editar Configuração na OLT — ${request.serial}`
      : request.mode === 'replace'
      ? `Substituir ONU — ${request.serial}`
      : request.mode === 'clone'
      ? `Clonar Configuração de ${request.serial}`
      : 'Provisionamento Rápido na OLT';

  const handleLocateMissing = async () => {
    if (activeSerial.length < 6 || locateBusy) return;
    setLocateBusy(true);
    try {
      await api.locateOnuLive(activeSerial);
      const res = await api.searchBySerial(activeSerial);
      setPreflightCard(res.card || null);
    } catch {
    } finally {
      setLocateBusy(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormErr(null);
    const cleanIp = extractCleanIpv4(mgmtIp);
    if (requiresMgmtIpNow && !cleanIp) {
      setFormErr(`O script "${selectedPreset?.label}" exige um IP de Gerência válido (ex: 10.1.x.x).`);
      return;
    }
    const modelToRemember = effectiveModel || '';
    if (modelToRemember && request.mode === 'provision') {
      saveModelPreset(modelToRemember, {
        presetId: selectedPreset?.id,
        flowProfile: flowProfile.trim(),
        vlanProfile: vlanProfile.trim(),
        uniPort: uniPort.trim() || '1',
        ethernetProfile: ethernetProfile.trim()
      });
    }

    let diff: { label: string; before: string; after: string }[] | undefined;
    if (request.mode === 'edit') {
      const checks: { label: string; before: string; after: string }[] = [
        { label: 'Alias', before: request.alias || '', after: alias.trim() },
        { label: 'Flow Profile', before: request.flowProfile || '', after: flowProfile.trim() },
        { label: 'VLAN Profile', before: request.vlanProfile || '', after: vlanProfile.trim() },
        { label: 'UNI Port', before: request.uniPort || '1', after: uniPort.trim() || '1' },
        { label: 'Ethernet', before: request.ethernetProfile || '', after: ethernetProfile.trim() },
        { label: 'IP Gerência', before: extractCleanIpv4(request.iphost), after: cleanIp }
      ];
      diff = checks.filter((c) => c.before !== c.after);
    }

    onReviewConfirm({
      mode: request.mode,
      oltId: effectiveOltId,
      iface,
      serial: request.mode === 'replace' ? request.serial : normalizeSerialInput(serial),
      newSerial: normalizeSerialInput(newSerial),
      model: effectiveModel || undefined,
      alias: alias.trim(),
      flowProfile: flowProfile.trim(),
      vlanProfile: vlanProfile.trim(),
      uniPort: uniPort.trim() || '1',
      ethernetProfile: ethernetProfile.trim(),
      mgmtIp: cleanIp,
      mgmtMask: mgmtMask.trim() || '20',
      mgmtGw: extractCleanIpv4(mgmtGw) || '192.0.2.1',
      saveConfig,
      commands: buildPreviewCommands(),
      diff
    });
  };

  const otherLocations =
    preflightCard?.provisionedLocations?.filter(
      (loc) => loc.oltId !== effectiveOltId || loc.iface !== iface
    ) || [];

  const alreadyProvisionedHereOrOther =
    request.mode !== 'edit' &&
    preflightCard &&
    preflightCard.where.oltId &&
    (preflightCard.verdict === 'ATIVA_PROVISIONADA' ||
      preflightCard.verdict === 'PROVISIONADA_INATIVA' ||
      preflightCard.verdict === 'PROVISIONADA_INVALID' ||
      preflightCard.verdict === 'EM_VARIOS_LUGARES');

  const moveCandidate =
    otherLocations[0] ||
    (alreadyProvisionedHereOrOther &&
    preflightCard?.where.oltId &&
    (preflightCard.where.oltId !== effectiveOltId || preflightCard.where.iface !== iface)
      ? {
          oltId: preflightCard.where.oltId,
          oltName: preflightCard.where.oltName || 'OLT Anterior',
          iface: preflightCard.where.iface,
          status: preflightCard.status,
          alias: preflightCard.alias
        }
      : null);

  return (
    <div
      {...guard.backdropProps}
      className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-2 sm:p-4"
    >
      <form
        {...guard.contentProps}
        onSubmit={handleSubmit}
        className="pnm-modal-box w-full max-w-2xl bg-[#09090b] border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-3.5 max-h-[calc(100vh-16px)] overflow-y-auto"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100 flex-wrap">
            {request.mode === 'replace' ? (
              <RefreshCw className="w-4 h-4 text-zinc-400" />
            ) : request.mode === 'edit' ? (
              <SlidersHorizontal className="w-4 h-4 text-zinc-400" />
            ) : (
              <Plus className="w-4 h-4 text-emerald-400" />
            )}
            <span>{title}</span>
            <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[10px] font-mono text-sky-300 inline-flex items-center gap-1">
              <Server className="w-3 h-3" /> Executa na OLT
            </span>
            <DirtyBadge show={isDirty} />
          </div>
          <button type="button" onClick={guard.requestClose} className="text-zinc-500 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <ModalDiscardGuardBar
          open={guard.confirmDiscardOpen}
          onCancel={guard.cancelDiscard}
          onConfirm={guard.confirmDiscard}
        />

        {/* Live Pre-flight Banners */}
        {preflightLoading && (
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
            <span>Verificando serial nas 12 OLTs e blacklists...</span>
          </div>
        )}

        {!preflightLoading && preflightCard && (() => {
          const isEditingActiveHere =
            request.mode === 'edit' &&
            preflightCard.where.oltId === effectiveOltId &&
            /^ACTIVE/i.test(preflightCard.status);
          const sameOltBl = preflightCard.blacklist.filter((b) => b.oltId === effectiveOltId);
          const otherOltBl = preflightCard.blacklist.filter((b) => b.oltId !== effectiveOltId);
          const otherLocs = (preflightCard.provisionedLocations || []).filter(
            (l) => l.oltId !== effectiveOltId || l.iface !== iface
          );

          return (
          <div className="space-y-1.5">
            {!isEditingActiveHere && sameOltBl.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-rose-950/40 border border-rose-500/45 text-[11px] text-rose-200">
                <div className="flex items-start gap-2">
                  <Ban className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">Atenção: Serial na BLACKLIST desta OLT (LOS Fixa / O7)!</div>
                    {sameOltBl.map((b, idx) => (
                      <div key={idx}>
                        {b.oltName} (slot {b.slot} / porta {b.port}) — {b.cause || 'BLOQUEADA'}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {onRequestEnableOnu && sameOltBl[0] && (
                    <button
                      type="button"
                      onClick={() => {
                        const b = sameOltBl[0];
                        onRequestEnableOnu(b.oltId, `gpon${b.slot}/${b.port}`, preflightCard.serial);
                      }}
                      className="px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 text-[10px] font-semibold inline-flex items-center gap-1 shrink-0"
                    >
                      <Wrench className="w-3 h-3" /> Reabilitar nesta OLT
                    </button>
                  )}
                  {onRequestClearBlacklistAll && preflightCard.blacklist.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onRequestClearBlacklistAll(preflightCard.serial)}
                      className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-[10px] font-semibold inline-flex items-center gap-1 shrink-0"
                    >
                      Remover da Blacklist em todas as OLTs ({preflightCard.blacklist.length})
                    </button>
                  )}
                </div>
              </div>
            )}

            {sameOltBl.length === 0 && otherOltBl.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-400">
                <span>
                  Blacklist residual em outra OLT ({otherOltBl.map((b) => `${b.oltName} ${b.slot}/${b.port}`).join(', ')}) — não bloqueia esta OLT.
                </span>
                {onRequestClearBlacklistAll && (
                  <button
                    type="button"
                    onClick={() => onRequestClearBlacklistAll(preflightCard.serial)}
                    className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-200"
                  >
                    Remover da Blacklist em todas as OLTs
                  </button>
                )}
              </div>
            )}

            {alreadyProvisionedHereOrOther && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-amber-950/35 border border-amber-500/40 text-[11px] text-amber-200">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">
                      Já provisionada em {preflightCard.where.oltName} • {preflightCard.where.iface}
                    </div>
                    <div className="text-amber-300/80">
                      Estado: {preflightCard.status}
                      {preflightCard.alias ? ` • Alias: ${preflightCard.alias}` : ''}
                      {preflightCard.iphost ? ` • IPHOST: ${preflightCard.iphost}` : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {onRequestRemoveDuplicatesAll && otherLocs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onRequestRemoveDuplicatesAll(preflightCard.serial, effectiveOltId, iface)}
                      className="px-2.5 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/45 text-[10px] font-semibold text-rose-200 inline-flex items-center gap-1"
                    >
                      Remover duplicatas de todas as outras OLTs ({otherLocs.length})
                    </button>
                  )}
                  {moveCandidate && onRequestMoveAndProvision && request.mode === 'provision' && (
                    <button
                      type="button"
                      onClick={() => {
                        const cleanIp = extractCleanIpv4(mgmtIp);
                        onRequestMoveAndProvision({
                          oldOltId: moveCandidate.oltId,
                          oldOltName: moveCandidate.oltName,
                          oldIface: moveCandidate.iface,
                          oldSerial: activeSerial,
                          newProvision: {
                            oltId: effectiveOltId,
                            iface,
                            serial: normalizeSerialInput(serial),
                            model: effectiveModel || undefined,
                            alias: alias.trim(),
                            flowProfile: flowProfile.trim(),
                            vlanProfile: vlanProfile.trim(),
                            uniPort: uniPort.trim() || '1',
                            ethernetProfile: ethernetProfile.trim(),
                            mgmtIp: cleanIp,
                            mgmtMask: mgmtMask.trim() || '20',
                            mgmtGw: extractCleanIpv4(mgmtGw) || '192.0.2.1',
                            saveConfig,
                            commands: buildPreviewCommands()
                          }
                        });
                      }}
                      className="px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-[10px] font-semibold text-emerald-200 inline-flex items-center gap-1"
                    >
                      <ArrowRightLeft className="w-3 h-3" /> Remover de {moveCandidate.oltName} e provisionar aqui
                    </button>
                  )}
                  {onOpenPon && preflightCard.where.oltId && preflightCard.where.iface && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenPon(preflightCard.where.oltId!, preflightCard.where.iface, preflightCard.serial);
                        onClose();
                      }}
                      className="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[10px] font-medium inline-flex items-center gap-1 shrink-0"
                    >
                      <ExternalLink className="w-3 h-3" /> Abrir PON
                    </button>
                  )}
                </div>
              </div>
            )}

            {preflightCard.unconfigured.length > 0 && request.mode !== 'edit' && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-950/30 border border-emerald-500/35 text-[11px] text-emerald-200">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>
                  Pronta p/ subir em{' '}
                  <strong>
                    {preflightCard.unconfigured[0].oltName} • {preflightCard.unconfigured[0].iface}
                  </strong>
                  {preflightCard.model && preflightCard.model !== '--' ? ` • Modelo: ${preflightCard.model}` : ''}
                </span>
              </div>
            )}

            {preflightCard.verdict === 'NAO_ENCONTRADA' && activeSerial.length >= 6 && request.mode !== 'edit' && (
              <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-400">
                <span>ONU não vista ainda no cache atual.</span>
                <button
                  type="button"
                  disabled={locateBusy}
                  onClick={handleLocateMissing}
                  className="px-2.5 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
                >
                  {locateBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                  <span>{locateBusy ? 'Procurando...' : 'Procurar agora'}</span>
                </button>
              </div>
            )}
          </div>
          );
        })()}

        {/* Passo 1: Identificação & Modelo */}
        <div className="p-3 rounded-xl bg-black border border-zinc-800/90 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] uppercase tracking-wider font-semibold text-zinc-500">
              1. Local &amp; Modelo da ONU
            </span>
            <div className="flex items-center gap-2">
              <Cpu className="w-3.5 h-3.5 text-sky-400" />
              <select
                value={
                  COMMON_MODEL_OPTIONS.some((o) => o.value === manualModel)
                    ? manualModel
                    : effectiveModel
                    ? '__DETECTED__'
                    : ''
                }
                onChange={(e) => {
                  userTouchedModelRef.current = true;
                  const val = e.target.value;
                  if (val === '__DETECTED__') return;
                  setManualModel(val);
                  if (request.mode === 'provision' && !userTouchedProfileRef.current) {
                    const best = pickBestBridgePresetForModel(activePresets, val, activeSerial);
                    applyPreset(best, false);
                  }
                }}
                className="bg-[#09090b] border border-zinc-800 rounded-md px-2 py-1 text-[11px] text-zinc-200"
                title="Filtra automaticamente os scripts compatíveis para o modelo escolhido"
              >
                {effectiveModel && !COMMON_MODEL_OPTIONS.some((o) => o.value === manualModel) && (
                  <option value="__DETECTED__">Detectado: {effectiveModel}</option>
                )}
                {COMMON_MODEL_OPTIONS.map((opt) => (
                  <option key={opt.value || 'none'} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-12 gap-2">
            {olts.length > 0 && request.mode === 'provision' && (
              <div className="col-span-12 sm:col-span-4">
                <label className="text-[11px] text-zinc-500">OLT</label>
                <select
                  value={effectiveOltId}
                  onChange={(e) => {
                    userTouchedLocationRef.current = true;
                    setTargetOltId(e.target.value);
                  }}
                  className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2 py-1.5 text-zinc-100"
                >
                  {olts.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className={request.mode === 'provision' ? 'col-span-5 sm:col-span-3' : 'col-span-5'}>
              <label className="text-[11px] text-zinc-500">Porta GPON</label>
              <select
                value={iface}
                disabled={request.mode === 'edit' || request.mode === 'replace'}
                onChange={(e) => {
                  userTouchedLocationRef.current = true;
                  setIface(e.target.value);
                }}
                className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2 py-1.5 font-mono text-zinc-100 disabled:opacity-60"
              >
                {Array.from({ length: 16 }, (_, i) => `gpon1/${i + 1}`).map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>

            <div className={request.mode === 'provision' ? 'col-span-7 sm:col-span-5' : 'col-span-7'}>
              <label className="text-[11px] text-zinc-500">
                {request.mode === 'replace' ? 'Novo Serial ONU' : 'Serial ONU'}
              </label>
              <input
                type="text"
                required
                disabled={request.mode === 'edit'}
                value={request.mode === 'replace' ? newSerial : serial}
                onChange={(e) =>
                  request.mode === 'replace'
                    ? setNewSerial(normalizeSerialInput(e.target.value))
                    : setSerial(normalizeSerialInput(e.target.value))
                }
                placeholder="prks00..."
                className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100 disabled:opacity-60"
              />
            </div>
          </div>

          {ponOccupancy.tot !== null && (
            <div className="text-[10px] font-mono text-zinc-500 flex items-center justify-between">
              <span>
                Ocupação {iface}: <span className="text-zinc-300">{ponOccupancy.tot}/128</span>
                {ponOccupancy.act !== null ? ` (${ponOccupancy.act} ativas)` : ''}
                {ponOccupancy.avgRx !== null ? ` • Média RX: ${ponOccupancy.avgRx} dBm` : ''}
              </span>
              {hasKnownModel && (
                <span className="text-sky-300 font-sans">Família: {detectedFamily.label}</span>
              )}
            </div>
          )}

          <div>
            <label className="text-[11px] text-zinc-400 font-medium">Alias / PPPoE do Cliente (sem espaços)</label>
            <input
              ref={aliasInputRef}
              type="text"
              value={alias}
              onChange={(e) => setAlias(e.target.value.replace(/\s+/g, '_'))}
              placeholder="ex: joaosilva12"
              className="w-full mt-1 bg-[#09090b] border border-zinc-700 focus:border-sky-500 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100 outline-none"
            />
            {dupAliasHits.length > 0 && (
              <div className="mt-1 text-[11px] text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>Alias já em uso em: {dupAliasHits.slice(0, 2).join(', ')}</span>
              </div>
            )}
          </div>
        </div>

        {/* Passo 2: Recomendados na OLT + Outros Scripts */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] uppercase tracking-wider font-semibold text-zinc-500 flex items-center gap-2">
              <span>
                2. Scripts na OLT —{' '}
                {hasKnownModel ? `Recomendados para ${detectedFamily.label}` : 'Selecione o perfil de serviço'}
              </span>
              {restoredModelHint && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 normal-case">
                  <Sparkles className="w-2.5 h-2.5" /> Último usado p/ {restoredModelHint}
                </span>
              )}
            </span>
            {otherPresets.length > 0 && (
              <button
                type="button"
                onClick={() => setOtherScriptsOpen((v) => !v)}
                className="text-[10px] text-sky-300 hover:text-sky-200 underline flex items-center gap-1"
              >
                {otherScriptsOpen ? 'Recolher outros scripts' : `Ver todos / outros modelos (+${otherPresets.length})`}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {recommendedPresets.map(({ preset: pr, compat }) => {
              const isSelected = pr.id === selectedPresetId;
              return (
                <button
                  key={pr.id}
                  type="button"
                  onClick={() => applyPreset(pr, true)}
                  className={`text-left p-2.5 rounded-xl border transition ${
                    isSelected
                      ? 'bg-zinc-900 border-emerald-500/70 ring-1 ring-emerald-500/30'
                      : 'bg-black border-zinc-800 hover:border-zinc-600'
                  }`}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <span className="text-xs font-semibold text-zinc-100 leading-tight">{pr.label}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {pr.modeTag && (
                        <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[9px] font-mono text-zinc-300">
                          {pr.modeTag}
                        </span>
                      )}
                      {pr.voalleId && (
                        <span className="text-[9px] font-mono text-zinc-500">#{pr.voalleId}</span>
                      )}
                    </div>
                  </div>
                  <div className="mt-1 text-[10px] text-zinc-400 truncate">
                    {pr.summaryHint || `Flow: ${pr.flowProfile || '-'} • VLAN: ${pr.vlanProfile || 'nenhuma'}`}
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9px] font-medium border ${
                        compat.level === 'recommended'
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                          : 'bg-sky-500/10 text-sky-300 border-sky-500/30'
                      }`}
                    >
                      {compat.badge}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Subseção explícita para Outros Scripts na OLT */}
          {otherPresets.length > 0 && otherScriptsOpen && (
            <div className="pt-1 space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider font-semibold text-zinc-500">
                Outros Scripts na OLT (Disponíveis para escolha manual)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {otherPresets.map(({ preset: pr, compat }) => {
                  const isSelected = pr.id === selectedPresetId;
                  return (
                    <button
                      key={pr.id}
                      type="button"
                      onClick={() => applyPreset(pr, true)}
                      className={`text-left p-2 rounded-xl border transition ${
                        isSelected
                          ? 'bg-zinc-900 border-sky-500/60 ring-1 ring-sky-500/30'
                          : compat.level === 'incompatible'
                          ? 'bg-black/60 border-zinc-900 opacity-75 hover:opacity-100 hover:border-zinc-700'
                          : 'bg-black border-zinc-800 hover:border-zinc-600'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] font-semibold text-zinc-200 truncate">{pr.label}</span>
                        {pr.voalleId && <span className="text-[9px] font-mono text-zinc-500">#{pr.voalleId}</span>}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-zinc-500">
                        <span className="truncate">{compat.badge}</span>
                        <span className="font-mono shrink-0">{pr.flowProfile}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {selectedPreset && getPresetCompatibility(selectedPreset, effectiveModel, activeSerial).level === 'incompatible' && (
            <div className="px-3 py-2 rounded-lg bg-amber-950/30 border border-amber-500/40 text-[11px] text-amber-200 flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
              <span>{getPresetCompatibility(selectedPreset, effectiveModel, activeSerial).reason}</span>
            </div>
          )}
        </div>

        {/* IP de Gerência destacado automaticamente para #72 e #87 */}
        {requiresMgmtIpNow && (
          <div className="p-3 rounded-xl bg-sky-950/20 border border-sky-500/35 space-y-2 text-xs">
            <div className="text-[11px] font-semibold text-sky-200 flex items-center justify-between">
              <span>IP de Gerência Obrigatório ({selectedPreset?.label})</span>
              {mgmtIp && preflightCard?.iphost && (
                <span className="text-[10px] font-mono text-emerald-300">Puxado da OLT</span>
              )}
            </div>
            <div className="grid grid-cols-12 gap-2">
              <div className="col-span-6">
                <label className="text-[10px] text-zinc-400">IP Gerência</label>
                <input
                  type="text"
                  value={mgmtIp}
                  onChange={(e) => {
                    setMgmtIp(e.target.value);
                    setFormErr(null);
                  }}
                  placeholder="10.1.x.x"
                  className="w-full mt-1 bg-black border border-zinc-700 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                />
              </div>
              <div className="col-span-2">
                <label className="text-[10px] text-zinc-400">CIDR</label>
                <input
                  type="text"
                  value={mgmtMask}
                  onChange={(e) => setMgmtMask(e.target.value)}
                  className="w-full mt-1 bg-black border border-zinc-700 rounded-lg px-2 py-1.5 font-mono text-zinc-100 text-center"
                />
              </div>
              <div className="col-span-4">
                <label className="text-[10px] text-zinc-400">Gateway</label>
                <input
                  type="text"
                  value={mgmtGw}
                  onChange={(e) => setMgmtGw(e.target.value)}
                  className="w-full mt-1 bg-black border border-zinc-700 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                />
              </div>
            </div>
          </div>
        )}

        {/* Atalho limpo para scripts dentro da ONU em modo Edit (separado dos scripts da OLT) */}
        {request.mode === 'edit' && onOpenOnuScriptsModal && (detectedFamily.isRouterCapable || Boolean(mgmtIp)) && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-black border border-zinc-800 text-[11px]">
            <div className="flex items-center gap-2 text-zinc-300">
              <Router className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>
                Precisa configurar PPPoE / Bridge / DMZ / VoIP <strong>dentro da ONU</strong>?{' '}
                {mgmtIp ? `(IPHOST: ${mgmtIp})` : ''}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenOnuScriptsModal(effectiveOltId, serial, iface);
              }}
              className="px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 font-medium"
            >
              Abrir Scripts na ONU →
            </button>
          </div>
        )}

        {/* Resumo compacto + Accordion de ajuste fino */}
        <div className="rounded-xl bg-black border border-zinc-800/90 overflow-hidden text-xs">
          <button
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
            className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-zinc-900/50 transition"
          >
            <div className="flex items-center gap-2 min-w-0">
              <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <span className="font-mono text-[11px] text-zinc-300 truncate">
                Flow: <strong>{flowProfile || '--'}</strong> • VLAN: <strong>{vlanProfile || 'nenhuma'}</strong> (UNI{' '}
                {uniPort || '1'}) • ETH: <strong>{ethernetProfile || '--'}</strong>
                {mgmtIp.trim() && !requiresMgmtIpNow ? ` • IP: ${mgmtIp.trim()}` : ''}
              </span>
            </div>
            <span className="text-[10px] text-zinc-400 flex items-center gap-1 shrink-0">
              <span>{advancedOpen ? 'Ocultar opções avançadas' : 'Ajuste fino'}</span>
              {advancedOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </span>
          </button>

          {advancedOpen && (
            <div className="p-3 border-t border-zinc-800/80 space-y-2.5">
              <div className="grid grid-cols-12 gap-2">
                <div className="col-span-4">
                  <label className="text-[11px] text-zinc-500">Flow Profile</label>
                  <select
                    value={flowProfile}
                    onChange={(e) => {
                      userTouchedProfileRef.current = true;
                      setSelectedPresetId('');
                      setFlowProfile(e.target.value);
                    }}
                    className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2 py-1.5 font-mono text-zinc-100"
                  >
                    <option value="">-- Nenhum --</option>
                    {flowNames.map((fp) => (
                      <option key={fp} value={fp}>
                        {fp}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-4">
                  <label className="text-[11px] text-zinc-500">VLAN Profile</label>
                  <select
                    value={vlanProfile}
                    onChange={(e) => {
                      userTouchedProfileRef.current = true;
                      setSelectedPresetId('');
                      setVlanProfile(e.target.value);
                    }}
                    className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2 py-1.5 font-mono text-zinc-100"
                  >
                    <option value="">-- Nenhum --</option>
                    {vlanNames.map((vp) => (
                      <option key={vp} value={vp}>
                        {vp}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="text-[11px] text-zinc-500">Ethernet</label>
                  <select
                    value={ethernetProfile}
                    onChange={(e) => {
                      userTouchedProfileRef.current = true;
                      setEthernetProfile(e.target.value);
                    }}
                    className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-1.5 py-1.5 font-mono text-zinc-100"
                  >
                    <option value="">--</option>
                    {ethNames.map((ep) => (
                      <option key={ep} value={ep}>
                        {ep}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="text-[11px] text-zinc-500">UNI</label>
                  <input
                    type="text"
                    value={uniPort}
                    onChange={(e) => {
                      userTouchedProfileRef.current = true;
                      setUniPort(e.target.value);
                    }}
                    className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2 py-1.5 font-mono text-zinc-100 text-center"
                  />
                </div>
              </div>

              {(flowDetail || vlanDetail || ethDetail) && (
                <div className="bg-[#09090b] border border-zinc-800/80 rounded-lg p-2 text-[10px] font-mono space-y-1 text-zinc-400">
                  {flowDetail && (
                    <div>
                      <span className="text-zinc-300 font-semibold">Flow ({flowDetail.name}):</span>{' '}
                      {flowDetail.rules.length > 0
                        ? flowDetail.rules
                            .map((r) => `${r.type || 'rule'} VLAN ${r.vlan || '-'} BW ${r.bandwidthName || '-'} DS ${r.downstream || '-'}`)
                            .join(' | ')
                        : 'Sem regras detalhadas'}
                    </div>
                  )}
                  {vlanDetail && (
                    <div>
                      <span className="text-zinc-300 font-semibold">VLAN ({vlanDetail.name}):</span>{' '}
                      {vlanDetail.rules.length > 0
                        ? vlanDetail.rules.map((r) => `${r.action || '-'} (${r.mode || '-'}) ${r.vlanX || '-'} -> ${r.vlanC || '-'}`).join(' | ')
                        : 'Sem regras detalhadas'}
                    </div>
                  )}
                  {ethDetail && (
                    <div>
                      <span className="text-zinc-300 font-semibold">Ethernet ({ethDetail.name}):</span> auto={ethDetail.autonegotiation || '-'}, speed={ethDetail.speed || '-'}, duplex={ethDetail.duplex || '-'}
                    </div>
                  )}
                </div>
              )}

              {!requiresMgmtIpNow && (
                <div className="grid grid-cols-12 gap-2">
                  <div className="col-span-6">
                    <label className="text-[11px] text-zinc-500">IP Gerência (opcional)</label>
                    <input
                      type="text"
                      value={mgmtIp}
                      onChange={(e) => setMgmtIp(e.target.value)}
                      placeholder="10.1.x.x"
                      className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="text-[11px] text-zinc-500">CIDR</label>
                    <input
                      type="text"
                      value={mgmtMask}
                      onChange={(e) => setMgmtMask(e.target.value)}
                      className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2 py-1.5 font-mono text-zinc-100 text-center"
                    />
                  </div>
                  <div className="col-span-4">
                    <label className="text-[11px] text-zinc-500">Gateway</label>
                    <input
                      type="text"
                      value={mgmtGw}
                      onChange={(e) => setMgmtGw(e.target.value)}
                      className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                    />
                  </div>
                </div>
              )}

              {onSavePresets && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      const label = `${flowProfile || 'Custom'}${vlanProfile ? ` + ${vlanProfile}` : ''}`;
                      const id = `custom_${Date.now()}`;
                      onSavePresets([
                        ...activePresets,
                        { id, label, flowProfile, vlanProfile, uniPort: uniPort || '1', ethernetProfile }
                      ]);
                    }}
                    className="text-[10px] text-zinc-400 hover:text-zinc-100 underline"
                  >
                    + Salvar combinação atual como preset personalizado
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {formErr && (
          <div className="px-3 py-2 rounded-lg bg-rose-950/35 border border-rose-500/45 text-[11px] text-rose-200">
            {formErr}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
          <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={saveConfig}
              onChange={(e) => setSaveConfig(e.target.checked)}
            />
            <span>Salvar na memória da OLT (copy r s)</span>
          </label>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={guard.requestClose}
              className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-300"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black text-xs font-semibold"
            >
              Revisar &amp; Confirmar
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
