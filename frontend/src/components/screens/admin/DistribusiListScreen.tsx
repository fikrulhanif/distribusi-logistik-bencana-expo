import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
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
import type { PengirimanPosko, PermintaanPosko } from '@/types/posko';
import {
  formatDateTime,
  formatQuantity,
  formatTimeWib,
} from '@/utils/format';
import {
  getPengirimanStatusMeta,
  isFinalPengirimanStatus,
} from '@/utils/distribusi';
import { getPermintaanStatusMeta } from '@/utils/posko';
import { getHeaderSubtitle } from '@/utils/user';

import { ReturPengirimanModal } from './ReturPengirimanModal';

type DistribusiFilter = 'permintaan_masuk' | 'dalam_perjalanan' | 'selesai_retur';

const FILTER_OPTIONS: FilterChipOption<DistribusiFilter>[] = [
  { label: 'Permintaan Aktif', value: 'permintaan_masuk' },
  { label: 'Dalam Perjalanan', value: 'dalam_perjalanan' },
  { label: 'Selesai / Retur', value: 'selesai_retur' },
];

const ACTIVE_PERMINTAAN_STATUSES = new Set<PermintaanPosko['status']>([
  'menunggu',
  'disetujui',
  'diproses_sebagian',
]);

function summarizeMuatan(item: PengirimanPosko): string {
  if (item.items.length === 0) return 'Belum ada rincian barang.';
  return item.items
    .map(
      (detail) =>
        `${formatQuantity(detail.qty_kirim)} ${detail.satuan_dasar} ${detail.nama_barang}`
    )
    .join(', ');
}

