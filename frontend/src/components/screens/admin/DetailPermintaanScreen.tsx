import { Ionicons } from '@expo/vector-icons';
import { isAxiosError } from 'axios';
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { BackLink } from '@/components/ui/BackLink';
import { Badge } from '@/components/ui/Badge';
import { FormInput } from '@/components/ui/FormInput';
import { FormModal } from '@/components/ui/FormModal';
import { ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { PermintaanPosko } from '@/types/posko';
import { getPengirimanStatusMeta } from '@/utils/distribusi';
import { formatDateTime, formatQuantity } from '@/utils/format';
import { getPermintaanStatusMeta } from '@/utils/posko';
import { getHeaderSubtitle } from '@/utils/user';

type Keputusan = 'disetujui' | 'ditolak';

export function DetailPermintaanScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const permintaanId = Number(params.id);

  const [permintaan, setPermintaan] = useState<PermintaanPosko | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [processing, setProcessing] = useState<Keputusan | null>(null);

  const [rejectVisible, setRejectVisible] = useState(false);
  const [alasanTolak, setAlasanTolak] = useState('');
  const [rejectError, setRejectError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);

  const loadData = useCallback(
    async (showLoader: boolean) => {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      if (!Number.isInteger(permintaanId) || permintaanId <= 0) {
        setPermintaan(null);
        setError('ID permintaan tidak valid.');
        setLoading(false);
        return;
      }
      if (showLoader) setLoading(true);
      try {
        const { data } = await api.get<PermintaanPosko>(
          `/permintaan-posko/${permintaanId}`
        );
        if (requestSeqRef.current !== requestId) return;
        setPermintaan(data);
        setError(null);
      } catch (err) {
        if (requestSeqRef.current !== requestId) return;
        setError(getApiErrorMessage(err, 'Gagal memuat detail permintaan.'));
      } finally {
        if (requestSeqRef.current === requestId) setLoading(false);
      }
    },
    [permintaanId]
  );

  useFocusEffect(
    useCallback(() => {
      void loadData(true);
      return () => {
        requestSeqRef.current += 1;
        setActionError(null);
      };
    }, [loadData])
  );

  const activePermintaan = permintaan?.id === permintaanId ? permintaan : null;
  const status = activePermintaan
    ? getPermintaanStatusMeta(activePermintaan.status)
    : null;
  const canDecide = activePermintaan?.status === 'menunggu' && processing === null;
  const isFullyAllocated = activePermintaan?.semua_sudah_dialokasikan === true;
  const canCreatePengiriman =
    (activePermintaan?.status === 'disetujui' ||
      activePermintaan?.status === 'diproses_sebagian') &&
    !isFullyAllocated;
  const pengirimanTerkait = activePermintaan?.pengiriman_terkait ?? [];

  const submitDecision = async (keputusan: Keputusan, alasan?: string) => {
    if (!activePermintaan || processing !== null) return;
    const cleanedAlasan = alasan?.trim() ?? '';
    if (keputusan === 'ditolak' && !cleanedAlasan) {
      setRejectError('Alasan penolakan wajib diisi.');
      return;
    }

    setProcessing(keputusan);
    setActionError(null);
    if (keputusan === 'ditolak') setRejectError(null);

    try {
      const { data } = await api.patch<PermintaanPosko>(
        `/permintaan-posko/${activePermintaan.id}/keputusan`,
        {
          keputusan,
          alasan_tolak: keputusan === 'ditolak' ? cleanedAlasan : null,
        }
      );
      setPermintaan(data);
      setRejectVisible(false);
      setAlasanTolak('');
      setRejectError(null);
      Alert.alert(
        keputusan === 'disetujui' ? 'Permintaan Disetujui' : 'Permintaan Ditolak',
        keputusan === 'disetujui'
          ? 'Permintaan posko telah disetujui dan siap dibuatkan pengiriman.'
          : 'Permintaan posko telah ditolak dengan alasan yang dicatat.'
      );
    } catch (err) {
      const message = getApiErrorMessage(
        err,
        keputusan === 'disetujui'
          ? 'Gagal menyetujui permintaan.'
          : 'Gagal menolak permintaan.'
      );
      const isConflict = isAxiosError(err) && err.response?.status === 409;
      if (isConflict) {
        setRejectVisible(false);
        setRejectError(null);
        setActionError(message);
        void loadData(false);
      } else if (keputusan === 'ditolak') {
        setRejectError(message);
      } else {
        setActionError(message);
      }
    } finally {
      setProcessing(null);
    }
  };

  const handleApprove = () => {
    if (!activePermintaan || !canDecide) return;
    Alert.alert(
      'Setujui Permintaan',
      `Setujui permintaan #${activePermintaan.id} dari ${activePermintaan.nama_posko}? Setelah disetujui, permintaan dapat dibuatkan pengiriman.`,
      [
        { text: 'Batal', style: 'cancel' },
        {
          text: 'Setujui',
          onPress: () => void submitDecision('disetujui'),
        },
      ]
    );
  };

  const openRejectModal = () => {
    if (!activePermintaan || !canDecide) return;
    setAlasanTolak('');
    setRejectError(null);
    setRejectVisible(true);
  };

  const closeRejectModal = () => {
    if (processing !== null) return;
    setRejectVisible(false);
    setRejectError(null);
  };

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <BackLink fallbackHref={'/distribusi' as Href} />
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Detail Permintaan</Text>
          <Text style={styles.subtitle}>
            Tinjau kebutuhan posko lalu setujui atau tolak permintaan bantuan.
          </Text>
        </View>

        {!activePermintaan && loading ? (
          <LoadingState message="Memuat detail permintaan..." />
        ) : null}

        {!loading && error && !activePermintaan ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {activePermintaan && status ? (
          <>
            {error ? <ErrorState message={error} onRetry={() => void loadData(true)} /> : null}
            {actionError ? (
              <View style={styles.errorBox} accessibilityLiveRegion="polite">
                <Ionicons
                  name="alert-circle-outline"
                  size={18}
                  color={Colors.onDangerContainer}
                />
                <Text style={styles.errorText}>{actionError}</Text>
              </View>
            ) : null}

            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <View style={styles.cardHeaderText}>
                  <Text style={styles.cardTitle}>Permintaan #{activePermintaan.id}</Text>
                  <Text style={styles.cardDate}>
                    Diajukan {formatDateTime(activePermintaan.tgl_minta)}
                  </Text>
                </View>
                <Badge label={status.label} tone={status.tone} />
              </View>
              <View style={styles.metaRow}>
                <Text style={styles.metaLabel}>Posko</Text>
                <Text style={styles.metaValue}>{activePermintaan.nama_posko}</Text>
              </View>
              {activePermintaan.diputuskan_at ? (
                <View style={styles.metaRow}>
                  <Text style={styles.metaLabel}>Diputuskan</Text>
                  <Text style={styles.metaValue}>
                    {formatDateTime(activePermintaan.diputuskan_at)}
                  </Text>
                </View>
              ) : null}
            </View>

            {activePermintaan.catatan_lapangan ? (
              <View style={styles.card}>
                <Text style={styles.fieldLabel}>Catatan Lapangan</Text>
                <Text style={styles.bodyText}>{activePermintaan.catatan_lapangan}</Text>
              </View>
            ) : null}

            {activePermintaan.tag_urgensi && activePermintaan.tag_urgensi.length > 0 ? (
              <View style={styles.card}>
                <Text style={styles.fieldLabel}>Tag Urgensi</Text>
                <View style={styles.tagRow}>
                  {activePermintaan.tag_urgensi.map((tag) => (
                    <View key={tag} style={styles.tagChip}>
                      <Text style={styles.tagText}>{tag}</Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Daftar Barang Diminta</Text>
              <Text style={styles.sectionHint}>{activePermintaan.items.length} Item</Text>
            </View>

            <View style={styles.card}>
              {activePermintaan.items.map((item, index) => {
                const isLast = index === activePermintaan.items.length - 1;
                return (
                  <View
                    key={item.id}
                    style={[styles.itemBlock, !isLast && styles.rowDivider]}>
                    <Text style={styles.itemName}>{item.nama_barang}</Text>
                    <View style={styles.progressGrid}>
                      <View style={styles.progressCell}>
                        <Text style={styles.progressLabel}>Diminta</Text>
                        <Text style={styles.progressValue}>
                          {formatQuantity(item.qty_minta)} {item.satuan_dasar}
                        </Text>
                      </View>
                      <View style={styles.progressCell}>
                        <Text style={styles.progressLabel}>Dalam Perjalanan</Text>
                        <Text style={styles.progressValue}>
                          {formatQuantity(item.qty_dalam_perjalanan)}{' '}
                          {item.satuan_dasar}
                        </Text>
                      </View>
                      <View style={styles.progressCell}>
                        <Text style={styles.progressLabel}>Diterima</Text>
                        <Text style={styles.progressValue}>
                          {formatQuantity(item.qty_diterima)} {item.satuan_dasar}
                        </Text>
                      </View>
                      <View style={styles.progressCell}>
                        <Text style={styles.progressLabel}>Sisa</Text>
                        <Text style={styles.progressValue}>
                          {formatQuantity(item.qty_sisa)} {item.satuan_dasar}
                        </Text>
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>

            {isFullyAllocated && activePermintaan.status !== 'selesai' ? (
              <View style={styles.infoBanner}>
                <Ionicons
                  name="information-circle-outline"
                  size={18}
                  color={Colors.primary}
                />
                <Text style={styles.infoBannerText}>
                  Seluruh barang pada permintaan ini sedang dalam perjalanan.
                  Pantau progresnya melalui surat jalan terkait di bawah.
                </Text>
              </View>
            ) : null}

            {pengirimanTerkait.length > 0 ? (
              <>
                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>Surat Jalan Terkait</Text>
                  <Text style={styles.sectionHint}>
                    {pengirimanTerkait.length} Surat Jalan
                  </Text>
                </View>
                <View style={styles.card}>
                  {pengirimanTerkait.map((pengiriman, index) => {
                    const meta = getPengirimanStatusMeta(pengiriman.status);
                    const isLast = index === pengirimanTerkait.length - 1;
                    const kodeLabel =
                      pengiriman.kode_trx ?? `#${pengiriman.id}`;
                    return (
                      <Pressable
                        key={pengiriman.id}
                        accessibilityRole="button"
                        accessibilityLabel={`Buka detail surat jalan ${kodeLabel}`}
                        onPress={() =>
                          router.push(
                            `/detail-pengiriman?id=${pengiriman.id}` as Href
                          )
                        }
                        style={({ pressed }) => [
                          styles.shipmentRow,
                          !isLast && styles.rowDivider,
                          pressed && styles.pressed,
                        ]}>
                        <View style={styles.shipmentRowText}>
                          <Ionicons
                            name="document-text-outline"
                            size={18}
                            color={Colors.primary}
                          />
                          <Text
                            style={styles.shipmentCode}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.85}>
                            {kodeLabel}
                          </Text>
                        </View>
                        <View style={styles.shipmentRowMeta}>
                          <Badge label={meta.label} tone={meta.tone} />
                          <Ionicons
                            name="chevron-forward"
                            size={16}
                            color={Colors.outline}
                          />
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            ) : null}

            {activePermintaan.alasan_tolak ? (
              <View style={styles.rejectedBox}>
                <Ionicons
                  name="close-circle-outline"
                  size={18}
                  color={Colors.onDangerContainer}
                />
                <Text style={styles.rejectedText}>
                  Alasan penolakan: {activePermintaan.alasan_tolak}
                </Text>
              </View>
            ) : null}

            {canDecide ? (
              <View style={styles.actionCard}>
                <Text style={styles.actionTitle}>Keputusan Admin</Text>
                <Text style={styles.actionHint}>
                  Permintaan berstatus menunggu. Setujui untuk diproses menjadi
                  pengiriman atau tolak dengan alasan yang jelas.
                </Text>
                <View style={styles.actionRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Tolak Permintaan"
                    disabled={processing !== null}
                    onPress={openRejectModal}
                    style={({ pressed }) => [
                      styles.rejectButton,
                      pressed && styles.pressed,
                      processing !== null && styles.disabled,
                    ]}>
                    <Ionicons name="close-circle-outline" size={18} color={Colors.danger} />
                    <Text style={styles.rejectButtonText}>Tolak</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Setujui Permintaan"
                    disabled={processing !== null}
                    onPress={handleApprove}
                    style={({ pressed }) => [
                      styles.approveButton,
                      pressed && styles.pressed,
                      processing !== null && styles.disabled,
                    ]}>
                    {processing === 'disetujui' ? (
                      <ActivityIndicator size="small" color={Colors.onPrimary} />
                    ) : (
                      <Ionicons
                        name="checkmark-circle-outline"
                        size={18}
                        color={Colors.onPrimary}
                      />
                    )}
                    <Text style={styles.approveButtonText}>Setujui</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {canCreatePengiriman ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Buat Pengiriman untuk Permintaan Ini"
                onPress={() =>
                  router.push(
                    `/create-pengiriman?permintaan_id=${activePermintaan.id}` as Href
                  )
                }
                style={({ pressed }) => [styles.createButton, pressed && styles.pressed]}>
                <Ionicons name="car-outline" size={20} color={Colors.onPrimary} />
                <Text style={styles.createButtonText}>Buat Pengiriman</Text>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </ScrollView>

      <FormModal
        visible={rejectVisible}
        title="Tolak Permintaan"
        onClose={closeRejectModal}
        onSubmit={() => void submitDecision('ditolak', alasanTolak)}
        submitLabel="Tolak Permintaan"
        submitting={processing === 'ditolak'}
        error={rejectError}>
        <Text style={styles.modalDescription}>
          Permintaan #{activePermintaan?.id ?? '-'} dari{' '}
          {activePermintaan?.nama_posko ?? '-'} akan ditolak. Koordinator posko akan
          melihat alasan penolakan ini.
        </Text>
        <FormInput
          label="Alasan Penolakan"
          value={alasanTolak}
          onChangeText={(value) => {
            setAlasanTolak(value);
            if (rejectError) setRejectError(null);
          }}
          placeholder="Contoh: stok gudang sedang kosong dan menunggu donasi masuk"
          helper="Wajib diisi sebelum menolak permintaan."
          multiline
          editable={processing === null}
        />
      </FormModal>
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
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  metaLabel: {
    fontSize: 13,
    color: Colors.textSecondary,
  },
  metaValue: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
    textAlign: 'right',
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
  tagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  tagChip: {
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.xs,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  tagText: {
    fontSize: 12,
    fontWeight: '600',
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
    gap: Spacing.sm,
    paddingVertical: Spacing.md,
  },
  rowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: Colors.outlineVariant,
  },
  itemName: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.text,
  },
  progressGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  progressCell: {
    width: '47%',
    gap: 2,
    padding: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.surfaceLow,
  },
  progressLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.outline,
  },
  progressValue: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  infoBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primaryContainer,
  },
  infoBannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.primary,
  },
  shipmentRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingVertical: Spacing.sm,
  },
  shipmentRowText: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  shipmentCode: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  shipmentRowMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  rejectedBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.dangerContainer,
  },
  rejectedText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onDangerContainer,
  },
  actionCard: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  actionTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  actionHint: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  actionRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  rejectButton: {
    flex: 1,
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.danger,
    backgroundColor: Colors.surface,
  },
  rejectButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.danger,
  },
  approveButton: {
    flex: 1,
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  approveButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.onPrimary,
  },
  createButton: {
    minHeight: 52,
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
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.dangerContainer,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onDangerContainer,
  },
  modalDescription: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.textSecondary,
  },
  pressed: {
    opacity: 0.85,
  },
  disabled: {
    opacity: 0.6,
  },
});
