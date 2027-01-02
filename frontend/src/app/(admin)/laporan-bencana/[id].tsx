import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import * as Linking from 'expo-linking';
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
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
import { SafeAreaView } from 'react-native-safe-area-context';

import { api } from '@/api/client';
import { resolveFileUrl } from '@/api/config';
import { getApiErrorMessage } from '@/api/errors';
import { Badge } from '@/components/ui/Badge';
import { FormInput } from '@/components/ui/FormInput';
import { FormModal } from '@/components/ui/FormModal';
import { LocationPickerField } from '@/components/ui/LocationPickerField';
import { SelectField, type SelectOption } from '@/components/ui/SelectField';
import { ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import {
  fetchAdminLaporanBencanaDetail,
  tindakLanjutLaporanBencana,
} from '@/services/laporanBencanaService';
import type { Posko } from '@/types/admin';
import {
  getJenisBencanaLabel,
  getStatusLaporanMeta,
  getTingkatUrgensiLabel,
  type LaporanBencanaAdminDetailOut,
  type TingkatUrgensi,
} from '@/types/laporanBencana';
import {
  formatDateTime,
  formatQuantity,
  parseDecimalInput,
  roundCoordinate,
} from '@/utils/format';

function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters)) return '-';
  if (meters < 1000) return `${Math.round(meters)} m`;
  const km = meters / 1000;
  return `${new Intl.NumberFormat('id-ID', {
    minimumFractionDigits: km < 10 ? 1 : 0,
    maximumFractionDigits: 1,
  }).format(km)} km`;
}

function getUrgencyOverlayPalette(urgensi: TingkatUrgensi) {
  switch (urgensi) {
    case 'kritis':
      return {
        backgroundColor: Colors.statusMendesak,
        color: Colors.onPrimary,
      };
    case 'tinggi':
      return {
        backgroundColor: Colors.warningContainer,
        color: Colors.onWarningContainer,
      };
    case 'sedang':
      return {
        backgroundColor: Colors.primaryContainer,
        color: Colors.onPrimaryContainer,
      };
    case 'rendah':
      return {
        backgroundColor: Colors.successContainer,
        color: Colors.onSuccessContainer,
      };
  }
}

function normalizePhoneForTel(raw: string): string {
  return raw.replace(/[^\d+]/g, '');
}

function normalizePhoneForWa(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('62')) return digits;
  return digits;
}

