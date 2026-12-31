import type { BadgeTone } from '@/components/ui/Badge';
import { Colors } from '@/constants/theme';

export type LaporanPeriodKey = 'today' | '7d' | '30d';

export interface LaporanPeriodOption {
  key: LaporanPeriodKey;
  label: string;
  days: number;
}

export const LAPORAN_PERIOD_OPTIONS: LaporanPeriodOption[] = [
  { key: 'today', label: 'Hari Ini', days: 0 },
  { key: '7d', label: '7 Hari', days: 6 },
  { key: '30d', label: '30 Hari', days: 29 },
];

export function getWibDateString(offsetDays = 0): string {
  const target = new Date(Date.now() + offsetDays * 86_400_000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(target);
  const year = parts.find((part) => part.type === 'year')?.value ?? '2026';
  const month = parts.find((part) => part.type === 'month')?.value ?? '01';
  const day = parts.find((part) => part.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

export function getPeriodDateRange(key: LaporanPeriodKey): {
  startDate: string;
  endDate: string;
} {
  const option =
    LAPORAN_PERIOD_OPTIONS.find((item) => item.key === key) ??
    LAPORAN_PERIOD_OPTIONS[1];
  return {
    startDate: getWibDateString(-option.days),
    endDate: getWibDateString(0),
  };
}

export function formatShortDateId(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  const date = new Date(Date.UTC(y, m - 1, d, 5, 0, 0));
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  }).format(date);
}

export function formatDateRangeLabel(startDate: string, endDate: string): string {
  if (startDate === endDate) return formatShortDateId(startDate);
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  if (!sy || !sm || !sd || !ey || !em || !ed) {
    return `${startDate} - ${endDate}`;
  }
  const endText = formatShortDateId(endDate);
  if (sy === ey && sm === em) {
    return `${sd}–${endText}`;
  }
  if (sy === ey) {
    const startNoYear = new Intl.DateTimeFormat('id-ID', {
      day: 'numeric',
      month: 'short',
      timeZone: 'Asia/Jakarta',
    }).format(new Date(Date.UTC(sy, sm - 1, sd, 5, 0, 0)));
    return `${startNoYear}–${endText}`;
  }
  return `${formatShortDateId(startDate)}–${endText}`;
}

export function getPemenuhanColor(persen: number): string {
  if (persen >= 70) return Colors.statusAman;
  if (persen >= 40) return Colors.statusSiaga;
  return Colors.statusMendesak;
}

export function getPemenuhanTone(persen: number): BadgeTone {
  if (persen >= 70) return 'success';
  if (persen >= 40) return 'warning';
  return 'danger';
}

export function getMutasiTipeMeta(tipe: string): {
  label: string;
  tone: BadgeTone;
} {
  switch (tipe) {
    case 'masuk':
      return { label: 'Masuk', tone: 'success' };
    case 'keluar_kirim':
      return { label: 'Keluar Kirim', tone: 'primary' };
    case 'retur':
      return { label: 'Retur', tone: 'warning' };
    case 'penyesuaian':
      return { label: 'Penyesuaian', tone: 'neutral' };
    case 'selisih':
      return { label: 'Selisih', tone: 'danger' };
    default:
      return { label: tipe, tone: 'neutral' };
  }
}

export function formatShortLabel(text: string, maxLen = 14): string {
  const cleaned = text.replace(/^Posko\s+/i, '').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trim()}…`;
}

export function getReferensiLabel(tipe: string, id: number | null): string {
  const labels: Record<string, string> = {
    donasi: 'Donasi',
    donasi_masuk: 'Donasi',
    transaksi_masuk: 'Donasi Masuk',
    pengiriman: 'Pengiriman',
    penyesuaian: 'Penyesuaian',
    retur: 'Retur',
    konfirmasi: 'Konfirmasi',
  };
  const label = labels[tipe] ?? tipe;
  return id !== null ? `${label} #${id}` : label;
}
