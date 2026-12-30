import type { BadgeTone } from '@/components/ui/Badge';
import { Colors } from '@/constants/theme';

export interface StatusMeta {
  label: string;
  tone: BadgeTone;
}

export const URGENCY_META: Record<string, StatusMeta> = {
  sangat_mendesak: { label: 'Sangat Mendesak', tone: 'danger' },
  siaga: { label: 'Siaga', tone: 'warning' },
  aman: { label: 'Aman', tone: 'success' },
};

export function getUrgencyMeta(status: string | null | undefined): StatusMeta {
  if (status && URGENCY_META[status]) return URGENCY_META[status];
  return { label: 'Belum Dihitung', tone: 'neutral' };
}

export const PERMINTAAN_STATUS_META: Record<string, StatusMeta> = {
  menunggu: { label: 'Menunggu Keputusan', tone: 'warning' },
  disetujui: { label: 'Disetujui', tone: 'primary' },
  diproses_sebagian: { label: 'Diproses Sebagian', tone: 'warning' },
  selesai: { label: 'Selesai', tone: 'success' },
  ditolak: { label: 'Ditolak', tone: 'danger' },
};

export function getPermintaanStatusMeta(status: string): StatusMeta {
  return PERMINTAAN_STATUS_META[status] ?? { label: 'Status Tidak Dikenal', tone: 'neutral' };
}

export function getUrgencyColor(status: string | null | undefined): string {
  if (status === 'sangat_mendesak') return Colors.statusMendesak;
  if (status === 'siaga') return Colors.statusSiaga;
  if (status === 'aman') return Colors.statusAman;
  return Colors.secondary;
}
