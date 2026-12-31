import { useRouter } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Alert } from 'react-native';

import {
  api,
  setUnauthorizedHandler,
  type UnauthorizedReason,
} from '@/api/client';
import { clearToken, getToken, saveToken } from '@/api/storage';
import type { AuthUser, LoginResponse } from '@/types/auth';

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const sessionActiveRef = useRef(false);
  const unauthorizedHandledRef = useRef(false);

  const logout = useCallback(async () => {
    sessionActiveRef.current = false;
    await clearToken();
    setToken(null);
    setUser(null);
  }, []);

  const handleUnauthorized = useCallback(
    (reason: UnauthorizedReason) => {
      if (!sessionActiveRef.current || unauthorizedHandledRef.current) return;
      unauthorizedHandledRef.current = true;
      sessionActiveRef.current = false;

      void (async () => {
        try {
          await clearToken();
        } finally {
          setToken(null);
          setUser(null);
          router.replace('/login');
          Alert.alert(
            'Sesi Berakhir',
            reason === 'account_inactive'
              ? 'Akun Anda telah dinonaktifkan oleh Admin. Silakan hubungi Admin untuk mengaktifkannya kembali.'
              : 'Sesi Anda telah berakhir. Silakan masuk kembali.'
          );
        }
      })();
    },
    [router]
  );

  useEffect(() => {
    return setUnauthorizedHandler(handleUnauthorized);
  }, [handleUnauthorized]);

  useEffect(() => {
    let active = true;

    const restoreSession = async () => {
      try {
        const storedToken = await getToken();
        if (!storedToken) {
          if (active) {
            setToken(null);
            setUser(null);
          }
          return;
        }
        const { data } = await api.get<AuthUser>('/auth/me');
        if (active) {
          sessionActiveRef.current = true;
          unauthorizedHandledRef.current = false;
          setToken(storedToken);
          setUser(data);
        }
      } catch {
        await clearToken();
        if (active) {
          sessionActiveRef.current = false;
          setToken(null);
          setUser(null);
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };

    void restoreSession();
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (email: string, password: string): Promise<AuthUser> => {
    const { data } = await api.post<LoginResponse>('/auth/login', {
      email: email.trim(),
      password,
    });
    await saveToken(data.access_token);
    sessionActiveRef.current = true;
    unauthorizedHandledRef.current = false;
    setToken(data.access_token);
    setUser(data.user);
    return data.user;
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, token, isLoading, login, logout }),
    [user, token, isLoading, login, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth harus digunakan di dalam AuthProvider');
  }
  return context;
}
