import type { AuthUser, UserRole } from '@/types/auth';

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin Gudang',
  posko: 'Koordinator Posko',
  relawan: 'Relawan Pengantar',
};

export function getRoleLabel(role: UserRole | null | undefined): string {
  if (!role) return '-';
  return ROLE_LABELS[role] ?? role;
}

export function getHeaderSubtitle(user: AuthUser | null): string {
  if (!user) return '';
  if (user.role === 'admin') return 'Gudang Utama Kota Padang';
  if (user.role === 'posko') return 'Koordinator Posko';
  return `Relawan · ${user.nama}`;
}
