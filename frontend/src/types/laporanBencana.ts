export type JenisBencana =
  | 'banjir'
  | 'gempa'
  | 'longsor'
  | 'kebakaran'
  | 'angin_kencang'
  | 'lainnya';

export type TingkatUrgensi = 'kritis' | 'tinggi' | 'sedang' | 'rendah';

export type StatusLaporanBencana = 'menunggu' | 'diproses' | 'selesai' | 'ditolak';

export type AksiTindakLanjut = 'tolak' | 'tautkan_posko' | 'buat_posko' | 'selesai';

export interface LaporanBencanaCreateOut {
  kode_laporan: string;
  status: StatusLaporanBencana;
  created_at: string;
  jenis_bencana: JenisBencana;
  tingkat_urgensi: TingkatUrgensi;
  alamat: string;
  estimasi_terdampak: number;
  foto_kejadian_url: string | null;
}

export interface TimelineItemOut {
  tahap: string;
  label: string;
  waktu: string | null;
  selesai: boolean;
  keterangan: string | null;
}

export interface PenangananPublikOut {
  nama_posko: string;
  kecamatan: string | null;
  alamat_posko: string | null;
  total_pengiriman_aktif: number;
  total_pengiriman_tiba: number;
  timeline: TimelineItemOut[];
}

export interface LaporanBencanaPublikOut {
  kode_laporan: string;
  jenis_bencana: JenisBencana;
  tingkat_urgensi: TingkatUrgensi;
  deskripsi: string;
  alamat: string;
  lat: number;
  lng: number;
  estimasi_terdampak: number;
  nama_pelapor: string;
  no_hp_pelapor_masked: string;
  foto_kejadian_url: string | null;
  status: StatusLaporanBencana;
  alasan_tolak: string | null;
  ditinjau_at: string | null;
  created_at: string;
  updated_at: string;
  penanganan: PenangananPublikOut | null;
}

export interface PoskoRingkasOut {
  id: number;
  nama_posko: string;
  alamat: string;
  lat: number;
  lng: number;
  kapasitas_jiwa: number;
  jml_pengungsi: number;
  is_active: boolean;
}

export interface PoskoTerdekatOut {
  id: number;
  nama_posko: string;
  alamat: string;
  lat: number;
  lng: number;
  kapasitas_jiwa: number;
  jml_pengungsi: number;
  jarak_meter: number;
}

export interface LaporanBencanaAdminItemOut {
  id: number;
  kode_laporan: string | null;
  jenis_bencana: JenisBencana;
  tingkat_urgensi: TingkatUrgensi;
  deskripsi: string;
  alamat: string;
  lat: number;
  lng: number;
  estimasi_terdampak: number;
  nama_pelapor: string;
  no_hp_pelapor: string;
  foto_kejadian: string | null;
  foto_kejadian_url: string | null;
  status: StatusLaporanBencana;
  posko_id: number | null;
  nama_posko: string | null;
  ditinjau_oleh: number | null;
  ditinjau_at: string | null;
  alasan_tolak: string | null;
  created_at: string;
  updated_at: string;
}

export interface LaporanBencanaAdminListOut {
  items: LaporanBencanaAdminItemOut[];
  total: number;
  jumlah_menunggu: number;
}

export interface LaporanBencanaAdminDetailOut extends LaporanBencanaAdminItemOut {
  posko: PoskoRingkasOut | null;
  posko_terdekat: PoskoTerdekatOut[];
}

export interface BuatPoskoPayload {
  nama_posko: string;
  kecamatan?: string | null;
  alamat: string;
  kapasitas_jiwa: number;
  jml_pengungsi?: number | null;
  lat: number;
  lng: number;
  kontak_posko?: string | null;
}

export interface TindakLanjutLaporanIn {
  aksi: AksiTindakLanjut;
  alasan_tolak?: string | null;
  posko_id?: number | null;
  posko_baru?: BuatPoskoPayload | null;
}

export interface UploadFotoLaporan {
  uri: string;
  fileName: string;
  mimeType: string;
}

export interface SubmitPublicLaporanPayload {
  client_request_id: string;
  jenis_bencana: JenisBencana;
  tingkat_urgensi: TingkatUrgensi;
  deskripsi: string;
  alamat: string;
  lat: string;
  lng: string;
  estimasi_terdampak: number;
  nama_pelapor: string;
  no_hp_pelapor: string;
  foto_kejadian?: UploadFotoLaporan | null;
}

export interface SavedLaporanEntry {
  kode_laporan: string;
  jenis_bencana: JenisBencana;
  tingkat_urgensi: TingkatUrgensi;
  alamat: string;
  status: StatusLaporanBencana;
  created_at: string;
  nama_posko?: string | null;
}

export const JENIS_BENCANA_OPTIONS: { value: JenisBencana; label: string }[] = [
  { value: 'banjir', label: 'Banjir' },
  { value: 'gempa', label: 'Gempa' },
  { value: 'longsor', label: 'Longsor' },
  { value: 'kebakaran', label: 'Kebakaran' },
  { value: 'angin_kencang', label: 'Angin Kencang' },
  { value: 'lainnya', label: 'Lainnya' },
];

export const TINGKAT_URGENSI_OPTIONS: {
  value: TingkatUrgensi;
  label: string;
  color: string;
}[] = [
  { value: 'kritis', label: 'Kritis', color: '#DC2626' },
  { value: 'tinggi', label: 'Tinggi', color: '#D97706' },
  { value: 'sedang', label: 'Sedang', color: '#0F3D5E' },
  { value: 'rendah', label: 'Rendah', color: '#16A34A' },
];

export function getJenisBencanaLabel(value: JenisBencana | string): string {
  return (
    JENIS_BENCANA_OPTIONS.find((item) => item.value === value)?.label ?? value
  );
}

export function getTingkatUrgensiLabel(value: TingkatUrgensi | string): string {
  return (
    TINGKAT_URGENSI_OPTIONS.find((item) => item.value === value)?.label ?? value
  );
}

export function getTingkatUrgensiColor(value: TingkatUrgensi | string): string {
  return (
    TINGKAT_URGENSI_OPTIONS.find((item) => item.value === value)?.color ?? '#0F3D5E'
  );
}

export function getStatusLaporanMeta(status: StatusLaporanBencana): {
  label: string;
  shortLabel: string;
  tone: 'warning' | 'primary' | 'success' | 'danger';
} {
  switch (status) {
    case 'menunggu':
      return {
        label: 'Menunggu Verifikasi',
        shortLabel: 'Menunggu',
        tone: 'warning',
      };
    case 'diproses':
      return {
        label: 'Sedang Diproses',
        shortLabel: 'Diproses',
        tone: 'primary',
      };
    case 'selesai':
      return {
        label: 'Selesai',
        shortLabel: 'Selesai',
        tone: 'success',
      };
    case 'ditolak':
      return {
        label: 'Ditolak',
        shortLabel: 'Ditolak',
        tone: 'danger',
      };
  }
}
