import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, StyleSheet, Switch, Text, View } from 'react-native';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { Badge } from '@/components/ui/Badge';
import { FormInput } from '@/components/ui/FormInput';
import { FormModal } from '@/components/ui/FormModal';
import { SelectField, type SelectOption } from '@/components/ui/SelectField';
import { Colors, Spacing } from '@/constants/theme';
import type {
  BarangLogistik,
  JenisKebutuhan,
  KategoriBarang,
} from '@/types/admin';
import { formatQuantity, parseDecimalInput } from '@/utils/format';

import {
  MasterCard,
  MasterDetailRow,
  MasterListScaffold,
} from './MasterScaffold';

type StatusFilter = 'all' | 'active' | 'inactive' | 'low';

const FILTERS = [
  { label: 'Semua', value: 'all' },
  { label: 'Aktif', value: 'active' },
  { label: 'Nonaktif', value: 'inactive' },
  { label: 'Stok Menipis', value: 'low' },
];

const JENIS_OPTIONS: { label: string; value: JenisKebutuhan }[] = [
  { label: 'Harian (habis pakai)', value: 'harian' },
  { label: 'Sekali (tahan lama)', value: 'sekali' },
];

export function MasterBarangScreen() {
  const hasLoadedRef = useRef(false);
  const [items, setItems] = useState<BarangLogistik[]>([]);
  const [kategoriList, setKategoriList] = useState<KategoriBarang[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [modalVisible, setModalVisible] = useState(false);
  const [editing, setEditing] = useState<BarangLogistik | null>(null);
  const [kategoriId, setKategoriId] = useState<number | null>(null);
  const [namaBarang, setNamaBarang] = useState('');
  const [satuanDasar, setSatuanDasar] = useState('');
  const [namaKemasan, setNamaKemasan] = useState('');
  const [isiPerKemasan, setIsiPerKemasan] = useState('');
  const [isPokok, setIsPokok] = useState(false);
  const [kebutuhanPerOrang, setKebutuhanPerOrang] = useState('');
  const [jenisKebutuhan, setJenisKebutuhan] = useState<JenisKebutuhan | null>(null);
  const [minStokAlert, setMinStokAlert] = useState('10');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadItems = useCallback(async (showLoader: boolean) => {
    if (showLoader) setLoading(true);
    try {
      const [barangRes, kategoriRes] = await Promise.all([
        api.get<BarangLogistik[]>('/barang', { params: { include_inactive: true } }),
        api.get<KategoriBarang[]>('/kategori', { params: { include_inactive: true } }),
      ]);
      setItems(barangRes.data);
      setKategoriList(kategoriRes.data);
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
      void loadItems(!hasLoadedRef.current);
    }, [loadItems])
  );

  const kategoriNameMap = useMemo(() => {
    const map = new Map<number, string>();
    kategoriList.forEach((kategori) => map.set(kategori.id, kategori.nama_kategori));
    return map;
  }, [kategoriList]);

  const kategoriOptions = useMemo<SelectOption[]>(() => {
    return kategoriList
      .filter((kategori) => {
        if (kategori.is_active) return true;
        return editing !== null && kategori.id === editing.kategori_id;
      })
      .map((kategori) => ({
        value: kategori.id,
        label: kategori.is_active
          ? kategori.nama_kategori
          : `${kategori.nama_kategori} (Nonaktif)`,
      }));
  }, [kategoriList, editing]);

  const filteredItems = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter === 'active' && !item.is_active) return false;
      if (statusFilter === 'inactive' && item.is_active) return false;
      if (
        statusFilter === 'low' &&
        (!item.is_active || item.stok_gudang > item.min_stok_alert)
      ) {
        return false;
      }
      if (!keyword) return true;
      const kategoriName = kategoriNameMap.get(item.kategori_id) ?? '';
      return `${item.nama_barang} ${item.satuan_dasar} ${item.nama_kemasan ?? ''} ${kategoriName}`
        .toLowerCase()
        .includes(keyword);
    });
  }, [items, search, statusFilter, kategoriNameMap]);

  const openCreate = () => {
    setEditing(null);
    setKategoriId(null);
    setNamaBarang('');
    setSatuanDasar('');
    setNamaKemasan('');
    setIsiPerKemasan('');
    setIsPokok(false);
    setKebutuhanPerOrang('');
    setJenisKebutuhan(null);
    setMinStokAlert('10');
    setFormError(null);
    setModalVisible(true);
  };

  const openEdit = (item: BarangLogistik) => {
    setEditing(item);
    setKategoriId(item.kategori_id);
    setNamaBarang(item.nama_barang);
    setSatuanDasar(item.satuan_dasar);
    setNamaKemasan(item.nama_kemasan ?? '');
    setIsiPerKemasan(
      item.isi_per_kemasan !== null ? String(item.isi_per_kemasan) : ''
    );
    setIsPokok(item.is_pokok);
    setKebutuhanPerOrang(
      item.kebutuhan_per_orang !== null ? String(item.kebutuhan_per_orang) : ''
    );
    setJenisKebutuhan(item.jenis_kebutuhan);
    setMinStokAlert(String(item.min_stok_alert));
    setFormError(null);
    setModalVisible(true);
  };

  const handleSave = async () => {
    if (kategoriId === null) {
      setFormError('Pilih kategori barang terlebih dahulu.');
      return;
    }
    if (!namaBarang.trim()) {
      setFormError('Nama barang wajib diisi.');
      return;
    }
    if (!satuanDasar.trim()) {
      setFormError('Satuan dasar wajib diisi, contoh: kg, liter, unit.');
      return;
    }

    let isiValue: number | null = null;
    if (isiPerKemasan.trim()) {
      const parsedIsi = parseDecimalInput(isiPerKemasan, 2);
      if (parsedIsi.error || parsedIsi.value === null || parsedIsi.value <= 0) {
        setFormError('Isi per kemasan harus berupa angka lebih dari 0.');
        return;
      }
      isiValue = parsedIsi.value;
    }

    let kebutuhanValue: number | null = null;
    let jenisValue: JenisKebutuhan | null = null;
    if (kebutuhanPerOrang.trim()) {
      const parsedKebutuhan = parseDecimalInput(kebutuhanPerOrang, 4);
      if (
        parsedKebutuhan.error ||
        parsedKebutuhan.value === null ||
        parsedKebutuhan.value <= 0
      ) {
        setFormError('Kebutuhan per orang harus berupa angka lebih dari 0.');
        return;
      }
      if (!jenisKebutuhan) {
        setFormError('Jenis kebutuhan wajib dipilih jika kebutuhan per orang diisi.');
        return;
      }
      kebutuhanValue = parsedKebutuhan.value;
      jenisValue = jenisKebutuhan;
    }

    const parsedMin = parseDecimalInput(minStokAlert, 2);
    if (parsedMin.error || parsedMin.value === null || parsedMin.value < 0) {
      setFormError('Batas minimum stok harus berupa angka 0 atau lebih.');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const payload = {
        kategori_id: kategoriId,
        nama_barang: namaBarang.trim(),
        satuan_dasar: satuanDasar.trim(),
        nama_kemasan: namaKemasan.trim() || null,
        isi_per_kemasan: isiValue,
        is_pokok: isPokok,
        kebutuhan_per_orang: kebutuhanValue,
        jenis_kebutuhan: jenisValue,
        min_stok_alert: parsedMin.value,
      };
      if (editing) {
        await api.put(`/barang/${editing.id}`, payload);
      } else {
        await api.post('/barang', payload);
      }
      setModalVisible(false);
      await loadItems(false);
    } catch (err) {
      setFormError(getApiErrorMessage(err, 'Gagal menyimpan data barang logistik.'));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (item: BarangLogistik) => {
    try {
      await api.put(`/barang/${item.id}`, { is_active: !item.is_active });
      await loadItems(false);
    } catch (err) {
      Alert.alert('Gagal', getApiErrorMessage(err, 'Gagal mengubah status barang.'));
    }
  };

  const confirmToggle = (item: BarangLogistik) => {
    if (!item.is_active) {
      void toggleActive(item);
      return;
    }
    Alert.alert(
      'Nonaktifkan Barang',
      `Nonaktifkan barang "${item.nama_barang}"? Barang nonaktif tidak dapat dipakai pada transaksi baru.`,
      [
        { text: 'Batal', style: 'cancel' },
        {
          text: 'Nonaktifkan',
          style: 'destructive',
          onPress: () => void toggleActive(item),
        },
      ]
    );
  };

  return (
    <>
      <MasterListScaffold
        title="Barang Logistik"
        subtitle="Kelola referensi barang, satuan dasar, kemasan, dan kebutuhan pokok."
        searchPlaceholder="Cari nama barang atau kategori..."
        search={search}
        onSearchChange={setSearch}
        filters={FILTERS}
        filterValue={statusFilter}
        onFilterChange={(value) => setStatusFilter(value as StatusFilter)}
        addLabel="Tambah Barang"
        onAdd={openCreate}
        loading={loading}
        error={error}
        onRetry={() => void loadItems(true)}
        isEmpty={filteredItems.length === 0}
        emptyTitle={items.length === 0 ? 'Belum Ada Barang' : 'Data Tidak Ditemukan'}
        emptyMessage={
          items.length === 0
            ? 'Tambahkan barang logistik pertama untuk mulai mencatat stok dan donasi.'
            : 'Ubah kata kunci pencarian atau filter status untuk melihat data lain.'
        }>
        {filteredItems.map((item) => (
          <MasterCard
            key={item.id}
            title={item.nama_barang}
            badge={
              <View style={styles.badgeRow}>
                {item.is_pokok ? <Badge label="Pokok" tone="primary" /> : null}
                <Badge
                  label={item.is_active ? 'Aktif' : 'Nonaktif'}
                  tone={item.is_active ? 'success' : 'neutral'}
                />
              </View>
            }
            onEdit={() => openEdit(item)}
            onToggleActive={() => confirmToggle(item)}
            isActive={item.is_active}>
            <MasterDetailRow
              label="Kategori"
              value={kategoriNameMap.get(item.kategori_id) ?? `#${item.kategori_id}`}
            />
            <MasterDetailRow
              label="Stok gudang"
              value={`${formatQuantity(item.stok_gudang)} ${item.satuan_dasar}`}
            />
            <MasterDetailRow
              label="Dalam perjalanan"
              value={`${formatQuantity(item.stok_dalam_perjalanan)} ${item.satuan_dasar}`}
            />
            <MasterDetailRow
              label="Batas minimum"
              value={`${formatQuantity(item.min_stok_alert)} ${item.satuan_dasar}`}
            />
            <MasterDetailRow
              label="Kemasan"
              value={
                item.nama_kemasan && item.isi_per_kemasan !== null
                  ? `${item.nama_kemasan} · ${formatQuantity(item.isi_per_kemasan)} ${item.satuan_dasar}`
                  : item.nama_kemasan ||
                    (item.isi_per_kemasan !== null
                      ? `${formatQuantity(item.isi_per_kemasan)} ${item.satuan_dasar}`
                      : '-')
              }
            />
            <MasterDetailRow
              label="Kebutuhan/orang"
              value={
                item.kebutuhan_per_orang !== null
                  ? `${formatQuantity(item.kebutuhan_per_orang, 4)} ${item.satuan_dasar} (${
                      item.jenis_kebutuhan === 'harian' ? 'Harian' : 'Sekali'
                    })`
                  : '-'
              }
            />
          </MasterCard>
        ))}
      </MasterListScaffold>

      <FormModal
        visible={modalVisible}
        title={editing ? 'Ubah Barang Logistik' : 'Tambah Barang Logistik'}
        onClose={() => setModalVisible(false)}
        onSubmit={() => void handleSave()}
        submitLabel="Simpan Barang"
        submitting={saving}
        error={formError}>
        <SelectField
          label="Kategori"
          placeholder="Pilih kategori"
          value={kategoriId}
          options={kategoriOptions}
          onSelect={(value) => {
            setKategoriId(Number(value));
            if (formError) setFormError(null);
          }}
          searchable
          modalTitle="Pilih Kategori"
          emptyMessage="Belum ada kategori. Tambahkan kategori di menu Master terlebih dahulu."
          helper={
            kategoriOptions.length === 0
              ? 'Tambahkan kategori di menu Master > Kategori Logistik terlebih dahulu.'
              : undefined
          }
          disabled={saving}
        />
        <FormInput
          label="Nama Barang"
          value={namaBarang}
          onChangeText={(value) => {
            setNamaBarang(value);
            if (formError) setFormError(null);
          }}
          placeholder="Contoh: Beras Medium"
          editable={!saving}
        />
        <FormInput
          label="Satuan Dasar"
          value={satuanDasar}
          onChangeText={setSatuanDasar}
          placeholder="Contoh: kg, liter, unit, paket"
          autoCapitalize="none"
          editable={!saving}
          helper="Gunakan satuan dasar terkecil yang seragam untuk seluruh transaksi."
        />
        <FormInput
          label="Nama Kemasan (Opsional)"
          value={namaKemasan}
          onChangeText={setNamaKemasan}
          placeholder="Contoh: Karung, Galon, Dus"
          editable={!saving}
        />
        <FormInput
          label="Isi per Kemasan (Opsional)"
          value={isiPerKemasan}
          onChangeText={setIsiPerKemasan}
          placeholder="Contoh: 25"
          keyboardType="decimal-pad"
          editable={!saving}
          helper={
            satuanDasar.trim()
              ? `Nilai dalam satuan dasar (${satuanDasar.trim()}) per kemasan.`
              : 'Nilai dalam satuan dasar per kemasan.'
          }
        />
        <View style={styles.switchRow}>
          <View style={styles.switchTextBlock}>
            <Text style={styles.switchLabel}>Barang Pokok</Text>
            <Text style={styles.switchHelper}>
              Barang pokok dipakai dalam perhitungan defisit dan skor prioritas posko.
            </Text>
          </View>
          <Switch
            value={isPokok}
            onValueChange={setIsPokok}
            disabled={saving}
            trackColor={{ false: Colors.outlineVariant, true: Colors.primary }}
            thumbColor={Colors.surface}
          />
        </View>
        <FormInput
          label="Kebutuhan per Orang (Opsional)"
          value={kebutuhanPerOrang}
          onChangeText={(value) => {
            setKebutuhanPerOrang(value);
            if (!value.trim()) setJenisKebutuhan(null);
          }}
          placeholder="Contoh: 0.4"
          keyboardType="decimal-pad"
          editable={!saving}
          helper="Contoh: 0.4 kg beras per orang per hari."
        />
        <SelectField
          label="Jenis Kebutuhan"
          placeholder="Pilih jenis kebutuhan"
          value={jenisKebutuhan}
          options={JENIS_OPTIONS}
          onSelect={(value) => setJenisKebutuhan(value as JenisKebutuhan)}
          modalTitle="Pilih Jenis Kebutuhan"
          helper={
            kebutuhanPerOrang.trim()
              ? 'Wajib diisi jika kebutuhan per orang diisi.'
              : 'Isi Kebutuhan per Orang terlebih dahulu untuk memilih jenis kebutuhan.'
          }
          disabled={saving || !kebutuhanPerOrang.trim()}
        />
        <FormInput
          label="Batas Minimum Stok"
          value={minStokAlert}
          onChangeText={setMinStokAlert}
          placeholder="10"
          keyboardType="decimal-pad"
          editable={!saving}
          helper="Item ditandai menipis jika stok gudang berada pada atau di bawah batas ini."
        />
      </FormModal>
    </>
  );
}

const styles = StyleSheet.create({
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: Spacing.xs,
  },
  switchRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    padding: Spacing.md,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  switchTextBlock: {
    flex: 1,
    gap: 2,
  },
  switchLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.text,
  },
  switchHelper: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.textSecondary,
  },
});
