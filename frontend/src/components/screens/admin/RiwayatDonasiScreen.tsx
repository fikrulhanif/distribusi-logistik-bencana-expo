import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, type Href } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { api } from '@/api/client';
import { resolveFileUrl } from '@/api/config';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { BackLink } from '@/components/ui/BackLink';
import { Badge } from '@/components/ui/Badge';
import { FilterChips, type FilterChipOption } from '@/components/ui/FilterChips';
import { SelectField, type SelectOption } from '@/components/ui/SelectField';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type {
  BarangLogistik,
  DonasiMasuk,
  Donatur,
} from '@/types/admin';
import { formatDateTime, formatQuantity } from '@/utils/format';
import {
  formatDateRangeLabel,
  getPeriodDateRange,
  type LaporanPeriodKey,
} from '@/utils/laporan';
import { getHeaderSubtitle } from '@/utils/user';

type RiwayatDonasiPeriodFilter = 'all' | LaporanPeriodKey;

const PERIOD_FILTERS: FilterChipOption<RiwayatDonasiPeriodFilter>[] = [
  { label: 'Semua', value: 'all' },
  { label: 'Hari Ini', value: 'today' },
  { label: '7 Hari', value: '7d' },
  { label: '30 Hari', value: '30d' },
];

function formatDateOnly(value: string | null | undefined): string {
  if (!value) return '-';
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function RiwayatDonasiScreen() {
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);

  const [donasiList, setDonasiList] = useState<DonasiMasuk[]>([]);
  const [donaturList, setDonaturList] = useState<Donatur[]>([]);
  const [barangMap, setBarangMap] = useState<Record<number, BarangLogistik>>({});
  const [periodFilter, setPeriodFilter] =
    useState<RiwayatDonasiPeriodFilter>('all');
  const [donaturId, setDonaturId] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [photoErrors, setPhotoErrors] = useState<Record<number, boolean>>({});

  const donaturMap = useMemo<Record<number, string>>(() => {
    const map: Record<number, string> = {};
    for (const donatur of donaturList) {
      map[donatur.id] = donatur.nama_donatur;
    }
    return map;
  }, [donaturList]);

  const activeRange = useMemo(() => {
    if (periodFilter === 'all') return null;
    return getPeriodDateRange(periodFilter);
  }, [periodFilter]);

  const donaturOptions = useMemo<SelectOption[]>(
    () => [
      { value: 0, label: 'Semua Donatur' },
      ...donaturList.map((donatur) => ({
        value: donatur.id,
        label: donatur.nama_donatur,
        description: donatur.is_active ? undefined : 'Donatur nonaktif',
      })),
    ],
    [donaturList]
  );

  const closePreview = useCallback(() => {
    setPreviewUrl(null);
    setPreviewError(false);
  }, []);

  const loadData = useCallback(
    async (showLoader: boolean) => {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      if (showLoader) setLoading(true);
      try {
        const queryParams: Record<string, string | number> = {};
        if (donaturId > 0) queryParams.donatur_id = donaturId;
        if (activeRange) {
          queryParams.start_date = activeRange.startDate;
          queryParams.end_date = activeRange.endDate;
        }

        const [donasiRes, donaturRes, barangRes] = await Promise.all([
          api.get<DonasiMasuk[]>('/donasi-masuk', { params: queryParams }),
          api.get<Donatur[]>('/donatur', {
            params: { include_inactive: true },
          }),
          api.get<BarangLogistik[]>('/barang', {
            params: { include_inactive: true },
          }),
        ]);
        if (requestSeqRef.current !== requestId) return;

        const nextBarangMap: Record<number, BarangLogistik> = {};
        for (const barang of barangRes.data) {
          nextBarangMap[barang.id] = barang;
        }

        setDonasiList(donasiRes.data);
        setDonaturList(donaturRes.data);
        setBarangMap(nextBarangMap);
        setPhotoErrors({});
        setPreviewUrl(null);
        setPreviewError(false);
        setError(null);
        hasLoadedRef.current = true;
      } catch (err) {
        if (requestSeqRef.current !== requestId) return;
        setError(getApiErrorMessage(err, 'Gagal memuat riwayat donasi masuk.'));
      } finally {
        if (requestSeqRef.current === requestId) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [activeRange, donaturId]
  );

  useFocusEffect(
    useCallback(() => {
      void loadData(!hasLoadedRef.current);
      return () => {
        requestSeqRef.current += 1;
        closePreview();
      };
    }, [closePreview, loadData])
  );

  const handleRefresh = () => {
    setRefreshing(true);
    void loadData(false);
  };

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            colors={[Colors.primary]}
            tintColor={Colors.primary}
          />
        }>
        <BackLink fallbackHref={'/beranda' as Href} />
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Riwayat Donasi Masuk</Text>
          <Text style={styles.subtitle}>
            Catatan penerimaan barang dari donatur beserta rincian barang dan
            foto nota.
          </Text>
        </View>

        <FilterChips
          options={PERIOD_FILTERS}
          selected={periodFilter}
          onChange={setPeriodFilter}
        />

        <SelectField
          label="Filter Donatur"
          placeholder="Semua Donatur"
          value={donaturId}
          options={donaturOptions}
          searchable
          modalTitle="Pilih Donatur"
          searchPlaceholder="Cari nama donatur..."
          emptyMessage="Belum ada data donatur."
          onSelect={(value) => setDonaturId(Number(value))}
        />

        {loading ? <LoadingState message="Memuat riwayat donasi masuk..." /> : null}

        {!loading && error ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {!loading && !error && donasiList.length === 0 ? (
          <EmptyState
            icon="receipt-outline"
            title="Belum Ada Donasi Masuk"
            message={
              periodFilter !== 'all' || donaturId > 0
                ? 'Tidak ada donasi masuk untuk filter periode dan donatur yang dipilih.'
                : 'Donasi yang dicatat Admin akan tampil di sini beserta foto notanya.'
            }
          />
        ) : null}

        {!loading && !error && donasiList.length > 0 ? (
          <>
            <View style={styles.summaryStrip}>
              <Ionicons name="receipt-outline" size={16} color={Colors.primary} />
              <Text style={styles.summaryText}>
                {donasiList.length} Transaksi Donasi Tercatat
                {activeRange
                  ? ` · ${formatDateRangeLabel(activeRange.startDate, activeRange.endDate)}`
                  : ' · Semua Periode'}
                {donaturId > 0
                  ? ` · ${donaturMap[donaturId] ?? `Donatur #${donaturId}`}`
                  : ''}
              </Text>
            </View>

            <View style={styles.list}>
              {donasiList.map((item) => {
                const namaDonatur =
                  donaturMap[item.donatur_id] ?? `Donatur #${item.donatur_id}`;
                const fotoUrl = resolveFileUrl(item.foto_nota_url);
                const hasPhotoError = Boolean(photoErrors[item.id]);

                return (
                  <View key={item.id} style={styles.card}>
                    <View style={styles.cardHeader}>
                      <View style={styles.cardHeaderText}>
                        <Text style={styles.cardTitle}>Donasi #{item.id}</Text>
                        <Text style={styles.cardDate}>
                          {formatDateTime(item.tgl_masuk)} WIB
                        </Text>
                      </View>
                      <Badge
                        label={`${item.items.length} Item`}
                        tone="primary"
                      />
                    </View>

                    <View style={styles.metaRow}>
                      <Ionicons
                        name="heart-outline"
                        size={16}
                        color={Colors.textSecondary}
                      />
                      <Text style={styles.metaText}>
                        Donatur: {namaDonatur}
                      </Text>
                    </View>

                    {item.catatan ? (
                      <View style={styles.noteBox}>
                        <Text style={styles.noteLabel}>Catatan</Text>
                        <Text style={styles.noteText}>{item.catatan}</Text>
                      </View>
                    ) : null}

                    <View style={styles.itemSection}>
                      <Text style={styles.fieldLabel}>Rincian Barang</Text>
                      {item.items.length === 0 ? (
                        <Text style={styles.helperText}>
                          Tidak ada rincian barang pada donasi ini.
                        </Text>
                      ) : (
                        <View style={styles.itemList}>
                          {item.items.map((detail, index) => {
                            const barang = barangMap[detail.barang_id];
                            const namaBarang =
                              barang?.nama_barang ??
                              `Barang #${detail.barang_id}`;
                            const satuan = barang?.satuan_dasar ?? 'unit';
                            return (
                              <View
                                key={detail.id}
                                style={[
                                  styles.itemRow,
                                  index > 0 && styles.itemRowDivider,
                                ]}>
                                <View style={styles.itemInfo}>
                                  <Text style={styles.itemName}>
                                    {namaBarang}
                                  </Text>
                                  {detail.tgl_kedaluwarsa ? (
                                    <Text style={styles.itemExpiry}>
                                      Kedaluwarsa:{' '}
                                      {formatDateOnly(detail.tgl_kedaluwarsa)}
                                    </Text>
                                  ) : null}
                                </View>
                                <Text style={styles.itemQty}>
                                  {formatQuantity(detail.qty)} {satuan}
                                </Text>
                              </View>
                            );
                          })}
                        </View>
                      )}
                    </View>

                    {fotoUrl ? (
                      <View style={styles.photoSection}>
                        <Text style={styles.fieldLabel}>Foto Nota</Text>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Lihat foto nota donasi #${item.id}`}
                          accessibilityState={{ disabled: hasPhotoError }}
                          disabled={hasPhotoError}
                          onPress={() => {
                            setPreviewError(false);
                            setPreviewUrl(fotoUrl);
                          }}
                          style={({ pressed }) => [
                            styles.photoButton,
                            pressed && styles.pressed,
                          ]}>
                          {hasPhotoError ? (
                            <View
                              style={styles.photoErrorBox}
                              accessibilityLiveRegion="polite">
                              <Ionicons
                                name="image-outline"
                                size={24}
                                color={Colors.textSecondary}
                              />
                              <Text style={styles.photoErrorText}>
                                Foto nota tidak dapat dimuat — tarik untuk muat ulang
                              </Text>
                            </View>
                          ) : (
                            <>
                              <Image
                                source={{ uri: fotoUrl }}
                                style={styles.photoThumb}
                                resizeMode="cover"
                                accessibilityLabel={`Foto nota donasi #${item.id}`}
                                onError={() =>
                                  setPhotoErrors((current) => ({
                                    ...current,
                                    [item.id]: true,
                                  }))
                                }
                              />
                              <View style={styles.photoHintRow}>
                                <Ionicons
                                  name="expand-outline"
                                  size={16}
                                  color={Colors.primary}
                                />
                                <Text style={styles.photoHintText}>
                                  Ketuk untuk Memperbesar
                                </Text>
                              </View>
                            </>
                          )}
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </>
        ) : null}
      </ScrollView>

      <Modal
        visible={previewUrl !== null}
        transparent
        animationType="fade"
        onRequestClose={closePreview}>
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              {
                paddingTop: insets.top + Spacing.md,
                paddingBottom: insets.bottom + Spacing.md,
              },
            ]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Foto Nota Donasi</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Tutup pratinjau foto nota"
                onPress={closePreview}
                style={({ pressed }) => [
                  styles.modalCloseButton,
                  pressed && styles.pressed,
                ]}>
                <Ionicons name="close" size={24} color={Colors.text} />
              </Pressable>
            </View>
            {previewUrl ? (
              previewError ? (
                <View
                  style={styles.modalErrorBox}
                  accessibilityLiveRegion="polite">
                  <Ionicons
                    name="image-outline"
                    size={32}
                    color={Colors.textSecondary}
                  />
                  <Text style={styles.modalErrorText}>
                    Foto nota tidak dapat dimuat — tarik untuk muat ulang
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Muat Ulang Data Riwayat Donasi"
                    onPress={() => {
                      closePreview();
                      void loadData(false);
                    }}
                    style={({ pressed }) => [
                      styles.modalRetryButton,
                      pressed && styles.pressed,
                    ]}>
                    <Ionicons
                      name="refresh-outline"
                      size={18}
                      color={Colors.primary}
                    />
                    <Text style={styles.modalRetryText}>Muat Ulang Data</Text>
                  </Pressable>
                </View>
              ) : (
                <Image
                  source={{ uri: previewUrl }}
                  style={styles.modalImage}
                  resizeMode="contain"
                  accessibilityLabel="Pratinjau foto nota donasi"
                  onError={() => setPreviewError(true)}
                />
              )
            ) : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  content: {
    padding: Spacing.pageMargin,
    gap: Spacing.md,
    paddingBottom: Spacing.section,
  },
  titleBlock: {
    gap: 4,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: Colors.text,
    letterSpacing: -0.25,
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.textSecondary,
  },
  summaryStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primaryContainer,
  },
  summaryText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.onPrimaryContainer,
  },
  list: {
    gap: Spacing.md,
  },
  card: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  cardHeaderText: {
    flex: 1,
    gap: 2,
  },
  cardTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  cardDate: {
    fontSize: 12,
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  metaText: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    color: Colors.text,
  },
  noteBox: {
    gap: 2,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  noteLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.outline,
  },
  noteText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  itemSection: {
    gap: Spacing.sm,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.textSecondary,
  },
  helperText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  itemList: {
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingVertical: Spacing.md,
  },
  itemRowDivider: {
    borderTopWidth: 1,
    borderTopColor: Colors.outlineVariant,
  },
  itemInfo: {
    flex: 1,
    gap: 2,
  },
  itemName: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.text,
  },
  itemExpiry: {
    fontSize: 12,
    color: Colors.textSecondary,
  },
  itemQty: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  photoSection: {
    gap: Spacing.sm,
  },
  photoButton: {
    minHeight: 48,
    overflow: 'hidden',
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  photoThumb: {
    width: '100%',
    height: 180,
    backgroundColor: Colors.surfaceLow,
  },
  photoErrorBox: {
    width: '100%',
    minHeight: 140,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.xl,
    backgroundColor: Colors.surfaceLow,
  },
  photoErrorText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
    textAlign: 'center',
    color: Colors.textSecondary,
  },
  photoHintRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
  },
  photoHintText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.primary,
  },
  pressed: {
    opacity: 0.85,
  },
  modalBackdrop: {
    flex: 1,
    paddingHorizontal: Spacing.pageMargin,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
  },
  modalCard: {
    flex: 1,
    marginVertical: Spacing.section,
    borderRadius: Radius.xl,
    backgroundColor: Colors.background,
    overflow: 'hidden',
  },
  modalHeader: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  modalTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  modalCloseButton: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalImage: {
    flex: 1,
    margin: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  modalErrorBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.md,
    margin: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  modalErrorText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    textAlign: 'center',
    color: Colors.textSecondary,
  },
  modalRetryButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.lg,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.primaryContainer,
  },
  modalRetryText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
  },
});
