import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { Badge } from '@/components/ui/Badge';
import { FormInput } from '@/components/ui/FormInput';
import { FormModal } from '@/components/ui/FormModal';
import type { KategoriBarang } from '@/types/admin';

import {
  MasterCard,
  MasterDetailRow,
  MasterListScaffold,
} from './MasterScaffold';

type StatusFilter = 'all' | 'active' | 'inactive';

const STATUS_FILTERS = [
  { label: 'Semua', value: 'all' },
  { label: 'Aktif', value: 'active' },
  { label: 'Nonaktif', value: 'inactive' },
];

export function MasterKategoriScreen() {
  const hasLoadedRef = useRef(false);
  const [items, setItems] = useState<KategoriBarang[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [modalVisible, setModalVisible] = useState(false);
  const [editing, setEditing] = useState<KategoriBarang | null>(null);
  const [namaKategori, setNamaKategori] = useState('');
  const [deskripsi, setDeskripsi] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadItems = useCallback(async (showLoader: boolean) => {
    if (showLoader) setLoading(true);
    try {
      const { data } = await api.get<KategoriBarang[]>('/kategori', {
        params: { include_inactive: true },
      });
      setItems(data);
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      setError(getApiErrorMessage(err, 'Gagal memuat data kategori.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadItems(!hasLoadedRef.current);
    }, [loadItems])
  );

  const filteredItems = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter === 'active' && !item.is_active) return false;
      if (statusFilter === 'inactive' && item.is_active) return false;
      if (!keyword) return true;
      return `${item.nama_kategori} ${item.deskripsi ?? ''}`
        .toLowerCase()
        .includes(keyword);
    });
  }, [items, search, statusFilter]);

  const openCreate = () => {
    setEditing(null);
    setNamaKategori('');
    setDeskripsi('');
    setFormError(null);
    setModalVisible(true);
  };

  const openEdit = (item: KategoriBarang) => {
    setEditing(item);
    setNamaKategori(item.nama_kategori);
    setDeskripsi(item.deskripsi ?? '');
    setFormError(null);
    setModalVisible(true);
  };

  const handleSave = async () => {
    if (!namaKategori.trim()) {
      setFormError('Nama kategori wajib diisi.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const payload = {
        nama_kategori: namaKategori.trim(),
        deskripsi: deskripsi.trim() || null,
      };
      if (editing) {
        await api.put(`/kategori/${editing.id}`, payload);
      } else {
        await api.post('/kategori', payload);
      }
      setModalVisible(false);
      await loadItems(false);
    } catch (err) {
      setFormError(getApiErrorMessage(err, 'Gagal menyimpan data kategori.'));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (item: KategoriBarang) => {
    try {
      await api.put(`/kategori/${item.id}`, { is_active: !item.is_active });
      await loadItems(false);
    } catch (err) {
      Alert.alert('Gagal', getApiErrorMessage(err, 'Gagal mengubah status kategori.'));
    }
  };

  const confirmToggle = (item: KategoriBarang) => {
    if (!item.is_active) {
      void toggleActive(item);
      return;
    }
    Alert.alert(
      'Nonaktifkan Kategori',
      `Nonaktifkan kategori "${item.nama_kategori}"? Data tetap tersimpan dan dapat diaktifkan kembali.`,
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

  const isEmpty = filteredItems.length === 0;

  return (
    <>
      <MasterListScaffold
        title="Kategori Logistik"
        subtitle="Kelola pengelompokan barang logistik yang aktif dan nonaktif."
        searchPlaceholder="Cari nama atau deskripsi kategori..."
        search={search}
        onSearchChange={setSearch}
        filters={STATUS_FILTERS}
        filterValue={statusFilter}
        onFilterChange={(value) => setStatusFilter(value as StatusFilter)}
        addLabel="Tambah Kategori"
        onAdd={openCreate}
        loading={loading}
        error={error}
        onRetry={() => void loadItems(true)}
        isEmpty={isEmpty}
        emptyTitle={items.length === 0 ? 'Belum Ada Kategori' : 'Data Tidak Ditemukan'}
        emptyMessage={
          items.length === 0
            ? 'Tambahkan kategori pertama untuk mengelompokkan barang logistik.'
            : 'Ubah kata kunci pencarian atau filter status untuk melihat data lain.'
        }>
        {filteredItems.map((item) => (
          <MasterCard
            key={item.id}
            title={item.nama_kategori}
            badge={
              <Badge
                label={item.is_active ? 'Aktif' : 'Nonaktif'}
                tone={item.is_active ? 'success' : 'neutral'}
              />
            }
            onEdit={() => openEdit(item)}
            onToggleActive={() => confirmToggle(item)}
            isActive={item.is_active}>
            <MasterDetailRow label="Deskripsi" value={item.deskripsi || '-'} />
          </MasterCard>
        ))}
      </MasterListScaffold>

      <FormModal
        visible={modalVisible}
        title={editing ? 'Ubah Kategori' : 'Tambah Kategori'}
        onClose={() => setModalVisible(false)}
        onSubmit={() => void handleSave()}
        submitLabel="Simpan Kategori"
        submitting={saving}
        error={formError}>
        <FormInput
          label="Nama Kategori"
          value={namaKategori}
          onChangeText={(value) => {
            setNamaKategori(value);
            if (formError) setFormError(null);
          }}
          placeholder="Contoh: Pangan"
          editable={!saving}
        />
        <FormInput
          label="Deskripsi (Opsional)"
          value={deskripsi}
          onChangeText={setDeskripsi}
          placeholder="Keterangan singkat kategori"
          multiline
          editable={!saving}
        />
      </FormModal>
    </>
  );
}
