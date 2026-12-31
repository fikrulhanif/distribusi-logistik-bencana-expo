import type { StokRealtimeItem, StokRealtimeResponse } from './admin';

export type { StokRealtimeItem, StokRealtimeResponse };

export type MutasiStokTipe =
  | 'masuk'
  | 'keluar_kirim'
  | 'retur'
  | 'penyesuaian'
  | 'selisih';

export interface MutasiStokItem {
  id: number;
  barang_id: number;
  nama_barang: string;
  satuan_dasar: string;
  tipe: MutasiStokTipe | string;
  qty: number;
  referensi_tipe: string;
  referensi_id: number | null;
  catatan: string | null;
  user_id: number;
  nama_user: string;
  created_at: string;
}

export interface PemenuhanBarangItem {
  barang_id: number;
  nama_barang: string;
  satuan_dasar: string;
  total_qty_minta: number;
  total_qty_diterima: number;
  rasio_persen: number;
}

export interface PemenuhanPoskoItem {
  posko_id: number;
  nama_posko: string;
  jumlah_permintaan: number;
  rasio_pemenuhan_persen: number;
  rincian_barang: PemenuhanBarangItem[];
}

export interface DistribusiRingkasan {
  total_pengiriman: number;
  dalam_perjalanan: number;
  terkirim_utuh: number;
  terkirim_sebagian: number;
  gagal_retur: number;
  jumlah_dilaporkan_gagal: number;
}

export interface DistribusiBarangItem {
  barang_id: number;
  nama_barang: string;
  satuan_dasar: string;
  total_qty_kirim: number;
  total_qty_diterima: number;
  total_selisih: number;
  total_qty_dalam_perjalanan: number;
  total_qty_retur: number;
}

export interface DistribusiDetailItem {
  barang_id: number;
  nama_barang: string;
  satuan_dasar: string;
  qty_kirim: number;
  qty_diterima: number | null;
  kondisi: string;
}

export interface DistribusiPengiriman {
  id: number;
  kode_trx: string | null;
  posko_id: number;
  nama_posko: string;
  relawan_id: number;
  nama_relawan: string;
  status: string;
  tgl_kirim: string;
  tgl_tiba: string | null;
  tgl_retur: string | null;
  dilaporkan_gagal_at: string | null;
  alasan_retur: string | null;
  metode_verifikasi: string | null;
  items: DistribusiDetailItem[];
}

export interface DistribusiResponse {
  start_date: string | null;
  end_date: string | null;
  ringkasan: DistribusiRingkasan;
  rincian_barang: DistribusiBarangItem[];
  daftar_pengiriman: DistribusiPengiriman[];
}

export interface EvaluasiDssPosko {
  posko_id: number;
  nama_posko: string;
  total_keputusan: number;
  jumlah_diikuti: number;
  jumlah_override: number;
  persentase_override: number;
}

export interface EvaluasiDssRiwayat {
  id: number;
  pengiriman_id: number | null;
  kode_trx: string | null;
  posko_id: number;
  nama_posko: string;
  skor_urgensi: number;
  rincian_bobot_json: Record<string, unknown>;
  rekomendasi_json: Record<string, unknown>;
  is_override: boolean;
  alasan_override: string | null;
  created_at: string;
}

export interface EvaluasiDssResponse {
  total_keputusan: number;
  jumlah_diikuti: number;
  jumlah_override: number;
  persentase_diikuti: number;
  persentase_override: number;
  rincian_per_posko: EvaluasiDssPosko[];
  riwayat: EvaluasiDssRiwayat[];
}
