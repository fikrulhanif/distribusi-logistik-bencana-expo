import { Redirect } from 'expo-router';

import { homeRouteForRole } from '@/constants/routes';
import { useAuth } from '@/context/AuthContext';

export default function Index() {
  const { user } = useAuth();

  if (!user) {
    return <Redirect href="/login" />;
  }

  return <Redirect href={homeRouteForRole(user.role)} />;
}
