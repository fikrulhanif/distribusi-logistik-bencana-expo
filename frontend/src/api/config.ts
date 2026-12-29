import Constants from 'expo-constants';

const API_PORT = 8000;
const API_PREFIX = '/api/v1';
const FALLBACK_LAN_IPV4 = '192.168.1.10';

function getExpoHostIpv4(): string | null {
  const hostUri = Constants.expoConfig?.hostUri;
  if (!hostUri) return null;
  const host = hostUri.split(':')[0]?.trim();
  if (!host || !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  return host;
}

function resolveApiBaseUrl(): string {
  const configuredUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (configuredUrl) {
    return configuredUrl.replace(/\/+$/, '');
  }
  const host = getExpoHostIpv4() ?? FALLBACK_LAN_IPV4;
  return `http://${host}:${API_PORT}${API_PREFIX}`;
}

export const API_BASE_URL = resolveApiBaseUrl();
