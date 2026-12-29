import type { Href } from 'expo-router';

import type { UserRole } from '@/types/auth';

export function homeRouteForRole(role: UserRole): Href {
  switch (role) {
    case 'admin':
      return '/beranda' as Href;
    case 'posko':
      return '/posko-saya' as Href;
    case 'relawan':
      return '/tugas' as Href;
  }
}