export function DistribusiListScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);

  const [statusFilter, setStatusFilter] = useState<DistribusiFilter>('permintaan_masuk');
  const [searchQuery, setSearchQuery] = useState('');
  const [permintaanList, setPermintaanList] = useState<PermintaanPosko[]>([]);
  const [pengirimanList, setPengirimanList] = useState<PengirimanPosko[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [returTarget, setReturTarget] = useState<PengirimanPosko | null>(null);

  const loadData = useCallback(
    async (showLoader: boolean) => {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      if (showLoader) setLoading(true);
      try {
        if (statusFilter === 'permintaan_masuk') {
          const { data } = await api.get<PermintaanPosko[]>('/permintaan-posko');
          if (requestSeqRef.current !== requestId) return;
          setPermintaanList(
            data.filter((item) => {
              if (!ACTIVE_PERMINTAAN_STATUSES.has(item.status)) return false;
              const isAllocated =
                item.semua_sudah_dialokasikan === true &&
                (item.status === 'disetujui' ||
                  item.status === 'diproses_sebagian');
              return !isAllocated;
            })
          );
        } else {
          const { data } = await api.get<PengirimanPosko[]>('/pengiriman', {
            params:
              statusFilter === 'dalam_perjalanan'
                ? { status: 'dalam_perjalanan' }
                : undefined,
          });
          if (requestSeqRef.current !== requestId) return;
          setPengirimanList(
            statusFilter === 'selesai_retur'
              ? data.filter((item) => isFinalPengirimanStatus(item.status))
              : data
          );
        }
        setError(null);
        hasLoadedRef.current = true;
      } catch (err) {
        if (requestSeqRef.current !== requestId) return;
        setError(getApiErrorMessage(err, 'Gagal memuat data distribusi.'));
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

  const handleFilterChange = (value: DistribusiFilter) => {
    if (value === statusFilter) return;
    setStatusFilter(value);
    setSearchQuery('');
    setLoading(true);
    if (error) setError(null);
  };

  const handleReturSuccess = (updated: PengirimanPosko) => {
    setReturTarget(null);
    setPengirimanList((current) => {
      const mapped = current.map((item) => (item.id === updated.id ? updated : item));
      if (statusFilter === 'dalam_perjalanan') {
        return mapped.filter((item) => item.status === 'dalam_perjalanan');
      }
      if (statusFilter === 'selesai_retur') {
        return mapped.filter((item) => isFinalPengirimanStatus(item.status));
      }
      return mapped;
    });
    Alert.alert(
      'Retur Dikonfirmasi',
      `Pengiriman ${updated.kode_trx ?? `#${updated.id}`} telah diretur. Stok barang sudah dikembalikan ke gudang utama.`
    );
  };

  const openDetailPermintaan = (item: PermintaanPosko) => {
    router.push(`/detail-permintaan-admin?id=${item.id}` as Href);
  };

  const openDetailPengiriman = (item: PengirimanPosko) => {
    router.push(`/detail-pengiriman?id=${item.id}` as Href);
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredPermintaan = useMemo(() => {
    if (!normalizedQuery) return permintaanList;
    return permintaanList.filter((item) => {
      const catatan = item.catatan_lapangan ?? '';
      const requestNumber = String(item.id);
      const requestNumberWithHash = `#${item.id}`;
      return (
        item.nama_posko.toLowerCase().includes(normalizedQuery) ||
        catatan.toLowerCase().includes(normalizedQuery) ||
        requestNumber.includes(normalizedQuery) ||
        requestNumberWithHash.includes(normalizedQuery) ||
        `permintaan ${requestNumberWithHash}`.includes(normalizedQuery)
      );
    });
  }, [normalizedQuery, permintaanList]);

  const filteredPengiriman = useMemo(() => {
    if (!normalizedQuery) return pengirimanList;
    return pengirimanList.filter((item) => {
      return (
        (item.kode_trx ?? '').toLowerCase().includes(normalizedQuery) ||
        item.nama_posko.toLowerCase().includes(normalizedQuery) ||
        (item.nama_relawan ?? '').toLowerCase().includes(normalizedQuery)
      );
    });
  }, [normalizedQuery, pengirimanList]);

  const hasSearchQuery = normalizedQuery.length > 0;
  const isEmpty =
    statusFilter === 'permintaan_masuk'
      ? filteredPermintaan.length === 0
      : filteredPengiriman.length === 0;
  const hasUnfilteredData =
    statusFilter === 'permintaan_masuk'
      ? permintaanList.length > 0
      : pengirimanList.length > 0;
  const isSearchEmpty = hasSearchQuery && hasUnfilteredData && isEmpty;
  const searchPlaceholder =
    statusFilter === 'permintaan_masuk'
      ? 'Cari nomor permintaan, posko, atau catatan...'
      : 'Cari kode TRX, posko, atau relawan...';

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            colors={[Colors.primary]}
            tintColor={Colors.primary}
          />
        }>
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Daftar Pengiriman</Text>
          <Text style={styles.subtitle}>
            Pantau permintaan posko, status armada relawan, dan tindak lanjuti retur
            barang.
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Buat Pengiriman"
          onPress={() => router.push('/create-pengiriman' as Href)}
          style={({ pressed }) => [styles.createButton, pressed && styles.pressed]}>
          <Ionicons name="add-circle-outline" size={20} color={Colors.onPrimary} />
          <Text style={styles.createButtonText}>Buat Pengiriman</Text>
        </Pressable>

        <FilterChips
          options={FILTER_OPTIONS}
          selected={statusFilter}
          onChange={handleFilterChange}
        />

        <View style={styles.searchBox}>
          <Ionicons name="search" size={20} color={Colors.outline} />
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder={searchPlaceholder}
            placeholderTextColor={Colors.outline}
            style={styles.searchInput}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={
              statusFilter === 'permintaan_masuk'
                ? 'Cari permintaan berdasarkan nomor permintaan, posko, atau catatan'
                : 'Cari pengiriman berdasarkan kode TRX, posko, atau relawan'
            }
          />
          {searchQuery.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Hapus pencarian"
              onPress={() => setSearchQuery('')}
              hitSlop={8}
              style={({ pressed }) => pressed && styles.pressed}>
              <Ionicons name="close-circle" size={20} color={Colors.outline} />
            </Pressable>
          ) : null}
        </View>

        {loading ? <LoadingState message="Memuat data distribusi..." /> : null}

        {!loading && error ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {!loading && !error && isEmpty ? (
          isSearchEmpty ? (
            <EmptyState
              icon="search-outline"
              title="Pencarian Tidak Ditemukan"
              message={`Tidak ada data yang cocok dengan "${searchQuery.trim()}". Coba kata kunci lain.`}
            />
          ) : (
            <EmptyState
              icon={
                statusFilter === 'permintaan_masuk'
                  ? 'document-text-outline'
                  : statusFilter === 'dalam_perjalanan'
                    ? 'car-outline'
                    : 'checkmark-done-outline'
              }
              title={
                statusFilter === 'permintaan_masuk'
                  ? 'Belum Ada Permintaan Aktif'
                  : statusFilter === 'dalam_perjalanan'
                    ? 'Tidak Ada Pengiriman Aktif'
                    : 'Belum Ada Riwayat Distribusi'
              }
              message={
                statusFilter === 'permintaan_masuk'
                  ? 'Permintaan posko berstatus menunggu, disetujui, atau diproses sebagian akan tampil di sini.'
                  : statusFilter === 'dalam_perjalanan'
                    ? 'Pengiriman berstatus dalam perjalanan akan tampil di sini.'
                    : 'Pengiriman yang selesai atau diretur akan tampil di sini.'
              }
            />
          )
        ) : null}

        {!loading && !error && !isEmpty && statusFilter === 'permintaan_masuk' ? (
          <View style={styles.list}>
            {filteredPermintaan.map((item) => {
              const permintaanStatus = getPermintaanStatusMeta(item.status);
              const isActionable =
                item.status === 'disetujui' ||
                item.status === 'diproses_sebagian';

              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Tinjau detail permintaan ${item.id} dari ${item.nama_posko}`}
                  onPress={() => openDetailPermintaan(item)}
                  style={({ pressed }) => [
                    styles.card,
                    styles.cardBody,
                    pressed && styles.pressed,
                  ]}>
                  <View style={styles.cardHeader}>
                    <View style={styles.cardHeaderText}>
                      <Text style={styles.cardTitle}>Permintaan #{item.id}</Text>
                      <Text style={styles.cardDate}>
                        Diajukan {formatDateTime(item.tgl_minta)}
                      </Text>
                    </View>
                    <Badge
                      label={permintaanStatus.label}
                      tone={permintaanStatus.tone}
                    />
                  </View>

                  <View style={styles.metaRow}>
                    <Ionicons
                      name="home-outline"
                      size={16}
                      color={Colors.textSecondary}
                    />
                    <Text style={styles.metaText}>{item.nama_posko}</Text>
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
                    <Text style={styles.noteText} numberOfLines={2}>
                      {item.catatan_lapangan}
                    </Text>
                  ) : null}

                  <View style={styles.cardFooter}>
                    <Text style={styles.footerText}>
                      {item.items.length} Item · {item.tag_urgensi?.length ?? 0} Tag
                      Urgensi
                    </Text>
                    <View style={styles.detailHint}>
                      <Text style={styles.detailHintText}>
                        {isActionable ? 'Tindak Lanjut' : 'Tinjau Permintaan'}
                      </Text>
                      <Ionicons
                        name="chevron-forward"
                        size={16}
                        color={Colors.primary}
                      />
                    </View>
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {!loading && !error && !isEmpty && statusFilter !== 'permintaan_masuk' ? (
          <View style={styles.list}>
            {filteredPengiriman.map((item) => {
              const statusMeta = getPengirimanStatusMeta(item.status);
              const inTransit = item.status === 'dalam_perjalanan';
              const hasFailedReport = item.dilaporkan_gagal_at !== null;
              const showFailedBanner = inTransit && hasFailedReport;
              const showReturShortcut = showFailedBanner;
              const badgeLabel = showFailedBanner ? 'Dilaporkan Gagal' : statusMeta.label;
              const badgeTone = showFailedBanner ? 'danger' : statusMeta.tone;
              const finalTime = item.tgl_tiba ?? item.tgl_retur;

              return (
                <View
                  key={item.id}
                  style={[styles.card, showFailedBanner && styles.cardFailed]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Lihat detail pengiriman ${item.kode_trx ?? item.id}`}
                    onPress={() => openDetailPengiriman(item)}
                    style={({ pressed }) => [
                      styles.cardBody,
                      pressed && styles.pressed,
                    ]}>
                    <View style={styles.cardHeader}>
                      <Text style={styles.kodeTrxSmall}>
                        {item.kode_trx ?? `#${item.id}`}
                      </Text>
                      <Badge label={badgeLabel} tone={badgeTone} />
                    </View>

                    <Text style={styles.poskoName}>{item.nama_posko}</Text>

                    <View style={styles.metaRow}>
                      <Ionicons name="car-outline" size={16} color={Colors.textSecondary} />
                      <Text style={styles.metaText}>
                        Relawan: {item.nama_relawan || '-'}
                      </Text>
                    </View>

                    {showFailedBanner ? (
                      <View style={styles.failedBanner}>
                        <Text style={styles.failedTitle}>
                          Kendala Lapangan
                          {item.dilaporkan_gagal_at
                            ? ` (${formatTimeWib(item.dilaporkan_gagal_at)})`
                            : ''}
                        </Text>
                        <Text style={styles.failedText}>
                          {item.alasan_retur ||
                            'Relawan melaporkan kendala pada pengiriman ini.'}
                        </Text>
                      </View>
                    ) : null}

                    {item.status === 'gagal_retur' && item.alasan_retur ? (
                      <View style={styles.returNote}>
                        <Text style={styles.returNoteText}>
                          Alasan retur: {item.alasan_retur}
                        </Text>
                      </View>
                    ) : null}

                    <Text style={styles.muatanText}>
                      Muatan: {summarizeMuatan(item)}
                    </Text>

                    {!inTransit && finalTime ? (
                      <View style={styles.metaRow}>
                        <Ionicons
                          name="time-outline"
                          size={16}
                          color={Colors.textSecondary}
                        />
                        <Text style={styles.metaText}>
                          {item.status === 'gagal_retur' ? 'Retur' : 'Tiba'}{' '}
                          {formatDateTime(finalTime)}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>

                  {showReturShortcut ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Konfirmasi retur pengiriman ${item.kode_trx ?? item.id}`}
                      onPress={() => setReturTarget(item)}
                      style={({ pressed }) => [
                        styles.returButton,
                        pressed && styles.pressed,
                      ]}>
                      <Ionicons
                        name="return-up-back-outline"
                        size={18}
                        color={Colors.onPrimary}
                      />
                      <Text style={styles.returButtonText}>
                        Konfirmasi Retur ke Gudang
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : null}
      </ScrollView>

      <ReturPengirimanModal
        visible={returTarget !== null}
        pengiriman={returTarget}
        onClose={() => setReturTarget(null)}
        onSuccess={handleReturSuccess}
      />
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
  searchBox: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surface,
  },
  searchInput: {
    flex: 1,
    minHeight: 48,
    fontSize: 14,
    color: Colors.text,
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
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
    overflow: 'hidden',
  },
  cardFailed: {
    borderColor: Colors.danger,
  },
  cardBody: {
    gap: Spacing.md,
    padding: Spacing.lg,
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
  kodeTrxSmall: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  poskoName: {
    fontSize: 17,
    fontWeight: '700',
    color: Colors.text,
    lineHeight: 22,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  metaText: {
    flex: 1,
    fontSize: 13,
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
  noteText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
    paddingLeft: Spacing.md,
    borderLeftWidth: 2,
    borderLeftColor: Colors.outlineVariant,
  },
  failedBanner: {
    gap: 4,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.dangerContainer,
  },
  failedTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.onDangerContainer,
  },
  failedText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onDangerContainer,
  },
  returNote: {
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  returNoteText: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.textSecondary,
  },
  muatanText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  returButton: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    marginHorizontal: Spacing.lg,
    marginBottom: Spacing.lg,
    borderRadius: Radius.lg,
    backgroundColor: Colors.danger,
  },
  returButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.onPrimary,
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
