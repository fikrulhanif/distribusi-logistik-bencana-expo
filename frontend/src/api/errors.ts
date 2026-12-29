import { isAxiosError } from 'axios';

interface ValidationIssue {
  msg?: unknown;
}

function extractDetail(data: unknown): string | null {
  if (!data || typeof data !== 'object' || !('detail' in data)) return null;
  const detail = (data as { detail?: unknown }).detail;
  if (typeof detail === 'string' && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => {
        if (item && typeof item === 'object' && 'msg' in item) {
          const msg = (item as ValidationIssue).msg;
          return typeof msg === 'string' ? msg : '';
        }
        return '';
      })
      .filter((msg) => msg.trim().length > 0);
    if (messages.length > 0) return messages.join('\n');
  }
  return null;
}

export function getApiErrorMessage(
  error: unknown,
  fallback = 'Terjadi kesalahan. Silakan coba lagi.'
): string {
  if (isAxiosError(error)) {
    if (!error.response) {
      if (error.code === 'ECONNABORTED') {
        return 'Waktu permintaan habis. Periksa koneksi lalu coba lagi.';
      }
      return 'Tidak dapat terhubung ke server. Periksa koneksi jaringan Anda.';
    }
    const detail = extractDetail(error.response.data);
    if (detail) return detail;
    if (error.response.status === 401) return 'Sesi Anda telah berakhir. Silakan masuk kembali.';
    if (error.response.status >= 500) return 'Server sedang mengalami gangguan. Coba beberapa saat lagi.';
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
