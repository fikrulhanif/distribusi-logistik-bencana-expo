export function formatQuantity(
  value: number | null | undefined,
  maxFractionDigits = 2
): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '-';
  return new Intl.NumberFormat('id-ID', { maximumFractionDigits: maxFractionDigits }).format(
    value
  );
}

export function formatScore(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '-';
  return String(Math.round(value));
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  }).format(date);
}

export function formatTodayLabel(): string {
  return new Intl.DateTimeFormat('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  }).format(new Date());
}

export function formatTimeWib(iso: string | null | undefined): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '-';
  const parts = new Intl.DateTimeFormat('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Asia/Jakarta',
  }).formatToParts(date);
  const hour = parts.find((part) => part.type === 'hour')?.value ?? '00';
  const minute = parts.find((part) => part.type === 'minute')?.value ?? '00';
  return `${hour}:${minute} WIB`;
}

interface DecimalParseResult {
  value: number | null;
  error: string | null;
}

export function parseDecimalInput(raw: string, maxDecimals = 2): DecimalParseResult {
  const normalized = raw.trim().replace(',', '.');
  if (!normalized) {
    return { value: null, error: 'Wajib diisi.' };
  }
  if (!/^[+-]?\d+(\.\d+)?$/.test(normalized)) {
    return { value: null, error: 'Format angka tidak valid.' };
  }
  const decimals = normalized.split('.')[1]?.length ?? 0;
  if (decimals > maxDecimals) {
    return { value: null, error: `Maksimal ${maxDecimals} angka desimal.` };
  }
  const value = Number(normalized);
  if (!Number.isFinite(value)) {
    return { value: null, error: 'Format angka tidak valid.' };
  }
  return { value, error: null };
}

export function roundCoordinate(value: number): number {
  return Number(value.toFixed(7));
}
