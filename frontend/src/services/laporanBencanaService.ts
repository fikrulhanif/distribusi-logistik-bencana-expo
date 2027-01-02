import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'axios';

import { api } from '@/api/client';
import { API_BASE_URL } from '@/api/config';
import type {
  JenisBencana,
  LaporanBencanaAdminDetailOut,
  LaporanBencanaAdminListOut,
  LaporanBencanaCreateOut,
  LaporanBencanaPublikOut,
  SavedLaporanEntry,
  StatusLaporanBencana,
  SubmitPublicLaporanPayload,
  TindakLanjutLaporanIn,
} from '@/types/laporanBencana';

const SAVED_REPORTS_KEY = 'logisiaga:public:saved_reports';
const MAX_SAVED_REPORTS = 20;

/**
 * Instance Axios khusus jalur publik (tanpa Authorization header dan tanpa
 * interceptor 401/403 sesi internal).
 */
const publicApi = create({
  baseURL: API_BASE_URL,
  timeout: 25000,
  headers: {
    Accept: 'application/json',
  },
});

export async function submitPublicLaporanBencana(
  payload: SubmitPublicLaporanPayload
): Promise<{ data: LaporanBencanaCreateOut; status: number }> {
  const formData = new FormData();
  formData.append('client_request_id', payload.client_request_id);
  formData.append('jenis_bencana', payload.jenis_bencana);
  formData.append('tingkat_urgensi', payload.tingkat_urgensi);
  formData.append('deskripsi', payload.deskripsi.trim());
  formData.append('alamat', payload.alamat.trim());
  formData.append('lat', payload.lat.trim());
  formData.append('lng', payload.lng.trim());
  formData.append('estimasi_terdampak', String(payload.estimasi_terdampak));
  formData.append('nama_pelapor', payload.nama_pelapor.trim());
  formData.append('no_hp_pelapor', payload.no_hp_pelapor.trim());

  if (payload.foto_kejadian) {
    formData.append('foto_kejadian', {
      uri: payload.foto_kejadian.uri,
      name: payload.foto_kejadian.fileName,
      type: payload.foto_kejadian.mimeType,
    } as unknown as Blob);
  }

  const response = await publicApi.post<LaporanBencanaCreateOut>(
    '/public/laporan-bencana',
    formData
  );
  return { data: response.data, status: response.status };
}

export async function fetchPublicLaporanBencana(
  kodeLaporan: string
): Promise<LaporanBencanaPublikOut> {
  const normalized = kodeLaporan.trim().toUpperCase();
  const { data } = await publicApi.get<LaporanBencanaPublikOut>(
    `/public/laporan-bencana/${encodeURIComponent(normalized)}`
  );
  return data;
}

export interface ListLaporanAdminParams {
  status?: StatusLaporanBencana;
  jenis_bencana?: JenisBencana;
  search?: string;
}

export async function fetchAdminLaporanBencanaList(
  params: ListLaporanAdminParams = {}
): Promise<LaporanBencanaAdminListOut> {
  const { data } = await api.get<LaporanBencanaAdminListOut>('/laporan-bencana', {
    params,
  });
  return data;
}

export async function fetchAdminLaporanBencanaDetail(
  laporanId: number
): Promise<LaporanBencanaAdminDetailOut> {
  const { data } = await api.get<LaporanBencanaAdminDetailOut>(
    `/laporan-bencana/${laporanId}`
  );
  return data;
}

export async function tindakLanjutLaporanBencana(
  laporanId: number,
  payload: TindakLanjutLaporanIn
): Promise<LaporanBencanaAdminDetailOut> {
  const { data } = await api.patch<LaporanBencanaAdminDetailOut>(
    `/laporan-bencana/${laporanId}/tindak-lanjut`,
    payload
  );
  return data;
}

export async function loadSavedPublicReports(): Promise<SavedLaporanEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(SAVED_REPORTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is SavedLaporanEntry => {
        if (!item || typeof item !== 'object') return false;
        const candidate = item as Partial<SavedLaporanEntry>;
        return (
          typeof candidate.kode_laporan === 'string' &&
          candidate.kode_laporan.trim().length > 0 &&
          typeof candidate.created_at === 'string'
        );
      })
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );
  } catch {
    return [];
  }
}

export async function upsertSavedPublicReport(
  entry: SavedLaporanEntry
): Promise<SavedLaporanEntry[]> {
  const current = await loadSavedPublicReports();
  const normalizedKode = entry.kode_laporan.trim().toUpperCase();
  const next: SavedLaporanEntry[] = [
    { ...entry, kode_laporan: normalizedKode },
    ...current.filter(
      (item) => item.kode_laporan.trim().toUpperCase() !== normalizedKode
    ),
  ].slice(0, MAX_SAVED_REPORTS);

  try {
    await AsyncStorage.setItem(SAVED_REPORTS_KEY, JSON.stringify(next));
  } catch {
    // Penyimpanan riwayat lokal bersifat pendukung; jangan gagalkan alur utama.
  }
  return next;
}

export async function removeSavedPublicReport(
  kodeLaporan: string
): Promise<SavedLaporanEntry[]> {
  const current = await loadSavedPublicReports();
  const normalizedKode = kodeLaporan.trim().toUpperCase();
  const next = current.filter(
    (item) => item.kode_laporan.trim().toUpperCase() !== normalizedKode
  );
  try {
    await AsyncStorage.setItem(SAVED_REPORTS_KEY, JSON.stringify(next));
  } catch {
    // Abaikan kegagalan tulis lokal.
  }
  return next;
}
