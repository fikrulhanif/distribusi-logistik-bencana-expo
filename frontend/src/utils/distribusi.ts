import type { BadgeTone } from '@/components/ui/Badge';

export interface StatusMeta {
  label: string;
  tone: BadgeTone;
}

export const PENGIRIMAN_STATUS_META: Record<string, StatusMeta> = {
  dalam_perjalanan: { label: 'Dalam Perjalanan', tone: 'warning' },
  terkirim_utuh: { label: 'Terkirim Utuh', tone: 'success' },
  terkirim_sebagian: { label: 'Terkirim Sebagian', tone: 'warning' },
  gagal_retur: { label: 'Gagal Retur', tone: 'danger' },
};

export function getPengirimanStatusMeta(status: string): StatusMeta {
  return (
    PENGIRIMAN_STATUS_META[status] ?? {
      label: 'Status Tidak Dikenal',
      tone: 'neutral',
    }
  );
}

export const FINAL_PENGIRIMAN_STATUSES = [
  'terkirim_utuh',
  'terkirim_sebagian',
  'gagal_retur',
] as const;

export function isFinalPengirimanStatus(status: string): boolean {
  return (FINAL_PENGIRIMAN_STATUSES as readonly string[]).includes(status);
}

export const KONDISI_LABELS: Record<string, string> = {
  baik: 'Baik',
  rusak_sebagian: 'Rusak Sebagian',
  kurang: 'Kurang',
};

export function getKondisiLabel(kondisi: string | null | undefined): string {
  if (!kondisi) return '-';
  return KONDISI_LABELS[kondisi] ?? kondisi;
}

export function formatPin(pin: string): string {
  if (pin.length === 6) return `${pin.slice(0, 3)} ${pin.slice(3)}`;
  return pin;
}
