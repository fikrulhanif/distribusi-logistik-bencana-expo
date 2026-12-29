import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, type Href } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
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
import { FormInput } from '@/components/ui/FormInput';
import { SelectField, type SelectOption } from '@/components/ui/SelectField';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { BarangLogistik } from '@/types/admin';
import { formatQuantity, parseDecimalInput } from '@/utils/format';
import { getHeaderSubtitle } from '@/utils/user';

interface PenyesuaianResponse {
  barang_id: number;
  stok_gudang: number;
  stok_dalam_perjalanan: number;
  delta_qty: number;
  catatan: string;
  log_mutasi_id: number;
  created_at: string;
}

export function PenyesuaianStokScreen() {
  const { user } = useAuth();
  const [barangList, setBarangList] = useState<BarangLogistik[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [barangId, setBarangId] = useState<number | null>(null);
  const [direction, setDirection] = useState<'tambah' | 'kurang'>('kurang');
  const [deltaInput, setDeltaInput] = useState('');
  const [catatan, setCatatan] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadBarang = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await api.get<BarangLogistik[]>('/barang');
      setBarangList(data);
      setError(null);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Gagal memuat data barang.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadBarang();
    }, [loadBarang])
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

  const selectedBarang =
    barangId === null ? null : barangList.find((item) => item.id === barangId) ?? null;
  const parsedDelta = deltaInput.trim() ? parseDecimalInput(deltaInput, 2) : null;
  const signedDelta =
    parsedDelta && parsedDelta.value !== null && parsedDelta.value > 0
      ? direction === 'kurang'
        ? -parsedDelta.value
        : parsedDelta.value
      : null;
  const previewStok =
    selectedBarang && signedDelta !== null
      ? selectedBarang.stok_gudang + signedDelta
      : null;

  const handleSubmit = async () => {
    if (saving) return;
    if (!selectedBarang) {
      setFormError('Pilih barang yang akan disesuaikan stoknya.');
      return;
    }
    if (!deltaInput.trim()) {
      setFormError('Isi perubahan jumlah stok.');
      return;
    }
    const delta = parseDecimalInput(deltaInput, 2);
    if (delta.error || delta.value === null) {
      setFormError(delta.error ?? 'Format perubahan stok tidak valid.');
      return;
    }
    if (delta.value <= 0) {
      setFormError('Jumlah perubahan stok harus lebih dari 0.');
      return;
    }
    const deltaSigned = direction === 'kurang' ? -delta.value : delta.value;
    if (selectedBarang.stok_gudang + deltaSigned < 0) {
      setFormError(
        `Stok gudang tidak boleh negatif. Stok saat ini ${formatQuantity(
          selectedBarang.stok_gudang
        )} ${selectedBarang.satuan_dasar}.`
      );
      return;
    }
    if (!catatan.trim()) {
      setFormError('Catatan penyesuaian wajib diisi.');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const { data } = await api.post<PenyesuaianResponse>('/stok/penyesuaian', {
        barang_id: selectedBarang.id,
        delta_qty: deltaSigned,
        catatan: catatan.trim(),
      });

      setBarangList((current) =>
        current.map((item) =>
          item.id === data.barang_id
            ? {
                ...item,
                stok_gudang: data.stok_gudang,
                stok_dalam_perjalanan: data.stok_dalam_perjalanan,
              }
            : item
        )
      );
      setBarangId(null);
      setDirection('kurang');
      setDeltaInput('');
      setCatatan('');
      setSaving(false);

      Alert.alert(
        'Penyesuaian Tersimpan',
        `Stok gudang ${selectedBarang.nama_barang} kini ${formatQuantity(
          data.stok_gudang
        )} ${selectedBarang.satuan_dasar}.`
      );
    } catch (err) {
      setFormError(getApiErrorMessage(err, 'Gagal menyimpan penyesuaian stok.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled">
        <BackLink fallbackHref={'/beranda' as Href} />
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Penyesuaian Stok</Text>
          <Text style={styles.subtitle}>
            Koreksi saldo stok gudang dengan catatan audit yang jelas.
          </Text>
        </View>

        {loading ? <LoadingState message="Memuat data barang..." /> : null}

        {error ? <ErrorState message={error} onRetry={() => void loadBarang()} /> : null}

        {!loading && !error && barangList.length === 0 ? (
          <EmptyState
            icon="cube-outline"
            title="Belum Ada Barang Aktif"
            message="Tambahkan barang logistik di menu Master sebelum melakukan penyesuaian stok."
          />
        ) : null}

        {!loading && !error && barangList.length > 0 ? (
          <>
            <View style={styles.formCard}>
              <SelectField
                label="Barang"
                placeholder="Pilih barang"
                value={barangId}
                options={barangOptions}
                onSelect={(value) => {
                  setBarangId(Number(value));
                  if (formError) setFormError(null);
                }}
                searchable
                modalTitle="Pilih Barang"
                searchPlaceholder="Cari nama barang..."
                emptyMessage="Belum ada barang aktif."
                disabled={saving}
              />

              {selectedBarang ? (
                <View style={styles.stockCard}>
                  <View style={styles.stockRow}>
                    <Text style={styles.stockLabel}>Stok gudang saat ini</Text>
                    <Text style={styles.stockValue}>
                      {formatQuantity(selectedBarang.stok_gudang)}{' '}
                      {selectedBarang.satuan_dasar}
                    </Text>
                  </View>
                  <View style={styles.stockRow}>
                    <Text style={styles.stockLabel}>Stok dalam perjalanan</Text>
                    <Text style={styles.stockValue}>
                      {formatQuantity(selectedBarang.stok_dalam_perjalanan)}{' '}
                      {selectedBarang.satuan_dasar}
                    </Text>
                  </View>
                  <View style={styles.stockRow}>
                    <Text style={styles.stockLabel}>Batas minimum alert</Text>
                    <Text style={styles.stockValue}>
                      {formatQuantity(selectedBarang.min_stok_alert)}{' '}
                      {selectedBarang.satuan_dasar}
                    </Text>
                  </View>
                  {previewStok !== null && signedDelta !== null ? (
                    <View style={styles.previewBox}>
                      <Text style={styles.previewLabel}>Stok setelah penyesuaian</Text>
                      <Text
                        style={[
                          styles.previewValue,
                          previewStok < 0 && { color: Colors.danger },
                        ]}>
                        {formatQuantity(previewStok)} {selectedBarang.satuan_dasar}
                      </Text>
                    </View>
                  ) : null}
                </View>
              ) : null}

              <View style={styles.directionField}>
                <Text style={styles.directionLabel}>Arah Perubahan</Text>
                <View style={styles.directionRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Kurangi Stok"
                    accessibilityState={{ selected: direction === 'kurang' }}
                    disabled={saving}
                    onPress={() => {
                      setDirection('kurang');
                      if (formError) setFormError(null);
                    }}
                    style={({ pressed }) => [
                      styles.directionButton,
                      direction === 'kurang' && styles.directionButtonDanger,
                      pressed && styles.pressed,
                    ]}>
                    <Ionicons
                      name="remove-circle-outline"
                      size={18}
                      color={direction === 'kurang' ? Colors.onPrimary : Colors.danger}
                    />
                    <Text
                      style={[
                        styles.directionButtonText,
                        direction === 'kurang' && styles.directionTextActive,
                        direction !== 'kurang' && { color: Colors.danger },
                      ]}>
                      Kurangi Stok
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Tambah Stok"
                    accessibilityState={{ selected: direction === 'tambah' }}
                    disabled={saving}
                    onPress={() => {
                      setDirection('tambah');
                      if (formError) setFormError(null);
                    }}
                    style={({ pressed }) => [
                      styles.directionButton,
                      direction === 'tambah' && styles.directionButtonPrimary,
                      pressed && styles.pressed,
                    ]}>
                    <Ionicons
                      name="add-circle-outline"
                      size={18}
                      color={direction === 'tambah' ? Colors.onPrimary : Colors.primary}
                    />
                    <Text
                      style={[
                        styles.directionButtonText,
                        direction === 'tambah' && styles.directionTextActive,
                        direction !== 'tambah' && { color: Colors.primary },
                      ]}>
                      Tambah Stok
                    </Text>
                  </Pressable>
                </View>
              </View>

              <FormInput
                label="Jumlah Perubahan"
                value={deltaInput}
                onChangeText={(value) => {
                  setDeltaInput(value);
                  if (formError) setFormError(null);
                }}
                placeholder="Contoh: 25"
                keyboardType="decimal-pad"
                editable={!saving}
                helper={
                  selectedBarang
                    ? `Masukkan angka positif. Stok akan ${
                        direction === 'kurang' ? 'dikurangi' : 'ditambah'
                      }, dalam satuan ${selectedBarang.satuan_dasar}.`
                    : `Masukkan angka positif untuk ${
                        direction === 'kurang' ? 'mengurangi' : 'menambah'
                      } stok.`
                }
              />

              <FormInput
                label="Catatan Penyesuaian"
                value={catatan}
                onChangeText={(value) => {
                  setCatatan(value);
                  if (formError) setFormError(null);
                }}
                placeholder="Contoh: koreksi salah input nota #12"
                multiline
                editable={!saving}
              />
            </View>

            {formError ? (
              <View style={styles.errorBox} accessibilityLiveRegion="polite">
                <Ionicons name="alert-circle-outline" size={18} color={Colors.onDangerContainer} />
                <Text style={styles.errorText}>{formError}</Text>
              </View>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Simpan Penyesuaian Stok"
              disabled={saving}
              onPress={() => void handleSubmit()}
              style={({ pressed }) => [
                styles.submitButton,
                pressed && styles.pressed,
                saving && styles.disabled,
              ]}>
              {saving ? (
                <ActivityIndicator size="small" color={Colors.onPrimary} />
              ) : (
                <>
                  <Ionicons name="save-outline" size={20} color={Colors.onPrimary} />
                  <Text style={styles.submitText}>Simpan Penyesuaian</Text>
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
  stockCard: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  stockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  stockLabel: {
    flex: 1,
    fontSize: 13,
    color: Colors.textSecondary,
  },
  stockValue: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  previewBox: {
    marginTop: Spacing.xs,
    paddingTop: Spacing.sm,
    borderTopWidth: 1,
    borderTopColor: Colors.outlineVariant,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  previewLabel: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  previewValue: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.primary,
    fontVariant: ['tabular-nums'],
  },
  directionField: {
    gap: Spacing.xs,
  },
  directionLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  directionRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  directionButton: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  directionButtonDanger: {
    borderColor: Colors.danger,
    backgroundColor: Colors.danger,
  },
  directionButtonPrimary: {
    borderColor: Colors.primary,
    backgroundColor: Colors.primary,
  },
  directionButtonText: {
    fontSize: 13,
    fontWeight: '600',
  },
  directionTextActive: {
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
  disabled: {
    opacity: 0.6,
  },
});
