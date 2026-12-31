import { useLocalSearchParams } from 'expo-router';

import { EvaluasiDssScreen } from '@/components/screens/admin/EvaluasiDssScreen';

export default function AdminEvaluasiDssRoute() {
  const params = useLocalSearchParams<{
    start_date?: string;
    end_date?: string;
  }>();
  const startDate = typeof params.start_date === 'string' ? params.start_date : '';
  const endDate = typeof params.end_date === 'string' ? params.end_date : '';

  return <EvaluasiDssScreen key={`${startDate}|${endDate}`} />;
}
