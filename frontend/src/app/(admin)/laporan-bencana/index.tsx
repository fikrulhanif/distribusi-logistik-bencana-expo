import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { BackLink } from '@/components/ui/BackLink';
import { Badge } from '@/components/ui/Badge';
import { FilterChips, type FilterChipOption } from '@/components/ui/FilterChips';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { fetchAdminLaporanBencanaList } from '@/services/laporanBencanaService';
import {
  getJenisBencanaLabel,
  getStatusLaporanMeta,
  getTingkatUrgensiLabel,
  type LaporanBencanaAdminItemOut,
  type StatusLaporanBencana,
  type TingkatUrgensi,
} from '@/types/laporanBencana';
import { formatDateTime, formatQuantity } from '@/utils/format';
import { getHeaderSubtitle } from '@/utils/user';

type StatusFilter = 'all' | StatusLaporanBencana;

function getUrgencyBadgePalette(urgensi: TingkatUrgensi) {
  switch (urgensi) {
    case 'kritis':
      return {
        backgroundColor: Colors.statusMendesak,
        color: Colors.onPrimary,
      };
    case 'tinggi':
      return {
        backgroundColor: Colors.warningContainer,
        color: Colors.onWarningContainer,
      };
    case 'sedang':
      return {
        backgroundColor: Colors.primaryContainer,
        color: Colors.onPrimaryContainer,
      };
    case 'rendah':
      return {
        backgroundColor: Colors.successContainer,
        color: Colors.onSuccessContainer,
      };
  }
}

export default function AdminLaporanBencanaListScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);

  const [items, setItems] = useState<LaporanBencanaAdminItemOut[]>([]);
  const [jumlahMenunggu, setJumlahMenunggu] = useState(0);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async (showLoader: boolean) => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    if (showLoader) setLoading(true);
    try {
      const response = await fetchAdminLaporanBencanaList();
      if (requestSeqRef.current !== seq) return;
      setItems(response.items);
      setJumlahMenunggu(response.jumlah_menunggu);
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      if (requestSeqRef.current !== seq) return;
      setError(getApiErrorMessage(err, 'Gagal memuat daftar laporan bencana.'));
    } finally {
      if (requestSeqRef.current === seq) {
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

  const handleRefresh = () => {
    setRefreshing(true);
    void loadData(false);
  };

  const statusCounts = useMemo(() => {
    const counts: Record<StatusLaporanBencana, number> = {
      menunggu: 0,
      diproses: 0,
      selesai: 0,
      ditolak: 0,
    };
    for (const item of items) {
      counts[item.status] += 1;
    }
    return counts;
  }, [items]);

  const filterOptions = useMemo<FilterChipOption<StatusFilter>[]>(
    () => [
      { label: `Semua (${items.length})`, value: 'all' },
      { label: `Menunggu (${statusCounts.menunggu})`, value: 'menunggu' },
      { label: `Diproses (${statusCounts.diproses})`, value: 'diproses' },
      { label: `Selesai (${statusCounts.selesai})`, value: 'selesai' },
      { label: `Ditolak (${statusCounts.ditolak})`, value: 'ditolak' },
    ],
    [items.length, statusCounts]
  );

  const filteredItems = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (!keyword) return true;
      const jenisLabel = getJenisBencanaLabel(item.jenis_bencana);
      const haystack = [
        item.kode_laporan ?? '',
        jenisLabel,
        item.alamat,
        item.nama_pelapor,
        item.deskripsi,
        item.nama_posko ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }, [items, search, statusFilter]);

  const openDetail = (laporanId: number) => {
    router.push(`/laporan-bencana/${laporanId}` as Href);
  };

  const renderItem = ({ item }: { item: LaporanBencanaAdminItemOut }) => {
    const statusMeta = getStatusLaporanMeta(item.status);
    const urgencyPalette = getUrgencyBadgePalette(item.tingkat_urgensi);
    const jenisLabel = getJenisBencanaLabel(item.jenis_bencana);
    const isMenunggu = item.status === 'menunggu';

    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Buka detail laporan ${item.kode_laporan ?? item.id}`}
        onPress={() => openDetail(item.id)}
        style={({ pressed }) => [
          styles.card,
          isMenunggu && styles.cardHighlight,
          pressed && styles.cardPressed,
        ]}>
        <View style={styles.cardTopRow}>
          <Text style={styles.kodeText} numberOfLines={1}>
            {item.kode_laporan ?? `#${item.id}`}
          </Text>
          <View style={styles.badgeRow}>
            <View
              style={[
                styles.urgencyPill,
                { backgroundColor: urgencyPalette.backgroundColor },
              ]}>
              <Text
                style={[styles.urgencyPillText, { color: urgencyPalette.color }]}>
                {getTingkatUrgensiLabel(item.tingkat_urgensi)}
              </Text>
            </View>
            <Badge label={statusMeta.shortLabel} tone={statusMeta.tone} />
          </View>
        </View>

        <View style={styles.cardBody}>
          <Text style={styles.cardTitle} numberOfLines={2}>
            {jenisLabel}
          </Text>
          <Text style={styles.cardAddress} numberOfLines={2}>
            {item.alamat}
          </Text>
          <Text style={styles.cardMeta} numberOfLines={2}>
            {formatQuantity(item.estimasi_terdampak, 0)} jiwa terdampak •{' '}
            {item.nama_pelapor} • {formatDateTime(item.created_at)} WIB
          </Text>
        </View>

        {isMenunggu ? (
          <View style={styles.primaryCta}>
            <Text style={styles.primaryCtaText}>Tinjau & Tindak Lanjut</Text>
            <Ionicons name="arrow-forward" size={18} color={Colors.onPrimary} />
          </View>
        ) : (
          <View style={styles.cardFooter}>
            <Ionicons
              name={
                item.status === 'ditolak'
                  ? 'close-circle-outline'
                  : 'home-outline'
              }
              size={16}
              color={
                item.status === 'ditolak'
                  ? Colors.danger
                  : Colors.textSecondary
              }
            />
            <Text
              style={[
                styles.cardFooterText,
                item.status === 'ditolak' && styles.cardFooterTextDanger,
              ]}
              numberOfLines={1}>
              {item.status === 'ditolak'
                ? item.alasan_tolak
                  ? `Ditolak: ${item.alasan_tolak}`
                  : 'Laporan ditolak'
                : item.nama_posko
                  ? `Tertaut: ${item.nama_posko}`
                  : 'Belum tertaut posko'}
            </Text>
            <Ionicons
              name="chevron-forward"
              size={18}
              color={Colors.textSecondary}
            />
          </View>
        )}
      </Pressable>
    );
  };

  const listHeader = (
    <View style={styles.headerContent}>
      <BackLink fallbackHref={'/beranda' as Href} />

      <View style={styles.titleBlock}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>Laporan Bencana</Text>
          <View
            style={[
              styles.menungguPill,
              jumlahMenunggu > 0
                ? styles.menungguPillActive
                : styles.menungguPillIdle,
            ]}>
            <View
              style={[
                styles.menungguDot,
                {
                  backgroundColor:
                    jumlahMenunggu > 0
                      ? Colors.statusMendesak
                      : Colors.statusAman,
                },
              ]}
            />
            <Text
              style={[
                styles.menungguPillText,
                jumlahMenunggu > 0
                  ? styles.menungguPillTextActive
                  : styles.menungguPillTextIdle,
              ]}>
              {jumlahMenunggu} Menunggu
            </Text>
          </View>
        </View>
        <Text style={styles.subtitle}>
          Verifikasi laporan warga dan tautkan ke posko penanganan.
        </Text>
      </View>

      <View style={styles.searchBox}>
        <Ionicons name="search" size={18} color={Colors.outline} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Cari kode BNC, lokasi, atau pelapor..."
          placeholderTextColor={Colors.outline}
          style={styles.searchInput}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
        />
        {search.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Hapus pencarian"
            hitSlop={8}
            onPress={() => setSearch('')}
            style={styles.clearButton}>
            <Ionicons name="close-circle" size={18} color={Colors.outline} />
          </Pressable>
        ) : null}
      </View>

      <FilterChips
        options={filterOptions}
        selected={statusFilter}
        onChange={setStatusFilter}
      />

      {error && items.length > 0 ? (
        <ErrorState message={error} onRetry={() => void loadData(true)} />
      ) : null}
    </View>
  );

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />

      {loading && items.length === 0 ? (
        <View style={styles.stateWrap}>
          {listHeader}
          <LoadingState message="Memuat laporan bencana warga..." />
        </View>
      ) : error && items.length === 0 ? (
        <View style={styles.stateWrap}>
          {listHeader}
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        </View>
      ) : (
        <FlatList
          data={filteredItems}
          keyExtractor={(item) => String(item.id)}
          renderItem={renderItem}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={
            <EmptyState
              icon="megaphone-outline"
              title={
                items.length === 0
                  ? 'Belum Ada Laporan Bencana'
                  : 'Tidak Ada Laporan yang Cocok'
              }
              message={
                items.length === 0
                  ? 'Laporan bencana dari masyarakat melalui mode tamu akan muncul di sini.'
                  : 'Ubah kata kunci pencarian atau pilih filter status lainnya.'
              }
            />
          }
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={() => <View style={styles.separator} />}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              colors={[Colors.primary]}
              tintColor={Colors.primary}
            />
          }
          keyboardShouldPersistTaps="handled"
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  stateWrap: {
    flex: 1,
    padding: Spacing.pageMargin,
    gap: Spacing.md,
  },
  listContent: {
    padding: Spacing.pageMargin,
    paddingBottom: Spacing.section,
  },
  headerContent: {
    gap: Spacing.md,
    marginBottom: Spacing.md,
  },
  titleBlock: {
    gap: Spacing.xs,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: Colors.text,
    letterSpacing: -0.25,
  },
  menungguPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 5,
    borderRadius: Radius.full,
  },
  menungguPillActive: {
    backgroundColor: Colors.dangerContainer,
  },
  menungguPillIdle: {
    backgroundColor: Colors.successContainer,
  },
  menungguDot: {
    width: 8,
    height: 8,
    borderRadius: Radius.full,
  },
  menungguPillText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  menungguPillTextActive: {
    color: Colors.onDangerContainer,
  },
  menungguPillTextIdle: {
    color: Colors.onSuccessContainer,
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
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  searchInput: {
    flex: 1,
    minHeight: 48,
    fontSize: 14,
    color: Colors.text,
  },
  clearButton: {
    minWidth: 36,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  separator: {
    height: Spacing.md,
  },
  card: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  cardHighlight: {
    borderColor: Colors.outlineVariant,
  },
  cardPressed: {
    opacity: 0.88,
  },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  kodeText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
    paddingTop: 3,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  urgencyPill: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 4,
    borderRadius: Radius.md,
  },
  urgencyPillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  cardBody: {
    gap: 4,
  },
  cardTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: Colors.text,
  },
  cardAddress: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.textSecondary,
  },
  cardMeta: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  primaryCta: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
    paddingHorizontal: Spacing.md,
  },
  primaryCtaText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.onPrimary,
  },
  cardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingTop: Spacing.md,
    borderTopWidth: 1,
    borderTopColor: Colors.surfaceContainer,
  },
  cardFooterText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  cardFooterTextDanger: {
    color: Colors.danger,
  },
});
