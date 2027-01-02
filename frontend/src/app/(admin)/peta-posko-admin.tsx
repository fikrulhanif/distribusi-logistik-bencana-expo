import type { Href } from 'expo-router';

import { PetaPoskoScreen } from '@/components/screens/relawan/PetaPoskoScreen';

export default function AdminPetaPoskoScreen() {
  return (
    <PetaPoskoScreen
      showBackLink
      fallbackHref={'/beranda' as Href}
      enableLaporanLayer
    />
  );
}
