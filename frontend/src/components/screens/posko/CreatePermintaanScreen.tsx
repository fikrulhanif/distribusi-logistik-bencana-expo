import { Ionicons } from '@expo/vector-icons';
import { isAxiosError } from 'axios';
import { randomUUID } from 'expo-crypto';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { alertAiFallback, requestParseMessage } from '@/api/ai';
import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { BackLink } from '@/components/ui/BackLink';
import { DraftBanner } from '@/components/ui/DraftBanner';
import { FormInput } from '@/components/ui/FormInput';
import { KemasanHelper } from '@/components/ui/KemasanHelper';
import { SelectField, type SelectOption } from '@/components/ui/SelectField';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { BarangLogistik } from '@/types/admin';
import { clearDraft, loadDraft, saveDraft } from '@/utils/draftStorage';
import { formatQuantity, parseDecimalInput } from '@/utils/format';
import { getHeaderSubtitle } from '@/utils/user';

interface DraftItem {
  key: string;
  barangId: number | null;
  qty: string;
  aiHint?: string | null;
  perluPilihManual?: boolean;
}

const TAG_PRESETS = ['Air Bersih', 'Pangan', 'Kesehatan', 'Sanitasi', 'Hunian'];
const PERMINTAAN_DRAFT_KEY = 'create-permintaan';

interface PermintaanFormDraft {
  catatanLapangan: string;
  tagUrgensi: string[];
  items: DraftItem[];
}

function createDraftItem(): DraftItem {
  return { key: randomUUID(), barangId: null, qty: '' };
}

function isPermintaanDraftMeaningful(draft: PermintaanFormDraft): boolean {
  return (
    draft.catatanLapangan.trim() !== '' ||
    draft.tagUrgensi.length > 0 ||
    draft.items.some(
      (item) =>
        item.barangId !== null || item.qty.trim() !== '' || Boolean(item.aiHint)
    )
  );
}

function parsePermintaanDraft(raw: unknown): PermintaanFormDraft | null {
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

  const tagUrgensi = Array.isArray(record.tagUrgensi)
    ? record.tagUrgensi.filter(
        (tag): tag is string => typeof tag === 'string' && tag.trim().length > 0
      )
    : [];

  return {
    catatanLapangan:
      typeof record.catatanLapangan === 'string' ? record.catatanLapangan : '',
    tagUrgensi: Array.from(new Set(tagUrgensi)),
    items: items.length > 0 ? items : [createDraftItem()],
  };
}

