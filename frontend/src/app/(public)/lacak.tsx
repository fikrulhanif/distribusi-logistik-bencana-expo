import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import { useLocalSearchParams, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { resolveFileUrl } from '@/api/config';
import { getApiErrorMessage } from '@/api/errors';
import { BackLink } from '@/components/ui/BackLink';
import { Badge } from '@/components/ui/Badge';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import {
  fetchPublicLaporanBencana,
  upsertSavedPublicReport,
} from '@/services/laporanBencanaService';
import {
  getJenisBencanaLabel,
  getStatusLaporanMeta,
  getTingkatUrgensiColor,
  getTingkatUrgensiLabel,
  type LaporanBencanaPublikOut,
} from '@/types/laporanBencana';
import { formatDateTime, formatQuantity } from '@/utils/format';

type TimelineVisualState = 'done' | 'active' | 'rejected' | 'pending';

interface DisplayTimelineItem {
  key: string;
  label: string;
  waktu: string | null;
  keterangan: string | null;
  state: TimelineVisualState;
}

function buildDisplayTimeline(data: LaporanBencanaPublikOut): DisplayTimelineItem[] {
  const jenisLabel = getJenisBencanaLabel(data.jenis_bencana);

  // Saat penanganan bernilai null (status menunggu/ditolak), susun timeline
  // tahap awal langsung dari field top-level respons.
  if (!data.penanganan || data.penanganan.timeline.length === 0) {
    if (data.status === 'ditolak') {
      return [
        {
          key: 'dilaporkan',
          label: 'Dilaporkan',
          waktu: data.created_at,
          keterangan: `Laporan diterima (${jenisLabel})`,
          state: 'done',
        },
        {
          key: 'ditolak',
          label: 'Laporan Ditolak',
          waktu: data.ditinjau_at,
          keterangan:
            data.alasan_tolak?.trim() || 'Laporan tidak dapat diproses oleh petugas.',
          state: 'rejected',
        },
      ];
    }

    return [
      {
        key: 'dilaporkan',
        label: 'Dilaporkan',
        waktu: data.created_at,
        keterangan: `Laporan diterima (${jenisLabel})`,
        state: 'done',
      },
      {
        key: 'menunggu_verifikasi',
        label: 'Menunggu Verifikasi',
        waktu: null,
        keterangan: 'Menunggu peninjauan petugas BPBD Kota Padang',
        state: 'active',
      },
      {
        key: 'bantuan_dikirim',
        label: 'Bantuan Dikirim',
        waktu: null,
        keterangan: 'Dijadwalkan setelah posko penanganan ditetapkan',
        state: 'pending',
      },
      {
        key: 'selesai',
        label: 'Selesai',
        waktu: null,
        keterangan: 'Menunggu konfirmasi akhir petugas',
        state: 'pending',
      },
    ];
  }

  let markedActive = false;
  return data.penanganan.timeline.map((item, idx) => {
    let state: TimelineVisualState = 'pending';
    if (item.tahap === 'ditolak') {
      state = 'rejected';
    } else if (item.selesai) {
      state = 'done';
    } else if (!markedActive) {
      state = 'active';
      markedActive = true;
    }

    return {
      key: `${item.tahap}-${idx}`,
      label: item.label,
      waktu: item.waktu,
      keterangan: item.keterangan,
      state,
    };
  });
}

function getDotStyle(state: TimelineVisualState) {
  switch (state) {
    case 'done':
      return styles.dotDone;
    case 'active':
      return styles.dotActive;
    case 'rejected':
      return styles.dotRejected;
    case 'pending':
      return styles.dotPending;
  }
}

export default function LacakLaporanScreen() {
  const params = useLocalSearchParams<{ kode?: string | string[]; baru?: string | string[] }>();
  const initialKode =
    typeof params.kode === 'string'
      ? params.kode.trim().toUpperCase()
      : Array.isArray(params.kode) && params.kode[0]
        ? params.kode[0].trim().toUpperCase()
        : '';
  const isJustSubmitted =
    (typeof params.baru === 'string' ? params.baru : params.baru?.[0]) === '1';

  const [kodeInput, setKodeInput] = useState(initialKode);
  const [activeKode, setActiveKode] = useState(initialKode);
  const [report, setReport] = useState<LaporanBencanaPublikOut | null>(null);
  const [loading, setLoading] = useState(Boolean(initialKode));
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);
  const [copiedKode, setCopiedKode] = useState(false);
  const requestSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const searchLaporan = useCallback(async (kodeRaw: string, isRefresh = false) => {
    const normalized = kodeRaw.trim().toUpperCase();
    if (!normalized) {
      setErrorMessage('Masukkan kode laporan (contoh: BNC-20270101-00001).');
      return;
    }

    const reqId = ++requestSeqRef.current;
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setErrorMessage(null);
    setImageError(false);

    try {
      const data = await fetchPublicLaporanBencana(normalized);
      if (requestSeqRef.current !== reqId) return;
      setReport(data);
      setActiveKode(data.kode_laporan);
      setKodeInput(data.kode_laporan);

      await upsertSavedPublicReport({
        kode_laporan: data.kode_laporan,
        jenis_bencana: data.jenis_bencana,
        tingkat_urgensi: data.tingkat_urgensi,
        alamat: data.alamat,
        status: data.status,
        created_at: data.created_at,
        nama_posko: data.penanganan?.nama_posko ?? null,
      });
    } catch (error) {
      if (requestSeqRef.current !== reqId) return;
      setReport(null);
      setActiveKode(normalized);
      setErrorMessage(
        getApiErrorMessage(
          error,
          'Laporan bencana tidak ditemukan. Periksa kembali kode laporan Anda.'
        )
      );
    } finally {
      if (requestSeqRef.current === reqId) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!initialKode) return;
    let cancelled = false;
    const reqId = ++requestSeqRef.current;

    const loadInitial = async () => {
      try {
        const data = await fetchPublicLaporanBencana(initialKode);
        if (cancelled || requestSeqRef.current !== reqId) return;
        setReport(data);
        setActiveKode(data.kode_laporan);
        setKodeInput(data.kode_laporan);
        setErrorMessage(null);
        setImageError(false);

        await upsertSavedPublicReport({
          kode_laporan: data.kode_laporan,
          jenis_bencana: data.jenis_bencana,
          tingkat_urgensi: data.tingkat_urgensi,
          alamat: data.alamat,
          status: data.status,
          created_at: data.created_at,
          nama_posko: data.penanganan?.nama_posko ?? null,
        });
      } catch (error) {
        if (cancelled || requestSeqRef.current !== reqId) return;
        setReport(null);
        setActiveKode(initialKode);
        setKodeInput(initialKode);
        setErrorMessage(
          getApiErrorMessage(
            error,
            'Laporan bencana tidak ditemukan. Periksa kembali kode laporan Anda.'
          )
        );
      } finally {
        if (!cancelled && requestSeqRef.current === reqId) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };

    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, [initialKode]);

  const handleSubmitSearch = () => {
    Keyboard.dismiss();
    void searchLaporan(kodeInput, false);
  };

  const handleCopyKode = async (kode: string) => {
    try {
      await Clipboard.setStringAsync(kode);
      setCopiedKode(true);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedKode(false);
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      Alert.alert('Gagal Menyalin', 'Kode laporan tidak dapat disalin ke clipboard.');
    }
  };

  const timelineItems = useMemo(
    () => (report ? buildDisplayTimeline(report) : []),
    [report]
  );

  const resolvedPhotoUrl = useMemo(
    () => resolveFileUrl(report?.foto_kejadian_url),
    [report?.foto_kejadian_url]
  );

  const statusMeta = report ? getStatusLaporanMeta(report.status) : null;
  const urgensiColor = report ? getTingkatUrgensiColor(report.tingkat_urgensi) : Colors.primary;

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <BackLink label="Kembali" fallbackHref={'/(public)' as Href} />
        <Text style={styles.headerTitle} numberOfLines={1}>
          Lacak Status Laporan
        </Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          activeKode ? (
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                void searchLaporan(activeKode, true);
              }}
              colors={[Colors.primary]}
              tintColor={Colors.primary}
            />
          ) : undefined
        }>
        {isJustSubmitted && report ? (
          <View style={styles.successBanner} accessibilityLiveRegion="polite">
            <Ionicons
              name="checkmark-circle"
              size={22}
              color={Colors.onSuccessContainer}
            />
            <View style={styles.successBannerTextWrap}>
              <Text style={styles.successBannerTitle}>Laporan Berhasil Dikirim</Text>
              <Text style={styles.successBannerBody}>
                Simpan kode laporan di bawah. Kode juga tersimpan otomatis di perangkat
                ini untuk memantau progres penanganan.
              </Text>
            </View>
          </View>
        ) : null}

        <View style={styles.searchCard}>
          <TextInput
            style={styles.searchInput}
            value={kodeInput}
            onChangeText={(value) => {
              setKodeInput(value.toUpperCase());
              if (errorMessage) setErrorMessage(null);
            }}
            placeholder="BNC-20270101-00001"
            placeholderTextColor={Colors.outline}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="search"
            onSubmitEditing={handleSubmitSearch}
            editable={!loading}
            accessibilityLabel="Kode Laporan Bencana"
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Lacak"
            disabled={loading}
            onPress={handleSubmitSearch}
            style={({ pressed }) => [
              styles.searchButton,
              pressed && styles.pressed,
              loading && styles.disabled,
            ]}>
            {loading && !refreshing ? (
              <ActivityIndicator size="small" color={Colors.onPrimary} />
            ) : (
              <Text style={styles.searchButtonText}>Lacak</Text>
            )}
          </Pressable>
        </View>

        {loading && !report ? (
          <LoadingState message="Mencari status laporan bencana..." />
        ) : errorMessage ? (
          <ErrorState
            message={errorMessage}
            onRetry={
              kodeInput.trim()
                ? () => {
                    void searchLaporan(kodeInput, false);
                  }
                : undefined
            }
          />
        ) : !report ? (
          <EmptyState
            icon="search-outline"
            title="Masukkan Kode Laporan"
            message="Ketik kode laporan berformat BNC-YYYYMMDD-00001 untuk melihat status verifikasi dan progres bantuan."
          />
        ) : (
          <>
            {/* Summary Card */}
            <View style={styles.card}>
              <View style={styles.summaryTopRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Salin kode laporan ${report.kode_laporan}`}
                  onPress={() => {
                    void handleCopyKode(report.kode_laporan);
                  }}
                  style={({ pressed }) => [
                    styles.kodeCopyWrap,
                    pressed && styles.pressed,
                  ]}>
                  <Text style={styles.kodeText}>{report.kode_laporan}</Text>
                  <Ionicons
                    name={copiedKode ? 'checkmark-outline' : 'copy-outline'}
                    size={16}
                    color={copiedKode ? Colors.statusAman : Colors.primary}
                  />
                </Pressable>
                {statusMeta ? (
                  <Badge label={statusMeta.label} tone={statusMeta.tone} />
                ) : null}
              </View>

              <View style={styles.titleRow}>
                <View
                  style={[styles.urgencyDot, { backgroundColor: urgensiColor }]}
                />
                <Text style={styles.reportTitle}>
                  {getJenisBencanaLabel(report.jenis_bencana)} · Tingkat{' '}
                  {getTingkatUrgensiLabel(report.tingkat_urgensi)}
                </Text>
              </View>

              <Text style={styles.reportMeta}>
                {report.alamat} · Estimasi {formatQuantity(report.estimasi_terdampak, 0)}{' '}
                jiwa · Dilaporkan: {formatDateTime(report.created_at)} WIB
              </Text>

              <Text style={styles.reportDesc}>{report.deskripsi}</Text>

              <View style={styles.reporterPill}>
                <Ionicons name="person-outline" size={16} color={Colors.textSecondary} />
                <Text style={styles.reporterText}>
                  Pelapor: {report.nama_pelapor} · {report.no_hp_pelapor_masked}
                </Text>
              </View>

              {report.status === 'ditolak' && report.alasan_tolak ? (
                <View style={styles.rejectBox}>
                  <Text style={styles.rejectTitle}>Alasan Penolakan</Text>
                  <Text style={styles.rejectBody}>{report.alasan_tolak}</Text>
                </View>
              ) : null}

              {resolvedPhotoUrl ? (
                imageError ? (
                  <View style={styles.photoFallback}>
                    <Ionicons
                      name="image-outline"
                      size={22}
                      color={Colors.textSecondary}
                    />
                    <Text style={styles.photoFallbackText}>
                      Foto gagal dimuat. Tarik ke bawah untuk memperbarui tautan foto.
                    </Text>
                  </View>
                ) : (
                  <Image
                    source={{ uri: resolvedPhotoUrl }}
                    style={styles.reportPhoto}
                    contentFit="cover"
                    onError={() => setImageError(true)}
                  />
                )
              ) : null}
            </View>

            {/* Posko Penanganan Tertaut */}
            {report.penanganan ? (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>Posko Penanganan Tertaut</Text>
                <Text style={styles.poskoName}>{report.penanganan.nama_posko}</Text>
                {report.penanganan.kecamatan || report.penanganan.alamat_posko ? (
                  <Text style={styles.poskoAddress}>
                    {report.penanganan.kecamatan || report.penanganan.alamat_posko}
                  </Text>
                ) : null}

                <View style={styles.metricChipsRow}>
                  <View style={styles.metricChip}>
                    <Ionicons name="car-outline" size={16} color={Colors.primary} />
                    <Text style={styles.metricChipText}>
                      {report.penanganan.total_pengiriman_aktif} Pengiriman Dalam
                      Perjalanan
                    </Text>
                  </View>

                  <View style={styles.metricChip}>
                    <Ionicons
                      name="archive-outline"
                      size={16}
                      color={Colors.statusAman}
                    />
                    <Text style={styles.metricChipText}>
                      {report.penanganan.total_pengiriman_tiba} Pengiriman Tiba
                    </Text>
                  </View>
                </View>
              </View>
            ) : null}

            {/* Timeline Riwayat Penanganan */}
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Riwayat Penanganan</Text>

              <View style={styles.timelineList}>
                {timelineItems.map((item, idx) => {
                  const isLast = idx === timelineItems.length - 1;
                  const lineColor =
                    item.state === 'done'
                      ? Colors.statusAman
                      : item.state === 'rejected'
                        ? Colors.danger
                        : Colors.outlineVariant;
                  return (
                    <View key={item.key} style={styles.timelineRow}>
                      <View style={styles.timelineTrack}>
                        <View style={[styles.timelineDot, getDotStyle(item.state)]} />
                        {!isLast ? (
                          <View
                            style={[
                              styles.timelineLine,
                              { backgroundColor: lineColor },
                            ]}
                          />
                        ) : null}
                      </View>
                      <View
                        style={[
                          styles.timelineContent,
                          !isLast && styles.timelineContentSpacing,
                        ]}>
                        <Text
                          style={[
                            styles.timelineLabel,
                            item.state === 'rejected' && styles.timelineLabelRejected,
                            item.state === 'pending' && styles.timelineLabelPending,
                          ]}>
                          {item.label}
                        </Text>
                        {item.waktu ? (
                          <Text style={styles.timelineTime}>
                            {formatDateTime(item.waktu)} WIB
                          </Text>
                        ) : null}
                        {item.keterangan ? (
                          <Text style={styles.timelineDesc}>{item.keterangan}</Text>
                        ) : null}
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.pageMargin,
    backgroundColor: Colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: Colors.outlineVariant,
  },
  headerTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: '700',
    color: Colors.text,
    textAlign: 'center',
  },
  headerSpacer: {
    width: 72,
  },
  scrollContent: {
    paddingHorizontal: Spacing.pageMargin,
    paddingTop: Spacing.lg,
    paddingBottom: Spacing.section,
    gap: Spacing.lg,
  },
  successBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.successContainer,
    borderWidth: 1,
    borderColor: Colors.statusAman,
  },
  successBannerTextWrap: {
    flex: 1,
    gap: 2,
  },
  successBannerTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.onSuccessContainer,
  },
  successBannerBody: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onSuccessContainer,
  },
  searchCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  searchInput: {
    flex: 1,
    minHeight: 48,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    borderRadius: Radius.lg,
    paddingHorizontal: Spacing.md,
    fontSize: 14,
    fontWeight: '700',
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
    color: Colors.text,
    backgroundColor: Colors.surface,
  },
  searchButton: {
    minWidth: 84,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
    paddingHorizontal: Spacing.lg,
  },
  searchButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.onPrimary,
  },
  card: {
    backgroundColor: Colors.surface,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    padding: Spacing.lg,
    gap: Spacing.md,
  },
  summaryTopRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  kodeCopyWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    minHeight: 48,
  },
  kodeText: {
    fontSize: 14,
    fontWeight: '700',
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
    color: Colors.primary,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  urgencyDot: {
    width: 10,
    height: 10,
    borderRadius: Radius.full,
  },
  reportTitle: {
    flex: 1,
    fontSize: 19,
    lineHeight: 24,
    fontWeight: '700',
    color: Colors.text,
  },
  reportMeta: {
    fontSize: 13,
    lineHeight: 19,
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  reportDesc: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.text,
  },
  reporterPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.surfaceLow,
  },
  reporterText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  rejectBox: {
    gap: Spacing.xs,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.dangerContainer,
  },
  rejectTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.onDangerContainer,
  },
  rejectBody: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onDangerContainer,
  },
  reportPhoto: {
    width: '100%',
    height: 200,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  photoFallback: {
    minHeight: 88,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
  },
  photoFallbackText: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.textSecondary,
    textAlign: 'center',
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  poskoName: {
    fontSize: 17,
    fontWeight: '700',
    color: Colors.text,
  },
  poskoAddress: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
    marginTop: -Spacing.sm,
  },
  metricChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  metricChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  metricChipText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  timelineList: {
    paddingTop: Spacing.xs,
  },
  timelineRow: {
    flexDirection: 'row',
    gap: Spacing.md,
  },
  timelineTrack: {
    width: 20,
    alignItems: 'center',
  },
  timelineDot: {
    width: 14,
    height: 14,
    borderRadius: Radius.full,
    marginTop: 3,
  },
  dotDone: {
    backgroundColor: Colors.statusAman,
  },
  dotActive: {
    backgroundColor: Colors.statusSiaga,
    borderWidth: 3,
    borderColor: Colors.warningContainer,
    width: 16,
    height: 16,
  },
  dotRejected: {
    backgroundColor: Colors.danger,
  },
  dotPending: {
    backgroundColor: Colors.surface,
    borderWidth: 2,
    borderColor: Colors.outlineVariant,
  },
  timelineLine: {
    flex: 1,
    width: 2,
    minHeight: 24,
    marginVertical: 2,
  },
  timelineContent: {
    flex: 1,
    gap: 2,
  },
  timelineContentSpacing: {
    paddingBottom: Spacing.lg,
  },
  timelineLabel: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.text,
  },
  timelineLabelRejected: {
    color: Colors.onDangerContainer,
  },
  timelineLabelPending: {
    color: Colors.textSecondary,
  },
  timelineTime: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  timelineDesc: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  pressed: {
    opacity: 0.82,
  },
  disabled: {
    opacity: 0.55,
  },
});
