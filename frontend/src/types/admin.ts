export type JenisKebutuhan = 'harian' | 'sekali';
export type TipeDonatur = 'instansi' | 'komunitas' | 'individu';

export interface KategoriBarang {
  id: number;
  nama_kategori: string;
  deskripsi: string | null;
  is_active: boolean;
}

export interface BarangLogistik {
  id: number;
  kategori_id: number;
  nama_barang: string;
  satuan_dasar: string;
  nama_kemasan: string | null;
  isi_per_kemasan: number | null;
  is_pokok: boolean;
  kebutuhan_per_orang: number | null;
  jenis_kebutuhan: JenisKebutuhan | null;
  stok_gudang: number;
  stok_dalam_perjalanan: number;
  min_stok_alert: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Donatur {
  id: number;
  nama_donatur: string;
  tipe: TipeDonatur;
  kontak: string | null;
  is_active: boolean;
}

export interface DonasiMasukItem {
  id: number;
  barang_id: number;
  qty: number;
  tgl_kedaluwarsa: string | null;
}

export interface DonasiMasuk {
  id: number;
  client_request_id: string;
  donatur_id: number;
  admin_id: number;
  tgl_masuk: string;
  foto_nota: string | null;
  foto_nota_url: string | null;
  catatan: string | null;
  items: DonasiMasukItem[];
}

export interface Posko {
  id: number;
  nama_posko: string;
  alamat: string;
  lat: number;
  lng: number;
  kapasitas_jiwa: number;
  jml_pengungsi: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  skor_prioritas?: number | null;
  status_urgensi?: string | null;
  tgl_kirim_terakhir?: string | null;
}

export interface RincianBobot {
  s_okupansi: number;
  s_defisit: number;
  s_jeda: number;
  bobot_okupansi: number;
  bobot_defisit: number;
  bobot_jeda: number;
  kontribusi_okupansi: number;
  kontribusi_defisit: number;
  kontribusi_jeda: number;
  hari_jeda: number | null;
}

export interface PoskoPetaItem extends Posko {
  skor_prioritas: number;
  status_urgensi: string;
  jarak_km: number | null;
  rincian_bobot: RincianBobot;
}

export interface UserAccount {
  id: number;
  nama: string;
  email: string;
  no_hp: string | null;
  role: 'admin' | 'posko' | 'relawan';
  posko_id: number | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface StokRealtimeItem {
  barang_id: number;
  nama_barang: string;
  kategori_id: number;
  nama_kategori: string;
  satuan_dasar: string;
  stok_gudang: number;
  stok_dalam_perjalanan: number;
  total_stok: number;
  min_stok_alert: number;
  is_stok_menipis: boolean;
}

export interface StokRealtimeResponse {
  generated_at: string;
  ringkasan: {
    total_item: number;
    jumlah_item_menipis: number;
  };
  items: StokRealtimeItem[];
}

export interface PengirimanRingkas {
  id: number;
  kode_trx: string | null;
  posko_id: number;
  nama_posko: string;
  relawan_id: number;
  nama_relawan: string;
  status: 'dalam_perjalanan' | 'terkirim_utuh' | 'terkirim_sebagian' | 'gagal_retur';
  tgl_kirim: string;
  tgl_tiba: string | null;
  dilaporkan_gagal_at: string | null;
  alasan_retur: string | null;
}
