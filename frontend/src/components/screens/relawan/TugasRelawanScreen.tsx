import { Ionicons } from '@expo/vector-icons';
import * as Linking from 'expo-linking';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Alert,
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
import {
  buildGoogleMapsMultiStopUrl,
  formatDistanceKm,
  groupActiveDeliveryStops,
  optimizeDeliveryRoute,
  PADANG_CENTER,
  resolveCurrentOrigin,
  type GeoCoordinate,
  type OriginSource,
} from '@/utils/routeOptimizer';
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

interface OrderedActiveItem {
  shipment: PengirimanPosko;
  orderNumber: number | null;
  legDistanceKm: number | null;
}

export function TugasRelawanScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);
  const gpsSeqRef = useRef(0);

  const [pengirimanList, setPengirimanList] = useState<PengirimanPosko[]>([]);
  const [origin, setOrigin] = useState<GeoCoordinate>(PADANG_CENTER);
  const [originSource, setOriginSource] = useState<OriginSource>('fallback');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resolveOriginInBackground = useCallback(async () => {
    const gpsId = gpsSeqRef.current + 1;
    gpsSeqRef.current = gpsId;
    const resolved = await resolveCurrentOrigin();
    if (gpsSeqRef.current !== gpsId) return;
    setOrigin(resolved.coordinate);
    setOriginSource(resolved.source);
  }, []);

  const loadData = useCallback(
    async (showLoader: boolean) => {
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

        const nonFailed = data.filter((item) => item.dilaporkan_gagal_at == null);
        const stops = groupActiveDeliveryStops(nonFailed);
        if (stops.length >= 2) {
          void resolveOriginInBackground();
        }
      } catch (err) {
        if (requestSeqRef.current !== requestId) return;
        setError(getApiErrorMessage(err, 'Gagal memuat tugas pengiriman aktif.'));
      } finally {
        if (requestSeqRef.current === requestId) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [resolveOriginInBackground]
  );

  useFocusEffect(
    useCallback(() => {
      void loadData(!hasLoadedRef.current);
      return () => {
        requestSeqRef.current += 1;
        gpsSeqRef.current += 1;
      };
    }, [loadData])
  );

  const { activeList, failedList } = useMemo(() => {
    const active: PengirimanPosko[] = [];
    const failed: PengirimanPosko[] = [];
    for (const item of pengirimanList) {
      if (item.dilaporkan_gagal_at != null) {
        failed.push(item);
      } else {
        active.push(item);
      }
    }
    return { activeList: active, failedList: failed };
  }, [pengirimanList]);

  const activeStops = useMemo(
    () => groupActiveDeliveryStops(activeList),
    [activeList]
  );

  const optimizedRoute = useMemo(
    () => optimizeDeliveryRoute(origin, activeStops, 'terpendek'),
    [origin, activeStops]
  );

  const hasMultiStopRoute = optimizedRoute.stops.length >= 2;

  const orderedActiveItems = useMemo<OrderedActiveItem[]>(() => {
    if (!hasMultiStopRoute) {
      return activeList.map((shipment) => ({
        shipment,
        orderNumber: null,
        legDistanceKm: null,
      }));
    }

    const result: OrderedActiveItem[] = [];
    const includedIds = new Set<number>();

    for (const stop of optimizedRoute.stops) {
      for (const shipment of stop.shipments) {
        includedIds.add(shipment.id);
        result.push({
          shipment,
          orderNumber: stop.orderNumber,
          legDistanceKm: stop.legDistanceKm,
        });
      }
    }

    for (const shipment of activeList) {
      if (!includedIds.has(shipment.id)) {
        result.push({
          shipment,
          orderNumber: null,
          legDistanceKm: null,
        });
      }
    }

    return result;
  }, [activeList, hasMultiStopRoute, optimizedRoute.stops]);

  const handleRefresh = () => {
    setRefreshing(true);
    void loadData(false);
  };

  const openKonfirmasi = (item: PengirimanPosko) => {
    router.push(`/konfirmasi-pengiriman?id=${item.id}` as Href);
  };

  const openPetaPosko = () => {
    router.push('/peta-posko' as Href);
  };

  const handleOpenMultiStopMaps = async () => {
    const url = buildGoogleMapsMultiStopUrl(
      originSource === 'gps' ? origin : null,
      optimizedRoute.stops.map((stop) => ({
        latitude: stop.latitude,
        longitude: stop.longitude,
      }))
    );
    if (!url) {
      Alert.alert(
        'Belum Ada Rute',
        'Tidak ada stop pengiriman aktif yang dapat dibuka di Google Maps.'
      );
      return;
    }

    try {
      const supported = await Linking.canOpenURL(url);
      if (!supported) {
        Alert.alert(
          'Tidak Dapat Membuka Peta',
          'Perangkat tidak memiliki aplikasi untuk membuka tautan rute Google Maps.'
        );
        return;
      }
      await Linking.openURL(url);
    } catch {
      Alert.alert(
        'Gagal Membuka Rute',
        'Terjadi kendala saat membuka Google Maps. Pastikan aplikasi Google Maps atau browser tersedia.'
      );
    }
  };

  const subtitle =
    !loading && !error
      ? pengirimanList.length > 0
        ? failedList.length > 0
          ? `${activeList.length} pengiriman aktif • ${failedList.length} kendala dilaporkan.`
          : `${activeList.length} pengiriman dalam perjalanan menuju posko.`
        : 'Tidak ada pengiriman aktif yang ditugaskan saat ini.'
      : 'Daftar pengiriman aktif yang ditugaskan kepada Anda.';

  const routeSequenceSummary = optimizedRoute.stops
    .map((stop) => `#${stop.orderNumber} ${stop.namaPosko}`)
    .join(' → ');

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

        {!loading && !error && hasMultiStopRoute ? (
          <View style={styles.routeBanner}>
            <View style={styles.routeBannerHeader}>
              <View style={styles.routeBannerIconWrap}>
                <Ionicons name="git-branch-outline" size={20} color={Colors.primary} />
              </View>
              <View style={styles.routeBannerTitleWrap}>
                <Text style={styles.routeBannerTitle}>
                  Rekomendasi Urutan Pengiriman
                </Text>
                <Text style={styles.routeBannerMeta}>
                  {optimizedRoute.stops.length} titik posko • ~
                  {formatDistanceKm(optimizedRoute.totalHaversineKm)} (
                  {originSource === 'gps' ? 'dari GPS Anda' : 'dari pusat Kota Padang'})
                </Text>
              </View>
            </View>

            <View style={styles.routeSequenceBox}>
              <Text style={styles.routeSequenceText}>{routeSequenceSummary}</Text>
            </View>

            <View style={styles.routeBannerActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Lihat jalur pengantaran di peta"
                onPress={openPetaPosko}
                style={({ pressed }) => [
                  styles.secondaryActionButton,
                  pressed && styles.pressed,
                ]}>
                <Ionicons name="map-outline" size={18} color={Colors.primary} />
                <Text style={styles.secondaryActionText}>Lihat Jalur di Peta</Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Mulai navigasi semua stop di Google Maps"
                onPress={() => void handleOpenMultiStopMaps()}
                style={({ pressed }) => [
                  styles.primaryCompactButton,
                  pressed && styles.pressed,
                ]}>
                <Ionicons name="navigate" size={18} color={Colors.onPrimary} />
                <Text style={styles.primaryCompactText}>
                  Mulai Navigasi Semua Stop
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {!loading && !error && orderedActiveItems.length > 0 ? (
          <View style={styles.list}>
            {orderedActiveItems.map(({ shipment, orderNumber, legDistanceKm }) => (
              <View key={shipment.id} style={styles.card}>
                <View style={styles.cardHeader}>
                  <View style={styles.cardHeaderLeft}>
                    {orderNumber !== null ? (
                      <View style={styles.stopBadge}>
                        <Text style={styles.stopBadgeText}>Stop #{orderNumber}</Text>
                      </View>
                    ) : null}
                    <Text style={styles.kodeTrx}>
                      {shipment.kode_trx ?? `#${shipment.id}`}
                    </Text>
                  </View>
                  <Badge label="Dalam Perjalanan" tone="warning" />
                </View>

                <Text style={styles.poskoName}>{shipment.nama_posko}</Text>

                <View style={styles.muatanBox}>
                  <Text style={styles.muatanLabel}>
                    Muatan ({shipment.items.length} Jenis Barang)
                  </Text>
                  <Text style={styles.muatanValue}>{summarizeMuatan(shipment)}</Text>
                  <View style={styles.metaRow}>
                    <Ionicons
                      name="time-outline"
                      size={15}
                      color={Colors.textSecondary}
                    />
                    <Text style={styles.metaText}>
                      Dikirim {formatDateTime(shipment.tgl_kirim)}
                    </Text>
                  </View>
                  {orderNumber !== null && legDistanceKm !== null ? (
                    <View style={styles.metaRow}>
                      <Ionicons
                        name="navigate-outline"
                        size={15}
                        color={Colors.primary}
                      />
                      <Text style={styles.legDistanceText}>
                        Estimasi {formatDistanceKm(legDistanceKm)}{' '}
                        {orderNumber === 1
                          ? originSource === 'gps'
                            ? 'dari posisi Anda'
                            : 'dari pusat Kota Padang'
                          : `dari Stop #${orderNumber - 1}`}
                      </Text>
                    </View>
                  ) : null}
                </View>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Isi serah-terima pengiriman ${shipment.kode_trx ?? shipment.id}`}
                  onPress={() => openKonfirmasi(shipment)}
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
            ))}
          </View>
        ) : null}

        {!loading && !error && failedList.length > 0 ? (
          <View style={styles.failedSection}>
            <View style={styles.failedSectionHeader}>
              <Ionicons
                name="alert-circle-outline"
                size={18}
                color={Colors.onDangerContainer}
              />
              <Text style={styles.failedSectionTitle}>
                Kendala Dilaporkan — Menunggu Retur Admin
              </Text>
              <View style={styles.failedCountBadge}>
                <Text style={styles.failedCountText}>{failedList.length}</Text>
              </View>
            </View>

            <View style={styles.list}>
              {failedList.map((item) => (
                <View key={item.id} style={[styles.card, styles.cardFailed]}>
                  <View style={styles.cardHeader}>
                    <Text style={styles.kodeTrx}>
                      {item.kode_trx ?? `#${item.id}`}
                    </Text>
                    <Badge label="Dilaporkan Gagal" tone="danger" />
                  </View>

                  <Text style={styles.poskoName}>{item.nama_posko}</Text>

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

                  <View style={styles.muatanBox}>
                    <Text style={styles.muatanLabel}>
                      Muatan ({item.items.length} Jenis Barang)
                    </Text>
                    <Text style={styles.muatanValue}>{summarizeMuatan(item)}</Text>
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
                    accessibilityLabel={`Lihat detail pengiriman ${item.kode_trx ?? item.id}`}
                    onPress={() => openKonfirmasi(item)}
                    style={({ pressed }) => [
                      styles.secondaryActionButton,
                      pressed && styles.pressed,
                    ]}>
                    <Ionicons
                      name="clipboard-outline"
                      size={20}
                      color={Colors.primary}
                    />
                    <Text style={styles.secondaryActionText}>Lihat Detail Tugas</Text>
                  </Pressable>
                </View>
              ))}
            </View>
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
  routeBanner: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
  },
  routeBannerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
  },
  routeBannerIconWrap: {
    width: 40,
    height: 40,
    borderRadius: Radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.primaryContainer,
  },
  routeBannerTitleWrap: {
    flex: 1,
    gap: 2,
  },
  routeBannerTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  routeBannerMeta: {
    fontSize: 13,
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  routeSequenceBox: {
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  routeSequenceText: {
    fontSize: 13,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.primary,
    fontVariant: ['tabular-nums'],
  },
  routeBannerActions: {
    gap: Spacing.sm,
  },
  secondaryActionButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1.5,
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
  },
  secondaryActionText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
  },
  primaryCompactButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  primaryCompactText: {
    fontSize: 14,
    fontWeight: '700',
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
  cardFailed: {
    borderColor: Colors.danger,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  cardHeaderLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  stopBadge: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 4,
    borderRadius: Radius.md,
    backgroundColor: Colors.primary,
  },
  stopBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.onPrimary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  kodeTrx: {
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
  failedSection: {
    gap: Spacing.sm,
    marginTop: Spacing.sm,
  },
  failedSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.dangerContainer,
  },
  failedSectionTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: Colors.onDangerContainer,
  },
  failedCountBadge: {
    minWidth: 24,
    height: 24,
    paddingHorizontal: 6,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.danger,
  },
  failedCountText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.onPrimary,
    fontVariant: ['tabular-nums'],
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
  legDistanceText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: Colors.primary,
    fontVariant: ['tabular-nums'],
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
