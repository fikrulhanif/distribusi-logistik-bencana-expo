import { RoleTabLayout } from '@/components/TabLayout';

export default function PoskoLayout() {
  return (
    <RoleTabLayout
      tabs={[
        {
          name: 'posko-saya',
          label: 'Posko Saya',
          icon: 'home-outline',
          iconFocused: 'home',
        },
        {
          name: 'permintaan',
          label: 'Permintaan',
          icon: 'document-text-outline',
          iconFocused: 'document-text',
        },
        {
          name: 'penerimaan',
          label: 'Penerimaan',
          icon: 'qr-code-outline',
          iconFocused: 'qr-code',
        },
        {
          name: 'profil-posko',
          label: 'Profil',
          icon: 'person-outline',
          iconFocused: 'person',
        },
      ]}
      hiddenScreens={['create-permintaan', 'detail-permintaan']}
    />
  );
}