function parseIntInput(raw: string): number | null {
  const normalized = raw.trim();
  if (!/^\d+$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isSafeInteger(value) ? value : null;
}

export default function AdminLaporanBencanaDetailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const laporanId = useMemo(() => {
    const raw = Array.isArray(params.id) ? params.id[0] : params.id;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }, [params.id]);

  const requestSeqRef = useRef(0);
  const hasLoadedRef = useRef(false);

  const [detail, setDetail] = useState<LaporanBencanaAdminDetailOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);

  const [selectedPoskoId, setSelectedPoskoId] = useState<number | null>(null);
  const [allPoskoList, setAllPoskoList] = useState<Posko[]>([]);
  const [submittingAction, setSubmittingAction] = useState(false);

  // Modal Tolak
  const [tolakVisible, setTolakVisible] = useState(false);
  const [alasanTolak, setAlasanTolak] = useState('');
  const [tolakError, setTolakError] = useState<string | null>(null);

  // Modal Buat Posko Baru
  const [poskoModalVisible, setPoskoModalVisible] = useState(false);
  const [namaPoskoBaru, setNamaPoskoBaru] = useState('');
  const [kecamatanBaru, setKecamatanBaru] = useState('');
  const [alamatBaru, setAlamatBaru] = useState('');
  const [kapasitasBaru, setKapasitasBaru] = useState('200');
  const [pengungsiBaru, setPengungsiBaru] = useState('0');
  const [latBaru, setLatBaru] = useState('');
  const [lngBaru, setLngBaru] = useState('');
  const [kontakBaru, setKontakBaru] = useState('');
  const [poskoError, setPoskoError] = useState<string | null>(null);

  const loadDetail = useCallback(
    async (showLoader: boolean) => {
      if (laporanId === null) {
        setError('ID laporan bencana tidak valid.');
        setLoading(false);
        return;
      }
      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      if (showLoader) setLoading(true);
      try {
        const [detailRes, poskoRes] = await Promise.all([
          fetchAdminLaporanBencanaDetail(laporanId),
          api
            .get<Posko[]>('/posko', { params: { include_inactive: false } })
            .catch(() => null),
        ]);
        if (requestSeqRef.current !== seq) return;

        setDetail(detailRes);
        setImageFailed(false);
        if (poskoRes !== null) {
          setAllPoskoList(poskoRes.data.filter((p) => p.is_active));
        }
        setSelectedPoskoId((prev) => {
          if (detailRes.posko_id !== null) return detailRes.posko_id;
          if (prev !== null) return prev;
          return detailRes.posko_terdekat[0]?.id ?? null;
        });
        setError(null);
        hasLoadedRef.current = true;
      } catch (err) {
        if (requestSeqRef.current !== seq) return;
        setError(getApiErrorMessage(err, 'Gagal memuat detail laporan bencana.'));
      } finally {
        if (requestSeqRef.current === seq) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [laporanId]
  );

  useFocusEffect(
    useCallback(() => {
      void loadDetail(!hasLoadedRef.current);
      return () => {
        requestSeqRef.current += 1;
      };
    }, [loadDetail])
  );

  const handleRefresh = () => {
    setRefreshing(true);
    void loadDetail(false);
  };

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/laporan-bencana' as Href);
  };

  const openExternal = async (url: string, fallbackTitle: string) => {
    try {
      const supported = await Linking.canOpenURL(url);
      if (!supported) {
        Alert.alert(
          fallbackTitle,
          'Perangkat tidak memiliki aplikasi yang mendukung tautan ini.'
        );
        return;
      }
      await Linking.openURL(url);
    } catch {
      Alert.alert(fallbackTitle, 'Tidak dapat membuka tautan eksternal.');
    }
  };

  const handleOpenMaps = () => {
    if (!detail) return;
    const url = `https://www.google.com/maps/search/?api=1&query=${detail.lat},${detail.lng}`;
    void openExternal(url, 'Gagal Membuka Google Maps');
  };

  const handleCallReporter = () => {
    if (!detail) return;
    const tel = normalizePhoneForTel(detail.no_hp_pelapor);
    if (!tel) return;
    void openExternal(`tel:${tel}`, 'Gagal Membuka Telepon');
  };

  const handleWhatsAppReporter = () => {
    if (!detail) return;
    const waNumber = normalizePhoneForWa(detail.no_hp_pelapor);
    if (!waNumber) return;
    const text = encodeURIComponent(
      `Halo ${detail.nama_pelapor}, kami dari BPBD/Pusdalops LogiSiaga Kota Padang menindaklanjuti laporan bencana ${detail.kode_laporan ?? ''}.`
    );
    void openExternal(
      `https://wa.me/${waNumber}?text=${text}`,
      'Gagal Membuka WhatsApp'
    );
  };

  const poskoOptions = useMemo<SelectOption[]>(() => {
    return allPoskoList.map((p) => ({
      value: p.id,
      label: p.nama_posko,
      description: `${p.alamat} • ${formatQuantity(p.jml_pengungsi, 0)}/${formatQuantity(p.kapasitas_jiwa, 0)} jiwa`,
    }));
  }, [allPoskoList]);

  const selectedPoskoInfo = useMemo(() => {
    if (selectedPoskoId === null) return null;
    const near = detail?.posko_terdekat.find((p) => p.id === selectedPoskoId);
    if (near) return { id: near.id, nama_posko: near.nama_posko };
    const anyPosko = allPoskoList.find((p) => p.id === selectedPoskoId);
    if (anyPosko) return { id: anyPosko.id, nama_posko: anyPosko.nama_posko };
    return null;
  }, [allPoskoList, detail?.posko_terdekat, selectedPoskoId]);

  const openBuatPoskoModal = () => {
    if (!detail) return;
    setNamaPoskoBaru('');
    setKecamatanBaru('');
    setAlamatBaru(detail.alamat);
    setKapasitasBaru(String(Math.max(200, detail.estimasi_terdampak)));
    setPengungsiBaru(String(detail.estimasi_terdampak));
    setLatBaru(detail.lat.toFixed(7));
    setLngBaru(detail.lng.toFixed(7));
    setKontakBaru(detail.no_hp_pelapor);
    setPoskoError(null);
    setPoskoModalVisible(true);
  };

  const handleTautkanPosko = () => {
    if (!detail || selectedPoskoId === null) {
      Alert.alert(
        'Pilih Posko',
        'Pilih salah satu posko terdekat atau posko aktif lainnya terlebih dahulu.'
      );
      return;
    }
    const targetName = selectedPoskoInfo?.nama_posko ?? `Posko #${selectedPoskoId}`;
    Alert.alert(
      'Tautkan ke Posko',
      `Tautkan laporan ${detail.kode_laporan ?? ''} ke "${targetName}" dan ubah status menjadi Sedang Diproses?`,
      [
        { text: 'Batal', style: 'cancel' },
        {
          text: 'Tautkan',
          onPress: () => {
            void (async () => {
              setSubmittingAction(true);
              try {
                const updated = await tindakLanjutLaporanBencana(detail.id, {
                  aksi: 'tautkan_posko',
                  posko_id: selectedPoskoId,
                });
                setDetail(updated);
                Alert.alert(
                  'Berhasil Ditautkan',
                  `Laporan telah ditautkan ke ${updated.nama_posko ?? targetName}.`
                );
              } catch (err) {
                Alert.alert(
                  'Gagal Menautkan Posko',
                  getApiErrorMessage(err, 'Terjadi kesalahan saat menautkan posko.')
                );
              } finally {
                setSubmittingAction(false);
              }
            })();
          },
        },
      ]
    );
  };

  const handleSubmitBuatPosko = async () => {
    if (!detail) return;
    if (!namaPoskoBaru.trim()) {
      setPoskoError('Nama posko wajib diisi.');
      return;
    }
    if (!alamatBaru.trim()) {
      setPoskoError('Alamat posko wajib diisi.');
      return;
    }
    const parsedLat = parseDecimalInput(latBaru, 7);
    if (
      parsedLat.error ||
      parsedLat.value === null ||
      parsedLat.value < -90 ||
      parsedLat.value > 90
    ) {
      setPoskoError('Latitude harus berada di antara -90 dan 90.');
      return;
    }
    const parsedLng = parseDecimalInput(lngBaru, 7);
    if (
      parsedLng.error ||
      parsedLng.value === null ||
      parsedLng.value < -180 ||
      parsedLng.value > 180
    ) {
      setPoskoError('Longitude harus berada di antara -180 dan 180.');
      return;
    }
    const kapasitasVal = parseIntInput(kapasitasBaru);
    if (kapasitasVal === null || kapasitasVal <= 0) {
      setPoskoError('Kapasitas jiwa harus berupa bilangan bulat lebih dari 0.');
      return;
    }
    const pengungsiVal = parseIntInput(pengungsiBaru);
    if (pengungsiVal === null) {
      setPoskoError('Jumlah pengungsi harus berupa bilangan bulat 0 atau lebih.');
      return;
    }

    setSubmittingAction(true);
    setPoskoError(null);
    try {
      const updated = await tindakLanjutLaporanBencana(detail.id, {
        aksi: 'buat_posko',
        posko_baru: {
          nama_posko: namaPoskoBaru.trim(),
          kecamatan: kecamatanBaru.trim() || null,
          alamat: alamatBaru.trim(),
          kapasitas_jiwa: kapasitasVal,
          jml_pengungsi: pengungsiVal,
          lat: roundCoordinate(parsedLat.value),
          lng: roundCoordinate(parsedLng.value),
          kontak_posko: kontakBaru.trim() || null,
        },
      });
      setDetail(updated);
      setSelectedPoskoId(updated.posko_id);
      setPoskoModalVisible(false);
      Alert.alert(
        'Posko Baru Dibuka',
        `Posko "${updated.nama_posko ?? namaPoskoBaru.trim()}" berhasil dibuat dan ditautkan ke laporan ini. Posko kini muncul di daftar posko & Peta Posko.`
      );
    } catch (err) {
      setPoskoError(getApiErrorMessage(err, 'Gagal membuka posko baru.'));
    } finally {
      setSubmittingAction(false);
    }
  };

  const handleSubmitTolak = async () => {
    if (!detail) return;
    const reason = alasanTolak.trim();
    if (!reason) {
      setTolakError('Alasan penolakan wajib diisi.');
      return;
    }
    setSubmittingAction(true);
    setTolakError(null);
    try {
      const updated = await tindakLanjutLaporanBencana(detail.id, {
        aksi: 'tolak',
        alasan_tolak: reason,
      });
      setDetail(updated);
      setTolakVisible(false);
      setAlasanTolak('');
      Alert.alert('Laporan Ditolak', 'Status laporan berhasil diperbarui menjadi Ditolak.');
    } catch (err) {
      setTolakError(getApiErrorMessage(err, 'Gagal menolak laporan.'));
    } finally {
      setSubmittingAction(false);
    }
  };

  const handleTandaiSelesai = () => {
    if (!detail) return;
    Alert.alert(
      'Tandai Selesai',
      `Nyatakan penanganan laporan ${detail.kode_laporan ?? ''} telah selesai?`,
      [
        { text: 'Batal', style: 'cancel' },
        {
          text: 'Tandai Selesai',
          onPress: () => {
            void (async () => {
              setSubmittingAction(true);
              try {
                const updated = await tindakLanjutLaporanBencana(detail.id, {
                  aksi: 'selesai',
                });
                setDetail(updated);
                Alert.alert(
                  'Penanganan Selesai',
                  'Status laporan berhasil diperbarui menjadi Selesai.'
                );
              } catch (err) {
                Alert.alert(
                  'Gagal Memperbarui',
                  getApiErrorMessage(err, 'Gagal menandai laporan selesai.')
                );
              } finally {
                setSubmittingAction(false);
              }
            })();
          },
        },
      ]
    );
  };

  const fotoUrl = detail ? resolveFileUrl(detail.foto_kejadian_url) : null;
  const statusMeta = detail ? getStatusLaporanMeta(detail.status) : null;
  const urgencyPalette = detail
    ? getUrgencyOverlayPalette(detail.tingkat_urgensi)
    : null;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Kembali ke daftar laporan bencana"
          onPress={handleBack}
          style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}>
          <Ionicons name="arrow-back" size={22} color={Colors.text} />
        </Pressable>
        <View style={styles.headerTextBlock}>
          <Text style={styles.headerTitle}>Detail Laporan</Text>
          {detail?.kode_laporan ? (
            <Text style={styles.headerKode}>{detail.kode_laporan}</Text>
          ) : null}
        </View>
      </View>

      {loading && !detail ? (
        <View style={styles.stateWrap}>
          <LoadingState message="Memuat detail laporan bencana..." />
        </View>
      ) : error && !detail ? (
        <View style={styles.stateWrap}>
          <ErrorState message={error} onRetry={() => void loadDetail(true)} />
        </View>
      ) : detail && statusMeta && urgencyPalette ? (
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
          {error ? (
            <ErrorState message={error} onRetry={() => void loadDetail(true)} />
          ) : null}

          {fotoUrl && !imageFailed ? (
            <View style={styles.photoCard}>
              <Image
                source={{ uri: fotoUrl }}
                style={styles.photo}
                contentFit="cover"
                onError={() => setImageFailed(true)}
              />
              <View style={styles.photoOverlayTop}>
                <View
                  style={[
                    styles.urgencyOverlayPill,
                    { backgroundColor: urgencyPalette.backgroundColor },
                  ]}>
                  <Text
                    style={[
                      styles.urgencyOverlayText,
                      { color: urgencyPalette.color },
                    ]}>
                    {getTingkatUrgensiLabel(detail.tingkat_urgensi)}
                  </Text>
                </View>
                <Badge label={statusMeta.label} tone={statusMeta.tone} />
              </View>
            </View>
          ) : (
            <View style={styles.noPhotoCard}>
              <View style={styles.noPhotoBadgeRow}>
                <View
                  style={[
                    styles.urgencyOverlayPill,
                    { backgroundColor: urgencyPalette.backgroundColor },
                  ]}>
                  <Text
                    style={[
                      styles.urgencyOverlayText,
                      { color: urgencyPalette.color },
                    ]}>
                    {getTingkatUrgensiLabel(detail.tingkat_urgensi)}
                  </Text>
                </View>
                <Badge label={statusMeta.label} tone={statusMeta.tone} />
              </View>
              <View style={styles.noPhotoRow}>
                <Ionicons
                  name="image-outline"
                  size={20}
                  color={Colors.textSecondary}
                />
                <Text style={styles.noPhotoText}>
                  {fotoUrl
                    ? 'Foto kejadian gagal dimuat. Tarik ke bawah untuk memuat ulang token foto.'
                    : 'Pelapor tidak melampirkan foto kejadian.'}
                </Text>
              </View>
            </View>
          )}

          <View style={styles.card}>
            <Text style={styles.disasterTitle}>
              {getJenisBencanaLabel(detail.jenis_bencana)}
            </Text>
            <Text style={styles.description}>{detail.deskripsi}</Text>

            <View style={styles.metricRow}>
              <View style={styles.metricBox}>
                <Text style={styles.metricLabel}>Estimasi Terdampak</Text>
                <Text style={styles.metricValue}>
                  {formatQuantity(detail.estimasi_terdampak, 0)} jiwa
                </Text>
              </View>
              <View style={styles.metricBox}>
                <Text style={styles.metricLabel}>Waktu Lapor</Text>
                <Text style={styles.metricValueSmall}>
                  {formatDateTime(detail.created_at)} WIB
                </Text>
              </View>
            </View>

            <View style={styles.locationBlock}>
              <Ionicons
                name="location"
                size={18}
                color={Colors.statusMendesak}
                style={styles.locationIcon}
              />
              <View style={styles.locationTextBlock}>
                <Text style={styles.addressText}>{detail.alamat}</Text>
                <Text style={styles.coordText}>
                  {detail.lat.toFixed(5)}, {detail.lng.toFixed(5)}
                </Text>
              </View>
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Buka titik lokasi di Google Maps"
              onPress={handleOpenMaps}
              style={({ pressed }) => [
                styles.mapLinkButton,
                pressed && styles.pressed,
              ]}>
              <Ionicons name="open-outline" size={18} color={Colors.primary} />
              <Text style={styles.mapLinkButtonText}>Buka Google Maps</Text>
            </Pressable>

            <View style={styles.divider} />

            <View style={styles.reporterRow}>
              <View style={styles.reporterInfo}>
                <Text style={styles.reporterLabel}>Pelapor</Text>
                <Text style={styles.reporterName}>{detail.nama_pelapor}</Text>
                <Text style={styles.reporterPhone}>{detail.no_hp_pelapor}</Text>
              </View>
              <View style={styles.reporterActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Telepon ${detail.nama_pelapor}`}
                  onPress={handleCallReporter}
                  style={({ pressed }) => [
                    styles.iconActionButton,
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons name="call-outline" size={20} color={Colors.primary} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Hubungi WhatsApp ${detail.nama_pelapor}`}
                  onPress={handleWhatsAppReporter}
                  style={({ pressed }) => [
                    styles.iconActionButton,
                    styles.waActionButton,
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons
                    name="logo-whatsapp"
                    size={20}
                    color={Colors.onSuccessContainer}
                  />
                </Pressable>
              </View>
            </View>
          </View>

          {detail.status === 'ditolak' ? (
            <View style={styles.rejectedBanner}>
              <Ionicons
                name="close-circle"
                size={20}
                color={Colors.statusMendesak}
              />
              <View style={styles.bannerTextBlock}>
                <Text style={styles.rejectedTitle}>Laporan Ditolak</Text>
                <Text style={styles.rejectedText}>
                  {detail.alasan_tolak || 'Tidak ada keterangan penolakan.'}
                </Text>
                {detail.ditinjau_at ? (
                  <Text style={styles.bannerTime}>
                    Ditinjau: {formatDateTime(detail.ditinjau_at)} WIB
                  </Text>
                ) : null}
              </View>
            </View>
          ) : null}

          {detail.status === 'selesai' ? (
            <View style={styles.completedBanner}>
              <Ionicons
                name="checkmark-circle"
                size={20}
                color={Colors.statusAman}
              />
              <View style={styles.bannerTextBlock}>
                <Text style={styles.completedTitle}>Penanganan Selesai</Text>
                <Text style={styles.completedText}>
                  Laporan ini telah selesai ditindaklanjuti oleh petugas.
                </Text>
                {detail.ditinjau_at ? (
                  <Text style={styles.bannerTime}>
                    Diverifikasi: {formatDateTime(detail.ditinjau_at)} WIB
                  </Text>
                ) : null}
              </View>
            </View>
          ) : null}

          {detail.posko ? (
            <View style={styles.card}>
              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>Posko Penanganan Tertaut</Text>
                <Badge
                  label={detail.posko.is_active ? 'Aktif' : 'Nonaktif'}
                  tone={detail.posko.is_active ? 'success' : 'neutral'}
                />
              </View>
              <Text style={styles.linkedPoskoName}>{detail.posko.nama_posko}</Text>
              <Text style={styles.linkedPoskoMeta}>{detail.posko.alamat}</Text>
              <View style={styles.linkedStatsRow}>
                <Text style={styles.linkedStatsText}>
                  Pengungsi: {formatQuantity(detail.posko.jml_pengungsi, 0)} /{' '}
                  {formatQuantity(detail.posko.kapasitas_jiwa, 0)} jiwa
                </Text>
                <Text style={styles.coordText}>
                  {detail.posko.lat.toFixed(4)}, {detail.posko.lng.toFixed(4)}
                </Text>
              </View>
              <View style={styles.linkedActionRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Lihat di Peta Posko"
                  onPress={() => router.push('/peta-posko-admin' as Href)}
                  style={({ pressed }) => [
                    styles.outlineNavyButton,
                    styles.flexButton,
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons name="map-outline" size={18} color={Colors.primary} />
                  <Text style={styles.outlineNavyButtonText}>Peta Posko</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Buat Pengiriman"
                  onPress={() => router.push('/create-pengiriman' as Href)}
                  style={({ pressed }) => [
                    styles.outlineNavyButton,
                    styles.flexButton,
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons name="car-outline" size={18} color={Colors.primary} />
                  <Text style={styles.outlineNavyButtonText}>Buat Pengiriman</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {detail.status === 'menunggu' ? (
            <>
              <View style={styles.card}>
                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>Posko Terdekat</Text>
                  <Text style={styles.sectionHint}>Maks. 3 posko aktif</Text>
                </View>

                {detail.posko_terdekat.length === 0 ? (
                  <Text style={styles.emptyNearestText}>
                    Belum ada posko aktif di sekitar lokasi kejadian. Buka posko
                    baru untuk memulai penanganan.
                  </Text>
                ) : (
                  <View style={styles.nearestList}>
                    {detail.posko_terdekat.map((posko) => {
                      const isSelected = selectedPoskoId === posko.id;
                      return (
                        <Pressable
                          key={posko.id}
                          accessibilityRole="button"
                          accessibilityState={{ selected: isSelected }}
                          accessibilityLabel={`Pilih ${posko.nama_posko}`}
                          onPress={() => setSelectedPoskoId(posko.id)}
                          style={({ pressed }) => [
                            styles.nearestCard,
                            isSelected && styles.nearestCardSelected,
                            pressed && styles.pressed,
                          ]}>
                          <View style={styles.nearestTop}>
                            <Ionicons
                              name={
                                isSelected
                                  ? 'radio-button-on'
                                  : 'radio-button-off'
                              }
                              size={20}
                              color={
                                isSelected ? Colors.primary : Colors.outline
                              }
                            />
                            <View style={styles.nearestTextBlock}>
                              <Text style={styles.nearestName}>
                                {posko.nama_posko}
                              </Text>
                              <Text
                                style={styles.nearestAddress}
                                numberOfLines={2}>
                                {posko.alamat}
                              </Text>
                            </View>
                            <Text style={styles.nearestDistance}>
                              {formatDistanceMeters(posko.jarak_meter)}
                            </Text>
                          </View>
                          <View style={styles.nearestMetaRow}>
                            <Text style={styles.nearestOccupancy}>
                              {formatQuantity(posko.jml_pengungsi, 0)}/
                              {formatQuantity(posko.kapasitas_jiwa, 0)} jiwa
                            </Text>
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                )}

                {poskoOptions.length > 0 ? (
                  <SelectField
                    label="Atau Pilih Posko Aktif Lainnya"
                    placeholder="Cari dari seluruh posko aktif..."
                    modalTitle="Pilih Posko Penanganan"
                    searchPlaceholder="Cari nama atau alamat posko..."
                    searchable
                    value={selectedPoskoId}
                    options={poskoOptions}
                    onSelect={(value) => setSelectedPoskoId(Number(value))}
                  />
                ) : null}
              </View>

              <View style={styles.actionStack}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Tautkan ke Posko Terpilih"
                  disabled={submittingAction || selectedPoskoId === null}
                  onPress={handleTautkanPosko}
                  style={({ pressed }) => [
                    styles.primaryActionButton,
                    (submittingAction || selectedPoskoId === null) &&
                      styles.disabled,
                    pressed && styles.pressed,
                  ]}>
                  {submittingAction ? (
                    <ActivityIndicator size="small" color={Colors.onPrimary} />
                  ) : (
                    <Text style={styles.primaryActionText}>
                      Tautkan ke Posko Terpilih
                    </Text>
                  )}
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Verifikasi dan Buka Posko Baru"
                  disabled={submittingAction}
                  onPress={openBuatPoskoModal}
                  style={({ pressed }) => [
                    styles.outlineNavyButton,
                    submittingAction && styles.disabled,
                    pressed && styles.pressed,
                  ]}>
                  <Text style={styles.outlineNavyButtonText}>
                    Verifikasi & Buka Posko Baru
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Tolak Laporan"
                  disabled={submittingAction}
                  onPress={() => {
                    setTolakError(null);
                    setTolakVisible(true);
                  }}
                  style={({ pressed }) => [
                    styles.outlineDangerButton,
                    submittingAction && styles.disabled,
                    pressed && styles.pressed,
                  ]}>
                  <Text style={styles.outlineDangerButtonText}>
                    Tolak Laporan
                  </Text>
                </Pressable>
              </View>
            </>
          ) : null}

          {detail.status === 'diproses' ? (
            <View style={styles.actionStack}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Tandai Selesai"
                disabled={submittingAction}
                onPress={handleTandaiSelesai}
                style={({ pressed }) => [
                  styles.primaryActionButton,
                  submittingAction && styles.disabled,
                  pressed && styles.pressed,
                ]}>
                {submittingAction ? (
                  <ActivityIndicator size="small" color={Colors.onPrimary} />
                ) : (
                  <>
                    <Ionicons
                      name="checkmark-done-outline"
                      size={20}
                      color={Colors.onPrimary}
                    />
                    <Text style={styles.primaryActionText}>Tandai Selesai</Text>
                  </>
                )}
              </Pressable>
            </View>
          ) : null}
        </ScrollView>
      ) : null}

      <FormModal
        visible={tolakVisible}
        title="Tolak Laporan Bencana"
        onClose={() => setTolakVisible(false)}
        onSubmit={() => void handleSubmitTolak()}
        submitLabel="Konfirmasi Tolak Laporan"
        submitting={submittingAction}
        error={tolakError}>
        <Text style={styles.modalHint}>
          Tuliskan alasan penolakan secara jelas. Alasan ini akan terlihat oleh
          pelapor saat melacak kode {detail?.kode_laporan ?? ''}.
        </Text>
        <FormInput
          label="Alasan Penolakan"
          value={alasanTolak}
          onChangeText={(val) => {
            setAlasanTolak(val);
            if (tolakError) setTolakError(null);
          }}
          placeholder="Contoh: Laporan duplikat dengan BNC-20270101-00001 atau lokasi tidak terkonfirmasi."
          multiline
          editable={!submittingAction}
        />
      </FormModal>

      <FormModal
        visible={poskoModalVisible}
        title="Verifikasi & Buka Posko Baru"
        onClose={() => setPoskoModalVisible(false)}
        onSubmit={() => void handleSubmitBuatPosko()}
        submitLabel="Buat Posko & Tautkan Laporan"
        submitting={submittingAction}
        error={poskoError}>
        <Text style={styles.modalHint}>
          Sistem akan membuat posko aktif baru dan menautkan laporan ini dalam
          satu transaksi. Skor prioritas SAW langsung dihitung otomatis.
        </Text>
        <FormInput
          label="Nama Posko Baru"
          value={namaPoskoBaru}
          onChangeText={(val) => {
            setNamaPoskoBaru(val);
            if (poskoError) setPoskoError(null);
          }}
          placeholder="Contoh: Posko Darurat Kel. Kuranji"
          editable={!submittingAction}
        />
        <FormInput
          label="Kecamatan (Opsional)"
          value={kecamatanBaru}
          onChangeText={setKecamatanBaru}
          placeholder="Contoh: Kuranji"
          editable={!submittingAction}
        />
        <FormInput
          label="Alamat Lengkap Posko"
          value={alamatBaru}
          onChangeText={setAlamatBaru}
          placeholder="Alamat posko penanganan"
          multiline
          editable={!submittingAction}
        />
        <LocationPickerField
          lat={latBaru}
          lng={lngBaru}
          onChangeCoords={(nextLat, nextLng) => {
            setLatBaru(nextLat);
            setLngBaru(nextLng);
            if (poskoError) setPoskoError(null);
          }}
          disabled={submittingAction}
        />
        <FormInput
          label="Kapasitas Jiwa"
          value={kapasitasBaru}
          onChangeText={setKapasitasBaru}
          placeholder="Contoh: 300"
          keyboardType="number-pad"
          editable={!submittingAction}
        />
        <FormInput
          label="Jumlah Pengungsi Awal"
          value={pengungsiBaru}
          onChangeText={setPengungsiBaru}
          placeholder="Diisi otomatis dari estimasi terdampak"
          keyboardType="number-pad"
          editable={!submittingAction}
        />
        <FormInput
          label="Kontak Posko (Opsional)"
          value={kontakBaru}
          onChangeText={setKontakBaru}
          placeholder="Contoh: 0812xxxxxxxx"
          keyboardType="phone-pad"
          editable={!submittingAction}
        />
      </FormModal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  header: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  backButton: {
    width: 48,
    height: 48,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTextBlock: {
    flex: 1,
    gap: 1,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: Colors.text,
  },
  headerKode: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  stateWrap: {
    flex: 1,
    padding: Spacing.pageMargin,
    justifyContent: 'center',
  },
  content: {
    padding: Spacing.pageMargin,
    gap: Spacing.md,
    paddingBottom: Spacing.section,
  },
  photoCard: {
    position: 'relative',
    height: 220,
    borderRadius: Radius.xl,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceContainer,
  },
  photo: {
    width: '100%',
    height: '100%',
  },
  photoOverlayTop: {
    position: 'absolute',
    top: Spacing.md,
    left: Spacing.md,
    right: Spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  urgencyOverlayPill: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 5,
    borderRadius: Radius.full,
  },
  urgencyOverlayText: {
    fontSize: 12,
    fontWeight: '700',
  },
  noPhotoCard: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  noPhotoBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  noPhotoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  noPhotoText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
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
  disasterTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: Colors.text,
  },
  description: {
    fontSize: 15,
    lineHeight: 22,
    color: Colors.textSecondary,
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
    fontSize: 17,
    fontWeight: '700',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  metricValueSmall: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  locationBlock: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
  },
  locationIcon: {
    marginTop: 2,
  },
  locationTextBlock: {
    flex: 1,
    gap: 2,
  },
  addressText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.text,
  },
  coordText: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  mapLinkButton: {
    minHeight: 48,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  mapLinkButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
  },
  divider: {
    height: 1,
    backgroundColor: Colors.surfaceContainer,
  },
  reporterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  reporterInfo: {
    flex: 1,
    gap: 2,
  },
  reporterLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  reporterName: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.text,
  },
  reporterPhone: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.textSecondary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  reporterActions: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  iconActionButton: {
    width: 48,
    height: 48,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  waActionButton: {
    borderColor: Colors.statusAman,
    backgroundColor: Colors.successContainer,
  },
  rejectedBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.statusMendesak,
    backgroundColor: Colors.dangerContainer,
  },
  completedBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.statusAman,
    backgroundColor: Colors.successContainer,
  },
  bannerTextBlock: {
    flex: 1,
    gap: 2,
  },
  rejectedTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.onDangerContainer,
  },
  rejectedText: {
    fontSize: 13,
    lineHeight: 19,
    color: Colors.onDangerContainer,
  },
  completedTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.onSuccessContainer,
  },
  completedText: {
    fontSize: 13,
    lineHeight: 19,
    color: Colors.onSuccessContainer,
  },
  bannerTime: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
    marginTop: 2,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  sectionTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: '700',
    color: Colors.text,
  },
  sectionHint: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  linkedPoskoName: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  linkedPoskoMeta: {
    fontSize: 13,
    lineHeight: 19,
    color: Colors.textSecondary,
  },
  linkedStatsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: Spacing.xs,
    padding: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.surfaceLow,
  },
  linkedStatsText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  linkedActionRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  flexButton: {
    flex: 1,
  },
  emptyNearestText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.textSecondary,
  },
  nearestList: {
    gap: Spacing.sm,
  },
  nearestCard: {
    gap: Spacing.xs,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  nearestCardSelected: {
    borderWidth: 2,
    borderColor: Colors.primary,
    backgroundColor: Colors.surfaceLow,
  },
  nearestTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
  },
  nearestTextBlock: {
    flex: 1,
    gap: 2,
  },
  nearestName: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.text,
  },
  nearestAddress: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.textSecondary,
  },
  nearestDistance: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  nearestMetaRow: {
    paddingLeft: 28,
  },
  nearestOccupancy: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  actionStack: {
    gap: Spacing.sm,
  },
  primaryActionButton: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  primaryActionText: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.onPrimary,
  },
  outlineNavyButton: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1.5,
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
  },
  outlineNavyButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
  },
  outlineDangerButton: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1.5,
    borderColor: Colors.statusMendesak,
    backgroundColor: Colors.surface,
  },
  outlineDangerButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.statusMendesak,
  },
  modalHint: {
    fontSize: 13,
    lineHeight: 19,
    color: Colors.textSecondary,
  },
  pressed: {
    opacity: 0.85,
  },
  disabled: {
    opacity: 0.55,
  },
});
