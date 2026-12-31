import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, type Href } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { BackLink } from '@/components/ui/BackLink';
import { Badge } from '@/components/ui/Badge';
import { FilterChips, type FilterChipOption } from '@/components/ui/FilterChips';
import { SelectField, type SelectOption } from '@/components/ui/SelectField';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { BarangLogistik } from '@/types/admin';
import type { MutasiStokItem } from '@/types/laporan';
import { formatDateTime, formatQuantity } from '@/utils/format';
import {
  formatDateRangeLabel,
  getMutasiTipeMeta,
  getPeriodDateRange,
  getReferensiLabel,
  type LaporanPeriodKey,
} from '@/utils/laporan';
import { getHeaderSubtitle } from '@/utils/user';

type MutasiPeriodFilter = 'all' | LaporanPeriodKey | 'custom';

const BASE_PERIOD_FILTERS: FilterChipOption<MutasiPeriodFilter>[] = [
  { label: 'Semua', value: 'all' },
  { label: 'Hari Ini', value: 'today' },
  { label: '7 Hari', value: '7d' },
  { label: '30 Hari', value: '30d' },
];

export function MutasiStokScreen() {
  const { user } = useAuth();
  const params = useLocalSearchParams<{
    start_date?: string;
    end_date?: string;
  }>();

  const initialCustomStart =
    typeof params.start_date === 'string' ? params.start_date : null;
  const initialCustomEnd =
    typeof params.end_date === 'string' ? params.end_date : null;

  const [periodFilter, setPeriodFilter] = useState<MutasiPeriodFilter>(
    initialCustomStart && initialCustomEnd ? 'custom' : '7d'
  );
  const [barangId, setBarangId] = useState<number>(0);
  const [barangList, setBarangList] = useState<BarangLogistik[]>([]);
  const [items, setItems] = useState<MutasiStokItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const periodOptions = useMemo<FilterChipOption<MutasiPeriodFilter>[]>(() => {
    if (initialCustomStart && initialCustomEnd) {
      return [
        {
          label: formatDateRangeLabel(initialCustomStart, initialCustomEnd),
          value: 'custom',
        },
        ...BASE_PERIOD_FILTERS,
      ];
    }
    return BASE_PERIOD_FILTERS;
  }, [initialCustomStart, initialCustomEnd]);

  const activeRange = useMemo(() => {
    if (periodFilter === 'all') return null;
    if (periodFilter === 'custom' && initialCustomStart && initialCustomEnd) {
      return { startDate: initialCustomStart, endDate: initialCustomEnd };
    }
    return getPeriodDateRange(
      periodFilter === 'custom' ? '7d' : periodFilter
    );
  }, [periodFilter, initialCustomStart, initialCustomEnd]);

  const barangOptions = useMemo<SelectOption[]>(() => {
    return [
      { value: 0, label: 'Semua Barang' },
      ...barangList.map((item) => ({
        value: item.id,
        label: item.nama_barang,
        description: `Stok Gudang: ${formatQuantity(item.stok_gudang)} ${item.satuan_dasar}`,
      })),
    ];
  }, [barangList]);

  const loadData = useCallback(
    async (showLoader: boolean) => {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      if (showLoader) setLoading(true);
      try {
        const queryParams: Record<string, string | number> = {};
        if (barangId > 0) queryParams.barang_id = barangId;
        if (activeRange) {
          queryParams.start_date = activeRange.startDate;
          queryParams.end_date = activeRange.endDate;
        }
        const [mutasiRes, barangRes] = await Promise.all([
          api.get<MutasiStokItem[]>('/laporan/mutasi-stok', {
            params: queryParams,
          }),
          api.get<BarangLogistik[]>('/barang', {
            params: { include_inactive: true },
          }),
        ]);
        if (requestSeqRef.current !== requestId) return;
        setItems(mutasiRes.data);
        setBarangList(barangRes.data);
        setError(null);
      } catch (err) {
        if (requestSeqRef.current !== requestId) return;
        setError(getApiErrorMessage(err, 'Gagal memuat riwayat mutasi stok.'));
      } finally {
        if (requestSeqRef.current === requestId) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [barangId, activeRange]
  );

  useFocusEffect(
    useCallback(() => {
      void loadData(true);
      return () => {
        requestSeqRef.current += 1;
      };
    }, [loadData])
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
        <BackLink fallbackHref={'/laporan' as Href} />

        <View style={styles.titleBlock}>
          <Text style={styles.title}>Riwayat Mutasi Stok</Text>
          <Text style={styles.subtitle}>
            Catatan keluar-masuk, retur, selisih, dan penyesuaian stok gudang.
          </Text>
        </View>

        <FilterChips
          options={periodOptions}
          selected={periodFilter}
          onChange={setPeriodFilter}
        />

        <SelectField
          label="Filter Barang"
          placeholder="Semua Barang"
          value={barangId}
          options={barangOptions}
          searchable
          modalTitle="Pilih Barang Logistik"
          searchPlaceholder="Cari nama barang..."
          onSelect={(val) => setBarangId(Number(val))}
        />

        <View style={styles.summaryStrip}>
          <Ionicons name="list-outline" size={16} color={Colors.primary} />
          <Text style={styles.summaryText}>
            {items.length} Catatan Mutasi
            {activeRange
              ? ` · ${formatDateRangeLabel(activeRange.startDate, activeRange.endDate)}`
              : ' · Semua Periode'}
          </Text>
        </View>

        {loading && items.length === 0 ? (
          <LoadingState message="Memuat riwayat mutasi stok..." />
        ) : null}

        {!loading && error ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {!loading && !error && items.length === 0 ? (
          <EmptyState
            icon="swap-horizontal-outline"
            title="Belum Ada Mutasi Stok"
            message="Tidak ada pergerakan stok untuk filter periode dan barang yang dipilih."
          />
        ) : null}

        {!error && items.length > 0 ? (
          <View style={styles.list}>
            {items.map((item) => {
              const tipeMeta = getMutasiTipeMeta(item.tipe);
              const isPositive =
                item.tipe === 'masuk' ||
                item.tipe === 'retur' ||
                (item.tipe === 'penyesuaian' && item.qty > 0);
              const sign =
                item.tipe === 'masuk' || item.tipe === 'retur'
                  ? '+'
                  : item.tipe === 'keluar' || item.tipe === 'selisih'
                    ? '-'
                    : item.qty > 0
                      ? '+'
                      : '';

              return (
                <View key={item.id} style={styles.card}>
                  <View style={styles.cardTop}>
                    <View style={styles.cardTitleWrap}>
                      <Text style={styles.barangName}>{item.nama_barang}</Text>
                      <Text style={styles.metaLine}>
                        {getReferensiLabel(
                          item.referensi_tipe,
                          item.referensi_id
                        )}{' '}
                        · {item.nama_user}
                      </Text>
                    </View>
                    <Badge label={tipeMeta.label} tone={tipeMeta.tone} />
                  </View>

                  <View style={styles.qtyRow}>
                    <Text
                      style={[
                        styles.qtyValue,
                        isPositive ? styles.qtyPositive : styles.qtyNegative,
                      ]}>
                      {sign}
                      {formatQuantity(Math.abs(item.qty))} {item.satuan_dasar}
                    </Text>
                    <Text style={styles.dateText}>
                      {formatDateTime(item.created_at)}
                    </Text>
                  </View>

                  {item.catatan ? (
                    <Text style={styles.noteText}>{item.catatan}</Text>
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : null}
      </ScrollView>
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
    fontSize: 24,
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
    backgroundColor: Colors.surfaceLow,
  },
  summaryText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  list: {
    gap: Spacing.md,
  },
  card: {
    gap: Spacing.sm,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  cardTitleWrap: {
    flex: 1,
    gap: 2,
  },
  barangName: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.text,
  },
  metaLine: {
    fontSize: 12,
    color: Colors.textSecondary,
  },
  qtyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingTop: Spacing.xs,
    borderTopWidth: 1,
    borderTopColor: Colors.surfaceContainer,
  },
  qtyValue: {
    fontSize: 16,
    fontWeight: '700',
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  qtyPositive: {
    color: Colors.statusAman,
  },
  qtyNegative: {
    color: Colors.primary,
  },
  dateText: {
    fontSize: 12,
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  noteText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
    backgroundColor: Colors.surfaceLow,
    padding: Spacing.sm,
    borderRadius: Radius.md,
  },
});
