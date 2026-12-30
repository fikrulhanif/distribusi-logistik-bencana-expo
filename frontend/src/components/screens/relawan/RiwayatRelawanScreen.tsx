import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { Badge } from '@/components/ui/Badge';
import { FilterChips, type FilterChipOption } from '@/components/ui/FilterChips';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { PengirimanPosko } from '@/types/posko';
import {
  getKondisiLabel,
  getPengirimanStatusMeta,
  isFinalPengirimanStatus,
} from '@/utils/distribusi';
import { formatDateTime, formatQuantity } from '@/utils/format';
import { getHeaderSubtitle } from '@/utils/user';

type RiwayatFilter = 'semua' | 'terkirim_utuh' | 'terkirim_sebagian' | 'gagal_retur';

const FILTER_OPTIONS: FilterChipOption<RiwayatFilter>[] = [
  { label: 'Semua', value: 'semua' },
  { label: 'Terkirim Utuh', value: 'terkirim_utuh' },
  { label: 'Terkirim Sebagian', value: 'terkirim_sebagian' },
  { label: 'Gagal / Retur', value: 'gagal_retur' },
];

const EMPTY_COPY: Record<RiwayatFilter, { title: string; message: string }> = {
  semua: {
    title: 'Belum Ada Riwayat Pengiriman',
    message:
      'Pengiriman yang telah selesai atau diretur ke gudang akan tampil di sini.',
  },
  terkirim_utuh: {
    title: 'Belum Ada Pengiriman Terkirim Utuh',
    message: 'Pengiriman yang seluruh barangnya diterima utuh akan tampil di sini.',
  },
  terkirim_sebagian: {
    title: 'Belum Ada Pengiriman Terkirim Sebagian',
    message:
      'Pengiriman dengan selisih jumlah atau kondisi barang akan tampil di sini.',
  },
  gagal_retur: {
    title: 'Belum Ada Pengiriman Gagal Retur',
    message: 'Pengiriman yang dikembalikan ke gudang utama akan tampil di sini.',
  },
};

function summarizeRiwayat(item: PengirimanPosko): string {
  if (item.status === 'gagal_retur') {
    return item.alasan_retur
      ? `Alasan retur: ${item.alasan_retur}`
      : 'Barang telah diretur ke gudang utama.';
  }
  if (item.items.length === 0) return 'Belum ada rincian barang.';
  return item.items
    .map((detail) => {
      const qtyDiterima = detail.qty_diterima ?? detail.qty_kirim;
      const base = `${formatQuantity(qtyDiterima)} ${detail.satuan_dasar} ${detail.nama_barang}`;
      if (item.status !== 'terkirim_sebagian' || detail.qty_diterima === null) {
        return base;
      }
      if (detail.qty_diterima < detail.qty_kirim) {
        return `${base} layak pakai (dari ${formatQuantity(detail.qty_kirim)} ${detail.satuan_dasar} dikirim)`;
      }
      if (detail.kondisi !== 'baik') {
        return `${base} (${getKondisiLabel(detail.kondisi)})`;
      }
      return base;
    })
    .join(', ');
}

export function RiwayatRelawanScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);

  const [statusFilter, setStatusFilter] = useState<RiwayatFilter>('semua');
  const [riwayatList, setRiwayatList] = useState<PengirimanPosko[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async (showLoader: boolean) => {
    const requestId = requestSeqRef.current + 1;
    requestSeqRef.current = requestId;
    if (showLoader) setLoading(true);
    try {
      const { data } = await api.get<PengirimanPosko[]>('/pengiriman');
      if (requestSeqRef.current !== requestId) return;
      setRiwayatList(data.filter((item) => isFinalPengirimanStatus(item.status)));
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      if (requestSeqRef.current !== requestId) return;
      setError(getApiErrorMessage(err, 'Gagal memuat riwayat pengiriman.'));
    } finally {
      if (requestSeqRef.current === requestId) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadData(!hasLoadedRef.current);
      return () => {
        requestSeqRef.current += 1;
      };
    }, [loadData])
  );

  const filteredList = useMemo(
    () =>
      statusFilter === 'semua'
        ? riwayatList
        : riwayatList.filter((item) => item.status === statusFilter),
    [riwayatList, statusFilter]
  );

  const handleRefresh = () => {
    setRefreshing(true);
    void loadData(false);
  };

  const openDetail = (item: PengirimanPosko) => {
    router.push(`/detail-riwayat?id=${item.id}` as Href);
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
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Riwayat Pengiriman</Text>
          <Text style={styles.subtitle}>
            Arsip pengiriman yang telah diselesaikan atau diretur ke gudang.
          </Text>
        </View>

        <FilterChips
          options={FILTER_OPTIONS}
          selected={statusFilter}
          onChange={setStatusFilter}
        />

        {loading ? <LoadingState message="Memuat riwayat pengiriman..." /> : null}

        {!loading && error ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {!loading && !error && filteredList.length === 0 ? (
          <EmptyState
            icon={
              statusFilter === 'gagal_retur'
                ? 'return-up-back-outline'
                : 'time-outline'
            }
            title={EMPTY_COPY[statusFilter].title}
            message={EMPTY_COPY[statusFilter].message}
          />
        ) : null}

        {!loading && !error && filteredList.length > 0 ? (
          <View style={styles.list}>
            {filteredList.map((item) => {
              const statusMeta = getPengirimanStatusMeta(item.status);
              const waktuAkhir =
                item.status === 'gagal_retur' ? item.tgl_retur : item.tgl_tiba;
              const metaLabel =
                item.status === 'gagal_retur' ? 'Retur' : 'Tiba';
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Lihat detail riwayat pengiriman ${item.kode_trx ?? item.id}`}
                  onPress={() => openDetail(item)}
                  style={({ pressed }) => [
                    styles.card,
                    pressed && styles.pressed,
                  ]}>
                  <View style={styles.cardHeader}>
                    <Text style={styles.kodeTrx}>
                      {item.kode_trx ?? `#${item.id}`}
                    </Text>
                    <Badge label={statusMeta.label} tone={statusMeta.tone} />
                  </View>

                  <Text style={styles.poskoName}>{item.nama_posko}</Text>

                  <Text style={styles.summaryText}>{summarizeRiwayat(item)}</Text>

                  {waktuAkhir ? (
                    <View style={styles.metaRow}>
                      <Ionicons
                        name="time-outline"
                        size={15}
                        color={Colors.textSecondary}
                      />
                      <Text style={styles.metaText}>
                        {metaLabel} {formatDateTime(waktuAkhir)}
                      </Text>
                    </View>
                  ) : null}

                  <View style={styles.detailHint}>
                    <Text style={styles.detailHintText}>Lihat Detail</Text>
                    <Ionicons
                      name="chevron-forward"
                      size={16}
                      color={Colors.primary}
                    />
                  </View>
                </Pressable>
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
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  kodeTrx: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  poskoName: {
    fontSize: 17,
    fontWeight: '700',
    lineHeight: 22,
    color: Colors.text,
  },
  summaryText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.textSecondary,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  metaText: {
    flex: 1,
    fontSize: 12,
    color: Colors.textSecondary,
  },
  detailHint: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 2,
    marginTop: Spacing.xs,
  },
  detailHintText: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.primary,
  },
  pressed: {
    opacity: 0.85,
  },
});
