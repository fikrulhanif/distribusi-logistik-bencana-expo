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
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { PengirimanPosko } from '@/types/posko';
import { formatDateTime, formatQuantity, formatTimeWib } from '@/utils/format';
import { getHeaderSubtitle } from '@/utils/user';

function summarizeMuatan(item: PengirimanPosko): string {
  if (item.items.length === 0) return 'Belum ada rincian barang.';
  return item.items
    .map(
      (detail) =>
        `${formatQuantity(detail.qty_kirim)} ${detail.satuan_dasar} ${detail.nama_barang}`
    )
    .join(', ');
}

export function TugasRelawanScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);

  const [pengirimanList, setPengirimanList] = useState<PengirimanPosko[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async (showLoader: boolean) => {
    const requestId = requestSeqRef.current + 1;
    requestSeqRef.current = requestId;
    if (showLoader) setLoading(true);
    try {
      const { data } = await api.get<PengirimanPosko[]>('/pengiriman', {
        params: { status: 'dalam_perjalanan' },
      });
      if (requestSeqRef.current !== requestId) return;
      setPengirimanList(data);
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      if (requestSeqRef.current !== requestId) return;
      setError(getApiErrorMessage(err, 'Gagal memuat tugas pengiriman aktif.'));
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

  const handleRefresh = () => {
    setRefreshing(true);
    void loadData(false);
  };

  const openKonfirmasi = (item: PengirimanPosko) => {
    router.push(`/konfirmasi-pengiriman?id=${item.id}` as Href);
  };

  const subtitle =
    !loading && !error
      ? pengirimanList.length > 0
        ? `${pengirimanList.length} pengiriman dalam perjalanan menuju posko.`
        : 'Tidak ada pengiriman aktif yang ditugaskan saat ini.'
      : 'Daftar pengiriman aktif yang ditugaskan kepada Anda.';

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
          <Text style={styles.title}>Tugas Pengiriman Aktif</Text>
          <Text style={styles.subtitle}>{subtitle}</Text>
        </View>

        {loading ? <LoadingState message="Memuat tugas pengiriman aktif..." /> : null}

        {!loading && error ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {!loading && !error && pengirimanList.length === 0 ? (
          <EmptyState
            icon="car-outline"
            title="Tidak Ada Tugas Aktif"
            message="Pengiriman berstatus dalam perjalanan yang ditugaskan kepada Anda akan tampil di sini."
          />
        ) : null}

        {!loading && !error && pengirimanList.length > 0 ? (
          <View style={styles.list}>
            {pengirimanList.map((item) => {
              const failedReported = item.dilaporkan_gagal_at !== null;
              return (
                <View
                  key={item.id}
                  style={[styles.card, failedReported && styles.cardFailed]}>
                  <View style={styles.cardHeader}>
                    <Text style={styles.kodeTrx}>
                      {item.kode_trx ?? `#${item.id}`}
                    </Text>
                    <Badge
                      label={
                        failedReported ? 'Dilaporkan Gagal' : 'Dalam Perjalanan'
                      }
                      tone={failedReported ? 'danger' : 'warning'}
                    />
                  </View>

                  <Text style={styles.poskoName}>{item.nama_posko}</Text>

                  {failedReported ? (
                    <View style={styles.failedBox}>
                      <View style={styles.failedHeader}>
                        <Ionicons
                          name="alert-circle-outline"
                          size={18}
                          color={Colors.onDangerContainer}
                        />
                        <Text style={styles.failedTitle}>
                          Kendala Lapangan
                          {item.dilaporkan_gagal_at
                            ? ` (${formatTimeWib(item.dilaporkan_gagal_at)})`
                            : ''}
                        </Text>
                      </View>
                      <Text style={styles.failedText}>
                        {item.alasan_retur ||
                          'Kendala sudah dilaporkan dan menunggu tindak lanjut admin gudang.'}
                      </Text>
                    </View>
                  ) : null}

                  <View style={styles.muatanBox}>
                    <Text style={styles.muatanLabel}>
                      Muatan ({item.items.length} Jenis Barang)
                    </Text>
                    <Text style={styles.muatanValue}>
                      {summarizeMuatan(item)}
                    </Text>
                    <View style={styles.metaRow}>
                      <Ionicons
                        name="time-outline"
                        size={15}
                        color={Colors.textSecondary}
                      />
                      <Text style={styles.metaText}>
                        Dikirim {formatDateTime(item.tgl_kirim)}
                      </Text>
                    </View>
                  </View>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Isi serah-terima pengiriman ${item.kode_trx ?? item.id}`}
                    onPress={() => openKonfirmasi(item)}
                    style={({ pressed }) => [
                      styles.actionButton,
                      pressed && styles.pressed,
                    ]}>
                    <Ionicons
                      name="clipboard-outline"
                      size={20}
                      color={Colors.onPrimary}
                    />
                    <Text style={styles.actionButtonText}>Serah-Terima</Text>
                  </Pressable>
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
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  cardFailed: {
    borderColor: Colors.danger,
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
  failedBox: {
    gap: Spacing.xs,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.dangerContainer,
  },
  failedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  failedTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: Colors.onDangerContainer,
  },
  failedText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onDangerContainer,
  },
  muatanBox: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  muatanLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  muatanValue: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '500',
    color: Colors.text,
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
  actionButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  actionButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.onPrimary,
  },
  pressed: {
    opacity: 0.85,
  },
});
