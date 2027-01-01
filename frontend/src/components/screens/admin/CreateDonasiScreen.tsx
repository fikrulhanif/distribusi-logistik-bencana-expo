import { Ionicons } from '@expo/vector-icons';
import { isAxiosError } from 'axios';
import { randomUUID } from 'expo-crypto';
import { useFocusEffect, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { alertAiFallback, requestOcrManifest } from '@/api/ai';
import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import {
  KameraBuktiModal,
  type BuktiFoto,
} from '@/components/screens/relawan/KameraBuktiModal';
import { BackLink } from '@/components/ui/BackLink';
import { DraftBanner } from '@/components/ui/DraftBanner';
import { FormInput } from '@/components/ui/FormInput';
import { FormModal } from '@/components/ui/FormModal';
import { KemasanHelper } from '@/components/ui/KemasanHelper';
import { SelectField, type SelectOption } from '@/components/ui/SelectField';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { BarangLogistik, Donatur, TipeDonatur } from '@/types/admin';
import {
  buildDraftKey,
  clearDraft,
  loadDraft,
  saveDraft,
} from '@/utils/draftStorage';
import { formatQuantity, parseDecimalInput } from '@/utils/format';
import { getHeaderSubtitle } from '@/utils/user';

interface DraftItem {
  key: string;
  barangId: number | null;
  qty: string;
  aiHint?: string | null;
  perluPilihManual?: boolean;
}

const TIPE_LABEL: Record<TipeDonatur, string> = {
  instansi: 'Instansi',
  komunitas: 'Komunitas',
  individu: 'Individu',
};

const TIPE_OPTIONS: { label: string; value: TipeDonatur }[] = [
  { label: 'Instansi', value: 'instansi' },
  { label: 'Komunitas', value: 'komunitas' },
  { label: 'Individu', value: 'individu' },
];

interface DonasiFormDraft {
  donaturId: number | null;
  catatan: string;
  items: DraftItem[];
}

function createDraftItem(): DraftItem {
  return { key: randomUUID(), barangId: null, qty: '' };
}

function isDonasiDraftMeaningful(draft: DonasiFormDraft): boolean {
  return (
    draft.donaturId !== null ||
    draft.catatan.trim() !== '' ||
    draft.items.some(
      (item) =>
        item.barangId !== null || item.qty.trim() !== '' || Boolean(item.aiHint)
    )
  );
}

function parseDonasiDraft(raw: unknown): DonasiFormDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const rawItems = Array.isArray(record.items) ? record.items : [];
  const items: DraftItem[] = [];

  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    items.push({
      key:
        typeof item.key === 'string' && item.key.length > 0
          ? item.key
          : randomUUID(),
      barangId:
        typeof item.barangId === 'number' && Number.isFinite(item.barangId)
          ? item.barangId
          : null,
      qty: typeof item.qty === 'string' ? item.qty : '',
      aiHint: typeof item.aiHint === 'string' ? item.aiHint : null,
      perluPilihManual: item.perluPilihManual === true,
    });
  }

  return {
    donaturId:
      typeof record.donaturId === 'number' && Number.isFinite(record.donaturId)
        ? record.donaturId
        : null,
    catatan: typeof record.catatan === 'string' ? record.catatan : '',
    items: items.length > 0 ? items : [createDraftItem()],
  };
}

