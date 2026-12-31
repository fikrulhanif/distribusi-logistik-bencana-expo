import { create, isAxiosError } from 'axios';

import { API_BASE_URL } from './config';
import { getToken } from './storage';

export type UnauthorizedReason = 'session_expired' | 'account_inactive';
export type UnauthorizedHandler = (reason: UnauthorizedReason) => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): () => void {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) {
      unauthorizedHandler = null;
    }
  };
}

function extractDetailText(data: unknown): string {
  if (!data || typeof data !== 'object' || !('detail' in data)) return '';
  const detail = (data as { detail?: unknown }).detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (!item || typeof item !== 'object' || !('msg' in item)) return '';
        const msg = (item as { msg?: unknown }).msg;
        return typeof msg === 'string' ? msg : '';
      })
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

function isLoginRequest(url: string | undefined): boolean {
  if (!url) return false;
  return url.replace(/[?#].*$/, '').replace(/\/+$/, '').endsWith('/auth/login');
}

export const api = create({
  baseURL: API_BASE_URL,
  timeout: 20000,
  headers: {
    Accept: 'application/json',
  },
});

api.interceptors.request.use(async (config) => {
  const token = await getToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  config.headers.Accept = 'application/json';
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error: unknown) => {
    if (isAxiosError(error) && error.response && !isLoginRequest(error.config?.url)) {
      const status = error.response.status;
      if (status === 401) {
        unauthorizedHandler?.('session_expired');
      } else if (status === 403) {
        const detail = extractDetailText(error.response.data).toLowerCase();
        if (detail.includes('tidak aktif')) {
          unauthorizedHandler?.('account_inactive');
        }
      }
    }
    return Promise.reject(error);
  }
);
