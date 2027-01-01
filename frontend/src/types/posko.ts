export type PermintaanStatus =
  | 'menunggu'
  | 'disetujui'
  | 'diproses_sebagian'
  | 'selesai'
  | 'ditolak';

export interface DetailPermintaanItem {
  id: number;
  barang_id: number;
  nama_barang: string;
  satuan_dasar: string;
  qty_minta: number;
  qty_dalam_perjalanan: number;
  qty_diterima: number;
  qty_sisa: number;
}

export interface PermintaanPengirimanRingkas {
  id: number;
  kode_trx: string | null;
  status: string;
}

export interface PermintaanPosko {
  id: number;
  client_request_id: string;
  posko_id: number;
  nama_posko: string;
  created_by: number;
  catatan_lapangan: string | null;
  tag_urgensi: string[] | null;
  status: PermintaanStatus;
  diputuskan_oleh: number | null;
  diputuskan_at: string | null;
  alasan_tolak: string | null;
  tgl_minta: string;
  items: DetailPermintaanItem[];
  semua_sudah_dialokasikan: boolean;
  pengiriman_terkait: PermintaanPengirimanRingkas[];
}

export interface StokPoskoItem {
  id: number;
  posko_id: number;
  barang_id: number;
  nama_barang: string;
  satuan_dasar: string;
  nama_kemasan: string | null;
  isi_per_kemasan: number | null;
  is_pokok: boolean;
  sisa_stok: number;
  updated_at: string;
}

export interface PengirimanItem {
  id: number;
  barang_id: number;
  nama_barang: string;
  satuan_dasar: string;
  qty_kirim: number;
  qty_diterima: number | null;
  kondisi: string;
}

export interface PengirimanPosko {
  id: number;
  client_request_id: string;
  kode_trx: string | null;
  permintaan_id: number | null;
  posko_id: number;
  nama_posko: string;
  posko_lat: number | null;
  posko_lng: number | null;
  admin_id: number;
  relawan_id: number;
  nama_relawan: string;
  status: string;
  is_override: boolean;
  alasan_override: string | null;
  tgl_kirim: string;
  tgl_tiba: string | null;
  pin_dibuka_admin_at: string | null;
  dilaporkan_gagal_at: string | null;
  alasan_retur: string | null;
  tgl_retur: string | null;
  retur_oleh: number | null;
  qr_used_at: string | null;
  metode_verifikasi: string | null;
  diterima_oleh: number | null;
  lat_terima: number | null;
  lng_terima: number | null;
  catatan_selisih: string | null;
  foto_bukti: string | null;
  foto_bukti_url: string | null;
  items: PengirimanItem[];
}

export interface KodePengiriman {
  pengiriman_id: number;
  kode_trx: string | null;
  qr_token: string;
  pin_verifikasi: string;
  qr_used_at: string | null;
}
