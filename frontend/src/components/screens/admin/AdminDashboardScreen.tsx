import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useRef, useState, type ComponentProps } from 'react';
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
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { fetchAdminLaporanBencanaList } from '@/services/laporanBencanaService';
import type {
  PengirimanRingkas,
  PoskoPetaItem,
  StokRealtimeResponse,
} from '@/types/admin';
import {
  formatQuantity,
  formatScore,
  formatTodayLabel,
} from '@/utils/format';
import { getHeaderSubtitle } from '@/utils/user';

const PADANG = { lat: -0.9471, lng: 100.4172 };

const URGENCY_META: Record<
  string,
  { label: string; tone: BadgeTone }
> = {
  sangat_mendesak: { label: 'Sangat Mendesak', tone: 'danger' },
  siaga: { label: 'Siaga', tone: 'warning' },
  aman: { label: 'Aman', tone: 'success' },
};

function getUrgencyMeta(status: string | null | undefined) {
  if (status && URGENCY_META[status]) return URGENCY_META[status];
  return { label: 'Belum Dihitung', tone: 'neutral' as BadgeTone };
}

export function AdminDashboardScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const hasLoadedRef = useRef(false);

  const [stok, setStok] = useState<StokRealtimeResponse | null>(null);
  const [poskoList, setPoskoList] = useState<PoskoPetaItem[]>([]);
  const [pengirimanList, setPengirimanList] = useState<PengirimanRingkas[]>([]);
  const [jumlahLaporanMenunggu, setJumlahLaporanMenunggu] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async (showLoader: boolean) => {
    if (showLoader) setLoading(true);
    try {
      const [stokRes, poskoRes, pengirimanRes, laporanRes] = await Promise.all([
        api.get<StokRealtimeResponse>('/laporan/stok-realtime'),
        api.get<PoskoPetaItem[]>('/posko/peta', { params: PADANG }),
        api.get<PengirimanRingkas[]>('/pengiriman', {
          params: { status: 'dalam_perjalanan' },
        }),
        fetchAdminLaporanBencanaList({ status: 'menunggu' }).catch(() => null),
      ]);
      setStok(stokRes.data);
      setPoskoList(poskoRes.data);
      setPengirimanList(pengirimanRes.data);
      if (laporanRes !== null) {
        setJumlahLaporanMenunggu(laporanRes.jumlah_menunggu);
      }
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      setError(getApiErrorMessage(err, 'Gagal memuat ringkasan gudang.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadData(!hasLoadedRef.current);
    }, [loadData])
  );

  const handleRefresh = () => {
    setRefreshing(true);
    void loadData(false);
  };

  const itemsMenipis = (stok?.items ?? [])
    .filter((item) => item.is_stok_menipis)
    .sort(
      (a, b) =>
        a.stok_gudang / Math.max(a.min_stok_alert, 1) -
        b.stok_gudang / Math.max(b.min_stok_alert, 1)
    );
  const sangatMendesak = poskoList.filter(
    (item) => item.status_urgensi === 'sangat_mendesak'
  );
  const gagalCount = pengirimanList.filter(
    (item) => item.dilaporkan_gagal_at !== null
  ).length;
  const poskoPrioritas = poskoList.slice(0, 3);
  const displayName = user?.nama?.trim() || 'Admin Gudang';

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
        <View style={styles.greetingBlock}>
          <Text style={styles.title}>Halo, {displayName}</Text>
          <Text style={styles.subtitle}>
            {formatTodayLabel()} · Distribusi logistik aktif
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Laporan Bencana Masuk, ${jumlahLaporanMenunggu} menunggu verifikasi`}
          onPress={() => router.push('/laporan-bencana' as Href)}
          style={({ pressed }) => [
            styles.laporanBanner,
            jumlahLaporanMenunggu > 0 && styles.laporanBannerAlert,
            pressed && styles.pressed,
          ]}>
          <View
            style={[
              styles.laporanIconBox,
              jumlahLaporanMenunggu > 0 && styles.laporanIconBoxAlert,
            ]}>
            <Ionicons
              name={jumlahLaporanMenunggu > 0 ? 'warning' : 'megaphone-outline'}
              size={22}
              color={
                jumlahLaporanMenunggu > 0
                  ? Colors.statusMendesak
                  : Colors.primary
              }
            />
          </View>
          <View style={styles.laporanTextBlock}>
            <View style={styles.laporanTitleRow}>
              <Text style={styles.laporanTitle}>Laporan Bencana Masuk</Text>
              {jumlahLaporanMenunggu > 0 ? (
                <View style={styles.laporanCountBadge}>
                  <Text style={styles.laporanCountText}>
                    {jumlahLaporanMenunggu} Menunggu
                  </Text>
                </View>
              ) : null}
            </View>
            <Text
              style={[
                styles.laporanSubtitle,
                jumlahLaporanMenunggu > 0 && styles.laporanSubtitleAlert,
              ]}>
              {jumlahLaporanMenunggu > 0
                ? 'Tinjau laporan warga dan tautkan ke posko penanganan.'
                : 'Belum ada laporan warga yang menunggu verifikasi.'}
            </Text>
          </View>
          <Ionicons
            name="chevron-forward"
            size={20}
            color={Colors.textSecondary}
          />
        </Pressable>

        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Catat Donasi Masuk"
            onPress={() => router.push('/create-donasi' as Href)}
            style={({ pressed }) => [styles.secondaryAction, pressed && styles.pressed]}>
            <Ionicons
              name="add-circle-outline"
              size={18}
              color={Colors.onPrimaryContainer}
            />
            <Text style={styles.secondaryActionText}>Catat Donasi Masuk</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Buat Pengiriman"
            onPress={() => router.push('/create-pengiriman' as Href)}
            style={({ pressed }) => [styles.primaryAction, pressed && styles.pressed]}>
            <Ionicons name="add-circle-outline" size={18} color={Colors.onPrimary} />
            <Text style={styles.primaryActionText}>Buat Pengiriman</Text>
          </Pressable>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Penyesuaian Stok"
          onPress={() => router.push('/penyesuaian-stok' as Href)}
          style={({ pressed }) => [styles.wideAction, pressed && styles.pressed]}>
          <Ionicons name="swap-vertical-outline" size={18} color={Colors.primary} />
          <Text style={styles.wideActionText}>Penyesuaian Stok</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Riwayat Donasi Masuk"
          onPress={() => router.push('/riwayat-donasi' as Href)}
          style={({ pressed }) => [styles.wideAction, pressed && styles.pressed]}>
          <Ionicons name="receipt-outline" size={18} color={Colors.primary} />
          <Text style={styles.wideActionText}>Riwayat Donasi Masuk</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Lihat Peta Posko"
          onPress={() => router.push('/peta-posko-admin' as Href)}
          style={({ pressed }) => [styles.wideAction, pressed && styles.pressed]}>
          <Ionicons name="map-outline" size={18} color={Colors.primary} />
          <Text style={styles.wideActionText}>Lihat Peta Posko</Text>
        </Pressable>

        {loading && !stok ? <LoadingState message="Memuat ringkasan gudang..." /> : null}

        {error && !stok ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {stok ? (
          <>
            {error ? <ErrorState message={error} onRetry={() => void loadData(true)} /> : null}

            <View style={styles.kpiRow}>
              <KpiCard
                icon="warning-outline"
                value={String(itemsMenipis.length)}
                label="Item Menipis"
                color={itemsMenipis.length > 0 ? Colors.statusSiaga : Colors.statusAman}
              />
              <KpiCard
                icon="alert-circle-outline"
                value={String(sangatMendesak.length)}
                label="Posko Mendesak"
                color={sangatMendesak.length > 0 ? Colors.statusMendesak : Colors.statusAman}
              />
              <KpiCard
                icon="car-outline"
                value={String(pengirimanList.length)}
                label="Dalam Perjalanan"
                color={Colors.primary}
              />
            </View>

            {gagalCount > 0 ? (
              <View style={styles.failedBanner}>
                <Ionicons name="alert-circle" size={18} color={Colors.statusMendesak} />
                <Text style={styles.failedBannerText}>
                  {gagalCount} pengiriman dilaporkan gagal oleh relawan dan menunggu tindak
                  lanjut retur.
                </Text>
              </View>
            ) : null}

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Stok Kritis Gudang Utama</Text>
              <Badge
                label={`${itemsMenipis.length} Item Menipis`}
                tone={itemsMenipis.length > 0 ? 'danger' : 'success'}
              />
            </View>

            {itemsMenipis.length === 0 ? (
              <View style={styles.infoCard}>
                <Text style={styles.infoCardText}>
                  Semua stok barang aktif masih di atas batas minimum.
                </Text>
              </View>
            ) : (
              <View style={styles.listCard}>
                {itemsMenipis.slice(0, 5).map((item, index) => {
                  const critical = item.stok_gudang <= item.min_stok_alert * 0.5;
                  const accent = critical ? Colors.statusMendesak : Colors.statusSiaga;
                  const isLast = index === Math.min(itemsMenipis.length, 5) - 1;
                  return (
                    <View
                      key={item.barang_id}
                      style={[styles.stockRow, !isLast && styles.rowDivider]}>
                      <View style={styles.stockInfo}>
                        <Text style={styles.stockName}>{item.nama_barang}</Text>
                        <Text style={styles.stockLimit}>
                          Batas minimum: {formatQuantity(item.min_stok_alert)}{' '}
                          {item.satuan_dasar}
                        </Text>
                      </View>
                      <View style={styles.stockValueBlock}>
                        <Text style={[styles.stockValue, { color: accent }]}>
                          {formatQuantity(item.stok_gudang)} {item.satuan_dasar}
                        </Text>
                        <Text style={[styles.stockStatus, { color: accent }]}>
                          {critical ? 'Kritis' : 'Menipis'}
                        </Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            )}

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Rekomendasi Prioritas Posko</Text>
              <Text style={styles.sectionHint}>Bobot SAW 30% · 40% · 30%</Text>
            </View>

            {poskoPrioritas.length === 0 ? (
              <EmptyState
                icon="map-outline"
                title="Belum Ada Posko Aktif"
                message="Tambahkan data posko di menu Master untuk mulai memantau prioritas."
              />
            ) : (
              <View style={styles.poskoList}>
                {poskoPrioritas.map((posko) => {
                  const urgency = getUrgencyMeta(posko.status_urgensi);
                  return (
                    <View key={posko.id} style={styles.poskoCard}>
                      <View style={styles.poskoHeader}>
                        <Text style={styles.poskoName}>{posko.nama_posko}</Text>
                        <Badge
                          label={`Skor ${formatScore(posko.skor_prioritas)} · ${urgency.label}`}
                          tone={urgency.tone}
                        />
                      </View>
                      <Text style={styles.poskoMeta}>
                        {posko.alamat} · {formatQuantity(posko.jml_pengungsi, 0)} Pengungsi
                      </Text>
                      <View style={styles.bobotRow}>
                        <BobotBox
                          label="Okupansi"
                          value={`${Math.round(posko.rincian_bobot.s_okupansi)}%`}
                        />
                        <BobotBox
                          label="Defisit"
                          value={`${Math.round(posko.rincian_bobot.s_defisit)}%`}
                        />
                        <BobotBox
                          label="Jeda Suplai"
                          value={`${Math.round(posko.rincian_bobot.s_jeda)}%`}
                        />
                      </View>
                    </View>
                  );
                })}
                {poskoList.length > poskoPrioritas.length ? (
                  <Text style={styles.footerNote}>
                    Menampilkan {poskoPrioritas.length} posko prioritas tertinggi dari{' '}
                    {poskoList.length} posko aktif.
                  </Text>
                ) : null}
              </View>
            )}
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

function KpiCard({
  icon,
  value,
  label,
  color,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  value: string;
  label: string;
  color: string;
}) {
  return (
    <View style={styles.kpiCard}>
      <Ionicons name={icon} size={20} color={color} />
      <Text style={[styles.kpiValue, { color }]}>{value}</Text>
      <Text style={styles.kpiLabel}>{label}</Text>
    </View>
  );
}

function BobotBox({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.bobotBox}>
      <Text style={styles.bobotLabel}>{label}</Text>
      <Text style={styles.bobotValue}>{value}</Text>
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
  greetingBlock: {
    gap: 4,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: Colors.text,
    letterSpacing: -0.25,
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  laporanBanner: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    padding: Spacing.md,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  laporanBannerAlert: {
    borderColor: Colors.statusMendesak,
    backgroundColor: Colors.dangerContainer,
  },
  laporanIconBox: {
    width: 44,
    height: 44,
    borderRadius: Radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.primaryContainer,
    flexShrink: 0,
  },
  laporanIconBoxAlert: {
    backgroundColor: Colors.surface,
  },
  laporanTextBlock: {
    flex: 1,
    gap: 2,
  },
  laporanTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  laporanTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.text,
  },
  laporanCountBadge: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 2,
    borderRadius: Radius.full,
    backgroundColor: Colors.statusMendesak,
  },
  laporanCountText: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.onPrimary,
    fontVariant: ['tabular-nums'],
  },
  laporanSubtitle: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.textSecondary,
  },
  laporanSubtitleAlert: {
    color: Colors.onDangerContainer,
  },
  actionRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  secondaryAction: {
    flex: 1,
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.primaryContainer,
    paddingHorizontal: Spacing.sm,
  },
  secondaryActionText: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.onPrimaryContainer,
    textAlign: 'center',
  },
  primaryAction: {
    flex: 1,
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
    paddingHorizontal: Spacing.sm,
  },
  primaryActionText: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.onPrimary,
    textAlign: 'center',
  },
  wideAction: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  wideActionText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.primary,
  },
  pressed: {
    opacity: 0.85,
  },
  kpiRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  kpiCard: {
    flex: 1,
    gap: 4,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  kpiValue: {
    fontSize: 24,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  kpiLabel: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  failedBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.danger,
    backgroundColor: Colors.dangerContainer,
  },
  failedBannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onDangerContainer,
  },
  sectionHeader: {
    marginTop: Spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  sectionTitle: {
    flex: 1,
    fontSize: 18,
    fontWeight: '700',
    color: Colors.text,
  },
  sectionHint: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  infoCard: {
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  infoCardText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.textSecondary,
  },
  listCard: {
    paddingHorizontal: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  stockRow: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
    paddingVertical: Spacing.md,
  },
  rowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: Colors.outlineVariant,
  },
  stockInfo: {
    flex: 1,
    gap: 2,
  },
  stockName: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.text,
  },
  stockLimit: {
    fontSize: 12,
    color: Colors.textSecondary,
  },
  stockValueBlock: {
    alignItems: 'flex-end',
    gap: 2,
  },
  stockValue: {
    fontSize: 17,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  stockStatus: {
    fontSize: 12,
    fontWeight: '600',
  },
  poskoList: {
    gap: Spacing.md,
  },
  poskoCard: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  poskoHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  poskoName: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  poskoMeta: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  bobotRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  bobotBox: {
    flex: 1,
    gap: 4,
    padding: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.surfaceLow,
  },
  bobotLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  bobotValue: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  footerNote: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.textSecondary,
    textAlign: 'center',
  },
});
