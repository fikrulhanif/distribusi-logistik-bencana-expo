import { Ionicons } from '@expo/vector-icons';
import { randomUUID } from 'expo-crypto';
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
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
import { FormInput } from '@/components/ui/FormInput';
import { FormModal } from '@/components/ui/FormModal';
import { SelectField, type SelectOption } from '@/components/ui/SelectField';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { BarangLogistik, Posko } from '@/types/admin';
import type { StokPoskoItem } from '@/types/posko';
import {
  formatQuantity,
  formatScore,
  formatTimeWib,
  parseDecimalInput,
} from '@/utils/format';
import { getUrgencyColor, getUrgencyMeta } from '@/utils/posko';
import { getHeaderSubtitle } from '@/utils/user';

interface StokDraftRow {
  key: string;
  barangId: number | null;
  qty: string;
}

interface BarangInfo {
  nama_barang: string;
  satuan_dasar: string;
}

function createDraftRow(): StokDraftRow {
  return { key: randomUUID(), barangId: null, qty: '' };
}

function formatInputNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(value).replace('.', ',');
}

export function PoskoDashboardScreen() {
  const { user } = useAuth();
  const poskoId = user?.role === 'posko' ? user.posko_id : null;
  const hasLoadedRef = useRef(false);

  const [posko, setPosko] = useState<Posko | null>(null);
  const [stokList, setStokList] = useState<StokPoskoItem[]>([]);
  const [barangList, setBarangList] = useState<BarangLogistik[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [modalVisible, setModalVisible] = useState(false);
  const [jmlPengungsiInput, setJmlPengungsiInput] = useState('');
  const [catatanKondisi, setCatatanKondisi] = useState('');
  const [stokDraft, setStokDraft] = useState<StokDraftRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadData = useCallback(
    async (showLoader: boolean) => {
      if (poskoId == null) {
        setLoading(false);
        setRefreshing(false);
        return;
      }
      if (showLoader) setLoading(true);
      try {
        const [poskoRes, stokRes, barangRes] = await Promise.all([
          api.get<Posko[]>('/posko'),
          api.get<StokPoskoItem[]>(`/posko/${poskoId}/stok`),
          api.get<BarangLogistik[]>('/barang'),
        ]);
        const ownPosko = poskoRes.data.find((item) => item.id === poskoId) ?? null;
        if (!ownPosko) {
          setError('Data posko untuk akun ini tidak ditemukan.');
          setPosko(null);
        } else {
          setPosko(ownPosko);
          setError(null);
        }
        setStokList(stokRes.data);
        setBarangList(barangRes.data);
        hasLoadedRef.current = true;
      } catch (err) {
        setError(getApiErrorMessage(err, 'Gagal memuat data posko dan sisa stok.'));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [poskoId]
  );

  useFocusEffect(
    useCallback(() => {
      void loadData(!hasLoadedRef.current);
    }, [loadData])
  );

  const handleRefresh = () => {
    setRefreshing(true);
    void loadData(false);
  };

  const findBarangInfo = (barangId: number | null): BarangInfo | null => {
    if (barangId == null) return null;
    const fromBarang = barangList.find((item) => item.id === barangId);
    if (fromBarang) {
      return { nama_barang: fromBarang.nama_barang, satuan_dasar: fromBarang.satuan_dasar };
    }
    const fromStok = stokList.find((item) => item.barang_id === barangId);
    if (fromStok) {
      return { nama_barang: fromStok.nama_barang, satuan_dasar: fromStok.satuan_dasar };
    }
    return null;
  };

  const openUpdateModal = () => {
    if (!posko) return;
    const activeBarangIds = new Set(barangList.map((barang) => barang.id));
    setJmlPengungsiInput(String(posko.jml_pengungsi));
    setCatatanKondisi('');
    setStokDraft(
      stokList
        .filter((item) => activeBarangIds.has(item.barang_id))
        .map((item) => ({
          key: `stok-${item.barang_id}`,
          barangId: item.barang_id,
          qty: formatInputNumber(item.sisa_stok),
        }))
    );
    setFormError(null);
    setModalVisible(true);
  };

  const closeUpdateModal = () => {
    if (saving) return;
    setModalVisible(false);
    setFormError(null);
  };

  const updateDraftRow = (key: string, patch: Partial<StokDraftRow>) => {
    setStokDraft((current) =>
      current.map((row) => (row.key === key ? { ...row, ...patch } : row))
    );
    if (formError) setFormError(null);
  };

  const addDraftRow = () => {
    setStokDraft((current) => [...current, createDraftRow()]);
  };

  const removeDraftRow = (key: string) => {
    setStokDraft((current) => current.filter((row) => row.key !== key));
  };

  const handleSubmitLaporan = async () => {
    if (saving || poskoId == null) return;

    const jmlTrim = jmlPengungsiInput.trim();
    if (!/^\d+$/.test(jmlTrim)) {
      setFormError('Jumlah pengungsi wajib berupa bilangan bulat 0 atau lebih.');
      return;
    }
    const jmlPengungsi = Number(jmlTrim);

    const parsedStok: { barang_id: number; sisa_stok: number }[] = [];
    const seenBarang = new Set<number>();
    for (let index = 0; index < stokDraft.length; index += 1) {
      const row = stokDraft[index];
      if (row.barangId == null) {
        setFormError(`Pilih barang pada baris ${index + 1}.`);
        return;
      }
      if (seenBarang.has(row.barangId)) {
        setFormError('Barang yang sama tidak boleh dicatat lebih dari sekali.');
        return;
      }
      const parsedQty = parseDecimalInput(row.qty, 2);
      if (parsedQty.error || parsedQty.value === null) {
        setFormError(`Sisa stok pada baris ${index + 1} tidak valid.`);
        return;
      }
      if (parsedQty.value < 0) {
        setFormError(`Sisa stok pada baris ${index + 1} tidak boleh negatif.`);
        return;
      }
      seenBarang.add(row.barangId);
      parsedStok.push({ barang_id: row.barangId, sisa_stok: parsedQty.value });
    }

    setSaving(true);
    setFormError(null);
    try {
      await api.post(`/posko/${poskoId}/laporan-kondisi`, {
        jml_pengungsi: jmlPengungsi,
        catatan_kondisi: catatanKondisi.trim() || null,
        sisa_stok: parsedStok,
      });
      setModalVisible(false);
      await loadData(false);
      Alert.alert(
        'Laporan Tersimpan',
        'Kondisi posko dan sisa stok harian berhasil diperbarui.'
      );
    } catch (err) {
      setFormError(getApiErrorMessage(err, 'Gagal menyimpan laporan kondisi posko.'));
    } finally {
      setSaving(false);
    }
  };

  const urgency = getUrgencyMeta(posko?.status_urgensi);
  const urgencyColor = getUrgencyColor(posko?.status_urgensi);
  const occupancy =
    posko && posko.kapasitas_jiwa > 0
      ? Math.round((posko.jml_pengungsi / posko.kapasitas_jiwa) * 100)
      : 0;
  const latestStokUpdate = stokList.reduce<string | null>((latest, item) => {
    if (!latest) return item.updated_at;
    return new Date(item.updated_at).getTime() > new Date(latest).getTime()
      ? item.updated_at
      : latest;
  }, null);

  const barangOptions: SelectOption[] = barangList.map((barang) => ({
    value: barang.id,
    label: `${barang.nama_barang} (${barang.satuan_dasar})`,
    description: barang.is_pokok ? 'Barang pokok' : undefined,
  }));

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={posko?.nama_posko ?? getHeaderSubtitle(user)} />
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
          <Text style={styles.title}>{posko?.nama_posko ?? 'Posko Saya'}</Text>
          <Text style={styles.subtitle}>
            {posko
              ? `Koordinator: ${user?.nama ?? '-'} · ${posko.alamat}`
              : 'Pantau kondisi posko dan sisa stok harian.'}
          </Text>
        </View>

        {poskoId == null ? (
          <EmptyState
            icon="home-outline"
            title="Akun Belum Terhubung ke Posko"
            message="Hubungi Admin Gudang untuk menautkan akun koordinator dengan data posko."
          />
        ) : null}

        {poskoId != null && loading && !posko ? (
          <LoadingState message="Memuat data posko..." />
        ) : null}

        {poskoId != null && error && !posko ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {poskoId != null && posko ? (
          <>
            {error ? <ErrorState message={error} onRetry={() => void loadData(true)} /> : null}

            <View style={styles.statusCard}>
              <View style={styles.statusHeader}>
                <View style={styles.statusHeaderText}>
                  <Text style={styles.statusLabel}>Status Urgensi Posko</Text>
                  <Text style={styles.statusSubLabel}>Kondisi Saat Ini</Text>
                </View>
                <Badge
                  label={`Skor ${formatScore(posko.skor_prioritas)} · ${urgency.label}`}
                  tone={urgency.tone}
                />
              </View>

              <View style={styles.metricRow}>
                <View style={styles.metricBox}>
                  <Text style={styles.metricLabel}>Jumlah Pengungsi</Text>
                  <Text style={styles.metricValue}>
                    {formatQuantity(posko.jml_pengungsi, 0)} Jiwa
                  </Text>
                </View>
                <View style={styles.metricBox}>
                  <Text style={styles.metricLabel}>Kapasitas Posko</Text>
                  <Text style={[styles.metricValue, { color: urgencyColor }]}>
                    {occupancy}% Terisi
                  </Text>
                  <Text style={styles.metricHelper}>
                    dari {formatQuantity(posko.kapasitas_jiwa, 0)} jiwa
                  </Text>
                </View>
              </View>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Update Kondisi dan Sisa Stok"
                onPress={openUpdateModal}
                style={({ pressed }) => [styles.updateButton, pressed && styles.pressed]}>
                <Ionicons name="create-outline" size={20} color={Colors.onPrimary} />
                <Text style={styles.updateButtonText}>Update Kondisi & Sisa Stok</Text>
              </Pressable>
            </View>

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Sisa Stok di Posko</Text>
              {latestStokUpdate ? (
                <Text style={styles.sectionHint}>Update {formatTimeWib(latestStokUpdate)}</Text>
              ) : null}
            </View>

            {stokList.length === 0 ? (
              <EmptyState
                icon="cube-outline"
                title="Belum Ada Data Sisa Stok"
                message="Gunakan tombol Update Kondisi & Sisa Stok untuk mencatat stok posko saat ini."
              />
            ) : (
              <View style={styles.stokCard}>
                {stokList.map((item, index) => {
                  const isLast = index === stokList.length - 1;
                  const isOut = item.sisa_stok <= 0;
                  return (
                    <View
                      key={item.id}
                      style={[styles.stokRow, !isLast && styles.rowDivider]}>
                      <View style={styles.stokInfo}>
                        <Text style={styles.stokName}>{item.nama_barang}</Text>
                        <Text style={styles.stokMeta}>
                          {item.is_pokok ? 'Barang pokok' : 'Barang pendukung'}
                          {item.nama_kemasan && item.isi_per_kemasan
                            ? ` · 1 ${item.nama_kemasan} = ${formatQuantity(
                                item.isi_per_kemasan
                              )} ${item.satuan_dasar}`
                            : ''}
                        </Text>
                      </View>
                      <View style={styles.stokValueBlock}>
                        <Text
                          style={[
                            styles.stokValue,
                            { color: isOut ? Colors.danger : Colors.text },
                          ]}>
                          {formatQuantity(item.sisa_stok)} {item.satuan_dasar}
                        </Text>
                        <Text
                          style={[
                            styles.stokStatus,
                            { color: isOut ? Colors.danger : Colors.statusAman },
                          ]}>
                          {isOut ? 'Habis' : 'Tersedia'}
                        </Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </>
        ) : null}
      </ScrollView>

      <FormModal
        visible={modalVisible}
        title="Update Kondisi & Sisa Stok"
        onClose={closeUpdateModal}
        onSubmit={() => void handleSubmitLaporan()}
        submitLabel="Simpan Laporan"
        submitting={saving}
        error={formError}>
        <FormInput
          label="Jumlah Pengungsi (Jiwa)"
          value={jmlPengungsiInput}
          onChangeText={(value) => {
            setJmlPengungsiInput(value.replace(/[^0-9]/g, ''));
            if (formError) setFormError(null);
          }}
          placeholder="0"
          keyboardType="number-pad"
          editable={!saving}
          helper={
            posko
              ? `Kapasitas posko saat ini ${formatQuantity(posko.kapasitas_jiwa, 0)} jiwa.`
              : undefined
          }
        />

        <FormInput
          label="Catatan Kondisi (Opsional)"
          value={catatanKondisi}
          onChangeText={(value) => {
            setCatatanKondisi(value);
            if (formError) setFormError(null);
          }}
          placeholder="Contoh: akses air bersih mulai sulit, pengungsi bertambah"
          multiline
          editable={!saving}
        />

        <View style={styles.sectionHeader}>
          <Text style={styles.formSectionTitle}>Sisa Stok Harian</Text>
          <Text style={styles.sectionHint}>{stokDraft.length} Barang</Text>
        </View>

        {stokDraft.length === 0 ? (
          <View style={styles.infoBox}>
            <Text style={styles.infoBoxText}>
              Belum ada barang yang dicatat. Tambahkan barang untuk memperbarui sisa stok
              posko.
            </Text>
          </View>
        ) : (
          <View style={styles.draftList}>
            {stokDraft.map((row, index) => {
              const info = findBarangInfo(row.barangId);
              return (
                <View key={row.key} style={styles.draftCard}>
                  <View style={styles.draftHeader}>
                    <Text style={styles.draftTitle}>
                      {info?.nama_barang ?? `Barang ${index + 1}`}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Hapus barang ${index + 1}`}
                      disabled={saving}
                      onPress={() => removeDraftRow(row.key)}
                      style={({ pressed }) => [styles.removeButton, pressed && styles.pressed]}>
                      <Ionicons name="trash-outline" size={18} color={Colors.danger} />
                      <Text style={styles.removeText}>Hapus</Text>
                    </Pressable>
                  </View>

                  {row.barangId == null ? (
                    <SelectField
                      label="Nama Barang"
                      placeholder="Pilih barang"
                      value={row.barangId}
                      options={barangOptions}
                      onSelect={(value) =>
                        updateDraftRow(row.key, { barangId: Number(value) })
                      }
                      searchable
                      modalTitle="Pilih Barang"
                      searchPlaceholder="Cari nama barang..."
                      emptyMessage="Belum ada barang aktif."
                      disabled={saving}
                    />
                  ) : null}

                  <FormInput
                    label={`Sisa Stok (${info?.satuan_dasar ?? 'satuan dasar'})`}
                    value={row.qty}
                    onChangeText={(value) => updateDraftRow(row.key, { qty: value })}
                    placeholder="0"
                    keyboardType="decimal-pad"
                    editable={!saving}
                    helper={
                      info
                        ? `Masukkan sisa stok dalam satuan dasar ${info.satuan_dasar}.`
                        : undefined
                    }
                  />
                </View>
              );
            })}
          </View>
        )}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Tambah Barang"
          disabled={saving}
          onPress={addDraftRow}
          style={({ pressed }) => [styles.addButton, pressed && styles.pressed]}>
          <Ionicons name="add-circle-outline" size={20} color={Colors.primary} />
          <Text style={styles.addButtonText}>Tambah Barang</Text>
        </Pressable>

        {saving ? (
          <View style={styles.savingRow}>
            <ActivityIndicator size="small" color={Colors.primary} />
            <Text style={styles.infoBoxText}>Menyimpan laporan...</Text>
          </View>
        ) : null}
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
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  statusCard: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  statusHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  statusHeaderText: {
    flex: 1,
    gap: 2,
  },
  statusLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  statusSubLabel: {
    fontSize: 17,
    fontWeight: '700',
    color: Colors.text,
  },
  metricRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  metricBox: {
    flex: 1,
    gap: 4,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  metricLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  metricValue: {
    fontSize: 20,
    fontWeight: '700',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  metricHelper: {
    fontSize: 11,
    color: Colors.textSecondary,
  },
  updateButton: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  updateButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.onPrimary,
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
  formSectionTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  sectionHint: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  stokCard: {
    paddingHorizontal: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  stokRow: {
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
  stokInfo: {
    flex: 1,
    gap: 2,
  },
  stokName: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.text,
  },
  stokMeta: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.textSecondary,
  },
  stokValueBlock: {
    alignItems: 'flex-end',
    gap: 2,
  },
  stokValue: {
    fontSize: 17,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  stokStatus: {
    fontSize: 11,
    fontWeight: '600',
  },
  infoBox: {
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  infoBoxText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  draftList: {
    gap: Spacing.md,
  },
  draftCard: {
    gap: Spacing.md,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  draftHeader: {
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  draftTitle: {
    flex: 1,
    fontSize: 14,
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
  savingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  pressed: {
    opacity: 0.85,
  },
});
