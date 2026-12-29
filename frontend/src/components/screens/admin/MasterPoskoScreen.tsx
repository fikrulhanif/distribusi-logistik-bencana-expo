import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import MapView, { Marker, type MapPressEvent } from 'react-native-maps';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { FormInput } from '@/components/ui/FormInput';
import { FormModal } from '@/components/ui/FormModal';
import { Colors, Radius, Spacing } from '@/constants/theme';
import type { Posko } from '@/types/admin';
import {
  formatQuantity,
  formatScore,
  parseDecimalInput,
  roundCoordinate,
} from '@/utils/format';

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

const PADANG_REGION = {
  latitude: -0.9471,
  longitude: 100.4172,
  latitudeDelta: 0.08,
  longitudeDelta: 0.08,
};

const URGENCY_META: Record<string, { label: string; tone: BadgeTone }> = {
  sangat_mendesak: { label: 'Sangat Mendesak', tone: 'danger' },
  siaga: { label: 'Siaga', tone: 'warning' },
  aman: { label: 'Aman', tone: 'success' },
};

function parseIntInput(raw: string): number | null {
  const normalized = raw.trim();
  if (!/^\d+$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isSafeInteger(value) ? value : null;
}

export function MasterPoskoScreen() {
  const hasLoadedRef = useRef(false);
  const [items, setItems] = useState<Posko[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [modalVisible, setModalVisible] = useState(false);
  const [editing, setEditing] = useState<Posko | null>(null);
  const [namaPosko, setNamaPosko] = useState('');
  const [alamat, setAlamat] = useState('');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [kapasitas, setKapasitas] = useState('');
  const [jmlPengungsi, setJmlPengungsi] = useState('0');
  const [mapRegion, setMapRegion] = useState(PADANG_REGION);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadItems = useCallback(async (showLoader: boolean) => {
    if (showLoader) setLoading(true);
    try {
      const { data } = await api.get<Posko[]>('/posko', {
        params: { include_inactive: true },
      });
      setItems(data);
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      setError(getApiErrorMessage(err, 'Gagal memuat data posko.'));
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
      return `${item.nama_posko} ${item.alamat}`.toLowerCase().includes(keyword);
    });
  }, [items, search, statusFilter]);

  const markerCoordinate = useMemo(() => {
    const parsedLat = parseDecimalInput(lat, 7);
    const parsedLng = parseDecimalInput(lng, 7);
    if (
      parsedLat.value === null ||
      parsedLng.value === null ||
      parsedLat.value < -90 ||
      parsedLat.value > 90 ||
      parsedLng.value < -180 ||
      parsedLng.value > 180
    ) {
      return null;
    }
    return { latitude: parsedLat.value, longitude: parsedLng.value };
  }, [lat, lng]);

  const openCreate = () => {
    setEditing(null);
    setNamaPosko('');
    setAlamat('');
    setLat('');
    setLng('');
    setKapasitas('');
    setJmlPengungsi('0');
    setMapRegion(PADANG_REGION);
    setFormError(null);
    setModalVisible(true);
  };

  const openEdit = (item: Posko) => {
    setEditing(item);
    setNamaPosko(item.nama_posko);
    setAlamat(item.alamat);
    setLat(String(item.lat));
    setLng(String(item.lng));
    setKapasitas(String(item.kapasitas_jiwa));
    setJmlPengungsi(String(item.jml_pengungsi));
    setMapRegion({
      latitude: item.lat,
      longitude: item.lng,
      latitudeDelta: 0.03,
      longitudeDelta: 0.03,
    });
    setFormError(null);
    setModalVisible(true);
  };

  const handleMapPress = (event: MapPressEvent) => {
    const coordinate = event.nativeEvent.coordinate;
    setLat(coordinate.latitude.toFixed(7));
    setLng(coordinate.longitude.toFixed(7));
    if (formError) setFormError(null);
  };

  const handleSave = async () => {
    if (!namaPosko.trim()) {
      setFormError('Nama posko wajib diisi.');
      return;
    }
    if (!alamat.trim()) {
      setFormError('Alamat posko wajib diisi.');
      return;
    }
    const parsedLat = parseDecimalInput(lat, 7);
    if (
      parsedLat.error ||
      parsedLat.value === null ||
      parsedLat.value < -90 ||
      parsedLat.value > 90
    ) {
      setFormError('Latitude harus berupa angka antara -90 dan 90.');
      return;
    }
    const parsedLng = parseDecimalInput(lng, 7);
    if (
      parsedLng.error ||
      parsedLng.value === null ||
      parsedLng.value < -180 ||
      parsedLng.value > 180
    ) {
      setFormError('Longitude harus berupa angka antara -180 dan 180.');
      return;
    }
    const kapasitasValue = parseIntInput(kapasitas);
    if (kapasitasValue === null || kapasitasValue <= 0) {
      setFormError('Kapasitas jiwa harus berupa bilangan bulat lebih dari 0.');
      return;
    }
    const pengungsiValue = parseIntInput(jmlPengungsi);
    if (pengungsiValue === null) {
      setFormError('Jumlah pengungsi harus berupa bilangan bulat 0 atau lebih.');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const payload = {
        nama_posko: namaPosko.trim(),
        alamat: alamat.trim(),
        lat: roundCoordinate(parsedLat.value),
        lng: roundCoordinate(parsedLng.value),
        kapasitas_jiwa: kapasitasValue,
        jml_pengungsi: pengungsiValue,
      };
      if (editing) {
        await api.put(`/posko/${editing.id}`, payload);
      } else {
        await api.post('/posko', payload);
      }
      setModalVisible(false);
      await loadItems(false);
    } catch (err) {
      setFormError(getApiErrorMessage(err, 'Gagal menyimpan data posko.'));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (item: Posko) => {
    try {
      await api.put(`/posko/${item.id}`, { is_active: !item.is_active });
      await loadItems(false);
    } catch (err) {
      Alert.alert('Gagal', getApiErrorMessage(err, 'Gagal mengubah status posko.'));
    }
  };

  const confirmToggle = (item: Posko) => {
    if (!item.is_active) {
      void toggleActive(item);
      return;
    }
    Alert.alert(
      'Nonaktifkan Posko',
      `Nonaktifkan posko "${item.nama_posko}"? Posko nonaktif tidak tampil pada peta dan daftar aktif.`,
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
        title="Data Posko Bencana"
        subtitle="Kelola lokasi posko, kapasitas, jumlah pengungsi, dan titik koordinat peta."
        searchPlaceholder="Cari nama atau alamat posko..."
        search={search}
        onSearchChange={setSearch}
        filters={STATUS_FILTERS}
        filterValue={statusFilter}
        onFilterChange={(value) => setStatusFilter(value as StatusFilter)}
        addLabel="Tambah Posko"
        onAdd={openCreate}
        loading={loading}
        error={error}
        onRetry={() => void loadItems(true)}
        isEmpty={filteredItems.length === 0}
        emptyTitle={items.length === 0 ? 'Belum Ada Posko' : 'Data Tidak Ditemukan'}
        emptyMessage={
          items.length === 0
            ? 'Tambahkan posko pertama untuk memulai pemantauan lokasi pengungsian.'
            : 'Ubah kata kunci pencarian atau filter status untuk melihat data lain.'
        }>
        {filteredItems.map((item) => {
          const urgency = item.status_urgensi ? URGENCY_META[item.status_urgensi] : null;
          return (
            <MasterCard
              key={item.id}
              title={item.nama_posko}
              badge={
                <View style={styles.badgeRow}>
                  {item.skor_prioritas !== null && item.skor_prioritas !== undefined ? (
                    <Badge
                      label={`Skor ${formatScore(item.skor_prioritas)}${
                        urgency ? ` · ${urgency.label}` : ''
                      }`}
                      tone={urgency?.tone ?? 'neutral'}
                    />
                  ) : null}
                  <Badge
                    label={item.is_active ? 'Aktif' : 'Nonaktif'}
                    tone={item.is_active ? 'success' : 'neutral'}
                  />
                </View>
              }
              onEdit={() => openEdit(item)}
              onToggleActive={() => confirmToggle(item)}
              isActive={item.is_active}>
              <MasterDetailRow label="Alamat" value={item.alamat} />
              <MasterDetailRow
                label="Koordinat"
                value={`${item.lat.toFixed(5)}, ${item.lng.toFixed(5)}`}
              />
              <MasterDetailRow
                label="Pengungsi"
                value={`${formatQuantity(item.jml_pengungsi, 0)} / ${formatQuantity(
                  item.kapasitas_jiwa,
                  0
                )} jiwa`}
              />
            </MasterCard>
          );
        })}
      </MasterListScaffold>

      <FormModal
        visible={modalVisible}
        title={editing ? 'Ubah Posko' : 'Tambah Posko'}
        onClose={() => setModalVisible(false)}
        onSubmit={() => void handleSave()}
        submitLabel="Simpan Posko"
        submitting={saving}
        error={formError}>
        <FormInput
          label="Nama Posko"
          value={namaPosko}
          onChangeText={(value) => {
            setNamaPosko(value);
            if (formError) setFormError(null);
          }}
          placeholder="Contoh: Posko SDN 12 Padang Barat"
          editable={!saving}
        />
        <FormInput
          label="Alamat"
          value={alamat}
          onChangeText={setAlamat}
          placeholder="Alamat lengkap posko"
          multiline
          editable={!saving}
        />

        <View style={styles.mapSection}>
          <Text style={styles.mapLabel}>Titik Koordinat Peta</Text>
          <Text style={styles.mapHelper}>
            Ketuk peta untuk memilih titik koordinat posko, atau isi manual di bawah.
          </Text>
          <View style={styles.mapFrame}>
            <MapView
              key={editing ? `posko-${editing.id}` : 'posko-baru'}
              style={styles.map}
              initialRegion={mapRegion}
              onPress={handleMapPress}
              scrollEnabled={false}
              zoomEnabled={false}
              pitchEnabled={false}
              rotateEnabled={false}
              toolbarEnabled={false}>
              {markerCoordinate ? (
                <Marker coordinate={markerCoordinate} pinColor={Colors.primary} />
              ) : null}
            </MapView>
          </View>
        </View>

        <FormInput
          label="Latitude"
          value={lat}
          onChangeText={setLat}
          placeholder="Contoh: -0.9471234"
          keyboardType="numbers-and-punctuation"
          editable={!saving}
        />
        <FormInput
          label="Longitude"
          value={lng}
          onChangeText={setLng}
          placeholder="Contoh: 100.4171234"
          keyboardType="numbers-and-punctuation"
          editable={!saving}
        />
        <FormInput
          label="Kapasitas Jiwa"
          value={kapasitas}
          onChangeText={setKapasitas}
          placeholder="Contoh: 500"
          keyboardType="number-pad"
          editable={!saving}
        />
        <FormInput
          label="Jumlah Pengungsi"
          value={jmlPengungsi}
          onChangeText={setJmlPengungsi}
          placeholder="0"
          keyboardType="number-pad"
          editable={!saving}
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
  mapSection: {
    gap: Spacing.xs,
  },
  mapLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  mapHelper: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.textSecondary,
  },
  mapFrame: {
    height: 190,
    marginTop: Spacing.xs,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    overflow: 'hidden',
    backgroundColor: Colors.surfaceContainer,
  },
  map: {
    flex: 1,
  },
});
