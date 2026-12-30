import { RoleTabLayout } from '@/components/TabLayout';

export default function RelawanLayout() {
  return (
    <RoleTabLayout
      tabs={[
        { name: 'tugas', label: 'Tugas', icon: 'car-outline', iconFocused: 'car' },
        { name: 'peta-posko', label: 'Peta Posko', icon: 'map-outline', iconFocused: 'map' },
        { name: 'riwayat', label: 'Riwayat', icon: 'time-outline', iconFocused: 'time' },
        {
          name: 'profil-relawan',
          label: 'Profil',
          icon: 'person-outline',
          iconFocused: 'person',
        },
      ]}
      hiddenScreens={['konfirmasi-pengiriman', 'detail-riwayat']}
    />
  );
}
