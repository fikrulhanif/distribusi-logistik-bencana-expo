export type UserRole = 'admin' | 'posko' | 'relawan';

export interface AuthUser {
  id: number;
  nama: string;
  email: string;
  role: UserRole;
  posko_id: number | null;
  no_hp?: string | null;
  is_active?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface LoginResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  user: AuthUser;
}

export interface PoskoSummary {
  id: number;
  nama_posko: string;
  alamat: string;
  lat: number;
  lng: number;
  kapasitas_jiwa: number;
  jml_pengungsi: number;
  is_active: boolean;
  skor_prioritas?: number | null;
  status_urgensi?: string | null;
}
