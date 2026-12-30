import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, type Href } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { BackLink } from '@/components/ui/BackLink';
import { Badge } from '@/components/ui/Badge';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { KodePengiriman, PengirimanPosko } from '@/types/posko';
import { formatDateTime, formatQuantity } from '@/utils/format';
import { getHeaderSubtitle } from '@/utils/user';

function formatPin(pin: string): string {
  if (pin.length === 6) return `${pin.slice(0, 3)} ${pin.slice(3)}`;
  return pin;
}

export function PenerimaanPoskoScreen() {
  const { user } = useAuth();
  const hasLoadedRef = useRef(false);

  const [pengirimanList, setPengirimanList] = useState<PengirimanPosko[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selected, setSelected] = useState<PengirimanPosko | null>(null);
  const [kode, setKode] = useState<KodePengiriman | null>(null);
  const [kodeLoading, setKodeLoading] = useState(false);
  const [kodeError, setKodeError] = useState<string | null>(null);
  const activeKodeRequestRef = useRef(0);

  const loadData = useCallback(async (showLoader: boolean) => {
    if (showLoader) setLoading(true);
    try {
      const { data } = await api.get<PengirimanPosko[]>('/pengiriman', {
        params: { status: 'dalam_perjalanan' },
      });
      setPengirimanList(data);
      setSelected((current) => {
        if (!current) return null;
        return data.find((item) => item.id === current.id) ?? null;
      });
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      setError(getApiErrorMessage(err, 'Gagal memuat daftar pengiriman masuk.'));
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

  const loadKode = useCallback(async (pengirimanId: number) => {
    const requestId = activeKodeRequestRef.current + 1;
    activeKodeRequestRef.current = requestId;
    setKodeLoading(true);
    setKodeError(null);
    try {
      const { data } = await api.get<KodePengiriman>(
        `/pengiriman/${pengirimanId}/kode`
      );
      if (activeKodeRequestRef.current !== requestId) return;
      if (data.pengiriman_id !== pengirimanId) {
        setKode(null);
        setKodeError('Kode verifikasi tidak sesuai dengan pengiriman yang dipilih.');
        return;
      }
      setKode(data);
    } catch (err) {
      if (activeKodeRequestRef.current !== requestId) return;
      setKode(null);
      setKodeError(getApiErrorMessage(err, 'Gagal memuat QR dan PIN pengiriman.'));
    } finally {
      if (activeKodeRequestRef.current === requestId) setKodeLoading(false);
    }
  }, []);

  const closeDetail = useCallback(() => {
    activeKodeRequestRef.current += 1;
    setSelected(null);
    setKode(null);
    setKodeError(null);
    setKodeLoading(false);
  }, []);

  useEffect(() => {
    if (!selected) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      closeDetail();
      return true;
    });
    return () => subscription.remove();
  }, [selected, closeDetail]);

  const openDetail = (item: PengirimanPosko) => {
    setSelected(item);
    setKode(null);
    setKodeError(null);
    void loadKode(item.id);
  };

  const headerSubtitle = selected?.nama_posko ?? getHeaderSubtitle(user);

  if (selected) {
    const failed = selected.dilaporkan_gagal_at != null;
    return (
      <View style={styles.screen}>
        <BrandHeader subtitle={headerSubtitle} />
        <ScrollView contentContainerStyle={styles.content}>
          <BackLink
            label="Daftar Penerimaan"
            onPress={closeDetail}
            fallbackHref={'/penerimaan' as Href}
          />
          <View style={styles.titleBlock}>
            <Text style={styles.title}>Verifikasi Penerimaan Posko</Text>
            <Text style={styles.subtitle}>
              Tunjukkan kode QR atau PIN kepada relawan pengantar saat serah-terima barang.
            </Text>
          </View>

          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={styles.cardLabel}>Kode Pengiriman Aktif</Text>
              <Badge label="Dalam Perjalanan" tone="warning" />
            </View>
            <Text style={styles.kodeTrx}>{selected.kode_trx ?? '-'}</Text>
            <View style={styles.metaRow}>
              <Ionicons name="car-outline" size={16} color={Colors.textSecondary} />
              <Text style={styles.metaText}>
                Relawan Pengantar: {selected.nama_relawan || '-'}
              </Text>
            </View>
            <View style={styles.metaRow}>
              <Ionicons name="time-outline" size={16} color={Colors.textSecondary} />
              <Text style={styles.metaText}>
                Dikirim {formatDateTime(selected.tgl_kirim)}
              </Text>
            </View>

            {failed ? (
              <View style={styles.failedBanner}>
                <Ionicons
                  name="alert-circle-outline"
                  size={18}
                  color={Colors.onDangerContainer}
                />
                <Text style={styles.failedText}>
                  Relawan melaporkan kendala pada {formatDateTime(selected.dilaporkan_gagal_at)}
                  {selected.alasan_retur ? `. Alasan: ${selected.alasan_retur}` : '.'}
                </Text>
              </View>
            ) : null}
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>Daftar Barang Dikirim</Text>
            {selected.items.length === 0 ? (
              <Text style={styles.helperText}>Belum ada rincian barang pada pengiriman ini.</Text>
            ) : (
              selected.items.map((item, index) => {
                const isLast = index === selected.items.length - 1;
                return (
                  <View
                    key={item.id}
                    style={[styles.itemRow, !isLast && styles.rowDivider]}>
                    <Text style={styles.itemName}>{item.nama_barang}</Text>
                    <Text style={styles.itemQty}>
                      {formatQuantity(item.qty_kirim)} {item.satuan_dasar}
                    </Text>
                  </View>
                );
              })
            )}
          </View>

          <View style={styles.qrCard}>
            {kodeLoading ? (
              <LoadingState message="Memuat kode verifikasi..." />
            ) : kodeError ? (
              <ErrorState
                message={kodeError}
                onRetry={() => void loadKode(selected.id)}
              />
            ) : kode ? (
              <>
                <Text style={styles.qrTitle}>Pindai QR Code Serah-Terima</Text>
                <Text style={styles.qrHelper}>
                  Arahkan kamera aplikasi relawan ke kode di bawah ini.
                </Text>

                <View style={styles.qrBox}>
                  <QRCode
                    value={kode.qr_token}
                    size={220}
                    color={Colors.text}
                    backgroundColor={Colors.surface}
                    ecl="M"
                    quietZone={8}
                  />
                </View>

                {kode.qr_used_at ? (
                  <View style={styles.infoBox}>
                    <Text style={styles.helperText}>
                      QR ini sudah pernah dipakai pada {formatDateTime(kode.qr_used_at)}.
                    </Text>
                  </View>
                ) : null}

                <View style={styles.pinBox}>
                  <Text style={styles.pinLabel}>PIN Verifikasi 6 Digit</Text>
                  <Text style={styles.pinValue}>{formatPin(kode.pin_verifikasi)}</Text>
                  <Text style={styles.pinHelper}>
                    Gunakan PIN jika kamera relawan terkendala.
                  </Text>
                </View>
              </>
            ) : null}
          </View>
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={headerSubtitle} />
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
          <Text style={styles.title}>Penerimaan Posko</Text>
          <Text style={styles.subtitle}>
            Daftar pengiriman yang sedang menuju posko Anda. Pilih pengiriman untuk
            menampilkan QR dan PIN verifikasi.
          </Text>
        </View>

        {loading ? <LoadingState message="Memuat pengiriman dalam perjalanan..." /> : null}

        {!loading && error ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {!loading && !error && pengirimanList.length === 0 ? (
          <EmptyState
            icon="qr-code-outline"
            title="Belum Ada Pengiriman"
            message="Pengiriman berstatus dalam perjalanan menuju posko Anda akan tampil di sini."
          />
        ) : null}

        {!loading && !error && pengirimanList.length > 0 ? (
          <View style={styles.list}>
            {pengirimanList.map((item) => {
              const failed = item.dilaporkan_gagal_at != null;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Tampilkan QR dan PIN pengiriman ${item.kode_trx ?? item.id}`}
                  onPress={() => openDetail(item)}
                  style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
                  <View style={styles.cardHeader}>
                    <View style={styles.cardHeaderText}>
                      <Text style={styles.cardLabel}>Kode Pengiriman</Text>
                      <Text style={styles.kodeTrxSmall}>{item.kode_trx ?? `#${item.id}`}</Text>
                    </View>
                    <Badge label="Dalam Perjalanan" tone="warning" />
                  </View>

                  <View style={styles.metaRow}>
                    <Ionicons name="car-outline" size={16} color={Colors.textSecondary} />
                    <Text style={styles.metaText}>Relawan: {item.nama_relawan || '-'}</Text>
                  </View>
                  <View style={styles.metaRow}>
                    <Ionicons name="time-outline" size={16} color={Colors.textSecondary} />
                    <Text style={styles.metaText}>{formatDateTime(item.tgl_kirim)}</Text>
                  </View>

                  <View style={styles.itemList}>
                    {item.items.map((detail) => (
                      <View key={detail.id} style={styles.itemRowCompact}>
                        <Text style={styles.itemName}>{detail.nama_barang}</Text>
                        <Text style={styles.itemQty}>
                          {formatQuantity(detail.qty_kirim)} {detail.satuan_dasar}
                        </Text>
                      </View>
                    ))}
                  </View>

                  {failed ? (
                    <View style={styles.failedBanner}>
                      <Ionicons
                        name="alert-circle-outline"
                        size={18}
                        color={Colors.onDangerContainer}
                      />
                      <Text style={styles.failedText}>
                        Dilaporkan gagal oleh relawan. Menunggu tindak lanjut admin gudang.
                      </Text>
                    </View>
                  ) : null}

                  <View style={styles.detailHint}>
                    <Ionicons name="qr-code-outline" size={18} color={Colors.primary} />
                    <Text style={styles.detailHintText}>Tampilkan QR & PIN</Text>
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
  cardLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  kodeTrx: {
    fontSize: 24,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  kodeTrxSmall: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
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
  failedBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.danger,
    backgroundColor: Colors.dangerContainer,
  },
  failedText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: Colors.onDangerContainer,
  },
  itemList: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  itemRow: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
    paddingVertical: Spacing.sm,
  },
  itemRowCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  rowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: Colors.outlineVariant,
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
  detailHint: {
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
  detailHintText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.onPrimaryContainer,
  },
  qrCard: {
    alignItems: 'center',
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  qrTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: Colors.text,
    textAlign: 'center',
  },
  qrHelper: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
    textAlign: 'center',
  },
  qrBox: {
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  infoBox: {
    alignSelf: 'stretch',
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  pinBox: {
    alignSelf: 'stretch',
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
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  pinHelper: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.textSecondary,
    textAlign: 'center',
  },
  helperText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  pressed: {
    opacity: 0.85,
  },
});
