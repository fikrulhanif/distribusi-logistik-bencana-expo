import axios from 'axios';
import { File, Paths } from 'expo-file-system';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';

import { api } from '@/api/client';
import { resolveFileUrl } from '@/api/config';
import type { SummarizeNotesResponse } from '@/types/ai';
import type {
  DistribusiResponse,
  EvaluasiDssResponse,
  PemenuhanPoskoItem,
  StokRealtimeResponse,
} from '@/types/laporan';
import type { PengirimanPosko } from '@/types/posko';
import { getKondisiLabel, getPengirimanStatusMeta } from '@/utils/distribusi';
import {
  formatDateTime,
  formatQuantity,
  formatTodayLabel,
} from '@/utils/format';
import {
  formatDateRangeLabel,
  getPemenuhanColor,
} from '@/utils/laporan';
import { formatCoordinate } from '@/utils/maps';

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let output = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b1 = bytes[i] ?? 0;
    const hasB2 = i + 1 < bytes.length;
    const hasB3 = i + 2 < bytes.length;
    const b2 = hasB2 ? bytes[i + 1] : 0;
    const b3 = hasB3 ? bytes[i + 2] : 0;

    const triplet = (b1 << 16) | (b2 << 8) | b3;
    output += BASE64_CHARS[(triplet >> 18) & 0x3f];
    output += BASE64_CHARS[(triplet >> 12) & 0x3f];
    output += hasB2 ? BASE64_CHARS[(triplet >> 6) & 0x3f] : '=';
    output += hasB3 ? BASE64_CHARS[triplet & 0x3f] : '=';
  }
  return output;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const cleaned = base64.replace(/[^A-Za-z0-9+/=]/g, '');
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const byteLength = Math.floor((cleaned.length * 3) / 4) - padding;
  const bytes = new Uint8Array(byteLength);

  let byteIndex = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const c1 = BASE64_CHARS.indexOf(cleaned[i] ?? 'A');
    const c2 = BASE64_CHARS.indexOf(cleaned[i + 1] ?? 'A');
    const c3 =
      cleaned[i + 2] === '=' ? 0 : BASE64_CHARS.indexOf(cleaned[i + 2] ?? 'A');
    const c4 =
      cleaned[i + 3] === '=' ? 0 : BASE64_CHARS.indexOf(cleaned[i + 3] ?? 'A');

    const triplet = (c1 << 18) | (c2 << 12) | (c3 << 6) | c4;
    if (byteIndex < byteLength) bytes[byteIndex++] = (triplet >> 16) & 0xff;
    if (byteIndex < byteLength) bytes[byteIndex++] = (triplet >> 8) & 0xff;
    if (byteIndex < byteLength) bytes[byteIndex++] = triplet & 0xff;
  }
  return bytes;
}

function buildSafePdfFileName(title: string): string {
  const slug = title
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return `${slug || 'LogiSiaga_Dokumen'}_${Date.now()}.pdf`;
}

