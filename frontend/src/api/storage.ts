import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const TOKEN_KEY = 'logisiaga_access_token';

interface WebStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getWebStorage(): WebStorage | null {
  const storage = (globalThis as { localStorage?: WebStorage }).localStorage;
  return storage ?? null;
}

export async function getToken(): Promise<string | null> {
  if (Platform.OS === 'web') {
    try {
      return getWebStorage()?.getItem(TOKEN_KEY) ?? null;
    } catch {
      return null;
    }
  }
  return SecureStore.getItemAsync(TOKEN_KEY);
}

export async function saveToken(token: string): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      getWebStorage()?.setItem(TOKEN_KEY, token);
    } catch {
      // Abaikan kegagalan penyimpanan web agar alur login tetap berjalan.
    }
    return;
  }
  await SecureStore.setItemAsync(TOKEN_KEY, token);
}

export async function clearToken(): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      getWebStorage()?.removeItem(TOKEN_KEY);
    } catch {
      // Abaikan kegagalan penghapusan web.
    }
    return;
  }
  await SecureStore.deleteItemAsync(TOKEN_KEY);
}
