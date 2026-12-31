export type AiProvider = 'gemini' | 'groq';

export interface AiFallbackPayload {
  status: 'fallback';
  message: string;
}

export interface OcrManifestItem {
  barang_id: number | null;
  nama_barang: string;
  qty: number;
  satuan: string | null;
  satuan_dasar: string | null;
  perlu_pilih_manual: boolean;
}

export interface OcrManifestResponse {
  provider: AiProvider;
  audit_id: number | null;
  donatur_id: number | null;
  nama_donatur: string | null;
  catatan: string | null;
  items: OcrManifestItem[];
}

export interface ParseRequestItem {
  barang_id: number | null;
  nama_barang: string;
  qty: number;
  satuan: string | null;
  satuan_dasar: string | null;
  perlu_pilih_manual: boolean;
}

export interface ParseRequestResponse {
  provider: AiProvider;
  audit_id: number | null;
  items: ParseRequestItem[];
  catatan_lapangan: string | null;
  tag_urgensi: string[];
}

export interface SummarizeNotesResponse {
  provider: AiProvider;
  start_date: string;
  end_date: string;
  ringkasan_situasi: string;
  prioritas_utama: string[];
  rekomendasi_aksi: string[];
}

export interface VerifyProofResponse {
  provider: AiProvider;
  audit_id: number | null;
  pengiriman_id: number;
  is_valid_proof: boolean;
  ringkasan_deteksi: string;
  alasan: string | null;
}

export interface AiUploadFile {
  uri: string;
  fileName: string;
  mimeType: string;
}
