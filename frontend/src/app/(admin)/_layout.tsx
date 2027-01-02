import { RoleTabLayout } from '@/components/TabLayout';

export default function AdminLayout() {
  return (
    <RoleTabLayout
      tabs={[
        { name: 'beranda', label: 'Beranda', icon: 'home-outline', iconFocused: 'home' },
        { name: 'master', label: 'Master', icon: 'grid-outline', iconFocused: 'grid' },
        { name: 'distribusi', label: 'Distribusi', icon: 'car-outline', iconFocused: 'car' },
        { name: 'laporan', label: 'Laporan', icon: 'bar-chart-outline', iconFocused: 'bar-chart' },
        { name: 'profil-admin', label: 'Profil', icon: 'person-outline', iconFocused: 'person' },
      ]}
      hiddenScreens={[
        'create-donasi',
        'penyesuaian-stok',
        'detail-permintaan-admin',
        'create-pengiriman',
        'detail-pengiriman',
        'mutasi-stok',
        'evaluasi-dss',
        'riwayat-donasi',
        'peta-posko-admin',
        'master-kategori',
        'master-barang',
        'master-donatur',
        'master-posko',
        'master-user',
        'laporan-bencana',
      ]}
    />
  );
}
