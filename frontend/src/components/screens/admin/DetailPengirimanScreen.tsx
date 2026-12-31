import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, type Href } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { api } from '@/api/client';
import { resolveFileUrl } from '@/api/config';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { BackLink } from '@/components/ui/BackLink';
import { Badge } from '@/components/ui/Badge';
import { LokasiSerahTerimaCard } from '@/components/ui/LokasiSerahTerimaCard';
import { ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { Posko } from '@/types/admin';
import type { KodePengiriman, PengirimanPosko } from '@/types/posko';
import {
  formatPin,
  getKondisiLabel,
  getPengirimanStatusMeta,
} from '@/utils/distribusi';
import {
  formatDateTime,
  formatQuantity,
  formatTimeWib,
} from '@/utils/format';
import { getHeaderSubtitle } from '@/utils/user';
import { exportSuratJalanPdf } from '@/utils/pdf';

import { ReturPengirimanModal } from './ReturPengirimanModal';

function InfoRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={[styles.infoValue, mono && styles.monoValue]}>{value}</Text>
    </View>
  );
}

export function DetailPengirimanScreen() {
  const { user } = useAuth();
  const params = useLocalSearchParams<{ id?: string }>();
  const pengirimanId = Number(params.id);

  const [pengiriman, setPengiriman] = useState<PengirimanPosko | null>(null);
  const [poskoCoordinate, setPoskoCoordinate] = useState<{
    pengirimanId: number;
    lat: number;
    lng: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [returVisible, setReturVisible] = useState(false);

  const [kode, setKode] = useState<KodePengiriman | null>(null);
  const [kodeLoading, setKodeLoading] = useState(false);
  const [kodeError, setKodeError] = useState<string | null>(null);
  const [printingPdf, setPrintingPdf] = useState(false);

  const requestSeqRef = useRef(0);
  const activeKodeRequestRef = useRef(0);
  const isAdmin = user?.role === 'admin';

  const loadData = useCallback(
    async (showLoader: boolean) => {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      if (!Number.isInteger(pengirimanId) || pengirimanId <= 0) {
        setPengiriman(null);
        setPoskoCoordinate(null);
        setError('ID pengiriman tidak valid.');
        setLoading(false);
        setRefreshing(false);
        return;
      }
      if (showLoader) setLoading(true);
      try {
        const [detailResult, poskoResult] = await Promise.allSettled([
          api.get<PengirimanPosko>(`/pengiriman/${pengirimanId}`),
          api.get<Posko[]>('/posko', {
            params: isAdmin ? { include_inactive: true } : undefined,
          }),
        ]);
        if (requestSeqRef.current !== requestId) return;
        if (detailResult.status === 'rejected') {
          throw detailResult.reason;
        }
        const data = detailResult.value.data;
        setPengiriman(data);
        setError(null);

        if (poskoResult.status === 'fulfilled') {
          const posko = poskoResult.value.data.find(
            (item) => item.id === data.posko_id
          );
          if (
            posko &&
            Number.isFinite(posko.lat) &&
            Number.isFinite(posko.lng)
          ) {
            setPoskoCoordinate({
              pengirimanId: data.id,
              lat: posko.lat,
              lng: posko.lng,
            });
          } else {
            setPoskoCoordinate(null);
          }
        } else {
          setPoskoCoordinate(null);
        }
      } catch (err) {
        if (requestSeqRef.current !== requestId) return;
        setError(getApiErrorMessage(err, 'Gagal memuat detail pengiriman.'));
      } finally {
        if (requestSeqRef.current === requestId) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [isAdmin, pengirimanId]
  );

  useFocusEffect(
    useCallback(() => {
      setReturVisible(false);
      void loadData(true);
      return () => {
        requestSeqRef.current += 1;
        activeKodeRequestRef.current += 1;
        setKode(null);
        setKodeError(null);
        setKodeLoading(false);
        setReturVisible(false);
        setPoskoCoordinate(null);
      };
    }, [loadData])
  );

  const loadKode = useCallback(async (id: number) => {
    const requestId = activeKodeRequestRef.current + 1;
    activeKodeRequestRef.current = requestId;
    setKodeLoading(true);
    setKodeError(null);
    try {
      const { data } = await api.get<KodePengiriman>(
        `/pengiriman/${id}/kode`
      );
      if (activeKodeRequestRef.current !== requestId) return;
      if (data.pengiriman_id !== id) {
        setKode(null);
        setKodeError('Kode verifikasi tidak sesuai dengan pengiriman yang dipilih.');
        return;
      }
      setKode(data);
      void loadData(false);
    } catch (err) {
      if (activeKodeRequestRef.current !== requestId) return;
      setKode(null);
      setKodeError(
        getApiErrorMessage(err, 'Gagal memuat PIN cadangan pengiriman.')
      );
    } finally {
      if (activeKodeRequestRef.current === requestId) setKodeLoading(false);
    }
  }, [loadData]);

  const activePengiriman =
    pengiriman?.id === pengirimanId ? pengiriman : null;
  const statusMeta = activePengiriman
    ? getPengirimanStatusMeta(activePengiriman.status)
    : null;
  const failedReported = activePengiriman?.dilaporkan_gagal_at != null;
  const canRetur = activePengiriman?.status === 'dalam_perjalanan';
  const fotoBuktiUrl = resolveFileUrl(activePengiriman?.foto_bukti_url);
  const activePoskoCoordinate =
    poskoCoordinate?.pengirimanId === activePengiriman?.id
      ? poskoCoordinate
      : null;
  const metodeLabel =
    activePengiriman?.metode_verifikasi === 'qr'
      ? 'QR Code'
      : activePengiriman?.metode_verifikasi === 'pin'
        ? 'PIN 6 Digit'
        : '-';

  const handleRefresh = () => {
    setRefreshing(true);
    void loadData(false);
  };

  const handleTogglePin = () => {
    if (!activePengiriman || kodeLoading) return;
    if (kode) {
      activeKodeRequestRef.current += 1;
      setKode(null);
      setKodeError(null);
      setKodeLoading(false);
      return;
    }
    void loadKode(activePengiriman.id);
  };

  const handlePrintPdf = async () => {
    if (!activePengiriman || printingPdf) return;
    setPrintingPdf(true);
    try {
      await exportSuratJalanPdf(activePengiriman.id);
    } catch (err) {
      Alert.alert(
        'Gagal Mencetak PDF',
        getApiErrorMessage(err, 'Tidak dapat membuat Surat Jalan PDF saat ini.')
      );
    } finally {
      setPrintingPdf(false);
    }
  };

  const handleReturSuccess = (updated: PengirimanPosko) => {
    setReturVisible(false);
    setPengiriman(updated);
    activeKodeRequestRef.current += 1;
    setKode(null);
    setKodeError(null);
    setKodeLoading(false);
    Alert.alert(
      'Retur Dikonfirmasi',
      `Pengiriman ${updated.kode_trx ?? `#${updated.id}`} telah diretur. Stok barang sudah dikembalikan ke gudang utama.`
    );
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
        <BackLink fallbackHref={'/distribusi' as Href} />
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Detail Pengiriman</Text>
          <Text style={styles.subtitle}>
            Pantau status pengiriman, bukti serah-terima, dan tindak lanjut
            retur barang.
          </Text>
        </View>

        {!activePengiriman && loading ? (
          <LoadingState message="Memuat detail pengiriman..." />
        ) : null}

        {!loading && error && !activePengiriman ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {activePengiriman && statusMeta ? (
          <>
            {error ? (
              <ErrorState message={error} onRetry={() => void loadData(true)} />
            ) : null}

            <View
              style={[
                styles.card,
                failedReported &&
                  activePengiriman.status === 'dalam_perjalanan' &&
                  styles.cardFailed,
              ]}>
              <View style={styles.cardHeader}>
                <View style={styles.cardHeaderText}>
                  <Text style={styles.cardLabel}>Kode Transaksi</Text>
                  <Text style={styles.kodeTrx}>
                    {activePengiriman.kode_trx ?? `#${activePengiriman.id}`}
                  </Text>
                </View>
                <Badge label={statusMeta.label} tone={statusMeta.tone} />
              </View>

              {failedReported ? (
                <View style={styles.failedBadgeRow}>
                  <Badge label="Dilaporkan Gagal oleh Relawan" tone="danger" />
                </View>
              ) : null}

              <View style={styles.metaList}>
                <InfoRow
                  label="Posko Tujuan"
                  value={activePengiriman.nama_posko}
                />
                <InfoRow
                  label="Relawan Pengantar"
                  value={activePengiriman.nama_relawan || '-'}
                />
                <InfoRow
                  label="Dikirim"
                  value={formatDateTime(activePengiriman.tgl_kirim)}
                />
                {activePengiriman.tgl_tiba ? (
                  <InfoRow
                    label="Tiba"
                    value={formatDateTime(activePengiriman.tgl_tiba)}
                  />
                ) : null}
                {activePengiriman.tgl_retur ? (
                  <InfoRow
                    label="Retur"
                    value={formatDateTime(activePengiriman.tgl_retur)}
                  />
                ) : null}
                {activePengiriman.metode_verifikasi ? (
                  <InfoRow label="Metode Verifikasi" value={metodeLabel} />
                ) : null}
                {activePengiriman.permintaan_id !== null ? (
                  <InfoRow
                    label="Permintaan Terkait"
                    value={`#${activePengiriman.permintaan_id}`}
                    mono
                  />
                ) : null}
              </View>
            </View>

            {failedReported ? (
              <View style={styles.failedBanner}>
                <View style={styles.failedHeader}>
                  <Ionicons
                    name="alert-circle-outline"
                    size={18}
                    color={Colors.onDangerContainer}
                  />
                  <Text style={styles.failedTitle}>
                    Kendala Lapangan (
                    {formatTimeWib(activePengiriman.dilaporkan_gagal_at)})
                  </Text>
                </View>
                <Text style={styles.failedTime}>
                  Dilaporkan pada{' '}
                  {formatDateTime(activePengiriman.dilaporkan_gagal_at)}
                </Text>
                <Text style={styles.failedText}>
                  {activePengiriman.alasan_retur ||
                    'Relawan melaporkan kendala pada pengiriman ini tanpa rincian alasan.'}
                </Text>
                {activePengiriman.status === 'dalam_perjalanan' ? (
                  <Text style={styles.failedHint}>
                    Konfirmasi retur ke gudang setelah barang kembali ke gudang
                    utama.
                  </Text>
                ) : null}
              </View>
            ) : null}

            {activePengiriman.is_override ||
            activePengiriman.alasan_override ? (
              <View style={styles.overrideCard}>
                <Text style={styles.overrideLabel}>
                  {activePengiriman.is_override
                    ? 'Pengiriman di Luar Rekomendasi DSS'
                    : 'Catatan Alasan Override'}
                </Text>
                <Text style={styles.overrideText}>
                  {activePengiriman.alasan_override ||
                    'Tidak ada alasan override yang dicatat.'}
                </Text>
              </View>
            ) : null}

            {activePengiriman.status === 'gagal_retur' && !failedReported ? (
              <View style={styles.card}>
                <Text style={styles.fieldLabel}>Retur ke Gudang</Text>
                <Text style={styles.bodyText}>
                  {activePengiriman.alasan_retur ||
                    'Barang telah diretur ke gudang utama.'}
                </Text>
                {activePengiriman.tgl_retur ? (
                  <Text style={styles.helperText}>
                    Diretur pada {formatDateTime(activePengiriman.tgl_retur)}
                  </Text>
                ) : null}
              </View>
            ) : null}

            {activePengiriman.catatan_selisih ? (
              <View style={styles.card}>
                <Text style={styles.fieldLabel}>Catatan Selisih</Text>
                <Text style={styles.bodyText}>
                  {activePengiriman.catatan_selisih}
                </Text>
              </View>
            ) : null}

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Daftar Barang Dikirim</Text>
              <Text style={styles.sectionHint}>
                {activePengiriman.items.length} Item
              </Text>
            </View>

            <View style={styles.card}>
              {activePengiriman.items.length === 0 ? (
                <Text style={styles.helperText}>
                  Belum ada rincian barang pada pengiriman ini.
                </Text>
              ) : (
                activePengiriman.items.map((item, index) => {
                  const isLast =
                    index === activePengiriman.items.length - 1;
                  const isGood = item.kondisi === 'baik';
                  return (
                    <View
                      key={item.id}
                      style={[styles.itemBlock, !isLast && styles.rowDivider]}>
                      <View style={styles.itemRowTop}>
                        <Text style={styles.itemName}>{item.nama_barang}</Text>
                        {item.qty_diterima !== null ? (
                          <Badge
                            label={getKondisiLabel(item.kondisi)}
                            tone={isGood ? 'success' : 'warning'}
                          />
                        ) : null}
                      </View>
                      <View style={styles.itemQtyRow}>
                        <Text style={styles.itemSub}>
                          Dikirim: {formatQuantity(item.qty_kirim)}{' '}
                          {item.satuan_dasar}
                        </Text>
                        {item.qty_diterima !== null ? (
                          <Text style={styles.itemSubStrong}>
                            Diterima: {formatQuantity(item.qty_diterima)}{' '}
                            {item.satuan_dasar}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  );
                })
              )}
            </View>

            {fotoBuktiUrl ? (
              <View style={styles.card}>
                <Text style={styles.fieldLabel}>Foto Bukti Serah-Terima</Text>
                <Image
                  source={{ uri: fotoBuktiUrl }}
                  style={styles.proofImage}
                  resizeMode="cover"
                  accessibilityLabel="Foto bukti serah-terima pengiriman"
                />
              </View>
            ) : null}

            {activePengiriman.lat_terima !== null &&
            activePengiriman.lng_terima !== null ? (
              <LokasiSerahTerimaCard
                lat={activePengiriman.lat_terima}
                lng={activePengiriman.lng_terima}
                poskoLat={activePoskoCoordinate?.lat ?? null}
                poskoLng={activePoskoCoordinate?.lng ?? null}
              />
            ) : null}

            {canRetur || activePengiriman.pin_dibuka_admin_at ? (
              <View style={styles.card}>
                <View style={styles.pinHeader}>
                  <Text style={styles.cardTitle}>PIN Cadangan</Text>
                  <Text style={styles.helperText}>
                    Untuk dibacakan lewat telepon kepada relawan pengantar bila
                    HP posko mati atau bermasalah saat serah-terima.
                  </Text>
                </View>

                {canRetur ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      kode ? 'Sembunyikan PIN Cadangan' : 'Lihat PIN Cadangan'
                    }
                    disabled={kodeLoading}
                    onPress={handleTogglePin}
                    style={({ pressed }) => [
                      styles.pinButton,
                      pressed && styles.pressed,
                      kodeLoading && styles.disabled,
                    ]}>
                    {kodeLoading ? (
                      <ActivityIndicator size="small" color={Colors.primary} />
                    ) : (
                      <Ionicons
                        name={kode ? 'eye-off-outline' : 'key-outline'}
                        size={18}
                        color={Colors.primary}
                      />
                    )}
                    <Text style={styles.pinButtonText}>
                      {kode ? 'Sembunyikan PIN Cadangan' : 'Lihat PIN Cadangan'}
                    </Text>
                  </Pressable>
                ) : null}

                {canRetur && kodeError ? (
                  <ErrorState
                    message={kodeError}
                    onRetry={() => void loadKode(activePengiriman.id)}
                  />
                ) : null}

                {canRetur && kode ? (
                  <View style={styles.pinBox}>
                    <Text style={styles.pinLabel}>PIN Cadangan 6 Digit</Text>
                    <Text style={styles.pinValue}>
                      {formatPin(kode.pin_verifikasi)}
                    </Text>
                    <Text style={styles.pinHelper}>
                      Bacakan PIN ini hanya lewat telepon kepada relawan
                      pengantar saat HP posko mati. Membuka PIN tercatat pada
                      audit gudang.
                    </Text>
                    {kode.qr_used_at ? (
                      <Text style={styles.pinHelper}>
                        QR sudah dipakai pada {formatDateTime(kode.qr_used_at)}.
                      </Text>
                    ) : null}
                  </View>
                ) : null}

                {activePengiriman.pin_dibuka_admin_at ? (
                  <Text style={styles.helperText}>
                    Terakhir dibuka admin:{' '}
                    {formatDateTime(activePengiriman.pin_dibuka_admin_at)}
                  </Text>
                ) : null}
              </View>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cetak Surat Jalan PDF"
              disabled={printingPdf}
              onPress={() => void handlePrintPdf()}
              style={({ pressed }) => [
                styles.printButton,
                pressed && styles.pressed,
                printingPdf && styles.disabled,
              ]}>
              {printingPdf ? (
                <ActivityIndicator size="small" color={Colors.primary} />
              ) : (
                <Ionicons
                  name="document-text-outline"
                  size={20}
                  color={Colors.primary}
                />
              )}
              <Text style={styles.printButtonText}>
                {printingPdf
                  ? 'Menyiapkan Surat Jalan...'
                  : 'Cetak Surat Jalan (PDF)'}
              </Text>
            </Pressable>

            {canRetur ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Konfirmasi Retur ke Gudang"
                onPress={() => setReturVisible(true)}
                style={({ pressed }) => [
                  styles.returButton,
                  pressed && styles.pressed,
                ]}>
                <Ionicons
                  name="return-up-back-outline"
                  size={20}
                  color={Colors.onPrimary}
                />
                <Text style={styles.returButtonText}>
                  Konfirmasi Retur ke Gudang
                </Text>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </ScrollView>

      <ReturPengirimanModal
        visible={returVisible}
        pengiriman={activePengiriman}
        onClose={() => setReturVisible(false)}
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
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  cardHeaderText: {
    flex: 1,
    gap: 2,
  },
  cardLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.outline,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  kodeTrx: {
    fontSize: 20,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  failedBadgeRow: {
    flexDirection: 'row',
  },
  metaList: {
    gap: Spacing.sm,
    paddingTop: Spacing.md,
    borderTopWidth: 1,
    borderTopColor: Colors.outlineVariant,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  infoLabel: {
    fontSize: 13,
    color: Colors.textSecondary,
  },
  infoValue: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
    textAlign: 'right',
  },
  monoValue: {
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  failedBanner: {
    gap: Spacing.xs,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.dangerContainer,
  },
  failedHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
  },
  failedTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: Colors.onDangerContainer,
  },
  failedTime: {
    fontSize: 12,
    color: Colors.onDangerContainer,
  },
  failedText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onDangerContainer,
  },
  failedHint: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.onDangerContainer,
    marginTop: Spacing.xs,
  },
  overrideCard: {
    gap: Spacing.xs,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.warningContainer,
  },
  overrideLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.onWarningContainer,
  },
  overrideText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onWarningContainer,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.outline,
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.text,
  },
  helperText: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.textSecondary,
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
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  itemBlock: {
    gap: Spacing.xs,
    paddingVertical: Spacing.md,
  },
  rowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: Colors.outlineVariant,
  },
  itemRowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  itemName: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    color: Colors.text,
  },
  itemQtyRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  itemSub: {
    fontSize: 13,
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  itemSubStrong: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  proofImage: {
    width: '100%',
    aspectRatio: 4 / 3,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  pinHeader: {
    gap: Spacing.xs,
  },
  pinButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.primaryContainer,
  },
  pinButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.primary,
  },
  pinBox: {
    alignItems: 'center',
    gap: Spacing.xs,
    padding: Spacing.lg,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  pinLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  pinValue: {
    fontSize: 32,
    fontWeight: '700',
    letterSpacing: 2,
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  pinHelper: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.textSecondary,
    textAlign: 'center',
  },
  printButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.primaryContainer,
  },
  printButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.primary,
  },
  returButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.danger,
  },
  returButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.onPrimary,
  },
  pressed: {
    opacity: 0.85,
  },
  disabled: {
    opacity: 0.6,
  },
});