export function CreateDonasiScreen() {
  const { user } = useAuth();
  const draftKey = buildDraftKey('create-donasi', user?.id);
  const [donaturList, setDonaturList] = useState<Donatur[]>([]);
  const [barangList, setBarangList] = useState<BarangLogistik[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [clientRequestId, setClientRequestId] = useState(() => randomUUID());
  const [donaturId, setDonaturId] = useState<number | null>(null);
  const [catatan, setCatatan] = useState('');
  const [items, setItems] = useState<DraftItem[]>(() => [createDraftItem()]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [idConflict, setIdConflict] = useState(false);

  const [notaFoto, setNotaFoto] = useState<BuktiFoto | null>(null);
  const [cameraVisible, setCameraVisible] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiDraftApplied, setAiDraftApplied] = useState(false);
  const [aiSuggestedDonaturName, setAiSuggestedDonaturName] = useState<string | null>(
    null
  );

  const [donaturModalVisible, setDonaturModalVisible] = useState(false);
  const [newNamaDonatur, setNewNamaDonatur] = useState('');
  const [newTipeDonatur, setNewTipeDonatur] = useState<TipeDonatur>('individu');
  const [newKontakDonatur, setNewKontakDonatur] = useState('');
  const [savingDonatur, setSavingDonatur] = useState(false);
  const [donaturFormError, setDonaturFormError] = useState<string | null>(null);
  const [donaturSuccessMessage, setDonaturSuccessMessage] = useState<string | null>(
    null
  );

  const [draftHydrated, setDraftHydrated] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const saved = parseDonasiDraft(await loadDraft<unknown>(draftKey));
      if (cancelled) return;
      if (saved && isDonasiDraftMeaningful(saved)) {
        setDonaturId(saved.donaturId);
        setCatatan(saved.catatan);
        setItems(saved.items);
        setDraftRestored(true);
      }
      setDraftHydrated(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [draftKey]);

  useEffect(() => {
    if (!draftHydrated) return;
    const payload: DonasiFormDraft = { donaturId, catatan, items };
    const timer = setTimeout(() => {
      if (isDonasiDraftMeaningful(payload)) {
        void saveDraft(draftKey, payload);
      } else {
        void clearDraft(draftKey);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [draftHydrated, draftKey, donaturId, catatan, items]);

  const handleDiscardDraft = () => {
    setDonaturId(null);
    setCatatan('');
    setItems([createDraftItem()]);
    setAiDraftApplied(false);
    setAiSuggestedDonaturName(null);
    setDonaturSuccessMessage(null);
    setFormError(null);
    setDraftRestored(false);
    void clearDraft(draftKey);
  };

  const loadOptions = useCallback(async () => {
    setLoading(true);
    try {
      const [donaturRes, barangRes] = await Promise.all([
        api.get<Donatur[]>('/donatur'),
        api.get<BarangLogistik[]>('/barang'),
      ]);
      setDonaturList(donaturRes.data);
      setBarangList(barangRes.data);
      setError(null);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Gagal memuat data donatur dan barang.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadOptions();
    }, [loadOptions])
  );

  const donaturOptions = useMemo<SelectOption[]>(
    () =>
      donaturList.map((donatur) => ({
        value: donatur.id,
        label: donatur.nama_donatur,
        description: TIPE_LABEL[donatur.tipe] ?? donatur.tipe,
      })),
    [donaturList]
  );

  const barangOptions = useMemo<SelectOption[]>(
    () =>
      barangList.map((barang) => ({
        value: barang.id,
        label: `${barang.nama_barang} (${barang.satuan_dasar})`,
        description: `Stok gudang: ${formatQuantity(barang.stok_gudang)} ${barang.satuan_dasar}`,
      })),
    [barangList]
  );

  const findBarang = (barangId: number | null) =>
    barangId === null ? null : barangList.find((item) => item.id === barangId) ?? null;

  const updateItem = (key: string, patch: Partial<DraftItem>) => {
    setItems((current) =>
      current.map((item) => (item.key === key ? { ...item, ...patch } : item))
    );
    if (formError) setFormError(null);
  };

  const addItem = () => {
    setItems((current) => [...current, createDraftItem()]);
  };

  const removeItem = (key: string) => {
    setItems((current) =>
      current.length <= 1 ? current : current.filter((item) => item.key !== key)
    );
  };

  const openAddDonaturModal = (prefillName?: string) => {
    setNewNamaDonatur((prefillName ?? '').trim().slice(0, 120));
    setNewTipeDonatur('individu');
    setNewKontakDonatur('');
    setDonaturFormError(null);
    setDonaturSuccessMessage(null);
    setDonaturModalVisible(true);
  };

  const closeAddDonaturModal = () => {
    if (savingDonatur) return;
    setDonaturModalVisible(false);
    setDonaturFormError(null);
  };

  const handleSaveDonatur = async () => {
    if (savingDonatur) return;
    const trimmedName = newNamaDonatur.trim();
    if (trimmedName.length < 2) {
      setDonaturFormError('Nama donatur minimal 2 karakter.');
      return;
    }
    if (trimmedName.length > 120) {
      setDonaturFormError('Nama donatur maksimal 120 karakter.');
      return;
    }

    setSavingDonatur(true);
    setDonaturFormError(null);
    try {
      const payload = {
        nama_donatur: trimmedName,
        tipe: newTipeDonatur,
        kontak: newKontakDonatur.trim() || null,
      };
      const { data } = await api.post<Donatur>('/donatur', payload);

      setDonaturList((current) => {
        const next = [...current.filter((item) => item.id !== data.id), data];
        next.sort((a, b) => a.nama_donatur.localeCompare(b.nama_donatur, 'id'));
        return next;
      });
      setDonaturId(data.id);
      setDonaturModalVisible(false);
      setDonaturFormError(null);
      setDonaturSuccessMessage(
        `Donatur "${data.nama_donatur}" berhasil ditambahkan dan dipilih.`
      );
      setAiSuggestedDonaturName(null);
      if (formError) setFormError(null);
    } catch (err) {
      setDonaturFormError(getApiErrorMessage(err, 'Gagal menyimpan data donatur.'));
    } finally {
      setSavingDonatur(false);
    }
  };

  const handleSubmit = async () => {
    if (saving || aiLoading) return;

    if (donaturId === null) {
      setFormError('Pilih donatur atau instansi pengirim terlebih dahulu.');
      return;
    }
    if (items.length === 0) {
      setFormError('Tambahkan minimal satu barang masuk.');
      return;
    }

    const parsedItems: { barang_id: number; qty: number; tgl_kedaluwarsa: null }[] = [];
    const seenBarang = new Set<number>();

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (item.barangId === null) {
        setFormError(`Pilih barang pada baris ${index + 1}.`);
        return;
      }
      if (seenBarang.has(item.barangId)) {
        setFormError('Barang yang sama tidak boleh dipilih lebih dari sekali.');
        return;
      }
      const parsedQty = parseDecimalInput(item.qty, 2);
      if (parsedQty.error || parsedQty.value === null || parsedQty.value <= 0) {
        setFormError(`Jumlah barang pada baris ${index + 1} harus lebih dari 0.`);
        return;
      }
      seenBarang.add(item.barangId);
      parsedItems.push({
        barang_id: item.barangId,
        qty: parsedQty.value,
        tgl_kedaluwarsa: null,
      });
    }

    setSaving(true);
    setFormError(null);

    try {
      const formData = new FormData();
      formData.append('client_request_id', clientRequestId);
      formData.append('donatur_id', String(donaturId));
      formData.append('items', JSON.stringify(parsedItems));
      if (catatan.trim()) {
        formData.append('catatan', catatan.trim());
      }
      if (notaFoto) {
        formData.append('foto_nota', {
          uri: notaFoto.uri,
          name: notaFoto.fileName,
          type: notaFoto.mimeType,
        } as unknown as Blob);
      }

      await api.post('/donasi-masuk', formData);

      await clearDraft(draftKey);
      setDraftRestored(false);
      setClientRequestId(randomUUID());
      setDonaturId(null);
      setCatatan('');
      setItems([createDraftItem()]);
      setNotaFoto(null);
      setAiDraftApplied(false);
      setAiSuggestedDonaturName(null);
      setDonaturSuccessMessage(null);
      setIdConflict(false);
      setSaving(false);

      Alert.alert(
        'Donasi Tersimpan',
        'Data donasi masuk berhasil dicatat dan stok gudang telah diperbarui.',
        [{ text: 'Selesai' }]
      );
    } catch (err) {
      setIdConflict(isAxiosError(err) && err.response?.status === 409);
      setFormError(getApiErrorMessage(err, 'Gagal menyimpan donasi masuk.'));
    } finally {
      setSaving(false);
    }
  };

  const handleNotaCaptured = async (foto: BuktiFoto) => {
    setNotaFoto(foto);
    setAiLoading(true);
    setFormError(null);
    setAiSuggestedDonaturName(null);
    setDonaturSuccessMessage(null);
    try {
      const result = await requestOcrManifest(foto);
      if (result.donatur_id !== null) {
        setDonaturId(result.donatur_id);
        setAiSuggestedDonaturName(null);
      } else if (result.nama_donatur && result.nama_donatur.trim().length > 0) {
        setAiSuggestedDonaturName(result.nama_donatur.trim());
      }
      if (result.catatan) {
        setCatatan(result.catatan);
      }
      if (result.items.length > 0) {
        setItems(
          result.items.map((item) => ({
            key: randomUUID(),
            barangId: item.barang_id,
            qty: String(item.qty),
            perluPilihManual: item.perlu_pilih_manual,
            aiHint: item.perlu_pilih_manual
              ? `Terbaca AI: ${item.nama_barang} (${formatQuantity(item.qty)}${
                  item.satuan ? ` ${item.satuan}` : ''
                }). Pilih barang katalog secara manual.`
              : null,
          }))
        );
        setAiDraftApplied(true);
      } else {
        setAiDraftApplied(false);
        Alert.alert(
          'Tidak Ada Item Terbaca',
          'Nota berhasil dipindai tetapi belum ada item dengan jumlah jelas. Silakan isi manual.'
        );
      }
    } catch (err) {
      alertAiFallback('Scan Nota AI Tidak Tersedia', err);
    } finally {
      setAiLoading(false);
    }
  };

  const handleResetTransactionId = () => {
    Alert.alert(
      'Buat Transaksi Baru',
      'ID permintaan lama sudah tercatat di server dengan isi yang berbeda. Buat ID transaksi baru agar isi form saat ini dapat dikirim ulang?',
      [
        { text: 'Batal', style: 'cancel' },
        {
          text: 'Buat Transaksi Baru',
          onPress: () => {
            setClientRequestId(randomUUID());
            setIdConflict(false);
            setFormError(null);
          },
        },
      ]
    );
  };

  const noMasterData = !loading && !error && barangList.length === 0;

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled">
        <BackLink fallbackHref={'/beranda' as Href} />
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Catat Donasi Masuk</Text>
          <Text style={styles.subtitle}>
            Rekam penerimaan barang donatur atau pintu logistik masuk gudang.
          </Text>
        </View>

        {loading ? <LoadingState message="Memuat pilihan donatur dan barang..." /> : null}

        {error ? <ErrorState message={error} onRetry={() => void loadOptions()} /> : null}

        {noMasterData ? (
          <EmptyState
            icon="cube-outline"
            title="Data Master Belum Lengkap"
            message="Pastikan minimal satu barang logistik aktif tersedia di menu Master sebelum mencatat donasi."
          />
        ) : null}

        {!loading && !error && !noMasterData ? (
          <>
            {draftRestored ? (
              <DraftBanner
                onRemove={handleDiscardDraft}
                disabled={saving || aiLoading}
              />
            ) : null}

            <View style={styles.aiCard}>
              <View style={styles.aiHeader}>
                <Ionicons name="scan-outline" size={20} color={Colors.primary} />
                <View style={styles.aiHeaderText}>
                  <Text style={styles.aiTitle}>Pindai Nota Penerimaan (AI)</Text>
                  <Text style={styles.aiSubtitle}>
                    Foto surat jalan atau nota donatur untuk mengisi draf barang otomatis.
                  </Text>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Scan Foto Nota (AI)"
                disabled={saving || aiLoading}
                onPress={() => setCameraVisible(true)}
                style={({ pressed }) => [
                  styles.aiButton,
                  pressed && styles.pressed,
                  (saving || aiLoading) && styles.disabled,
                ]}>
                {aiLoading ? (
                  <>
                    <ActivityIndicator size="small" color={Colors.primary} />
                    <Text style={styles.aiButtonText}>Memindai Nota...</Text>
                  </>
                ) : (
                  <>
                    <Ionicons name="camera-outline" size={20} color={Colors.primary} />
                    <Text style={styles.aiButtonText}>
                      {notaFoto ? 'Pindai Ulang Nota (AI)' : 'Scan Foto Nota (AI)'}
                    </Text>
                  </>
                )}
              </Pressable>
              {notaFoto ? (
                <Text style={styles.aiFileHint} numberOfLines={1}>
                  Foto nota terlampir: {notaFoto.fileName}
                </Text>
              ) : null}
            </View>

            {aiDraftApplied ? (
              <View style={styles.aiBanner} accessibilityLiveRegion="polite">
                <Ionicons name="alert-circle-outline" size={18} color={Colors.onWarningContainer} />
                <Text style={styles.aiBannerText}>
                  Draf diisi AI — periksa kembali donatur, barang, dan jumlah sebelum menyimpan.
                </Text>
              </View>
            ) : null}

            <View style={styles.formCard}>
              <SelectField
                label="Donatur / Instansi Pengirim"
                placeholder="Pilih donatur"
                value={donaturId}
                options={donaturOptions}
                onSelect={(value) => {
                  setDonaturId(Number(value));
                  setAiSuggestedDonaturName(null);
                  setDonaturSuccessMessage(null);
                  if (formError) setFormError(null);
                }}
                searchable
                modalTitle="Pilih Donatur"
                searchPlaceholder="Cari nama donatur..."
                emptyMessage="Belum ada donatur aktif."
                disabled={saving || aiLoading || savingDonatur}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Tambah Donatur Baru"
                disabled={saving || aiLoading || savingDonatur}
                onPress={() => openAddDonaturModal()}
                style={({ pressed }) => [
                  styles.addDonaturButton,
                  pressed && styles.pressed,
                  (saving || aiLoading || savingDonatur) && styles.disabled,
                ]}>
                <Ionicons name="person-add-outline" size={18} color={Colors.primary} />
                <Text style={styles.addDonaturButtonText}>+ Tambah Donatur Baru</Text>
              </Pressable>
              {donaturSuccessMessage ? (
                <View style={styles.successBox} accessibilityLiveRegion="polite">
                  <Ionicons
                    name="checkmark-circle-outline"
                    size={18}
                    color={Colors.onSuccessContainer}
                  />
                  <Text style={styles.successText}>{donaturSuccessMessage}</Text>
                </View>
              ) : null}
              {aiSuggestedDonaturName ? (
                <View style={styles.suggestionBox} accessibilityLiveRegion="polite">
                  <View style={styles.suggestionHeader}>
                    <Ionicons
                      name="alert-circle-outline"
                      size={18}
                      color={Colors.statusSiaga}
                    />
                    <Text style={styles.suggestionText}>
                      {`Donatur dari nota belum terdaftar: "${aiSuggestedDonaturName}".`}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Daftarkan ${aiSuggestedDonaturName} sebagai Donatur Baru`}
                    disabled={saving || aiLoading || savingDonatur}
                    onPress={() => openAddDonaturModal(aiSuggestedDonaturName)}
                    style={({ pressed }) => [
                      styles.suggestionButton,
                      pressed && styles.pressed,
                      (saving || aiLoading || savingDonatur) && styles.disabled,
                    ]}>
                    <Text style={styles.suggestionButtonText}>
                      {`+ Daftarkan '${aiSuggestedDonaturName}' sebagai Donatur Baru`}
                    </Text>
                  </Pressable>
                </View>
              ) : null}
              <FormInput
                label="Catatan (Opsional)"
                value={catatan}
                onChangeText={(value) => {
                  setCatatan(value);
                  if (formError) setFormError(null);
                }}
                placeholder="Contoh: donasi tahap kedua dari dapur umum"
                multiline
                editable={!saving && !aiLoading}
              />
            </View>

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Daftar Barang Masuk</Text>
              <Text style={styles.sectionCount}>{items.length} Item</Text>
            </View>

            <View style={styles.itemsList}>
              {items.map((item, index) => {
                const barang = findBarang(item.barangId);
                return (
                  <View key={item.key} style={styles.itemCard}>
                    <View style={styles.itemHeader}>
                      <Text style={styles.itemTitle}>Barang {index + 1}</Text>
                      {items.length > 1 ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Hapus barang ${index + 1}`}
                          disabled={saving || aiLoading}
                          onPress={() => removeItem(item.key)}
                          style={({ pressed }) => [
                            styles.removeButton,
                            pressed && styles.pressed,
                          ]}>
                          <Ionicons name="trash-outline" size={18} color={Colors.danger} />
                          <Text style={styles.removeText}>Hapus</Text>
                        </Pressable>
                      ) : null}
                    </View>

                    <SelectField
                      label="Nama Barang"
                      placeholder="Pilih barang"
                      value={item.barangId}
                      options={barangOptions}
                      onSelect={(value) =>
                        updateItem(item.key, {
                          barangId: Number(value),
                          perluPilihManual: false,
                          aiHint: null,
                        })
                      }
                      searchable
                      modalTitle={`Pilih Barang #${index + 1}`}
                      searchPlaceholder="Cari nama barang..."
                      emptyMessage="Belum ada barang aktif."
                      disabled={saving || aiLoading}
                    />

                    {item.perluPilihManual && item.aiHint ? (
                      <Text style={styles.aiItemHint}>{item.aiHint}</Text>
                    ) : null}

                    <FormInput
                      label={`Jumlah (${barang?.satuan_dasar ?? 'satuan dasar'})`}
                      value={item.qty}
                      onChangeText={(value) => updateItem(item.key, { qty: value })}
                      placeholder="0"
                      keyboardType="decimal-pad"
                      editable={!saving && !aiLoading}
                      helper={
                        barang
                          ? `Masukkan kuantitas dalam satuan dasar ${barang.satuan_dasar}.`
                          : 'Pilih barang untuk melihat satuan dasar.'
                      }
                    />

                    {barang ? (
                      <KemasanHelper
                        key={`${item.key}-${barang.id}`}
                        namaKemasan={barang.nama_kemasan}
                        isiPerKemasan={barang.isi_per_kemasan}
                        satuanDasar={barang.satuan_dasar}
                        disabled={saving || aiLoading}
                        onApply={(qty) => updateItem(item.key, { qty })}
                      />
                    ) : null}
                  </View>
                );
              })}
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Tambah Barang"
              disabled={saving || aiLoading}
              onPress={addItem}
              style={({ pressed }) => [
                styles.addButton,
                pressed && styles.pressed,
                (saving || aiLoading) && styles.disabled,
              ]}>
              <Ionicons name="add-circle-outline" size={20} color={Colors.primary} />
              <Text style={styles.addButtonText}>Tambah Barang</Text>
            </Pressable>

            {formError ? (
              <View style={styles.errorBox} accessibilityLiveRegion="polite">
                <Ionicons name="alert-circle-outline" size={18} color={Colors.onDangerContainer} />
                <Text style={styles.errorText}>{formError}</Text>
              </View>
            ) : null}

            {idConflict ? (
              <View style={styles.conflictCard}>
                <Text style={styles.conflictText}>
                  ID transaksi ini sudah tercatat di server dengan isi yang berbeda. Buat ID
                  transaksi baru untuk mengirim ulang isi form saat ini.
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Buat Transaksi Baru"
                  disabled={saving || aiLoading}
                  onPress={handleResetTransactionId}
                  style={({ pressed }) => [
                    styles.resetButton,
                    pressed && styles.pressed,
                    (saving || aiLoading) && styles.disabled,
                  ]}>
                  <Ionicons name="refresh-outline" size={18} color={Colors.primary} />
                  <Text style={styles.resetButtonText}>Buat Transaksi Baru</Text>
                </Pressable>
              </View>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Simpan Donasi Masuk"
              disabled={saving || aiLoading}
              onPress={() => void handleSubmit()}
              style={({ pressed }) => [
                styles.submitButton,
                pressed && styles.pressed,
                (saving || aiLoading) && styles.disabled,
              ]}>
              {saving ? (
                <ActivityIndicator size="small" color={Colors.onPrimary} />
              ) : (
                <>
                  <Ionicons name="checkmark-circle-outline" size={20} color={Colors.onPrimary} />
                  <Text style={styles.submitText}>Simpan Donasi Masuk</Text>
                </>
              )}
            </Pressable>
          </>
        ) : null}
      </ScrollView>
      <KameraBuktiModal
        visible={cameraVisible}
        pengirimanId={0}
        title="Scan Foto Nota"
        caption="Arahkan kamera ke surat jalan atau nota donasi hingga tulisan terbaca jelas."
        fileNamePrefix="nota"
        permissionDescription="Izin kamera diperlukan untuk memindai foto nota donasi langsung tanpa akses galeri."
        onClose={() => setCameraVisible(false)}
        onCaptured={(foto) => {
          void handleNotaCaptured(foto);
        }}
      />

      <FormModal
        visible={donaturModalVisible}
        title="Tambah Donatur Cepat"
        onClose={closeAddDonaturModal}
        onSubmit={() => void handleSaveDonatur()}
        submitLabel="Simpan Donatur"
        submitting={savingDonatur}
        error={donaturFormError}>
        <FormInput
          label="Nama Donatur"
          value={newNamaDonatur}
          onChangeText={(value) => {
            setNewNamaDonatur(value);
            if (donaturFormError) setDonaturFormError(null);
          }}
          placeholder="Contoh: Komunitas Peduli Padang"
          editable={!savingDonatur}
          maxLength={120}
        />
        <View style={styles.tipeField}>
          <Text style={styles.tipeLabel}>Tipe Donatur</Text>
          <View style={styles.tipeRow}>
            {TIPE_OPTIONS.map((option) => {
              const isSelected = newTipeDonatur === option.value;
              return (
                <Pressable
                  key={option.value}
                  accessibilityRole="button"
                  accessibilityState={{
                    selected: isSelected,
                    disabled: savingDonatur,
                  }}
                  disabled={savingDonatur}
                  onPress={() => setNewTipeDonatur(option.value)}
                  style={({ pressed }) => [
                    styles.tipeChip,
                    isSelected && styles.tipeChipSelected,
                    pressed && styles.pressed,
                    savingDonatur && styles.disabled,
                  ]}>
                  <Text
                    style={[
                      styles.tipeChipText,
                      isSelected && styles.tipeChipTextSelected,
                    ]}>
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
        <FormInput
          label="Kontak (Opsional)"
          value={newKontakDonatur}
          onChangeText={setNewKontakDonatur}
          placeholder="Contoh: 0812xxxx, email, atau nama PIC"
          keyboardType="default"
          editable={!savingDonatur}
          maxLength={50}
          helper="Nomor HP, email, atau nama PIC donatur."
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
  formCard: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  addDonaturButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
  },
  addDonaturButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.primary,
  },
  successBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.successContainer,
  },
  successText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
    color: Colors.onSuccessContainer,
  },
  suggestionBox: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.statusSiaga,
    backgroundColor: Colors.warningContainer,
  },
  suggestionHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
  },
  suggestionText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
    color: Colors.onWarningContainer,
  },
  suggestionButton: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
  },
  suggestionButtonText: {
    textAlign: 'center',
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 20,
    color: Colors.primary,
  },
  tipeField: {
    gap: Spacing.xs,
  },
  tipeLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  tipeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  tipeChip: {
    minHeight: 48,
    paddingHorizontal: Spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  tipeChipSelected: {
    borderColor: Colors.primary,
    backgroundColor: Colors.primary,
  },
  tipeChipText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  tipeChipTextSelected: {
    color: Colors.onPrimary,
  },
  sectionHeader: {
    marginTop: Spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: Colors.text,
  },
  sectionCount: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  itemsList: {
    gap: Spacing.md,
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
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  itemTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.text,
  },
  removeButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.sm,
  },
  removeText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.danger,
  },
  addButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
  },
  addButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.primary,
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
  conflictCard: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  conflictText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  resetButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.primaryContainer,
  },
  resetButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.primary,
  },
  submitButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  submitText: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.onPrimary,
  },
  pressed: {
    opacity: 0.85,
  },
  aiCard: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  aiHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
  },
  aiHeaderText: {
    flex: 1,
    gap: 2,
  },
  aiTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  aiSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  aiButton: {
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
  aiButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
  },
  aiFileHint: {
    fontSize: 12,
    color: Colors.textSecondary,
  },
  aiBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.warningContainer,
    borderWidth: 1,
    borderColor: Colors.statusSiaga,
  },
  aiBannerText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
    color: Colors.onWarningContainer,
  },
  aiItemHint: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    color: Colors.statusSiaga,
  },
  disabled: {
    opacity: 0.6,
  },
});
