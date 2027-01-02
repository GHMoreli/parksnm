import React from 'react';

export const HAS_VOALLE_SYNC = false;
export const HAS_HUB_SYNC = false;

export interface VoalleConnectModalProps {
  open?: boolean;
  operatorUsername?: string;
  initialStatus?: any;
  onClose?: () => void;
  onStatusUpdated?: (next: any) => void;
  [key: string]: unknown;
}

export interface HubStatusPanelProps {
  isAdminOrNoc?: boolean;
  onSyncComplete?: () => void;
  [key: string]: unknown;
}

export const VoalleConnectModal: React.FC<VoalleConnectModalProps> = () => null;
export const HubStatusPanel: React.FC<HubStatusPanelProps> = () => null;
