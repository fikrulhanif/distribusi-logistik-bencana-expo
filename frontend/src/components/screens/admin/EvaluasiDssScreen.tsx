import { useFocusEffect, useLocalSearchParams, type Href } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { PieChart } from 'react-native-gifted-charts';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { BackLink } from '@/components/ui/BackLink';
import { Badge } from '@/components/ui/Badge';
import { FilterChips, type FilterChipOption } from '@/components/ui/FilterChips';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { EvaluasiDssResponse } from '@/types/laporan';
import { formatDateTime, formatScore } from '@/utils/format';
import {
  formatDateRangeLabel,
  getPeriodDateRange,
  type LaporanPeriodKey,
} from '@/utils/laporan';
import { getHeaderSubtitle } from '@/utils/user';

type EvaluasiPeriodFilter = 'all' | LaporanPeriodKey | 'custom';

const BASE_PERIOD_FILTERS: FilterChipOption<EvaluasiPeriodFilter>[] = [
  { label: 'Semua', value: 'all' },
  { label: 'Hari Ini', value: 'today' },
  { label: '7 Hari', value: '7d' },
  { label: '30 Hari', value: '30d' },
];

function readBobotNumber(
  bobotJson: Record<string, unknown>,
  key: string
): string {
  const val = bobotJson[key];
  if (typeof val === 'number' && Number.isFinite(val)) {
    return String(Math.round(val));
  }
  return '-';
}

