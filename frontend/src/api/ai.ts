import { isAxiosError } from 'axios';
import { Alert } from 'react-native';

import { api } from './client';
import { getApiErrorMessage } from './errors';
import type {
  AiFallbackPayload,
  AiUploadFile,
  OcrManifestResponse,
  ParseRequestResponse,
  SummarizeNotesResponse,
  VerifyProofResponse,
} from '@/types/ai';

const AI_TIMEOUT_MS = 30000;
const DEFAULT_FALLBACK_MESSAGE =
  'Layanan AI sementara tidak tersedia. Silakan isi data secara manual.';

function extractFallbackMessage(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as Partial<AiFallbackPayload>;
  if (typeof record.message === 'string' && record.message.trim()) {
    return record.message.trim();
  }
  return null;
}

export function isAiFallbackError(error: unknown): boolean {
  if (!isAxiosError(error)) return false;
  if (!error.response) return true;
  if (error.response.status === 503) return true;
  const data = error.response.data;
  return (
    Boolean(data) &&
    typeof data === 'object' &&
    (data as { status?: unknown }).status === 'fallback'
  );
}

export function getAiErrorMessage(
  error: unknown,
  fallback = DEFAULT_FALLBACK_MESSAGE
): string {
  if (isAxiosError(error) && error.response) {
    const fallbackMsg = extractFallbackMessage(error.response.data);
    if (fallbackMsg) return fallbackMsg;
  }
  return getApiErrorMessage(error, fallback);
}

export function alertAiFallback(title: string, error: unknown): string {
  const message = getAiErrorMessage(error);
  Alert.alert(title, message, [{ text: 'Mengerti' }]);
  return message;
}

function appendImageFile(formData: FormData, foto: AiUploadFile) {
  formData.append('image', {
    uri: foto.uri,
    name: foto.fileName,
    type: foto.mimeType,
  } as unknown as Blob);
}

export async function requestOcrManifest(
  foto: AiUploadFile
): Promise<OcrManifestResponse> {
  const formData = new FormData();
  appendImageFile(formData, foto);
  const { data } = await api.post<OcrManifestResponse>(
    '/ai/ocr-manifest',
    formData,
    { timeout: AI_TIMEOUT_MS }
  );
  return data;
}

export async function requestParseMessage(
  text: string
): Promise<ParseRequestResponse> {
  const { data } = await api.post<ParseRequestResponse>(
    '/ai/parse-request',
    { text },
    { timeout: AI_TIMEOUT_MS }
  );
  return data;
}

export async function requestSummarizeNotes(
  startDate: string,
  endDate: string
): Promise<SummarizeNotesResponse> {
  const { data } = await api.post<SummarizeNotesResponse>(
    '/ai/summarize-notes',
    { start_date: startDate, end_date: endDate },
    { timeout: AI_TIMEOUT_MS }
  );
  return data;
}

export async function requestVerifyProof(
  pengirimanId: number,
  foto: AiUploadFile
): Promise<VerifyProofResponse> {
  const formData = new FormData();
  formData.append('pengiriman_id', String(pengirimanId));
  appendImageFile(formData, foto);
  const { data } = await api.post<VerifyProofResponse>(
    '/ai/verify-proof',
    formData,
    { timeout: AI_TIMEOUT_MS }
  );
  return data;
}