function escapeHtml(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inferImageMimeType(url: string, contentType?: string): string {
  const normalized = contentType?.split(';')[0]?.trim().toLowerCase();
  if (normalized && normalized.startsWith('image/')) {
    return normalized;
  }
  const cleanUrl = url.split('?')[0].toLowerCase();
  if (cleanUrl.endsWith('.png')) return 'image/png';
  if (cleanUrl.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

async function fetchImageAsDataUri(url: string): Promise<string | null> {
  try {
    const response = await axios.get<ArrayBuffer>(url, {
      responseType: 'arraybuffer',
      timeout: 12000,
    });
    const contentTypeHeader = response.headers?.['content-type'];
    const contentType = Array.isArray(contentTypeHeader)
      ? contentTypeHeader[0]
      : typeof contentTypeHeader === 'string'
        ? contentTypeHeader
        : undefined;
    const mime = inferImageMimeType(url, contentType);
    if (!response.data || response.data.byteLength === 0) return null;
    const base64 = arrayBufferToBase64(response.data);
    return `data:${mime};base64,${base64}`;
  } catch {
    return null;
  }
}

interface PdfImageResult {
  src: string | null;
  loadFailed: boolean;
}

async function resolveSuratJalanImage(
  freshFotoBuktiUrl: string | null | undefined
): Promise<PdfImageResult> {
  const resolvedUrl = resolveFileUrl(freshFotoBuktiUrl);
  if (!resolvedUrl) {
    return { src: null, loadFailed: false };
  }
  // Pre-convert the freshly signed URL to a base64 data URI as fallback-safe
  // inline source because expo-print WebView on Android may fail to load LAN HTTP URLs.
  const dataUri = await fetchImageAsDataUri(resolvedUrl);
  if (dataUri) {
    return { src: dataUri, loadFailed: false };
  }
  return { src: null, loadFailed: true };
}

async function printAndShareHtml(html: string, dialogTitle: string): Promise<void> {
  const { uri, base64 } = await Print.printToFileAsync({
    html,
    base64: true,
  });

  let shareUri = uri;
  if (base64) {
    try {
      const targetFile = new File(
        Paths.cache,
        buildSafePdfFileName(dialogTitle)
      );
      targetFile.create({ overwrite: true });
      targetFile.write(base64ToUint8Array(base64));
      shareUri = targetFile.uri;
    } catch {
      // Lanjut memakai uri bawaan jika penulisan ulang ke cache gagal.
    }
  }

  const canShare = await Sharing.isAvailableAsync();
  if (canShare) {
    try {
      await Sharing.shareAsync(shareUri, {
        mimeType: 'application/pdf',
        dialogTitle,
        UTI: 'com.adobe.pdf',
      });
      return;
    } catch {
      // Fallback ke dialog cetak / Simpan sebagai PDF bawaan OS.
    }
  }

  await Print.printAsync({ html });
}

const COMMON_CSS = `
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
    color: #1A1C1E;
    background: #FFFFFF;
    margin: 0;
    padding: 24px;
    font-size: 12px;
    line-height: 1.45;
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    border-bottom: 2px solid #0F3D5E;
    padding-bottom: 12px;
    margin-bottom: 16px;
  }
  .brand {
    font-size: 20px;
    font-weight: 700;
    color: #0F3D5E;
    margin: 0;
  }
  .brand-sub {
    font-size: 11px;
    color: #42474E;
    margin: 2px 0 0;
  }
  .doc-meta {
    text-align: right;
    font-size: 11px;
    color: #42474E;
  }
  .doc-title {
    font-size: 16px;
    font-weight: 700;
    color: #1A1C1E;
    margin: 0;
  }
  .section {
    margin-top: 16px;
  }
  .section-title {
    font-size: 13px;
    font-weight: 700;
    color: #0F3D5E;
    margin: 0 0 8px;
    padding-bottom: 4px;
    border-bottom: 1px solid #C2C7CE;
  }
  .info-grid {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 12px;
  }
  .info-grid td {
    padding: 5px 8px;
    vertical-align: top;
    border: 1px solid #DEE3EB;
  }
  .info-label {
    width: 28%;
    background: #F3F3F6;
    font-weight: 600;
    color: #42474E;
  }
  .mono {
    font-family: "Courier New", monospace;
    font-variant-numeric: tabular-nums;
  }
  table.data {
    width: 100%;
    border-collapse: collapse;
    margin-top: 6px;
    font-size: 11px;
  }
  table.data th {
    background: #0F3D5E;
    color: #FFFFFF;
    text-align: left;
    padding: 6px 8px;
    font-weight: 600;
    border: 1px solid #0F3D5E;
  }
  table.data td {
    padding: 6px 8px;
    border: 1px solid #C2C7CE;
    vertical-align: top;
  }
  table.data tr:nth-child(even) td {
    background: #F9F9FC;
  }
  .text-right { text-align: right; }
  .text-center { text-align: center; }
  .badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 6px;
    font-size: 10px;
    font-weight: 700;
  }
  .badge-primary { background: #CEE5FF; color: #001D33; }
  .badge-success { background: #C5FFC8; color: #002109; }
  .badge-warning { background: #FFDCC3; color: #2F1500; }
  .badge-danger { background: #FFDAD6; color: #93000B; }
  .kpi-row {
    display: table;
    width: 100%;
    border-collapse: separate;
    border-spacing: 8px 0;
    margin: 0 -8px;
  }
  .kpi-cell {
    display: table-cell;
    border: 1px solid #C2C7CE;
    border-radius: 8px;
    padding: 8px 10px;
    background: #F9F9FC;
    text-align: center;
  }
  .kpi-val {
    font-size: 18px;
    font-weight: 700;
    color: #0F3D5E;
    font-variant-numeric: tabular-nums;
  }
  .kpi-lbl {
    font-size: 10px;
    color: #42474E;
    margin-top: 2px;
  }
  .bar-bg {
    width: 100%;
    height: 8px;
    background: #EEEDF1;
    border-radius: 4px;
    overflow: hidden;
  }
  .bar-fill {
    height: 8px;
    border-radius: 4px;
  }
  .alert-box {
    background: #FFDAD6;
    color: #93000B;
    border: 1px solid #DC2626;
    border-radius: 8px;
    padding: 8px 10px;
    margin-top: 10px;
    font-size: 11px;
  }
  .note-box {
    background: #F3F3F6;
    border: 1px solid #C2C7CE;
    border-radius: 8px;
    padding: 10px 12px;
    margin-top: 8px;
    font-size: 11px;
  }
  .proof-img {
    max-width: 100%;
    max-height: 280px;
    border: 1px solid #C2C7CE;
    border-radius: 8px;
    margin-top: 6px;
    object-fit: contain;
  }
  .sign-row {
    display: table;
    width: 100%;
    margin-top: 28px;
    page-break-inside: avoid;
  }
  .sign-cell {
    display: table-cell;
    width: 33.33%;
    text-align: center;
    padding: 0 12px;
    vertical-align: top;
  }
  .sign-line {
    border-top: 1px solid #42474E;
    margin-top: 52px;
    padding-top: 4px;
    font-size: 11px;
    font-weight: 600;
  }
  .footer {
    margin-top: 24px;
    padding-top: 8px;
    border-top: 1px solid #DEE3EB;
    font-size: 10px;
    color: #72777E;
    text-align: center;
  }
`;

function badgeClassForTone(tone: string): string {
  switch (tone) {
    case 'success':
      return 'badge-success';
    case 'warning':
      return 'badge-warning';
    case 'danger':
      return 'badge-danger';
    default:
      return 'badge-primary';
  }
}

export function buildSuratJalanHtml(
  pengiriman: PengirimanPosko,
  imageResult: PdfImageResult
): string {
  const statusMeta = getPengirimanStatusMeta(pengiriman.status);
  const kode = pengiriman.kode_trx ?? `#${pengiriman.id}`;
  const metodeLabel =
    pengiriman.metode_verifikasi === 'qr'
      ? 'QR Code'
      : pengiriman.metode_verifikasi === 'pin'
        ? 'PIN 6 Digit'
        : '-';

  const itemRows = pengiriman.items
    .map(
      (item, index) => `
      <tr>
        <td class="text-center">${index + 1}</td>
        <td>${escapeHtml(item.nama_barang)}</td>
        <td class="text-right mono">${escapeHtml(formatQuantity(item.qty_kirim))} ${escapeHtml(item.satuan_dasar)}</td>
        <td class="text-right mono">${
          item.qty_diterima !== null
            ? `${escapeHtml(formatQuantity(item.qty_diterima))} ${escapeHtml(item.satuan_dasar)}`
            : '-'
        }</td>
        <td>${escapeHtml(item.qty_diterima !== null ? getKondisiLabel(item.kondisi) : '-')}</td>
      </tr>`
    )
    .join('');

  const kendalaHtml = pengiriman.dilaporkan_gagal_at
    ? `
      <div class="alert-box">
        <strong>Dilaporkan Gagal oleh Relawan</strong> (${escapeHtml(formatDateTime(pengiriman.dilaporkan_gagal_at))})<br/>
        Alasan: ${escapeHtml(pengiriman.alasan_retur || 'Tidak ada rincian alasan.')}
      </div>`
    : pengiriman.status === 'gagal_retur' && pengiriman.alasan_retur
      ? `
      <div class="note-box">
        <strong>Alasan Retur:</strong> ${escapeHtml(pengiriman.alasan_retur)}
      </div>`
      : '';

  const catatanHtml = [
    pengiriman.catatan_selisih
      ? `<div><strong>Catatan Selisih:</strong> ${escapeHtml(pengiriman.catatan_selisih)}</div>`
      : '',
    pengiriman.is_override
      ? `<div><strong>Penyesuaian Prioritas Pengiriman:</strong> ${escapeHtml(pengiriman.alasan_override || 'Pengiriman dialihkan dari rekomendasi teratas.')}</div>`
      : '',
  ]
    .filter(Boolean)
    .join('');

  const buktiSection = imageResult.src
    ? `
      <div class="section">
        <div class="section-title">Bukti Foto Serah-Terima</div>
        <img class="proof-img" src="${escapeHtml(imageResult.src)}" alt="Foto Bukti Serah-Terima" />
      </div>`
    : imageResult.loadFailed
      ? `
      <div class="section">
        <div class="section-title">Bukti Foto Serah-Terima</div>
        <div class="note-box">Foto bukti tersedia di sistem, namun gagal dimuat saat dokumen dicetak.</div>
      </div>`
      : '';

  return `<!DOCTYPE html>
  <html lang="id">
    <head>
      <meta charset="utf-8" />
      <title>Surat Jalan ${escapeHtml(kode)}</title>
      <style>${COMMON_CSS}</style>
    </head>
    <body>
      <div class="header">
        <div>
          <h1 class="brand">LogiSiaga</h1>
          <p class="brand-sub">Gudang Utama Kota Padang · Distribusi Logistik Bencana</p>
        </div>
        <div class="doc-meta">
          <div class="doc-title">SURAT JALAN</div>
          <div class="mono"><strong>${escapeHtml(kode)}</strong></div>
          <div>Dicetak: ${escapeHtml(formatTodayLabel())}</div>
        </div>
      </div>

      <table class="info-grid">
        <tr>
          <td class="info-label">Status Pengiriman</td>
          <td><span class="badge ${badgeClassForTone(statusMeta.tone)}">${escapeHtml(statusMeta.label)}</span></td>
          <td class="info-label">Permintaan Terkait</td>
          <td class="mono">${pengiriman.permintaan_id !== null ? `#${escapeHtml(pengiriman.permintaan_id)}` : '-'}</td>
        </tr>
        <tr>
          <td class="info-label">Posko Tujuan</td>
          <td>${escapeHtml(pengiriman.nama_posko)}</td>
          <td class="info-label">Relawan Pengantar</td>
          <td>${escapeHtml(pengiriman.nama_relawan || '-')}</td>
        </tr>
        <tr>
          <td class="info-label">Tanggal Kirim</td>
          <td>${escapeHtml(formatDateTime(pengiriman.tgl_kirim))}</td>
          <td class="info-label">Tanggal Tiba</td>
          <td>${escapeHtml(pengiriman.tgl_tiba ? formatDateTime(pengiriman.tgl_tiba) : '-')}</td>
        </tr>
        <tr>
          <td class="info-label">Metode Verifikasi</td>
          <td>${escapeHtml(metodeLabel)}</td>
          <td class="info-label">Tanggal Retur</td>
          <td>${escapeHtml(pengiriman.tgl_retur ? formatDateTime(pengiriman.tgl_retur) : '-')}</td>
        </tr>${
          pengiriman.lat_terima !== null &&
          pengiriman.lng_terima !== null
            ? `
        <tr>
          <td class="info-label">Lokasi Serah-Terima</td>
          <td colspan="3" class="mono">${escapeHtml(formatCoordinate(pengiriman.lat_terima))}, ${escapeHtml(formatCoordinate(pengiriman.lng_terima))}</td>
        </tr>`
            : ''
        }
      </table>

      ${kendalaHtml}
      ${catatanHtml ? `<div class="note-box">${catatanHtml}</div>` : ''}

      <div class="section">
        <div class="section-title">Rincian Barang Logistik</div>
        <table class="data">
          <thead>
            <tr>
              <th style="width: 36px;" class="text-center">No</th>
              <th>Nama Barang</th>
              <th style="width: 120px;" class="text-right">Qty Kirim</th>
              <th style="width: 120px;" class="text-right">Qty Diterima</th>
              <th style="width: 110px;">Kondisi</th>
            </tr>
          </thead>
          <tbody>
            ${itemRows || '<tr><td colspan="5" class="text-center">Tidak ada item barang.</td></tr>'}
          </tbody>
        </table>
      </div>

      ${buktiSection}

      <div class="sign-row">
        <div class="sign-cell">
          <div>Admin Gudang</div>
          <div class="sign-line">Pengirim</div>
        </div>
        <div class="sign-cell">
          <div>Relawan Pengantar</div>
          <div class="sign-line">${escapeHtml(pengiriman.nama_relawan || 'Kurir')}</div>
        </div>
        <div class="sign-cell">
          <div>Koordinator Posko</div>
          <div class="sign-line">${escapeHtml(pengiriman.nama_posko)}</div>
        </div>
      </div>

      <div class="footer">
        Dokumen resmi dihasilkan oleh aplikasi LogiSiaga · Verifikasi di sistem menggunakan kode ${escapeHtml(kode)}.
      </div>
    </body>
  </html>`;
}

export async function exportSuratJalanPdf(pengirimanId: number): Promise<void> {
  // Always refresh detail from backend immediately before rendering PDF
  // so foto_bukti_url carries a brand-new short-lived file_access token.
  const { data: freshPengiriman } = await api.get<PengirimanPosko>(
    `/pengiriman/${pengirimanId}`
  );
  const imageResult = await resolveSuratJalanImage(freshPengiriman.foto_bukti_url);
  const html = buildSuratJalanHtml(freshPengiriman, imageResult);
  const kode = freshPengiriman.kode_trx ?? `Pengiriman-${freshPengiriman.id}`;
  await printAndShareHtml(html, `Surat Jalan ${kode}`);
}

export interface LaporanPdfParams {
  startDate: string;
  endDate: string;
  distribusi: DistribusiResponse | null;
  pemenuhan: PemenuhanPoskoItem[];
  stok: StokRealtimeResponse | null;
  evaluasi: EvaluasiDssResponse | null;
  aiSummary?: SummarizeNotesResponse | null;
}

export function buildLaporanDistribusiHtml(params: LaporanPdfParams): string {
  const { startDate, endDate, distribusi, pemenuhan, stok, evaluasi, aiSummary } =
    params;
  const periodText = formatDateRangeLabel(startDate, endDate);
  const ringkasan = distribusi?.ringkasan;

  const pemenuhanRows = pemenuhan
    .map((item) => {
      const pct = Math.max(0, Math.min(100, Math.round(item.rasio_pemenuhan_persen)));
      const color = getPemenuhanColor(item.rasio_pemenuhan_persen);
      return `
        <tr>
          <td>${escapeHtml(item.nama_posko)}</td>
          <td class="text-center mono">${escapeHtml(item.jumlah_permintaan)}</td>
          <td style="width: 180px;">
            <div class="bar-bg">
              <div class="bar-fill" style="width: ${pct}%; background: ${color};"></div>
            </div>
          </td>
          <td class="text-right mono"><strong>${escapeHtml(pct)}%</strong></td>
        </tr>`;
    })
    .join('');

  const distribusiBarangRows = (distribusi?.rincian_barang ?? [])
    .map(
      (item) => `
      <tr>
        <td>${escapeHtml(item.nama_barang)}</td>
        <td class="text-right mono">${escapeHtml(formatQuantity(item.total_qty_kirim))} ${escapeHtml(item.satuan_dasar)}</td>
        <td class="text-right mono">${escapeHtml(formatQuantity(item.total_qty_diterima))} ${escapeHtml(item.satuan_dasar)}</td>
        <td class="text-right mono">${escapeHtml(formatQuantity(item.total_selisih))} ${escapeHtml(item.satuan_dasar)}</td>
        <td class="text-right mono">${escapeHtml(formatQuantity(item.total_qty_dalam_perjalanan))} ${escapeHtml(item.satuan_dasar)}</td>
        <td class="text-right mono">${escapeHtml(formatQuantity(item.total_qty_retur))} ${escapeHtml(item.satuan_dasar)}</td>
      </tr>`
    )
    .join('');

  const pengirimanRows = (distribusi?.daftar_pengiriman ?? [])
    .map((item) => {
      const meta = getPengirimanStatusMeta(item.status);
      return `
        <tr>
          <td class="mono">${escapeHtml(item.kode_trx ?? `#${item.id}`)}</td>
          <td>${escapeHtml(formatDateTime(item.tgl_kirim))}</td>
          <td>${escapeHtml(item.nama_posko)}</td>
          <td>${escapeHtml(item.nama_relawan || '-')}</td>
          <td><span class="badge ${badgeClassForTone(meta.tone)}">${escapeHtml(meta.label)}</span></td>
        </tr>`;
    })
    .join('');

  const stokRows = (stok?.items ?? [])
    .map(
      (item) => `
      <tr>
        <td>${escapeHtml(item.nama_barang)}</td>
        <td>${escapeHtml(item.nama_kategori)}</td>
        <td class="text-right mono">${escapeHtml(formatQuantity(item.stok_gudang))} ${escapeHtml(item.satuan_dasar)}</td>
        <td class="text-right mono">${escapeHtml(formatQuantity(item.stok_dalam_perjalanan))} ${escapeHtml(item.satuan_dasar)}</td>
        <td class="text-right mono">${escapeHtml(formatQuantity(item.min_stok_alert))} ${escapeHtml(item.satuan_dasar)}</td>
        <td><span class="badge ${item.is_stok_menipis ? 'badge-danger' : 'badge-success'}">${item.is_stok_menipis ? 'Menipis' : 'Aman'}</span></td>
      </tr>`
    )
    .join('');

  const aiMatchesPeriod =
    aiSummary &&
    aiSummary.start_date === startDate &&
    aiSummary.end_date === endDate;

  const aiSection = aiMatchesPeriod
    ? `
      <div class="section">
        <div class="section-title">Ringkasan Situasi AI (${escapeHtml(periodText)})</div>
        <div class="note-box">
          <p style="margin: 0 0 6px;">${escapeHtml(aiSummary.ringkasan_situasi)}</p>
          ${
            aiSummary.prioritas_utama.length > 0
              ? `<div><strong>Prioritas Utama:</strong><ul style="margin: 4px 0 6px; padding-left: 18px;">${aiSummary.prioritas_utama
                  .map((p) => `<li>${escapeHtml(p)}</li>`)
                  .join('')}</ul></div>`
              : ''
          }
          ${
            aiSummary.rekomendasi_aksi.length > 0
              ? `<div><strong>Rekomendasi Aksi:</strong><ul style="margin: 4px 0 0; padding-left: 18px;">${aiSummary.rekomendasi_aksi
                  .map((r) => `<li>${escapeHtml(r)}</li>`)
                  .join('')}</ul></div>`
              : ''
          }
        </div>
      </div>`
    : '';

  const dssSection = evaluasi
    ? `
      <div class="section">
        <div class="section-title">Evaluasi Keputusan DSS</div>
        <div class="kpi-row">
          <div class="kpi-cell">
            <div class="kpi-val">${escapeHtml(evaluasi.total_keputusan)}</div>
            <div class="kpi-lbl">Total Keputusan</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-val" style="color: #16A34A;">${escapeHtml(Math.round(evaluasi.persentase_diikuti))}%</div>
            <div class="kpi-lbl">Sesuai Prioritas (${escapeHtml(evaluasi.jumlah_diikuti)})</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-val" style="color: #D97706;">${escapeHtml(Math.round(evaluasi.persentase_override))}%</div>
            <div class="kpi-lbl">Dialihkan Admin (${escapeHtml(evaluasi.jumlah_override)})</div>
          </div>
        </div>
      </div>`
    : '';

  return `<!DOCTYPE html>
  <html lang="id">
    <head>
      <meta charset="utf-8" />
      <title>Laporan Distribusi LogiSiaga ${escapeHtml(periodText)}</title>
      <style>${COMMON_CSS}</style>
    </head>
    <body>
      <div class="header">
        <div>
          <h1 class="brand">LogiSiaga</h1>
          <p class="brand-sub">Gudang Utama Kota Padang · Laporan Distribusi & Pemenuhan Posko</p>
        </div>
        <div class="doc-meta">
          <div class="doc-title">LAPORAN DISTRIBUSI</div>
          <div>Periode: <strong>${escapeHtml(periodText)} (WIB)</strong></div>
          <div>Dicetak: ${escapeHtml(formatTodayLabel())}</div>
        </div>
      </div>

      ${
        ringkasan
          ? `
        <div class="kpi-row">
          <div class="kpi-cell">
            <div class="kpi-val">${escapeHtml(ringkasan.total_pengiriman)}</div>
            <div class="kpi-lbl">Total Kirim</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-val" style="color: #D97706;">${escapeHtml(ringkasan.dalam_perjalanan)}</div>
            <div class="kpi-lbl">Perjalanan</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-val" style="color: #16A34A;">${escapeHtml(ringkasan.terkirim_utuh)}</div>
            <div class="kpi-lbl">Terkirim Utuh</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-val" style="color: #D97706;">${escapeHtml(ringkasan.terkirim_sebagian)}</div>
            <div class="kpi-lbl">Sebagian</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-val" style="color: #DC2626;">${escapeHtml(ringkasan.gagal_retur)}</div>
            <div class="kpi-lbl">Gagal Retur</div>
          </div>
        </div>`
          : ''
      }

      ${aiSection}

      <div class="section">
        <div class="section-title">Rasio Pemenuhan Posko (Rata-Rata per Barang, Maks. 100%)</div>
        <table class="data">
          <thead>
            <tr>
              <th>Posko</th>
              <th style="width: 90px;" class="text-center">Permintaan</th>
              <th style="width: 180px;">Progres</th>
              <th style="width: 60px;" class="text-right">Rasio</th>
            </tr>
          </thead>
          <tbody>
            ${pemenuhanRows || '<tr><td colspan="4" class="text-center">Belum ada data pemenuhan posko.</td></tr>'}
          </tbody>
        </table>
      </div>

      <div class="section">
        <div class="section-title">Rekap Barang Distribusi (${escapeHtml(periodText)})</div>
        <table class="data">
          <thead>
            <tr>
              <th>Nama Barang</th>
              <th class="text-right">Kirim</th>
              <th class="text-right">Diterima</th>
              <th class="text-right">Selisih</th>
              <th class="text-right">Perjalanan</th>
              <th class="text-right">Retur</th>
            </tr>
          </thead>
          <tbody>
            ${distribusiBarangRows || '<tr><td colspan="6" class="text-center">Tidak ada distribusi barang pada periode ini.</td></tr>'}
          </tbody>
        </table>
      </div>

      <div class="section">
        <div class="section-title">Daftar Pengiriman (${escapeHtml(periodText)})</div>
        <table class="data">
          <thead>
            <tr>
              <th>Kode</th>
              <th>Tanggal Kirim</th>
              <th>Posko Tujuan</th>
              <th>Relawan</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${pengirimanRows || '<tr><td colspan="5" class="text-center">Tidak ada pengiriman pada periode ini.</td></tr>'}
          </tbody>
        </table>
      </div>

      <div class="section">
        <div class="section-title">Saldo Stok Gudang Saat Ini</div>
        <table class="data">
          <thead>
            <tr>
              <th>Nama Barang</th>
              <th>Kategori</th>
              <th class="text-right">Stok Gudang</th>
              <th class="text-right">In-Transit</th>
              <th class="text-right">Min. Alert</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${stokRows || '<tr><td colspan="6" class="text-center">Tidak ada data barang aktif.</td></tr>'}
          </tbody>
        </table>
      </div>

      ${dssSection}

      <div class="footer">
        Dokumen resmi dihasilkan oleh aplikasi LogiSiaga · Periode ${escapeHtml(startDate)} s.d. ${escapeHtml(endDate)} (WIB).
      </div>
    </body>
  </html>`;
}

export async function exportLaporanDistribusiPdf(
  params: LaporanPdfParams
): Promise<void> {
  const html = buildLaporanDistribusiHtml(params);
  await printAndShareHtml(
    html,
    `Laporan Distribusi ${formatDateRangeLabel(params.startDate, params.endDate)}`
  );
}
