import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { Badge } from '@/components/ui/Badge';
import { FormInput } from '@/components/ui/FormInput';
import { FormModal } from '@/components/ui/FormModal';
import { SelectField } from '@/components/ui/SelectField';
import type { Donatur, TipeDonatur } from '@/types/admin';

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

const TIPE_OPTIONS: { label: string; value: TipeDonatur }[] = [
  { label: 'Instansi', value: 'instansi' },
  { label: 'Komunitas', value: 'komunitas' },
  { label: 'Individu', value: 'individu' },
];

const TIPE_LABEL: Record<TipeDonatur, string> = {
  instansi: 'Instansi',
  komunitas: 'Komunitas',
  individu: 'Individu',
};

export function MasterDonaturScreen() {
  const hasLoadedRef = useRef(false);
  const [items, setItems] = useState<Donatur[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [modalVisible, setModalVisible] = useState(false);
  const [editing, setEditing] = useState<Donatur | null>(null);
  const [namaDonatur, setNamaDonatur] = useState('');
  const [tipe, setTipe] = useState<TipeDonatur>('individu');
  const [kontak, setKontak] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadItems = useCallback(async (showLoader: boolean) => {
    if (showLoader) setLoading(true);
    try {
      const { data } = await api.get<Donatur[]>('/donatur', {
        params: { include_inactive: true },
      });
      setItems(data);
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      setError(getApiErrorMessage(err, 'Gagal memuat data donatur.'));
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
      return `${item.nama_donatur} ${item.kontak ?? ''} ${TIPE_LABEL[item.tipe]}`
        .toLowerCase()
        .includes(keyword);
    });
  }, [items, search, statusFilter]);

  const openCreate = () => {
    setEditing(null);
    setNamaDonatur('');
    setTipe('individu');
    setKontak('');
    setFormError(null);
    setModalVisible(true);
  };

  const openEdit = (item: Donatur) => {
    setEditing(item);
    setNamaDonatur(item.nama_donatur);
    setTipe(item.tipe);
    setKontak(item.kontak ?? '');
    setFormError(null);
    setModalVisible(true);
  };

  const handleSave = async () => {
    if (!namaDonatur.trim()) {
      setFormError('Nama donatur wajib diisi.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const payload = {
        nama_donatur: namaDonatur.trim(),
        tipe,
        kontak: kontak.trim() || null,
      };
      if (editing) {
        await api.put(`/donatur/${editing.id}`, payload);
      } else {
        await api.post('/donatur', payload);
      }
      setModalVisible(false);
      await loadItems(false);
    } catch (err) {
      setFormError(getApiErrorMessage(err, 'Gagal menyimpan data donatur.'));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (item: Donatur) => {
    try {
      await api.put(`/donatur/${item.id}`, { is_active: !item.is_active });
      await loadItems(false);
    } catch (err) {
      Alert.alert('Gagal', getApiErrorMessage(err, 'Gagal mengubah status donatur.'));
    }
  };

  const confirmToggle = (item: Donatur) => {
    if (!item.is_active) {
      void toggleActive(item);
      return;
    }
    Alert.alert(
      'Nonaktifkan Donatur',
      `Nonaktifkan donatur "${item.nama_donatur}"? Data tetap tersimpan dan dapat diaktifkan kembali.`,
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
        title="Data Donatur"
        subtitle="Kelola daftar donatur, instansi, komunitas, dan individu mitra."
        searchPlaceholder="Cari nama donatur atau kontak..."
        search={search}
        onSearchChange={setSearch}
        filters={STATUS_FILTERS}
        filterValue={statusFilter}
        onFilterChange={(value) => setStatusFilter(value as StatusFilter)}
        addLabel="Tambah Donatur"
        onAdd={openCreate}
        loading={loading}
        error={error}
        onRetry={() => void loadItems(true)}
        isEmpty={filteredItems.length === 0}
        emptyTitle={items.length === 0 ? 'Belum Ada Donatur' : 'Data Tidak Ditemukan'}
        emptyMessage={
          items.length === 0
            ? 'Tambahkan donatur pertama untuk mulai mencatat penerimaan barang.'
            : 'Ubah kata kunci pencarian atau filter status untuk melihat data lain.'
        }>
        {filteredItems.map((item) => (
          <MasterCard
            key={item.id}
            title={item.nama_donatur}
            badge={
              <Badge
                label={item.is_active ? 'Aktif' : 'Nonaktif'}
                tone={item.is_active ? 'success' : 'neutral'}
              />
            }
            onEdit={() => openEdit(item)}
            onToggleActive={() => confirmToggle(item)}
            isActive={item.is_active}>
            <MasterDetailRow label="Tipe" value={TIPE_LABEL[item.tipe]} />
            <MasterDetailRow label="Kontak" value={item.kontak || '-'} />
          </MasterCard>
        ))}
      </MasterListScaffold>

      <FormModal
        visible={modalVisible}
        title={editing ? 'Ubah Donatur' : 'Tambah Donatur'}
        onClose={() => setModalVisible(false)}
        onSubmit={() => void handleSave()}
        submitLabel="Simpan Donatur"
        submitting={saving}
        error={formError}>
        <FormInput
          label="Nama Donatur"
          value={namaDonatur}
          onChangeText={(value) => {
            setNamaDonatur(value);
            if (formError) setFormError(null);
          }}
          placeholder="Contoh: PMI Provinsi Sumatera Barat"
          editable={!saving}
        />
        <SelectField
          label="Tipe Donatur"
          value={tipe}
          options={TIPE_OPTIONS}
          onSelect={(value) => setTipe(value as TipeDonatur)}
          modalTitle="Pilih Tipe Donatur"
          disabled={saving}
        />
        <FormInput
          label="Kontak (Opsional)"
          value={kontak}
          onChangeText={setKontak}
          placeholder="Contoh: 0812xxxx atau PIC"
          keyboardType="phone-pad"
          editable={!saving}
        />
      </FormModal>
    </>
  );
}
