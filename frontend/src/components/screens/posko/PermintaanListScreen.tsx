import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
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
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { PermintaanPosko, PermintaanStatus } from '@/types/posko';
import { formatDateTime, formatQuantity } from '@/utils/format';
import { getPermintaanStatusMeta } from '@/utils/posko';
import { getHeaderSubtitle } from '@/utils/user';

type StatusFilter = 'semua' | PermintaanStatus;

const FILTER_OPTIONS: FilterChipOption<StatusFilter>[] = [
  { label: 'Semua', value: 'semua' },
  { label: 'Menunggu', value: 'menunggu' },
  { label: 'Disetujui', value: 'disetujui' },
  { label: 'Diproses Sebagian', value: 'diproses_sebagian' },
  { label: 'Selesai', value: 'selesai' },
  { label: 'Ditolak', value: 'ditolak' },
];

export function PermintaanListScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('semua');
  const [permintaanList, setPermintaanList] = useState<PermintaanPosko[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(
    async (showLoader: boolean) => {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      if (showLoader) setLoading(true);
      try {
        const { data } = await api.get<PermintaanPosko[]>('/permintaan-posko', {
          params: statusFilter === 'semua' ? undefined : { status: statusFilter },
        });
        if (requestSeqRef.current !== requestId) return;
        setPermintaanList(data);
        setError(null);
        hasLoadedRef.current = true;
      } catch (err) {
        if (requestSeqRef.current !== requestId) return;
        setError(getApiErrorMessage(err, 'Gagal memuat daftar permintaan posko.'));
      } finally {
        if (requestSeqRef.current === requestId) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [statusFilter]
  );

  useFocusEffect(
    useCallback(() => {
      void loadData(!hasLoadedRef.current);
    }, [loadData])
  );

  const handleRefresh = () => {
    setRefreshing(true);
    void loadData(false);
  };

  const handleFilterChange = (value: StatusFilter) => {
    if (value === statusFilter) return;
    setStatusFilter(value);
    setLoading(true);
    if (error) setError(null);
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
          <Text style={styles.title}>Permintaan Posko</Text>
          <Text style={styles.subtitle}>
            Riwayat pengajuan kebutuhan logistik dan status keputusan admin gudang.
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Buat Permintaan Bantuan"
          onPress={() => router.push('/create-permintaan' as Href)}
          style={({ pressed }) => [styles.createButton, pressed && styles.pressed]}>
          <Ionicons name="add-circle-outline" size={20} color={Colors.onPrimary} />
          <Text style={styles.createButtonText}>Buat Permintaan Bantuan</Text>
        </Pressable>

        <FilterChips
          options={FILTER_OPTIONS}
          selected={statusFilter}
          onChange={handleFilterChange}
        />

        {loading ? <LoadingState message="Memuat daftar permintaan..." /> : null}

        {!loading && error ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {!loading && !error && permintaanList.length === 0 ? (
          <EmptyState
            icon="document-text-outline"
            title="Belum Ada Permintaan"
            message={
              statusFilter === 'semua'
                ? 'Ajukan permintaan bantuan pertama untuk kebutuhan logistik posko Anda.'
                : 'Tidak ada permintaan posko dengan status ini.'
            }
          />
        ) : null}

        {!loading && !error && permintaanList.length > 0 ? (
          <View style={styles.list}>
            {permintaanList.map((item) => {
              const status = getPermintaanStatusMeta(item.status);
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Lihat detail permintaan ${item.id}`}
                  onPress={() =>
                    router.push(`/detail-permintaan?id=${item.id}` as Href)
                  }
                  style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
                  <View style={styles.cardHeader}>
                    <View style={styles.cardHeaderText}>
                      <Text style={styles.cardTitle}>Permintaan #{item.id}</Text>
                      <Text style={styles.cardDate}>{formatDateTime(item.tgl_minta)}</Text>
                    </View>
                    <Badge label={status.label} tone={status.tone} />
                  </View>

                  <View style={styles.itemList}>
                    {item.items.map((detail) => (
                      <View key={detail.id} style={styles.itemRow}>
                        <Text style={styles.itemName}>{detail.nama_barang}</Text>
                        <Text style={styles.itemQty}>
                          {formatQuantity(detail.qty_minta)} {detail.satuan_dasar}
                        </Text>
                      </View>
                    ))}
                  </View>

                  {item.catatan_lapangan ? (
                    <View style={styles.noteBox}>
                      <Text style={styles.noteText}>{item.catatan_lapangan}</Text>
                    </View>
                  ) : null}

                  {item.alasan_tolak ? (
                    <View style={styles.rejectedBox}>
                      <Ionicons
                        name="close-circle-outline"
                        size={16}
                        color={Colors.onDangerContainer}
                      />
                      <Text style={styles.rejectedText}>
                        Alasan penolakan: {item.alasan_tolak}
                      </Text>
                    </View>
                  ) : null}

                  <View style={styles.cardFooter}>
                    <Text style={styles.footerText}>
                      {item.items.length} Item · {item.tag_urgensi?.length ?? 0} Tag Urgensi
                    </Text>
                    <View style={styles.detailHint}>
                      <Text style={styles.detailHintText}>Lihat Detail</Text>
                      <Ionicons name="chevron-forward" size={16} color={Colors.primary} />
                    </View>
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
  createButton: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  createButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.onPrimary,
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
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  cardDate: {
    fontSize: 12,
    color: Colors.textSecondary,
  },
  itemList: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  itemName: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  itemQty: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  noteBox: {
    paddingLeft: Spacing.md,
    borderLeftWidth: 2,
    borderLeftColor: Colors.outlineVariant,
  },
  noteText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  rejectedBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.md,
    backgroundColor: Colors.dangerContainer,
  },
  rejectedText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: Colors.onDangerContainer,
  },
  cardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  footerText: {
    flex: 1,
    fontSize: 11,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  detailHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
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
