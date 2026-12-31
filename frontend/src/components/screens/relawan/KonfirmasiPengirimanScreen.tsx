import { Ionicons } from '@expo/vector-icons';
import { isAxiosError } from 'axios';
import * as Location from 'expo-location';
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { alertAiFallback, requestVerifyProof } from '@/api/ai';
import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { BackLink } from '@/components/ui/BackLink';
import { Badge } from '@/components/ui/Badge';
import { DraftBanner } from '@/components/ui/DraftBanner';
import { FormInput } from '@/components/ui/FormInput';
import { ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { VerifyProofResponse } from '@/types/ai';
import type { PengirimanPosko } from '@/types/posko';
import { getPengirimanStatusMeta } from '@/utils/distribusi';
import {
  buildDraftKey,
  clearDraft,
  loadDraft,
  saveDraft,
} from '@/utils/draftStorage';
import {
  formatDateTime,
  formatQuantity,
  formatTimeWib,
  parseDecimalInput,
} from '@/utils/format';
import { getHeaderSubtitle } from '@/utils/user';

import { KameraBuktiModal, type BuktiFoto } from './KameraBuktiModal';
import { LaporGagalModal } from './LaporGagalModal';
import { QrScannerModal } from './QrScannerModal';

type KondisiBarang = 'baik' | 'rusak_sebagian' | 'kurang';
type MetodeVerifikasi = 'qr' | 'pin';

interface ItemFormState {
  barangId: number;
  namaBarang: string;
  satuanDasar: string;
  qtyKirim: number;
  qtyDiterimaText: string;
  kondisi: KondisiBarang;
}

const KONDISI_OPTIONS: {
  value: KondisiBarang;
  label: string;
  backgroundColor: string;
  borderColor: string;
  textColor: string;
}[] = [
  {
    value: 'baik',
    label: 'Baik',
    backgroundColor: Colors.successContainer,
    borderColor: Colors.statusAman,
    textColor: Colors.onSuccessContainer,
  },
  {
    value: 'rusak_sebagian',
    label: 'Rusak Sebagian',
    backgroundColor: Colors.warningContainer,
    borderColor: Colors.statusSiaga,
    textColor: Colors.onWarningContainer,
  },
  {
    value: 'kurang',
    label: 'Kurang',
    backgroundColor: Colors.dangerContainer,
    borderColor: Colors.danger,
    textColor: Colors.onDangerContainer,
  },
];

interface KonfirmasiSavedItem {
  barangId: number;
  qtyDiterimaText: string;
  kondisi: KondisiBarang;
}

interface KonfirmasiFormDraft {
  formItems: KonfirmasiSavedItem[];
  catatanSelisih: string;
}

function buildKonfirmasiDraftKey(
  pengirimanId: number,
  userId?: number | null
): string {
  return buildDraftKey(`konfirmasi-pengiriman:${pengirimanId}`, userId);
}

function toInputString(value: number): string {
  return String(value);
}

function isKondisiBarang(value: unknown): value is KondisiBarang {
  return value === 'baik' || value === 'rusak_sebagian' || value === 'kurang';
}

function parseKonfirmasiDraft(raw: unknown): KonfirmasiFormDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const rawItems = Array.isArray(record.formItems) ? record.formItems : [];
  const formItems: KonfirmasiSavedItem[] = [];

  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (
      typeof item.barangId !== 'number' ||
      !Number.isInteger(item.barangId) ||
      typeof item.qtyDiterimaText !== 'string'
    ) {
      continue;
    }
    formItems.push({
      barangId: item.barangId,
      qtyDiterimaText: item.qtyDiterimaText,
      kondisi: isKondisiBarang(item.kondisi) ? item.kondisi : 'baik',
    });
  }

  return {
    formItems,
    catatanSelisih:
      typeof record.catatanSelisih === 'string' ? record.catatanSelisih : '',
  };
}

function isKonfirmasiDraftMeaningful(
  draft: KonfirmasiFormDraft,
  baseItems: { barang_id: number; qty_kirim: number }[]
): boolean {
  if (draft.catatanSelisih.trim() !== '') return true;
  return draft.formItems.some((saved) => {
    const base = baseItems.find((item) => item.barang_id === saved.barangId);
    if (!base) return false;
    return (
      saved.kondisi !== 'baik' ||
      saved.qtyDiterimaText !== toInputString(base.qty_kirim)
    );
  });
}

export function KonfirmasiPengirimanScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const pengirimanId = Number(params.id);
  const draftKey = buildKonfirmasiDraftKey(pengirimanId, user?.id);

  const requestSeqRef = useRef(0);

  const [pengiriman, setPengiriman] = useState<PengirimanPosko | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [formItems, setFormItems] = useState<ItemFormState[]>([]);
  const [itemQtyErrors, setItemQtyErrors] = useState<Record<number, string>>({});
  const [catatanSelisih, setCatatanSelisih] = useState('');

  const [foto, setFoto] = useState<BuktiFoto | null>(null);
  const [cameraVisible, setCameraVisible] = useState(false);
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyProofResponse | null>(null);

  const [verificationMethod, setVerificationMethod] =
    useState<MetodeVerifikasi>('qr');
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [scannerVisible, setScannerVisible] = useState(false);

  const [laporVisible, setLaporVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [draftReady, setDraftReady] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);

  const resetFormInputs = useCallback(() => {
    setFoto(null);
    setVerifyResult(null);
    setQrCode(null);
    setPinInput('');
    setCatatanSelisih('');
    setVerificationMethod('qr');
    setItemQtyErrors({});
    setFormError(null);
  }, []);

  const loadData = useCallback(
    async (showLoader: boolean) => {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      setDraftReady(false);
      setDraftRestored(false);
      resetFormInputs();
      if (!Number.isInteger(pengirimanId) || pengirimanId <= 0) {
        setPengiriman(null);
        setError('ID pengiriman tidak valid.');
        setLoading(false);
        return;
      }
      if (showLoader) setLoading(true);
      try {
        const { data } = await api.get<PengirimanPosko>(
          `/pengiriman/${pengirimanId}`
        );
        if (requestSeqRef.current !== requestId) return;
        setPengiriman(data);

        const defaultItems: ItemFormState[] = data.items.map((item) => ({
          barangId: item.barang_id,
          namaBarang: item.nama_barang,
          satuanDasar: item.satuan_dasar,
          qtyKirim: item.qty_kirim,
          qtyDiterimaText: toInputString(item.qty_kirim),
          kondisi: 'baik',
        }));

        let restoredDraft: KonfirmasiFormDraft | null = null;
        if (data.status === 'dalam_perjalanan') {
          restoredDraft = parseKonfirmasiDraft(
            await loadDraft<unknown>(draftKey)
          );
          if (requestSeqRef.current !== requestId) return;
        } else {
          void clearDraft(draftKey);
        }

        if (
          restoredDraft &&
          isKonfirmasiDraftMeaningful(restoredDraft, data.items)
        ) {
          const savedByBarangId = new Map(
            restoredDraft.formItems.map((item) => [item.barangId, item])
          );
          setFormItems(
            defaultItems.map((item) => {
              const saved = savedByBarangId.get(item.barangId);
              if (!saved) return item;
              return {
                ...item,
                qtyDiterimaText: saved.qtyDiterimaText,
                kondisi: saved.kondisi,
              };
            })
          );
          setCatatanSelisih(restoredDraft.catatanSelisih);
          setDraftRestored(true);
        } else {
          setFormItems(defaultItems);
        }
        setItemQtyErrors({});
        setError(null);
        setDraftReady(true);
      } catch (err) {
        if (requestSeqRef.current !== requestId) return;
        setError(getApiErrorMessage(err, 'Gagal memuat data pengiriman.'));
      } finally {
        if (requestSeqRef.current === requestId) setLoading(false);
      }
    },
    [draftKey, pengirimanId, resetFormInputs]
  );

  useFocusEffect(
    useCallback(() => {
      void loadData(true);
      return () => {
        requestSeqRef.current += 1;
        setDraftReady(false);
        setCameraVisible(false);
        setScannerVisible(false);
        setLaporVisible(false);
        resetFormInputs();
      };
    }, [loadData, resetFormInputs])
  );

  const activePengiriman =
    pengiriman?.id === pengirimanId ? pengiriman : null;
  const isActive = activePengiriman?.status === 'dalam_perjalanan';
  const statusMeta = activePengiriman
    ? getPengirimanStatusMeta(activePengiriman.status)
    : null;

  useEffect(() => {
    if (!draftReady || !activePengiriman || activePengiriman.status !== 'dalam_perjalanan') {
      return;
    }
    const payload: KonfirmasiFormDraft = {
      formItems: formItems.map((item) => ({
        barangId: item.barangId,
        qtyDiterimaText: item.qtyDiterimaText,
        kondisi: item.kondisi,
      })),
      catatanSelisih,
    };
    const timer = setTimeout(() => {
      if (isKonfirmasiDraftMeaningful(payload, activePengiriman.items)) {
        void saveDraft(draftKey, payload);
      } else {
        void clearDraft(draftKey);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [draftReady, draftKey, activePengiriman, formItems, catatanSelisih]);

  const handleDiscardDraft = () => {
    if (!activePengiriman) return;
    setFormItems(
      activePengiriman.items.map((item) => ({
        barangId: item.barang_id,
        namaBarang: item.nama_barang,
        satuanDasar: item.satuan_dasar,
        qtyKirim: item.qty_kirim,
        qtyDiterimaText: toInputString(item.qty_kirim),
        kondisi: 'baik',
      }))
    );
    setCatatanSelisih('');
    setItemQtyErrors({});
    setDraftRestored(false);
    setFormError(null);
    void clearDraft(draftKey);
  };

  const updateItemQty = (barangId: number, value: string) => {
    setFormItems((current) =>
      current.map((item) =>
        item.barangId === barangId
          ? { ...item, qtyDiterimaText: value }
          : item
      )
    );
    setItemQtyErrors((current) => {
      if (!(barangId in current)) return current;
      const next = { ...current };
      delete next[barangId];
      return next;
    });
    if (formError) setFormError(null);
  };

  const updateItemKondisi = (barangId: number, kondisi: KondisiBarang) => {
    setFormItems((current) =>
      current.map((item) =>
        item.barangId === barangId ? { ...item, kondisi } : item
      )
    );
  };

  const handleSubmit = async () => {
    if (saving || !activePengiriman || activePengiriman.status !== 'dalam_perjalanan') {
      return;
    }

    if (formItems.length === 0) {
      setFormError('Rincian barang pengiriman tidak tersedia.');
      return;
    }

    const nextErrors: Record<number, string> = {};
    const parsedItems: {
      barang_id: number;
      qty_diterima: number;
      kondisi: KondisiBarang;
    }[] = [];

    for (const item of formItems) {
      const parsed = parseDecimalInput(item.qtyDiterimaText, 2);
      if (parsed.error || parsed.value === null) {
        nextErrors[item.barangId] = parsed.error ?? 'Jumlah wajib diisi.';
        continue;
      }
      if (parsed.value < 0) {
        nextErrors[item.barangId] = 'Jumlah tidak boleh negatif.';
        continue;
      }
      if (parsed.value > item.qtyKirim) {
        nextErrors[item.barangId] = `Maksimal ${formatQuantity(item.qtyKirim)} ${item.satuanDasar}.`;
        continue;
      }
      parsedItems.push({
        barang_id: item.barangId,
        qty_diterima: parsed.value,
        kondisi: item.kondisi,
      });
    }

    if (Object.keys(nextErrors).length > 0) {
      setItemQtyErrors(nextErrors);
      setFormError('Periksa kembali jumlah barang diterima.');
      return;
    }

    if (!foto) {
      setFormError('Ambil foto bukti serah-terima terlebih dahulu.');
      return;
    }

    let verifikasiKode = '';
    if (verificationMethod === 'qr') {
      if (!qrCode) {
        setFormError('Pindai QR Code koordinator posko terlebih dahulu.');
        return;
      }
      verifikasiKode = qrCode;
    } else {
      const pin = pinInput.trim();
      if (!/^\d{6}$/.test(pin)) {
        setFormError('Masukkan PIN 6 digit yang valid.');
        return;
      }
      verifikasiKode = pin;
    }

    setSaving(true);
    setFormError(null);

    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') {
        setFormError(
          'Izin lokasi diperlukan untuk mengirim koordinat serah-terima.'
        );
        return;
      }

      let latitude: number | null = null;
      let longitude: number | null = null;
      try {
        const position = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        latitude = position.coords.latitude;
        longitude = position.coords.longitude;
      } catch {
        try {
          const lastKnown = await Location.getLastKnownPositionAsync({
            maxAge: 120000,
          });
          if (lastKnown) {
            latitude = lastKnown.coords.latitude;
            longitude = lastKnown.coords.longitude;
          }
        } catch {
          // Pesan kesalahan ditangani di bawah jika koordinat tidak tersedia.
        }
      }

      if (latitude === null || longitude === null) {
        setFormError(
          'Gagal mengambil lokasi GPS. Pastikan layanan lokasi aktif lalu coba lagi.'
        );
        return;
      }

      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        setFormError('Koordinat lokasi tidak valid. Coba ambil lokasi ulang.');
        return;
      }

      const formData = new FormData();
      formData.append('verifikasi_kode', verifikasiKode);
      formData.append('lat_terima', String(latitude));
      formData.append('lng_terima', String(longitude));
      formData.append('items_diterima', JSON.stringify(parsedItems));
      if (catatanSelisih.trim()) {
        formData.append('catatan_selisih', catatanSelisih.trim());
      }
      formData.append('foto_bukti', {
        uri: foto.uri,
        name: foto.fileName,
        type: foto.mimeType,
      } as unknown as Blob);

      const { data } = await api.patch<PengirimanPosko>(
        `/pengiriman/${activePengiriman.id}/konfirmasi`,
        formData
      );

      await clearDraft(draftKey);
      setDraftRestored(false);
      setPengiriman(data);
      resetFormInputs();

      const hasilText =
        data.status === 'terkirim_utuh'
          ? 'Semua barang diterima utuh.'
          : 'Barang diterima sebagian. Selisih dan kondisi sudah dicatat.';

      Alert.alert(
        'Serah-Terima Selesai',
        `Pengiriman ${data.kode_trx ?? `#${data.id}`} berhasil dikonfirmasi. ${hasilText}`,
        [
          {
            text: 'Kembali ke Tugas',
            style: 'cancel',
            onPress: () => router.replace('/tugas' as Href),
          },
          {
            text: 'Lihat Detail',
            onPress: () =>
              router.replace(`/detail-riwayat?id=${data.id}` as Href),
          },
        ],
        { cancelable: false }
      );
    } catch (err) {
      const message = getApiErrorMessage(
        err,
        'Gagal mengirim konfirmasi serah-terima.'
      );
      const status = isAxiosError(err) ? err.response?.status : undefined;
      if (status === 409) {
        Alert.alert('Status Pengiriman Berubah', message);
        void loadData(false);
      } else {
        setFormError(message);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyPhoto = async () => {
    if (!activePengiriman || !foto || verifyLoading || saving) return;
    setVerifyLoading(true);
    try {
      const result = await requestVerifyProof(activePengiriman.id, foto);
      setVerifyResult(result);
    } catch (err) {
      alertAiFallback('Pemeriksaan Foto AI Tidak Tersedia', err);
    } finally {
      setVerifyLoading(false);
    }
  };

  const handleLaporSuccess = (updated: PengirimanPosko) => {
    setPengiriman(updated);
    setLaporVisible(false);
    Alert.alert(
      'Laporan Kendala Terkirim',
      `Laporan kendala untuk pengiriman ${updated.kode_trx ?? `#${updated.id}`} sudah dikirim ke admin gudang.`
    );
  };

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled">
        <BackLink fallbackHref={'/tugas' as Href} />
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Konfirmasi Serah-Terima</Text>
          <Text style={styles.subtitle}>
            Periksa jumlah barang layak pakai, ambil foto bukti, lalu verifikasi
            penerima.
          </Text>
        </View>

        {loading && !activePengiriman ? (
          <LoadingState message="Memuat data pengiriman..." />
        ) : null}

        {!loading && error && !activePengiriman ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {activePengiriman ? (
          <>
            {isActive && draftRestored ? (
              <DraftBanner onRemove={handleDiscardDraft} disabled={saving} />
            ) : null}

            {error ? (
              <ErrorState message={error} onRetry={() => void loadData(true)} />
            ) : null}

            <View
              style={[
                styles.card,
                activePengiriman.dilaporkan_gagal_at !== null &&
                  isActive &&
                  styles.cardFailed,
              ]}>
              <View style={styles.cardHeader}>
                <View style={styles.cardHeaderText}>
                  <Text style={styles.cardLabel}>Kode Pengiriman</Text>
                  <Text style={styles.kodeTrx}>
                    {activePengiriman.kode_trx ?? `#${activePengiriman.id}`}
                  </Text>
                </View>
                <Badge
                  label={statusMeta?.label ?? 'Status Tidak Dikenal'}
                  tone={statusMeta?.tone ?? 'neutral'}
                />
              </View>

              <View style={styles.metaRow}>
                <Ionicons
                  name="home-outline"
                  size={16}
                  color={Colors.textSecondary}
                />
                <Text style={styles.poskoName}>{activePengiriman.nama_posko}</Text>
              </View>
              <View style={styles.metaRow}>
                <Ionicons
                  name="time-outline"
                  size={16}
                  color={Colors.textSecondary}
                />
                <Text style={styles.metaText}>
                  Dikirim {formatDateTime(activePengiriman.tgl_kirim)}
                </Text>
              </View>

              {isActive && activePengiriman.dilaporkan_gagal_at ? (
                <View style={styles.failedBox}>
                  <View style={styles.failedHeader}>
                    <Ionicons
                      name="alert-circle-outline"
                      size={18}
                      color={Colors.onDangerContainer}
                    />
                    <Text style={styles.failedTitle}>
                      Kendala Lapangan
                      {` (${formatTimeWib(activePengiriman.dilaporkan_gagal_at)})`}
                    </Text>
                  </View>
                  <Text style={styles.failedText}>
                    {activePengiriman.alasan_retur ||
                      'Kendala sudah dilaporkan ke admin gudang.'}
                  </Text>
                </View>
              ) : null}
            </View>

            {!isActive ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Pengiriman Sudah Final</Text>
                <Text style={styles.helperText}>
                  Pengiriman ini sudah selesai atau diretur sehingga tidak dapat
                  dikonfirmasi ulang.
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Lihat Detail Riwayat"
                  onPress={() =>
                    router.replace(
                      `/detail-riwayat?id=${activePengiriman.id}` as Href
                    )
                  }
                  style={({ pressed }) => [
                    styles.primaryButton,
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons
                    name="document-text-outline"
                    size={20}
                    color={Colors.onPrimary}
                  />
                  <Text style={styles.primaryButtonText}>Lihat Detail Riwayat</Text>
                </Pressable>
              </View>
            ) : (
              <>
                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>
                    Checklist Barang Diterima
                  </Text>
                  <Text style={styles.sectionHint}>
                    {formItems.length} Jenis Barang
                  </Text>
                </View>

                {formItems.map((item) => {
                  const qtyError = itemQtyErrors[item.barangId];
                  const parsedCurrent = parseDecimalInput(
                    item.qtyDiterimaText,
                    2
                  );
                  const selisih =
                    !parsedCurrent.error && parsedCurrent.value !== null
                      ? item.qtyKirim - parsedCurrent.value
                      : null;
                  return (
                    <View key={item.barangId} style={styles.itemCard}>
                      <View style={styles.itemHeader}>
                        <View style={styles.itemIconBox}>
                          <Ionicons
                            name="cube-outline"
                            size={18}
                            color={Colors.primary}
                          />
                        </View>
                        <Text style={styles.itemName}>{item.namaBarang}</Text>
                        <Text style={styles.itemQtyLabel}>
                          Dikirim: {formatQuantity(item.qtyKirim)}{' '}
                          {item.satuanDasar}
                        </Text>
                      </View>

                      <View style={styles.itemDivider} />

                      <View style={styles.fieldBlock}>
                        <Text style={styles.fieldLabel}>
                          Jumlah Diterima Layak Pakai
                        </Text>
                        <View style={styles.qtyRow}>
                          <TextInput
                            accessibilityLabel={`Jumlah diterima ${item.namaBarang}`}
                            value={item.qtyDiterimaText}
                            onChangeText={(value) =>
                              updateItemQty(item.barangId, value)
                            }
                            keyboardType="decimal-pad"
                            editable={!saving}
                            selectTextOnFocus
                            placeholder="0"
                            placeholderTextColor={Colors.outline}
                            style={[
                              styles.qtyInput,
                              qtyError && styles.qtyInputError,
                              saving && styles.inputDisabled,
                            ]}
                          />
                          <Text style={styles.qtyUnit}>{item.satuanDasar}</Text>
                        </View>
                        {qtyError ? (
                          <Text style={styles.fieldError}>{qtyError}</Text>
                        ) : selisih !== null && selisih > 0 ? (
                          <Text style={styles.selisihText}>
                            Selisih {formatQuantity(selisih)} {item.satuanDasar}{' '}
                            dari jumlah dikirim.
                          </Text>
                        ) : null}
                      </View>

                      <View style={styles.fieldBlock}>
                        <Text style={styles.fieldLabel}>Kondisi Barang</Text>
                        <View style={styles.kondisiRow}>
                          {KONDISI_OPTIONS.map((option) => {
                            const selected = item.kondisi === option.value;
                            return (
                              <Pressable
                                key={option.value}
                                accessibilityRole="button"
                                accessibilityLabel={`Kondisi ${item.namaBarang} ${option.label}`}
                                accessibilityState={{ selected }}
                                disabled={saving}
                                onPress={() =>
                                  updateItemKondisi(item.barangId, option.value)
                                }
                                style={({ pressed }) => [
                                  styles.kondisiChip,
                                  selected && {
                                    backgroundColor: option.backgroundColor,
                                    borderColor: option.borderColor,
                                  },
                                  pressed && styles.pressed,
                                  saving && styles.disabled,
                                ]}>
                                <Text
                                  style={[
                                    styles.kondisiChipText,
                                    selected && { color: option.textColor },
                                  ]}>
                                  {option.label}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      </View>
                    </View>
                  );
                })}

                <View style={styles.card}>
                  <Text style={styles.cardTitle}>Foto Bukti Serah-Terima</Text>
                  <Text style={styles.helperText}>
                    Foto wajib diambil langsung dari kamera, tanpa akses galeri,
                    dan otomatis dikompresi.
                  </Text>

                  {foto ? (
                    <>
                      <Image
                        source={{ uri: foto.uri }}
                        style={styles.photoPreview}
                        resizeMode="cover"
                        accessibilityLabel="Pratinjau foto bukti serah-terima"
                      />
                      <View style={styles.photoMetaRow}>
                        <Ionicons
                          name="checkmark-circle"
                          size={18}
                          color={Colors.statusAman}
                        />
                        <Text style={styles.photoMetaText} numberOfLines={1}>
                          {foto.fileName}
                        </Text>
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Ambil Ulang Foto Kamera"
                        disabled={saving || verifyLoading}
                        onPress={() => setCameraVisible(true)}
                        style={({ pressed }) => [
                          styles.secondaryButton,
                          pressed && styles.pressed,
                          (saving || verifyLoading) && styles.disabled,
                        ]}>
                        <Ionicons
                          name="camera-outline"
                          size={20}
                          color={Colors.primary}
                        />
                        <Text style={styles.secondaryButtonText}>
                          Ambil Ulang Foto Kamera
                        </Text>
                      </Pressable>

                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Periksa Kelayakan Foto (AI)"
                        disabled={saving || verifyLoading}
                        onPress={() => void handleVerifyPhoto()}
                        style={({ pressed }) => [
                          styles.aiCheckButton,
                          pressed && styles.pressed,
                          (saving || verifyLoading) && styles.disabled,
                        ]}>
                        {verifyLoading ? (
                          <>
                            <ActivityIndicator size="small" color={Colors.primary} />
                            <Text style={styles.aiCheckButtonText}>
                              Memeriksa Foto...
                            </Text>
                          </>
                        ) : (
                          <>
                            <Ionicons
                              name="sparkles-outline"
                              size={18}
                              color={Colors.primary}
                            />
                            <Text style={styles.aiCheckButtonText}>
                              Periksa Kelayakan Foto (AI)
                            </Text>
                          </>
                        )}
                      </Pressable>

                      {verifyResult ? (
                        <View
                          style={[
                            styles.aiResultBox,
                            verifyResult.is_valid_proof
                              ? styles.aiResultValid
                              : styles.aiResultWarning,
                          ]}>
                          <View style={styles.aiResultHeader}>
                            <Ionicons
                              name={
                                verifyResult.is_valid_proof
                                  ? 'checkmark-circle-outline'
                                  : 'alert-circle-outline'
                              }
                              size={18}
                              color={
                                verifyResult.is_valid_proof
                                  ? Colors.onSuccessContainer
                                  : Colors.onWarningContainer
                              }
                            />
                            <Text
                              style={[
                                styles.aiResultTitle,
                                verifyResult.is_valid_proof
                                  ? styles.aiResultTextValid
                                  : styles.aiResultTextWarning,
                              ]}>
                              {verifyResult.is_valid_proof
                                ? 'Foto Tampak Sesuai'
                                : 'Foto Perlu Diperiksa'}
                            </Text>
                          </View>
                          <Text
                            style={[
                              styles.aiResultDesc,
                              verifyResult.is_valid_proof
                                ? styles.aiResultTextValid
                                : styles.aiResultTextWarning,
                            ]}>
                            {verifyResult.ringkasan_deteksi}
                          </Text>
                          {verifyResult.alasan ? (
                            <Text
                              style={[
                                styles.aiResultDesc,
                                styles.aiResultTextWarning,
                              ]}>
                              Alasan: {verifyResult.alasan}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <View style={styles.photoPlaceholder}>
                        <Ionicons
                          name="camera-outline"
                          size={30}
                          color={Colors.primary}
                        />
                        <Text style={styles.photoPlaceholderText}>
                          Belum ada foto bukti. Ambil foto langsung dari kamera
                          saat memeriksa barang.
                        </Text>
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Ambil Foto Kamera"
                        disabled={saving}
                        onPress={() => setCameraVisible(true)}
                        style={({ pressed }) => [
                          styles.secondaryButton,
                          pressed && styles.pressed,
                          saving && styles.disabled,
                        ]}>
                        <Ionicons
                          name="camera-outline"
                          size={20}
                          color={Colors.primary}
                        />
                        <Text style={styles.secondaryButtonText}>
                          Ambil Foto Kamera
                        </Text>
                      </Pressable>
                    </>
                  )}
                </View>

                <View style={styles.card}>
                  <Text style={styles.cardTitle}>Verifikasi Penerima</Text>
                  <Text style={styles.helperText}>
                    Pindai QR Code dari layar koordinator posko atau masukkan
                    PIN 6 digit sebagai cadangan.
                  </Text>

                  {verificationMethod === 'qr' ? (
                    <>
                      {qrCode ? (
                        <View style={styles.successBox}>
                          <Ionicons
                            name="checkmark-circle"
                            size={20}
                            color={Colors.onSuccessContainer}
                          />
                          <Text style={styles.successText}>
                            QR Code koordinator berhasil dipindai.
                          </Text>
                        </View>
                      ) : null}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={
                          qrCode
                            ? 'Pindai Ulang QR Koordinator'
                            : 'Scan QR Koordinator'
                        }
                        disabled={saving}
                        onPress={() => setScannerVisible(true)}
                        style={({ pressed }) => [
                          styles.primaryButton,
                          pressed && styles.pressed,
                          saving && styles.disabled,
                        ]}>
                        <Ionicons
                          name="qr-code-outline"
                          size={20}
                          color={Colors.onPrimary}
                        />
                        <Text style={styles.primaryButtonText}>
                          {qrCode ? 'Pindai Ulang QR Koordinator' : 'Scan QR Koordinator'}
                        </Text>
                      </Pressable>
                    </>
                  ) : (
                    <>
                      <FormInput
                        label="PIN 6 Digit"
                        value={pinInput}
                        onChangeText={(value) => {
                          setPinInput(value.replace(/\D/g, '').slice(0, 6));
                          if (formError) setFormError(null);
                        }}
                        keyboardType="number-pad"
                        maxLength={6}
                        editable={!saving}
                        placeholder="Contoh: 482910"
                        helper="Masukkan 6 digit PIN yang ditampilkan koordinator posko."
                        textContentType="oneTimeCode"
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Scan QR Koordinator"
                        disabled={saving}
                        onPress={() => setScannerVisible(true)}
                        style={({ pressed }) => [
                          styles.secondaryButton,
                          pressed && styles.pressed,
                          saving && styles.disabled,
                        ]}>
                        <Ionicons
                          name="qr-code-outline"
                          size={20}
                          color={Colors.primary}
                        />
                        <Text style={styles.secondaryButtonText}>
                          Scan QR Koordinator
                        </Text>
                      </Pressable>
                    </>
                  )}

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      verificationMethod === 'qr'
                        ? 'Input PIN 6 Digit'
                        : 'Gunakan Scan QR Koordinator'
                    }
                    disabled={saving}
                    onPress={() => {
                      setVerificationMethod((current) =>
                        current === 'qr' ? 'pin' : 'qr'
                      );
                      if (formError) setFormError(null);
                    }}
                    style={({ pressed }) => [
                      styles.linkButton,
                      pressed && styles.pressed,
                    ]}>
                    <Text style={styles.linkButtonText}>
                      {verificationMethod === 'qr'
                        ? 'Input PIN 6 Digit'
                        : 'Gunakan Scan QR Koordinator'}
                    </Text>
                  </Pressable>
                </View>

                <View style={styles.card}>
                  <FormInput
                    label="Catatan Selisih (Opsional)"
                    value={catatanSelisih}
                    onChangeText={(value) => {
                      setCatatanSelisih(value);
                      if (formError) setFormError(null);
                    }}
                    placeholder="Contoh: 4 kemasan rusak, 2 karung basah"
                    multiline
                    editable={!saving}
                  />
                </View>

                {formError ? (
                  <View
                    style={styles.errorBox}
                    accessibilityLiveRegion="polite">
                    <Ionicons
                      name="alert-circle-outline"
                      size={18}
                      color={Colors.onDangerContainer}
                    />
                    <Text style={styles.errorText}>{formError}</Text>
                  </View>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Selesaikan Pengiriman"
                  disabled={saving}
                  onPress={() => void handleSubmit()}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    styles.submitButton,
                    pressed && styles.pressed,
                    saving && styles.disabled,
                  ]}>
                  {saving ? (
                    <ActivityIndicator size="small" color={Colors.onPrimary} />
                  ) : (
                    <Ionicons
                      name="checkmark-done-outline"
                      size={20}
                      color={Colors.onPrimary}
                    />
                  )}
                  <Text style={styles.primaryButtonText}>
                    {saving
                      ? 'Mengirim Data Serah-Terima...'
                      : 'Selesaikan Pengiriman'}
                  </Text>
                </Pressable>
                <Text style={styles.submitHint}>
                  Koordinat GPS lokasi Anda akan dikirim bersama bukti
                  serah-terima.
                </Text>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Laporkan Kendala atau Gagal"
                  disabled={saving}
                  onPress={() => setLaporVisible(true)}
                  style={({ pressed }) => [
                    styles.laporButton,
                    pressed && styles.pressed,
                    saving && styles.disabled,
                  ]}>
                  <Ionicons
                    name="warning-outline"
                    size={20}
                    color={Colors.onDangerContainer}
                  />
                  <Text style={styles.laporButtonText}>
                    Laporkan Kendala / Gagal
                  </Text>
                </Pressable>
              </>
            )}
          </>
        ) : null}
      </ScrollView>

      {activePengiriman && isActive ? (
        <>
          <KameraBuktiModal
            visible={cameraVisible}
            pengirimanId={activePengiriman.id}
            onClose={() => setCameraVisible(false)}
            onCaptured={(captured) => {
              setFoto(captured);
              setVerifyResult(null);
              if (formError) setFormError(null);
            }}
          />
          <QrScannerModal
            visible={scannerVisible}
            onClose={() => setScannerVisible(false)}
            onScanned={(code) => {
              setQrCode(code);
              setVerificationMethod('qr');
              if (formError) setFormError(null);
            }}
          />
          <LaporGagalModal
            visible={laporVisible}
            pengiriman={activePengiriman}
            onClose={() => setLaporVisible(false)}
            onSuccess={handleLaporSuccess}
          />
        </>
      ) : null}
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
    color: Colors.textSecondary,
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
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  poskoName: {
    flex: 1,
    fontSize: 17,
    fontWeight: '700',
    lineHeight: 22,
    color: Colors.text,
  },
  metaText: {
    flex: 1,
    fontSize: 13,
    color: Colors.textSecondary,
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
  sectionHeader: {
    marginTop: Spacing.xs,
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
  itemCard: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  itemHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  itemIconBox: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.md,
    backgroundColor: Colors.primaryContainer,
  },
  itemName: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
    color: Colors.text,
  },
  itemQtyLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  itemDivider: {
    height: 1,
    backgroundColor: Colors.outlineVariant,
  },
  fieldBlock: {
    gap: Spacing.xs,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  qtyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  qtyInput: {
    minHeight: 48,
    flex: 1,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    borderRadius: Radius.lg,
    paddingHorizontal: Spacing.md,
    fontSize: 15,
    fontWeight: '600',
    color: Colors.text,
    backgroundColor: Colors.surface,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  qtyInputError: {
    borderColor: Colors.danger,
  },
  inputDisabled: {
    backgroundColor: Colors.surfaceLow,
    color: Colors.textSecondary,
  },
  qtyUnit: {
    minWidth: 52,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  fieldError: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.danger,
  },
  selisihText: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.statusSiaga,
    fontWeight: '600',
  },
  kondisiRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  kondisiChip: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  kondisiChipText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  helperText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  photoPlaceholder: {
    alignItems: 'center',
    gap: Spacing.sm,
    padding: Spacing.lg,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  photoPlaceholderText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
    textAlign: 'center',
  },
  photoPreview: {
    width: '100%',
    aspectRatio: 4 / 3,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  photoMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  photoMetaText: {
    flex: 1,
    fontSize: 12,
    color: Colors.textSecondary,
  },
  secondaryButton: {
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
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
  },
  primaryButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
    paddingHorizontal: Spacing.md,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.onPrimary,
  },
  submitButton: {
    marginTop: Spacing.xs,
  },
  submitHint: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.textSecondary,
    textAlign: 'center',
  },
  laporButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.danger,
    backgroundColor: Colors.dangerContainer,
  },
  laporButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.onDangerContainer,
  },
  successBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.successContainer,
  },
  successText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
    color: Colors.onSuccessContainer,
  },
  linkButton: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  linkButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
    textDecorationLine: 'underline',
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.dangerContainer,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onDangerContainer,
  },
  pressed: {
    opacity: 0.85,
  },
  aiCheckButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  aiCheckButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.primary,
  },
  aiResultBox: {
    gap: Spacing.xs,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  aiResultValid: {
    backgroundColor: Colors.successContainer,
    borderColor: Colors.statusAman,
  },
  aiResultWarning: {
    backgroundColor: Colors.warningContainer,
    borderColor: Colors.statusSiaga,
  },
  aiResultHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  aiResultTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  aiResultDesc: {
    fontSize: 13,
    lineHeight: 18,
  },
  aiResultTextValid: {
    color: Colors.onSuccessContainer,
  },
  aiResultTextWarning: {
    color: Colors.onWarningContainer,
  },
  disabled: {
    opacity: 0.6,
  },
});
