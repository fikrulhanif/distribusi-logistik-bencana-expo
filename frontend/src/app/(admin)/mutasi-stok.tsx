import { useLocalSearchParams } from 'expo-router';

import { MutasiStokScreen } from '@/components/screens/admin/MutasiStokScreen';

export default function AdminMutasiStokRoute() {
  const params = useLocalSearchParams<{
    start_date?: string;
    end_date?: string;
  }>();
  const startDate = typeof params.start_date === 'string' ? params.start_date : '';
  const endDate = typeof params.end_date === 'string' ? params.end_date : '';

  return <MutasiStokScreen key={`${startDate}|${endDate}`} />;
}
