import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { Badge } from '@/components/ui/Badge';
import { FormInput } from '@/components/ui/FormInput';
import { FormModal } from '@/components/ui/FormModal';
import { SelectField, type SelectOption } from '@/components/ui/SelectField';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { Posko, UserAccount } from '@/types/admin';
import { getRoleLabel } from '@/utils/user';

import {
  MasterCard,
  MasterDetailRow,
  MasterListScaffold,
} from './MasterScaffold';

type StatusFilter = 'all' | 'active' | 'inactive';
type UserRole = UserAccount['role'];

const STATUS_FILTERS = [
  { label: 'Semua', value: 'all' },
  { label: 'Aktif', value: 'active' },
  { label: 'Nonaktif', value: 'inactive' },
];

const ROLE_OPTIONS = [
  { label: 'Admin Gudang', value: 'admin' },
  { label: 'Koordinator Posko', value: 'posko' },
  { label: 'Relawan Pengantar', value: 'relawan' },
];

export function MasterUserScreen() {
  const { user: currentUser } = useAuth();
  const hasLoadedRef = useRef(false);
  const [items, setItems] = useState<UserAccount[]>([]);
  const [poskoList, setPoskoList] = useState<Posko[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [modalVisible, setModalVisible] = useState(false);
  const [editing, setEditing] = useState<UserAccount | null>(null);
  const [nama, setNama] = useState('');
  const [email, setEmail] = useState('');
  const [noHp, setNoHp] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('relawan');
  const [poskoId, setPoskoId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadItems = useCallback(async (showLoader: boolean) => {
    if (showLoader) setLoading(true);
    try {
      const [userRes, poskoRes] = await Promise.all([
        api.get<UserAccount[]>('/users'),
        api.get<Posko[]>('/posko', { params: { include_inactive: true } }),
      ]);
      setItems(userRes.data);
      setPoskoList(poskoRes.data);
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      setError(getApiErrorMessage(err, 'Gagal memuat data pengguna.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadItems(!hasLoadedRef.current);
    }, [loadItems])
  );

  const poskoNameMap = useMemo(() => {
    const map = new Map<number, string>();
    poskoList.forEach((posko) => map.set(posko.id, posko.nama_posko));
    return map;
  }, [poskoList]);

  const poskoOptions = useMemo<SelectOption[]>(() => {
    return poskoList
      .filter((posko) => {
        if (posko.is_active) return true;
        return editing?.posko_id === posko.id;
      })
      .map((posko) => ({
        value: posko.id,
        label: posko.is_active ? posko.nama_posko : `${posko.nama_posko} (Nonaktif)`,
        description: posko.alamat,
      }));
  }, [poskoList, editing]);

  const filteredItems = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter === 'active' && !item.is_active) return false;
      if (statusFilter === 'inactive' && item.is_active) return false;
      if (!keyword) return true;
      return `${item.nama} ${item.email} ${item.no_hp ?? ''} ${getRoleLabel(item.role)}`
        .toLowerCase()
        .includes(keyword);
    });
  }, [items, search, statusFilter]);

  const openCreate = () => {
    setEditing(null);
    setNama('');
    setEmail('');
    setNoHp('');
    setPassword('');
    setRole('relawan');
    setPoskoId(null);
    setFormError(null);
    setModalVisible(true);
  };

  const openEdit = (item: UserAccount) => {
    setEditing(item);
    setNama(item.nama);
    setEmail(item.email);
    setNoHp(item.no_hp ?? '');
    setPassword('');
    setRole(item.role);
    setPoskoId(item.posko_id);
    setFormError(null);
    setModalVisible(true);
  };

  const handleSave = async () => {
    if (!nama.trim()) {
      setFormError('Nama lengkap wajib diisi.');
      return;
    }
    if (!email.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setFormError('Format email tidak valid.');
      return;
    }
    if (role === 'posko' && poskoId === null) {
      setFormError('Posko wajib dipilih untuk akun dengan role Koordinator Posko.');
      return;
    }
    const passwordValue = password.trim();
    if (!editing && !passwordValue) {
      setFormError('Kata sandi wajib diisi untuk akun baru.');
      return;
    }
    if (passwordValue && passwordValue.length < 6) {
      setFormError('Kata sandi minimal 6 karakter.');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const basePayload = {
        nama: nama.trim(),
        email: email.trim().toLowerCase(),
        no_hp: noHp.trim() || null,
        role,
        posko_id: role === 'posko' ? poskoId : null,
      };
      if (editing) {
        await api.put(`/users/${editing.id}`, {
          ...basePayload,
          ...(passwordValue ? { password: passwordValue } : {}),
        });
      } else {
        await api.post('/users', { ...basePayload, password: passwordValue });
      }
      setModalVisible(false);
      await loadItems(false);
    } catch (err) {
      setFormError(getApiErrorMessage(err, 'Gagal menyimpan data pengguna.'));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (item: UserAccount) => {
    try {
      await api.put(`/users/${item.id}`, { is_active: !item.is_active });
      await loadItems(false);
    } catch (err) {
      Alert.alert('Gagal', getApiErrorMessage(err, 'Gagal mengubah status pengguna.'));
    }
  };

  const confirmToggle = (item: UserAccount) => {
    if (item.id === currentUser?.id) return;
    if (!item.is_active) {
      void toggleActive(item);
      return;
    }
    Alert.alert(
      'Nonaktifkan Pengguna',
      `Nonaktifkan akun "${item.nama}"? Pengguna tidak dapat lagi masuk sampai akun diaktifkan kembali.`,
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

  const isEditingSelf = editing !== null && editing.id === currentUser?.id;

  return (
    <>
      <MasterListScaffold
        title="Manajemen User"
        subtitle="Kelola akun Admin Gudang, Koordinator Posko, dan Relawan Pengantar."
        searchPlaceholder="Cari nama, email, atau role..."
        search={search}
        onSearchChange={setSearch}
        filters={STATUS_FILTERS}
        filterValue={statusFilter}
        onFilterChange={(value) => setStatusFilter(value as StatusFilter)}
        addLabel="Tambah User"
        onAdd={openCreate}
        loading={loading}
        error={error}
        onRetry={() => void loadItems(true)}
        isEmpty={filteredItems.length === 0}
        emptyTitle={items.length === 0 ? 'Belum Ada Pengguna' : 'Data Tidak Ditemukan'}
        emptyMessage={
          items.length === 0
            ? 'Tambahkan akun pengguna untuk petugas gudang, posko, atau relawan.'
            : 'Ubah kata kunci pencarian atau filter status untuk melihat data lain.'
        }>
        {filteredItems.map((item) => {
          const isSelf = item.id === currentUser?.id;
          return (
            <MasterCard
              key={item.id}
              title={item.nama}
              badge={
                <View style={styles.badgeRow}>
                  <Badge label={getRoleLabel(item.role)} tone="primary" />
                  <Badge
                    label={item.is_active ? 'Aktif' : 'Nonaktif'}
                    tone={item.is_active ? 'success' : 'neutral'}
                  />
                </View>
              }
              onEdit={() => openEdit(item)}
              onToggleActive={() => confirmToggle(item)}
              isActive={item.is_active}
              toggleDisabled={isSelf}
              toggleLabel={isSelf ? 'Akun Anda' : undefined}>
              <MasterDetailRow label="Email" value={item.email} />
              <MasterDetailRow label="No. HP" value={item.no_hp || '-'} />
              <MasterDetailRow
                label="Posko Ditugaskan"
                value={
                  item.role === 'posko'
                    ? poskoNameMap.get(item.posko_id ?? -1) ?? `Posko #${item.posko_id ?? '-'}`
                    : '-'
                }
              />
            </MasterCard>
          );
        })}
      </MasterListScaffold>

      <FormModal
        visible={modalVisible}
        title={editing ? 'Ubah Pengguna' : 'Tambah Pengguna'}
        onClose={() => setModalVisible(false)}
        onSubmit={() => void handleSave()}
        submitLabel="Simpan Pengguna"
        submitting={saving}
        error={formError}>
        <FormInput
          label="Nama Lengkap"
          value={nama}
          onChangeText={(value) => {
            setNama(value);
            if (formError) setFormError(null);
          }}
          placeholder="Contoh: Budi Santoso"
          editable={!saving}
        />
        <FormInput
          label="Email"
          value={email}
          onChangeText={setEmail}
          placeholder="petugas@logisiaga.id"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!saving}
        />
        <FormInput
          label="No. HP (Opsional)"
          value={noHp}
          onChangeText={setNoHp}
          placeholder="Contoh: 081234567890"
          keyboardType="phone-pad"
          editable={!saving}
        />
        <SelectField
          label="Role"
          value={role}
          options={ROLE_OPTIONS}
          onSelect={(value) => {
            const nextRole = value as UserRole;
            setRole(nextRole);
            if (nextRole !== 'posko') setPoskoId(null);
            if (formError) setFormError(null);
          }}
          modalTitle="Pilih Role Pengguna"
          disabled={saving || isEditingSelf}
          helper={
            isEditingSelf
              ? 'Role akun sendiri tidak dapat diubah.'
              : undefined
          }
        />
        {role === 'posko' ? (
          <SelectField
            label="Posko Ditugaskan"
            placeholder="Pilih posko"
            value={poskoId}
            options={poskoOptions}
            onSelect={(value) => {
              setPoskoId(Number(value));
              if (formError) setFormError(null);
            }}
            searchable
            modalTitle="Pilih Posko"
            searchPlaceholder="Cari nama posko..."
            emptyMessage="Belum ada posko aktif."
            disabled={saving}
          />
        ) : null}
        <FormInput
          label={editing ? 'Kata Sandi Baru (Opsional)' : 'Kata Sandi'}
          value={password}
          onChangeText={setPassword}
          placeholder={editing ? 'Kosongkan jika tidak diubah' : 'Minimal 6 karakter'}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          editable={!saving}
          helper={
            editing
              ? 'Isi hanya jika ingin mengganti kata sandi pengguna.'
              : 'Minimal 6 karakter.'
          }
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
});
