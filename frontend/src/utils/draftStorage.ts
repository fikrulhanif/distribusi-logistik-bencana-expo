import AsyncStorage from '@react-native-async-storage/async-storage';

const DRAFT_PREFIX = 'logisiaga:draft:';

function buildDraftStorageKey(key: string): string {
  return `${DRAFT_PREFIX}${key}`;
}

export function buildDraftKey(scope: string, userId?: number | null): string {
  const owner =
    typeof userId === 'number' && Number.isFinite(userId) ? String(userId) : 'anon';
  return `${scope}:${owner}`;
}

export async function saveDraft<T>(key: string, data: T): Promise<void> {
  try {
    await AsyncStorage.setItem(buildDraftStorageKey(key), JSON.stringify(data));
  } catch {
    // Draf bersifat opsional; kegagalan penyimpanan tidak boleh menghentikan alur form.
  }
}

export async function loadDraft<T>(key: string): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(buildDraftStorageKey(key));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || parsed === undefined) return null;
    return parsed as T;
  } catch {
    return null;
  }
}

export async function clearDraft(key: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(buildDraftStorageKey(key));
  } catch {
    // Abaikan kegagalan pembersihan draf agar pengguna tetap dapat melanjutkan.
  }
}