export function CreatePermintaanScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const poskoId = user?.role === 'posko' ? user.posko_id : null;

  const hasLoadedRef = useRef(false);

  const [barangList, setBarangList] = useState<BarangLogistik[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [clientRequestId, setClientRequestId] = useState(() => randomUUID());
  const [catatan, setCatatan] = useState('');
  const [tagUrgensi, setTagUrgensi] = useState<string[]>([]);
  const [customTag, setCustomTag] = useState('');
  const [items, setItems] = useState<DraftItem[]>(() => [createDraftItem()]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [idConflict, setIdConflict] = useState(false);

  const [aiExpanded, setAiExpanded] = useState(true);
  const [aiMessageText, setAiMessageText] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiDraftApplied, setAiDraftApplied] = useState(false);

  const [draftHydrated, setDraftHydrated] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const saved = parsePermintaanDraft(
        await loadDraft<unknown>(PERMINTAAN_DRAFT_KEY)
      );
      if (cancelled) return;
      if (saved && isPermintaanDraftMeaningful(saved)) {
        setCatatan(saved.catatanLapangan);
        setTagUrgensi(saved.tagUrgensi);
        setItems(saved.items);
        setDraftRestored(true);
      }
      setDraftHydrated(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!draftHydrated) return;
    const payload: PermintaanFormDraft = {
      catatanLapangan: catatan,
      tagUrgensi,
      items,
    };
    const timer = setTimeout(() => {
      if (isPermintaanDraftMeaningful(payload)) {
        void saveDraft(PERMINTAAN_DRAFT_KEY, payload);
      } else {
        void clearDraft(PERMINTAAN_DRAFT_KEY);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [draftHydrated, catatan, tagUrgensi, items]);

  const handleDiscardDraft = () => {
    setCatatan('');
    setTagUrgensi([]);
    setCustomTag('');
    setItems([createDraftItem()]);
    setAiDraftApplied(false);
    setFormError(null);
    setDraftRestored(false);
    void clearDraft(PERMINTAAN_DRAFT_KEY);
  };

  const loadOptions = useCallback(async (showLoader: boolean) => {
    if (showLoader) setLoading(true);
    try {
      const { data } = await api.get<BarangLogistik[]>('/barang');
      setBarangList(data);
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      setError(getApiErrorMessage(err, 'Gagal memuat data barang logistik.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadOptions(!hasLoadedRef.current);
    }, [loadOptions])
  );

  const barangOptions = useMemo<SelectOption[]>(
    () =>
      barangList.map((barang) => ({
        value: barang.id,
        label: `${barang.nama_barang} (${barang.satuan_dasar})`,
        description: barang.is_pokok ? 'Barang pokok' : 'Barang pendukung',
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

  const toggleTag = (tag: string) => {
    setTagUrgensi((current) =>
      current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag]
    );
    if (formError) setFormError(null);
  };

  const addCustomTag = () => {
    const cleaned = customTag.trim();
    if (!cleaned) return;
    const existingTag = [...TAG_PRESETS, ...tagUrgensi].find(
      (tag) => tag.toLowerCase() === cleaned.toLowerCase()
    );
    const tagToAdd = existingTag ?? cleaned;
    if (!tagUrgensi.some((tag) => tag.toLowerCase() === tagToAdd.toLowerCase())) {
      setTagUrgensi((current) => [...current, tagToAdd]);
    }
    setCustomTag('');
    if (formError) setFormError(null);
  };

  const allTagOptions = useMemo(
    () => Array.from(new Set([...TAG_PRESETS, ...tagUrgensi])),
    [tagUrgensi]
  );

  const resetForm = () => {
    setClientRequestId(randomUUID());
    setCatatan('');
    setTagUrgensi([]);
    setCustomTag('');
    setItems([createDraftItem()]);
    setAiMessageText('');
    setAiDraftApplied(false);
    setIdConflict(false);
    setFormError(null);
  };

  const handleExtractAi = async () => {
    if (aiLoading || saving) return;
    const cleaned = aiMessageText.trim();
    if (!cleaned) {
      Alert.alert(
        'Pesan Kosong',
        'Tempel isi pesan darurat terlebih dahulu sebelum mengekstrak draf.'
      );
      return;
    }
    setAiLoading(true);
    setFormError(null);
    try {
      const result = await requestParseMessage(cleaned);
      if (result.catatan_lapangan) {
        setCatatan(result.catatan_lapangan);
      }
      if (result.tag_urgensi.length > 0) {
        setTagUrgensi((current) => {
          const merged = [...current];
          for (const rawTag of result.tag_urgensi) {
            const cleanedTag = rawTag.trim();
            if (!cleanedTag) continue;
            const matchedPreset = TAG_PRESETS.find(
              (preset) => preset.toLowerCase() === cleanedTag.toLowerCase()
            );
            const normalizedTag = matchedPreset ?? cleanedTag;
            if (
              !merged.some(
                (item) => item.toLowerCase() === normalizedTag.toLowerCase()
              )
            ) {
              merged.push(normalizedTag);
            }
          }
          return merged;
        });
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
      }
      setAiDraftApplied(true);
    } catch (err) {
      alertAiFallback('Ekstraksi AI Tidak Tersedia', err);
    } finally {
      setAiLoading(false);
    }
  };

  const handleSubmit = async () => {
    if (saving || aiLoading) return;
    if (poskoId == null) {
      setFormError('Akun Anda belum terhubung ke posko.');
      return;
    }
    if (items.length === 0) {
      setFormError('Tambahkan minimal satu barang yang diminta.');
      return;
    }

    const parsedItems: { barang_id: number; qty_minta: number }[] = [];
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
      parsedItems.push({ barang_id: item.barangId, qty_minta: parsedQty.value });
    }

    setSaving(true);
    setFormError(null);
    try {
      await api.post('/permintaan-posko', {
        client_request_id: clientRequestId,
        catatan_lapangan: catatan.trim() || null,
        tag_urgensi: tagUrgensi.length > 0 ? tagUrgensi : null,
        items: parsedItems,
      });

      await clearDraft(PERMINTAAN_DRAFT_KEY);
      setDraftRestored(false);
      resetForm();
      setSaving(false);

      Alert.alert(
        'Permintaan Terkirim',
        'Permintaan bantuan sudah dikirim dan menunggu keputusan admin gudang.',
        [
          {
            text: 'Lihat Daftar Permintaan',
            onPress: () => router.replace('/permintaan' as Href),
          },
        ]
      );
    } catch (err) {
      setIdConflict(isAxiosError(err) && err.response?.status === 409);
      setFormError(getApiErrorMessage(err, 'Gagal mengirim permintaan bantuan.'));
    } finally {
      setSaving(false);
    }
  };

  const handleResetTransactionId = () => {
    Alert.alert(
      'Buat Permintaan Baru',
      'ID permintaan lama sudah tercatat di server dengan isi yang berbeda. Buat ID transaksi baru agar isi form saat ini dapat dikirim ulang?',
      [
        { text: 'Batal', style: 'cancel' },
        {
          text: 'Buat Permintaan Baru',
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
        <BackLink fallbackHref={'/permintaan' as Href} />
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Ajukan Permintaan Bantuan</Text>
          <Text style={styles.subtitle}>
            Isi daftar kebutuhan logistik posko untuk diajukan ke admin gudang.
          </Text>
        </View>

        {poskoId == null ? (
          <EmptyState
            icon="home-outline"
            title="Akun Belum Terhubung ke Posko"
            message="Hubungi Admin Gudang untuk menautkan akun koordinator dengan data posko sebelum mengajukan permintaan."
          />
        ) : null}

        {poskoId != null && loading ? (
          <LoadingState message="Memuat pilihan barang logistik..." />
        ) : null}

        {poskoId != null && !loading && error ? (
          <ErrorState message={error} onRetry={() => void loadOptions(true)} />
        ) : null}

        {poskoId != null && noMasterData ? (
          <EmptyState
            icon="cube-outline"
            title="Data Barang Belum Tersedia"
            message="Belum ada barang logistik aktif yang dapat diminta. Hubungi Admin Gudang untuk melengkapi master barang."
          />
        ) : null}

        {poskoId != null && !loading && !error && !noMasterData ? (
          <>
            {draftRestored ? (
              <DraftBanner
                onRemove={handleDiscardDraft}
                disabled={saving || aiLoading}
              />
            ) : null}

            <View style={styles.aiCard}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Toggle Ekstrak dari Pesan WhatsApp (AI)"
                onPress={() => setAiExpanded((current) => !current)}
                style={styles.aiToggleRow}>
                <View style={styles.aiTitleRow}>
                  <Ionicons name="sparkles-outline" size={20} color={Colors.primary} />
                  <Text style={styles.aiTitle}>Ekstrak dari Pesan WhatsApp (AI)</Text>
                </View>
                <Ionicons
                  name={aiExpanded ? 'chevron-up' : 'chevron-down'}
                  size={20}
                  color={Colors.textSecondary}
                />
              </Pressable>

              {aiExpanded ? (
                <View style={styles.aiBody}>
                  <FormInput
                    label="Tempel Pesan Darurat"
                    value={aiMessageText}
                    onChangeText={setAiMessageText}
                    placeholder="Contoh: Pengungsi bertambah, butuh 100 kg beras, 120 liter air mineral..."
                    multiline
                    maxLength={2000}
                    editable={!saving && !aiLoading}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Ekstrak Draf AI"
                    disabled={saving || aiLoading}
                    onPress={() => void handleExtractAi()}
                    style={({ pressed }) => [
                      styles.aiButton,
                      pressed && styles.pressed,
                      (saving || aiLoading) && styles.disabled,
                    ]}>
                    {aiLoading ? (
                      <>
                        <ActivityIndicator size="small" color={Colors.primary} />
                        <Text style={styles.aiButtonText}>Mengekstrak Draf...</Text>
                      </>
                    ) : (
                      <>
                        <Ionicons name="sparkles-outline" size={18} color={Colors.primary} />
                        <Text style={styles.aiButtonText}>Ekstrak Draf AI</Text>
                      </>
                    )}
                  </Pressable>
                </View>
              ) : null}
            </View>

            {aiDraftApplied ? (
              <View style={styles.aiBanner} accessibilityLiveRegion="polite">
                <Ionicons name="alert-circle-outline" size={18} color={Colors.onWarningContainer} />
                <Text style={styles.aiBannerText}>
                  Draf diisi AI — periksa kembali sebelum mengirim.
                </Text>
              </View>
            ) : null}

            <View style={styles.formCard}>
              <FormInput
                label="Catatan Lapangan (Opsional)"
                value={catatan}
                onChangeText={(value) => {
                  setCatatan(value);
                  if (formError) setFormError(null);
                }}
                placeholder="Contoh: akses jalan terputus, pengungsi bertambah 40 orang"
                multiline
                editable={!saving && !aiLoading}
              />

              <View style={styles.tagSection}>
                <Text style={styles.fieldLabel}>Tag Urgensi (Opsional)</Text>
                <View style={styles.tagRow}>
                  {allTagOptions.map((tag) => {
                    const selected = tagUrgensi.includes(tag);
                    return (
                      <Pressable
                        key={tag}
                        accessibilityRole="button"
                        accessibilityLabel={`Tag ${tag}`}
                        accessibilityState={{ selected }}
                        disabled={saving || aiLoading}
                        onPress={() => toggleTag(tag)}
                        style={({ pressed }) => [
                          styles.tagChip,
                          selected && styles.tagChipSelected,
                          pressed && styles.pressed,
                        ]}>
                        {selected ? (
                          <Ionicons
                            name="checkmark"
                            size={14}
                            color={Colors.onPrimary}
                          />
                        ) : null}
                        <Text style={[styles.tagText, selected && styles.tagTextSelected]}>
                          {tag}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <View style={styles.inlineTagRow}>
                  <View style={styles.inlineTagInput}>
                    <FormInput
                      label="Tambah Tag Lain"
                      value={customTag}
                      onChangeText={setCustomTag}
                      placeholder="Contoh: Bayi"
                      editable={!saving && !aiLoading}
                      onSubmitEditing={addCustomTag}
                      returnKeyType="done"
                    />
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Tambah Tag Urgensi"
                    disabled={saving || aiLoading || !customTag.trim()}
                    onPress={addCustomTag}
                    style={({ pressed }) => [
                      styles.addTagButton,
                      pressed && styles.pressed,
                      (saving || aiLoading || !customTag.trim()) && styles.disabled,
                    ]}>
                    <Ionicons name="add" size={20} color={Colors.primary} />
                    <Text style={styles.addTagText}>Tambah</Text>
                  </Pressable>
                </View>
              </View>
            </View>

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Daftar Barang Diminta</Text>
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
                      label={`Jumlah Diminta (${barang?.satuan_dasar ?? 'satuan dasar'})`}
                      value={item.qty}
                      onChangeText={(value) => updateItem(item.key, { qty: value })}
                      placeholder="0"
                      keyboardType="decimal-pad"
                      editable={!saving && !aiLoading}
                      helper={
                        barang
                          ? `Masukkan jumlah kebutuhan dalam satuan dasar ${barang.satuan_dasar}. Stok gudang saat ini ${formatQuantity(
                              barang.stok_gudang
                            )} ${barang.satuan_dasar}.`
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
                  accessibilityLabel="Buat Permintaan Baru"
                  disabled={saving || aiLoading}
                  onPress={handleResetTransactionId}
                  style={({ pressed }) => [
                    styles.resetButton,
                    pressed && styles.pressed,
                    (saving || aiLoading) && styles.disabled,
                  ]}>
                  <Ionicons name="refresh-outline" size={18} color={Colors.primary} />
                  <Text style={styles.resetButtonText}>Buat Permintaan Baru</Text>
                </Pressable>
              </View>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Kirim Permintaan"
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
                  <Ionicons name="send-outline" size={20} color={Colors.onPrimary} />
                  <Text style={styles.submitText}>Kirim Permintaan</Text>
                </>
              )}
            </Pressable>
          </>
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
  formCard: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  tagSection: {
    gap: Spacing.sm,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  tagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  tagChip: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  tagChipSelected: {
    borderColor: Colors.primary,
    backgroundColor: Colors.primary,
  },
  tagText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  tagTextSelected: {
    color: Colors.onPrimary,
  },
  inlineTagRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: Spacing.sm,
  },
  inlineTagInput: {
    flex: 1,
  },
  addTagButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.primaryContainer,
  },
  addTagText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.primary,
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
    gap: Spacing.sm,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  aiToggleRow: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  aiTitleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  aiTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  aiBody: {
    gap: Spacing.md,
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