export function EvaluasiDssScreen() {
  const { user } = useAuth();
  const params = useLocalSearchParams<{
    start_date?: string;
    end_date?: string;
  }>();

  const initialCustomStart =
    typeof params.start_date === 'string' ? params.start_date : null;
  const initialCustomEnd =
    typeof params.end_date === 'string' ? params.end_date : null;

  const [periodFilter, setPeriodFilter] = useState<EvaluasiPeriodFilter>(
    initialCustomStart && initialCustomEnd ? 'custom' : 'all'
  );
  const [data, setData] = useState<EvaluasiDssResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const periodOptions = useMemo<FilterChipOption<EvaluasiPeriodFilter>[]>(() => {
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

  const loadData = useCallback(
    async (showLoader: boolean) => {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      if (showLoader) setLoading(true);
      try {
        const queryParams: Record<string, string> = {};
        if (activeRange) {
          queryParams.start_date = activeRange.startDate;
          queryParams.end_date = activeRange.endDate;
        }
        const { data: result } = await api.get<EvaluasiDssResponse>(
          '/laporan/evaluasi-dss',
          { params: queryParams }
        );
        if (requestSeqRef.current !== requestId) return;
        setData(result);
        setError(null);
      } catch (err) {
        if (requestSeqRef.current !== requestId) return;
        setError(getApiErrorMessage(err, 'Gagal memuat evaluasi DSS.'));
      } finally {
        if (requestSeqRef.current === requestId) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [activeRange]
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

  const pieData = useMemo(() => {
    if (!data || data.total_keputusan === 0) return [];
    const slices: { value: number; color: string; text: string }[] = [];
    if (data.jumlah_diikuti > 0) {
      slices.push({
        value: data.jumlah_diikuti,
        color: Colors.statusAman,
        text: `${Math.round(data.persentase_diikuti)}%`,
      });
    }
    if (data.jumlah_override > 0) {
      slices.push({
        value: data.jumlah_override,
        color: Colors.statusSiaga,
        text: `${Math.round(data.persentase_override)}%`,
      });
    }
    return slices;
  }, [data]);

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
          <Text style={styles.title}>Evaluasi DSS</Text>
          <Text style={styles.subtitle}>
            Statistik kepatuhan rekomendasi prioritas SAW dibandingkan
            penyesuaian prioritas oleh admin.
          </Text>
        </View>

        <FilterChips
          options={periodOptions}
          selected={periodFilter}
          onChange={setPeriodFilter}
        />

        {loading && !data ? (
          <LoadingState message="Memuat evaluasi DSS..." />
        ) : null}

        {!loading && error ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {!error && data && data.total_keputusan === 0 ? (
          <EmptyState
            icon="analytics-outline"
            title="Belum Ada Keputusan DSS"
            message="Belum ada pengiriman yang dicatat pada periode yang dipilih."
          />
        ) : null}

        {!error && data && data.total_keputusan > 0 ? (
          <>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Ringkasan Kepatuhan</Text>
              <View style={styles.donutRow}>
                <PieChart
                  data={pieData}
                  donut
                  radius={68}
                  innerRadius={44}
                  innerCircleColor={Colors.surface}
                  centerLabelComponent={() => (
                    <View style={styles.centerLabel}>
                      <Text style={styles.centerValue}>
                        {data.total_keputusan}
                      </Text>
                      <Text style={styles.centerSub}>Keputusan</Text>
                    </View>
                  )}
                />
                <View style={styles.legendCol}>
                  <View style={styles.legendCard}>
                    <View style={styles.legendHeader}>
                      <View
                        style={[
                          styles.dot,
                          { backgroundColor: Colors.statusAman },
                        ]}
                      />
                      <Text style={styles.legendTitle}>Sesuai Prioritas</Text>
                    </View>
                    <Text style={styles.legendMetric}>
                      {data.jumlah_diikuti} ({Math.round(data.persentase_diikuti)}%)
                    </Text>
                  </View>

                  <View style={styles.legendCard}>
                    <View style={styles.legendHeader}>
                      <View
                        style={[
                          styles.dot,
                          { backgroundColor: Colors.statusSiaga },
                        ]}
                      />
                      <Text style={styles.legendTitle}>Dialihkan Admin</Text>
                    </View>
                    <Text style={styles.legendMetric}>
                      {data.jumlah_override} (
                      {Math.round(data.persentase_override)}%)
                    </Text>
                  </View>
                </View>
              </View>
            </View>

            {data.rincian_per_posko.length > 0 ? (
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>Rincian per Posko</Text>
                {data.rincian_per_posko.map((posko) => (
                  <View key={posko.posko_id} style={styles.poskoCard}>
                    <View style={styles.poskoTop}>
                      <Text style={styles.poskoName}>{posko.nama_posko}</Text>
                      <Badge
                        label={`${Math.round(posko.persentase_override)}% Dialihkan Admin`}
                        tone={posko.jumlah_override > 0 ? 'warning' : 'success'}
                      />
                    </View>
                    <Text style={styles.poskoMeta}>
                      Total {posko.total_keputusan} keputusan ·{' '}
                      {posko.jumlah_diikuti} sesuai prioritas ·{' '}
                      {posko.jumlah_override} dialihkan admin
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}

            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Riwayat Keputusan</Text>
              {data.riwayat.map((log) => (
                <View key={log.id} style={styles.logCard}>
                  <View style={styles.logTop}>
                    <View style={styles.logHeaderText}>
                      <Text style={styles.kodeTrx}>
                        {log.kode_trx ?? `Log #${log.id}`}
                      </Text>
                      <Text style={styles.logPosko}>{log.nama_posko}</Text>
                    </View>
                    <Badge
                      label={
                        log.is_override ? 'Dialihkan Admin' : 'Sesuai Prioritas'
                      }
                      tone={log.is_override ? 'warning' : 'success'}
                    />
                  </View>

                  <View style={styles.scoreRow}>
                    <Text style={styles.scoreBadge}>
                      Skor {formatScore(log.skor_urgensi)}
                    </Text>
                    <Text style={styles.bobotText}>
                      Okupansi{' '}
                      {readBobotNumber(log.rincian_bobot_json, 's_okupansi')} ·
                      Defisit{' '}
                      {readBobotNumber(log.rincian_bobot_json, 's_defisit')} ·
                      Jeda {readBobotNumber(log.rincian_bobot_json, 's_jeda')}
                    </Text>
                  </View>

                  {log.is_override && log.alasan_override ? (
                    <Text style={styles.overrideNote}>
                      Alasan pengalihan prioritas: {log.alasan_override}
                    </Text>
                  ) : null}

                  <Text style={styles.dateText}>
                    {formatDateTime(log.created_at)}
                  </Text>
                </View>
              ))}
            </View>
          </>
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
  card: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  cardTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: Colors.text,
  },
  donutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.lg,
    flexWrap: 'wrap',
  },
  centerLabel: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerValue: {
    fontSize: 22,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  centerSub: {
    fontSize: 10,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  legendCol: {
    flex: 1,
    minWidth: 130,
    gap: Spacing.sm,
  },
  legendCard: {
    padding: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
    gap: 2,
  },
  legendHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: Radius.full,
  },
  legendTitle: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  legendMetric: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  section: {
    gap: Spacing.sm,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  poskoCard: {
    gap: 4,
    padding: Spacing.md,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  poskoTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  poskoName: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
    color: Colors.text,
  },
  poskoMeta: {
    fontSize: 12,
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  logCard: {
    gap: Spacing.xs,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  logTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  logHeaderText: {
    flex: 1,
    gap: 2,
  },
  kodeTrx: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  logPosko: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  scoreRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingTop: Spacing.xs,
    borderTopWidth: 1,
    borderTopColor: Colors.surfaceContainer,
  },
  scoreBadge: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  bobotText: {
    fontSize: 11,
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  overrideNote: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.onWarningContainer,
    backgroundColor: Colors.warningContainer,
    padding: Spacing.sm,
    borderRadius: Radius.md,
  },
  dateText: {
    fontSize: 11,
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
});
