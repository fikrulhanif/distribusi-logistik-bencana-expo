import { Ionicons } from '@expo/vector-icons';
import { isAxiosError } from 'axios';
import * as Crypto from 'expo-crypto';
import { Image } from 'expo-image';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { useRouter, type Href } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import MapView, { Marker } from 'react-native-maps';
import { SafeAreaView } from 'react-native-safe-area-context';

import { getApiErrorMessage } from '@/api/errors';
import { KameraBuktiModal } from '@/components/screens/relawan/KameraBuktiModal';
import { BackLink } from '@/components/ui/BackLink';
import { FormInput } from '@/components/ui/FormInput';
import { LocationPickerField } from '@/components/ui/LocationPickerField';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import {
  submitPublicLaporanBencana,
  upsertSavedPublicReport,
} from '@/services/laporanBencanaService';
import {
  JENIS_BENCANA_OPTIONS,
  TINGKAT_URGENSI_OPTIONS,
  type JenisBencana,
  type TingkatUrgensi,
  type UploadFotoLaporan,
} from '@/types/laporanBencana';
import { parseDecimalInput } from '@/utils/format';

const PADANG_FALLBACK = {
  lat: -0.9471,
  lng: 100.4172,
};

function formatReverseAddress(address: Location.LocationGeocodedAddress): string {
  const streetLine = address.street
    ? address.streetNumber
      ? `${address.street} No. ${address.streetNumber}`
      : address.street
    : '';

  const rawParts = [
    streetLine,
    address.district,
    address.city,
    address.region,
  ];
  const uniqueParts: string[] = [];
  for (const part of rawParts) {
    const cleaned = part?.trim();
    if (!cleaned) continue;
    if (uniqueParts.some((item) => item.toLowerCase() === cleaned.toLowerCase())) {
      continue;
    }
    uniqueParts.push(cleaned);
  }
  return uniqueParts.join(', ') || address.formattedAddress?.trim() || '';
}

async function compressGalleryImage(uri: string): Promise<string> {
  const context = ImageManipulator.manipulate(uri);
  try {
    context.resize({ width: 1024 });
    const rendered = await context.renderAsync();
    try {
      const saved = await rendered.saveAsync({
        compress: 0.7,
        format: SaveFormat.JPEG,
      });
      return saved.uri;
    } finally {
      rendered.release();
    }
  } finally {
    context.release();
  }
}

type GpsLookupResult =
  | {
      status: 'acquired';
      message: string;
      coords: { latitude: number; longitude: number };
      suggestedAddress: string | null;
    }
  | {
      status: 'fallback';
      message: string;
      alertTitle: string;
      alertMessage: string;
    };

async function lookupCurrentGps(fillAddressIfEmpty: boolean): Promise<GpsLookupResult> {
  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (permission.status !== 'granted') {
      return {
        status: 'fallback',
        message:
          'Izin GPS tidak aktif. Menggunakan titik awal Kota Padang — silakan sesuaikan di peta.',
        alertTitle: 'Izin Lokasi Diperlukan',
        alertMessage:
          'Aktifkan izin lokasi atau pilih titik kejadian langsung melalui peta Kota Padang.',
      };
    }

    let coords: { latitude: number; longitude: number } | null = null;
    try {
      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      if (
        Number.isFinite(position.coords.latitude) &&
        Number.isFinite(position.coords.longitude)
      ) {
        coords = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
        };
      }
    } catch {
      // Coba posisi terakhir yang tersimpan.
    }

    if (!coords) {
      try {
        const lastKnown = await Location.getLastKnownPositionAsync({
          maxAge: 5 * 60 * 1000,
        });
        if (
          lastKnown &&
          Number.isFinite(lastKnown.coords.latitude) &&
          Number.isFinite(lastKnown.coords.longitude)
        ) {
          coords = {
            latitude: lastKnown.coords.latitude,
            longitude: lastKnown.coords.longitude,
          };
        }
      } catch {
        // Biarkan fallback Kota Padang digunakan.
      }
    }

    if (!coords) {
      return {
        status: 'fallback',
        message:
          'Sinyal GPS belum tersedia. Menggunakan titik awal Kota Padang — silakan sesuaikan di peta.',
        alertTitle: 'Lokasi Belum Ditemukan',
        alertMessage:
          'Posisi GPS belum dapat diambil. Geser dan pilih titik kejadian langsung di peta.',
      };
    }

    let suggestedAddress: string | null = null;
    if (fillAddressIfEmpty) {
      try {
        const results = await Location.reverseGeocodeAsync(coords);
        const first = results[0];
        if (first) {
          suggestedAddress = formatReverseAddress(first) || null;
        }
      } catch {
        // Best-effort reverse geocode.
      }
    }

    return {
      status: 'acquired',
      message: 'Koordinat otomatis berhasil diambil dari GPS perangkat.',
      coords,
      suggestedAddress,
    };
  } catch {
    return {
      status: 'fallback',
      message:
        'Gagal membaca GPS. Menggunakan titik awal Kota Padang — silakan sesuaikan di peta.',
      alertTitle: 'Gagal Mengambil Lokasi',
      alertMessage:
        'Terjadi kendala saat membaca GPS. Pilih titik kejadian langsung di peta.',
    };
  }
}

export default function LaporBencanaScreen() {
  const router = useRouter();
  const clientRequestIdRef = useRef<string>(Crypto.randomUUID());
  const mountedRef = useRef(true);
  const userEditedCoordsRef = useRef(false);
  const gpsRequestSeqRef = useRef(0);

  const [jenisBencana, setJenisBencana] = useState<JenisBencana>('banjir');
  const [tingkatUrgensi, setTingkatUrgensi] = useState<TingkatUrgensi>('sedang');
  const [deskripsi, setDeskripsi] = useState('');
  const [estimasiTerdampak, setEstimasiTerdampak] = useState('');
  const [alamat, setAlamat] = useState('');
  const [lat, setLat] = useState(PADANG_FALLBACK.lat.toFixed(7));
  const [lng, setLng] = useState(PADANG_FALLBACK.lng.toFixed(7));
  const [gpsStatus, setGpsStatus] = useState<
    'idle' | 'loading' | 'acquired' | 'fallback' | 'manual'
  >('loading');
  const [gpsMessage, setGpsMessage] = useState<string>(
    'Mencari koordinat GPS perangkat...'
  );

  const [foto, setFoto] = useState<UploadFotoLaporan | null>(null);
  const [cameraVisible, setCameraVisible] = useState(false);
  const [pickingGallery, setPickingGallery] = useState(false);

  const [namaPelapor, setNamaPelapor] = useState('');
  const [noHpPelapor, setNoHpPelapor] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [idConflict, setIdConflict] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const clearFieldError = (key: string) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const applyGpsResult = (result: GpsLookupResult, showAlertOnFailure: boolean) => {
    if (result.status === 'acquired') {
      setLat(result.coords.latitude.toFixed(7));
      setLng(result.coords.longitude.toFixed(7));
      clearFieldError('coords');
      setGpsStatus('acquired');
      setGpsMessage(result.message);
      if (result.suggestedAddress) {
        const suggested = result.suggestedAddress;
        setAlamat((prev) => (prev.trim() ? prev : suggested));
      }
      return;
    }

    setGpsStatus('fallback');
    setGpsMessage(result.message);
    if (showAlertOnFailure) {
      Alert.alert(result.alertTitle, result.alertMessage);
    }
  };

  const fetchCurrentGps = async (
    options: { showAlertOnFailure?: boolean; fillAddressIfEmpty?: boolean } = {}
  ) => {
    const { showAlertOnFailure = false, fillAddressIfEmpty = true } = options;
    const reqSeq = ++gpsRequestSeqRef.current;
    userEditedCoordsRef.current = false;
    setGpsStatus('loading');
    setGpsMessage('Mencari koordinat GPS perangkat...');
    const result = await lookupCurrentGps(fillAddressIfEmpty);
    if (!mountedRef.current || gpsRequestSeqRef.current !== reqSeq) return;
    if (userEditedCoordsRef.current) return;
    applyGpsResult(result, showAlertOnFailure);
  };

  useEffect(() => {
    let cancelled = false;
    const reqSeq = ++gpsRequestSeqRef.current;
    const initGps = async () => {
      const result = await lookupCurrentGps(true);
      if (
        cancelled ||
        !mountedRef.current ||
        gpsRequestSeqRef.current !== reqSeq ||
        userEditedCoordsRef.current
      ) {
        return;
      }
      if (result.status === 'acquired') {
        setLat(result.coords.latitude.toFixed(7));
        setLng(result.coords.longitude.toFixed(7));
        setFieldErrors((prev) => {
          if (!prev.coords) return prev;
          const next = { ...prev };
          delete next.coords;
          return next;
        });
        setGpsStatus('acquired');
        setGpsMessage(result.message);
        if (result.suggestedAddress) {
          const suggested = result.suggestedAddress;
          setAlamat((prev) => (prev.trim() ? prev : suggested));
        }
      } else {
        setGpsStatus('fallback');
        setGpsMessage(result.message);
      }
    };
    void initGps();
    return () => {
      cancelled = true;
    };
  }, []);

  const handlePickFromGallery = async () => {
    if (pickingGallery || submitting) return;
    setPickingGallery(true);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        if (!permission.canAskAgain) {
          Alert.alert(
            'Izin Galeri Diperlukan',
            'Buka pengaturan aplikasi untuk mengizinkan akses galeri foto.',
            [
              { text: 'Batal', style: 'cancel' },
              {
                text: 'Buka Pengaturan',
                onPress: () => {
                  void Linking.openSettings();
                },
              },
            ]
          );
        } else {
          Alert.alert(
            'Izin Galeri Diperlukan',
            'Izinkan akses galeri agar Anda dapat melampirkan foto kondisi bencana.'
          );
        }
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: false,
        quality: 1,
      });
      if (result.canceled || !result.assets[0]?.uri) return;

      const compressedUri = await compressGalleryImage(result.assets[0].uri);
      setFoto({
        uri: compressedUri,
        fileName: `bencana_galeri_${Date.now()}.jpg`,
        mimeType: 'image/jpeg',
      });
    } catch {
      Alert.alert(
        'Gagal Memuat Foto',
        'Terjadi kendala saat mengambil atau mengompresi foto dari galeri. Coba pilih foto lain.'
      );
    } finally {
      if (mountedRef.current) setPickingGallery(false);
    }
  };

  const parsedLat = parseDecimalInput(lat, 7);
  const parsedLng = parseDecimalInput(lng, 7);
  const hasValidPreviewCoords =
    !parsedLat.error &&
    parsedLat.value !== null &&
    parsedLat.value >= -90 &&
    parsedLat.value <= 90 &&
    !parsedLng.error &&
    parsedLng.value !== null &&
    parsedLng.value >= -180 &&
    parsedLng.value <= 180;

  const validateForm = (): { valid: boolean; estimasi: number } => {
    const errors: Record<string, string> = {};

    if (!deskripsi.trim()) {
      errors.deskripsi = 'Deskripsi singkat kejadian wajib diisi.';
    }

    const rawEstimasi = estimasiTerdampak.trim();
    let estimasi = 0;
    if (rawEstimasi) {
      if (!/^\d+$/.test(rawEstimasi)) {
        errors.estimasiTerdampak = 'Masukkan angka bulat positif atau 0.';
      } else {
        estimasi = Number.parseInt(rawEstimasi, 10);
      }
    }

    if (!hasValidPreviewCoords) {
      errors.coords = 'Koordinat lokasi tidak valid. Pilih titik pada peta.';
    }

    if (!alamat.trim()) {
      errors.alamat = 'Alamat atau patokan lokasi wajib diisi.';
    }

    if (!namaPelapor.trim()) {
      errors.namaPelapor = 'Nama pelapor wajib diisi.';
    }

    const digitsCount = (noHpPelapor.match(/\d/g) ?? []).length;
    if (!noHpPelapor.trim()) {
      errors.noHpPelapor = 'Nomor HP / WhatsApp wajib diisi.';
    } else if (digitsCount < 8) {
      errors.noHpPelapor = 'Nomor HP minimal 8 digit angka.';
    }

    setFieldErrors(errors);
    return { valid: Object.keys(errors).length === 0, estimasi };
  };

  const handleResetRequestId = () => {
    clientRequestIdRef.current = Crypto.randomUUID();
    setIdConflict(false);
    setSubmitError(null);
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitError(null);
    setIdConflict(false);

    const { valid, estimasi } = validateForm();
    if (!valid || parsedLat.value === null || parsedLng.value === null) {
      setSubmitError('Mohon lengkapi seluruh kolom wajib yang ditandai merah.');
      return;
    }

    setSubmitting(true);
    try {
      const { data } = await submitPublicLaporanBencana({
        client_request_id: clientRequestIdRef.current,
        jenis_bencana: jenisBencana,
        tingkat_urgensi: tingkatUrgensi,
        deskripsi,
        alamat,
        lat: parsedLat.value.toFixed(7),
        lng: parsedLng.value.toFixed(7),
        estimasi_terdampak: estimasi,
        nama_pelapor: namaPelapor,
        no_hp_pelapor: noHpPelapor,
        foto_kejadian: foto,
      });

      await upsertSavedPublicReport({
        kode_laporan: data.kode_laporan,
        jenis_bencana: data.jenis_bencana,
        tingkat_urgensi: data.tingkat_urgensi,
        alamat: data.alamat,
        status: data.status,
        created_at: data.created_at,
        nama_posko: null,
      });

      // Reset UUID idempotensi secara eksplisit setelah submit sukses.
      clientRequestIdRef.current = Crypto.randomUUID();
      setIdConflict(false);

      router.replace(
        `/(public)/lacak?kode=${encodeURIComponent(data.kode_laporan)}&baru=1` as Href
      );
    } catch (error) {
      const isConflict = isAxiosError(error) && error.response?.status === 409;
      setIdConflict(isConflict);
      setSubmitError(
        getApiErrorMessage(
          error,
          'Gagal mengirim laporan bencana. Silakan periksa koneksi lalu coba lagi.'
        )
      );
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <BackLink label="Kembali" fallbackHref={'/(public)' as Href} />
        <Text style={styles.headerTitle} numberOfLines={1}>
          Laporkan Bencana
        </Text>
        <View style={styles.headerSpacer} />
      </View>

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled">
          {/* Informasi Kejadian */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Informasi Kejadian</Text>

            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Jenis Bencana</Text>
              <View style={styles.chipWrap}>
                {JENIS_BENCANA_OPTIONS.map((option) => {
                  const active = jenisBencana === option.value;
                  return (
                    <Pressable
                      key={option.value}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      disabled={submitting}
                      onPress={() => setJenisBencana(option.value)}
                      style={({ pressed }) => [
                        styles.chip,
                        active && styles.chipPrimaryActive,
                        pressed && styles.pressed,
                      ]}>
                      <Text
                        style={[
                          styles.chipText,
                          active && styles.chipTextActive,
                        ]}>
                        {option.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Tingkat Urgensi Awal</Text>
              <View style={styles.chipWrap}>
                {TINGKAT_URGENSI_OPTIONS.map((option) => {
                  const active = tingkatUrgensi === option.value;
                  return (
                    <Pressable
                      key={option.value}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      disabled={submitting}
                      onPress={() => setTingkatUrgensi(option.value)}
                      style={({ pressed }) => [
                        styles.chip,
                        active && {
                          backgroundColor: option.color,
                          borderColor: option.color,
                        },
                        pressed && styles.pressed,
                      ]}>
                      <Text
                        style={[
                          styles.chipText,
                          active && styles.chipTextActive,
                        ]}>
                        {option.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <FormInput
              label="Deskripsi Singkat Kejadian"
              value={deskripsi}
              onChangeText={(value) => {
                setDeskripsi(value);
                clearFieldError('deskripsi');
                if (submitError) setSubmitError(null);
              }}
              placeholder="Contoh: Air naik setinggi 80 cm di RT 03, sekitar 45 rumah terendam dan warga butuh air bersih."
              multiline
              numberOfLines={4}
              editable={!submitting}
              error={fieldErrors.deskripsi}
            />

            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Estimasi Warga Terdampak (Jiwa)</Text>
              <View
                style={[
                  styles.unitInputWrap,
                  Boolean(fieldErrors.estimasiTerdampak) && styles.unitInputError,
                ]}>
                <TextInput
                  style={styles.unitInput}
                  value={estimasiTerdampak}
                  onChangeText={(value) => {
                    setEstimasiTerdampak(value.replace(/[^\d]/g, ''));
                    clearFieldError('estimasiTerdampak');
                  }}
                  placeholder="0"
                  placeholderTextColor={Colors.outline}
                  keyboardType="number-pad"
                  editable={!submitting}
                  accessibilityLabel="Estimasi Warga Terdampak"
                />
                <Text style={styles.unitSuffix}>jiwa</Text>
              </View>
              {fieldErrors.estimasiTerdampak ? (
                <Text style={styles.fieldError}>{fieldErrors.estimasiTerdampak}</Text>
              ) : (
                <Text style={styles.helperText}>
                  Perkiraan jumlah warga terdampak di lokasi (isi 0 jika belum pasti).
                </Text>
              )}
            </View>
          </View>

          {/* Lokasi Kejadian */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Lokasi Kejadian</Text>

            <View style={styles.gpsBanner}>
              {gpsStatus === 'loading' ? (
                <ActivityIndicator size="small" color={Colors.primary} />
              ) : (
                <Ionicons
                  name={
                    gpsStatus === 'acquired'
                      ? 'checkmark-circle'
                      : 'information-circle-outline'
                  }
                  size={18}
                  color={
                    gpsStatus === 'acquired' ? Colors.statusAman : Colors.primary
                  }
                />
              )}
              <Text style={styles.gpsBannerText}>{gpsMessage}</Text>
            </View>

            {hasValidPreviewCoords &&
            parsedLat.value !== null &&
            parsedLng.value !== null ? (
              <View style={styles.mapPreviewWrap}>
                <MapView
                  style={styles.mapPreview}
                  region={{
                    latitude: parsedLat.value,
                    longitude: parsedLng.value,
                    latitudeDelta: 0.012,
                    longitudeDelta: 0.012,
                  }}
                  scrollEnabled={false}
                  zoomEnabled={false}
                  rotateEnabled={false}
                  pitchEnabled={false}
                  pointerEvents="none">
                  <Marker
                    coordinate={{
                      latitude: parsedLat.value,
                      longitude: parsedLng.value,
                    }}
                    pinColor={Colors.statusMendesak}
                  />
                </MapView>
                <View style={styles.mapCoordPill}>
                  <Text style={styles.mapCoordText}>
                    {parsedLat.value.toFixed(5)}, {parsedLng.value.toFixed(5)}
                  </Text>
                </View>
              </View>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Ambil Ulang GPS Saat Ini"
              disabled={gpsStatus === 'loading' || submitting}
              onPress={() => {
                void fetchCurrentGps({
                  showAlertOnFailure: true,
                  fillAddressIfEmpty: true,
                });
              }}
              style={({ pressed }) => [
                styles.gpsButton,
                pressed && styles.pressed,
                (gpsStatus === 'loading' || submitting) && styles.disabled,
              ]}>
              <Ionicons name="locate-outline" size={20} color={Colors.primary} />
              <Text style={styles.gpsButtonText}>
                {gpsStatus === 'loading'
                  ? 'Mengambil Lokasi GPS...'
                  : 'Gunakan GPS Saat Ini'}
              </Text>
            </Pressable>

            <LocationPickerField
              lat={lat}
              lng={lng}
              onChangeCoords={(nextLat, nextLng) => {
                userEditedCoordsRef.current = true;
                gpsRequestSeqRef.current += 1;
                setLat(nextLat);
                setLng(nextLng);
                clearFieldError('coords');
                setGpsStatus('manual');
                setGpsMessage('Titik koordinat dipilih secara manual pada peta.');
              }}
              onSuggestAddress={(suggested) => {
                if (suggested.trim()) {
                  setAlamat((prev) => (prev.trim() ? prev : suggested));
                  clearFieldError('alamat');
                }
              }}
              error={fieldErrors.coords}
              disabled={submitting}
            />

            <FormInput
              label="Alamat / Patokan Lokasi"
              value={alamat}
              onChangeText={(value) => {
                setAlamat(value);
                clearFieldError('alamat');
                if (submitError) setSubmitError(null);
              }}
              placeholder="Contoh: Jl. Raya Kuranji No. 18, dekat Simpang Kalumpang"
              multiline
              numberOfLines={3}
              editable={!submitting}
              error={fieldErrors.alamat}
            />
          </View>

          {/* Foto Kondisi Lapangan */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Foto Kondisi Lapangan (Maks. 5 MB)</Text>
            <Text style={styles.cardSubtitle}>
              Opsional, namun sangat membantu verifikasi cepat oleh petugas BPBD.
            </Text>

            {foto ? (
              <View style={styles.photoPreviewBox}>
                <Image
                  source={{ uri: foto.uri }}
                  style={styles.photoPreview}
                  contentFit="cover"
                />
                <View style={styles.photoOverlayRow}>
                  <View style={styles.photoNamePill}>
                    <Ionicons
                      name="checkmark-circle"
                      size={16}
                      color={Colors.statusAman}
                    />
                    <Text style={styles.photoNameText} numberOfLines={1}>
                      {foto.fileName}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Hapus foto kejadian"
                    disabled={submitting}
                    onPress={() => setFoto(null)}
                    style={({ pressed }) => [
                      styles.removePhotoButton,
                      pressed && styles.pressed,
                    ]}>
                    <Ionicons name="trash-outline" size={18} color={Colors.danger} />
                  </Pressable>
                </View>
              </View>
            ) : (
              <View style={styles.photoEmptyBox}>
                <Ionicons name="image-outline" size={30} color={Colors.outline} />
                <Text style={styles.photoEmptyText}>Belum ada foto dilampirkan</Text>
              </View>
            )}

            <View style={styles.photoButtonRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Ambil foto dari Kamera"
                disabled={submitting}
                onPress={() => setCameraVisible(true)}
                style={({ pressed }) => [
                  styles.photoSourceBtn,
                  styles.photoCameraBtn,
                  pressed && styles.pressed,
                ]}>
                <Ionicons
                  name="camera-outline"
                  size={20}
                  color={Colors.onPrimaryContainer}
                />
                <Text style={styles.photoCameraText}>Kamera</Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Pilih foto dari Galeri"
                disabled={submitting || pickingGallery}
                onPress={() => {
                  void handlePickFromGallery();
                }}
                style={({ pressed }) => [
                  styles.photoSourceBtn,
                  styles.photoGalleryBtn,
                  pressed && styles.pressed,
                  pickingGallery && styles.disabled,
                ]}>
                {pickingGallery ? (
                  <ActivityIndicator size="small" color={Colors.primary} />
                ) : (
                  <Ionicons name="images-outline" size={20} color={Colors.primary} />
                )}
                <Text style={styles.photoGalleryText}>Galeri</Text>
              </Pressable>
            </View>
          </View>

          {/* Identitas Pelapor */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Identitas Pelapor</Text>

            <FormInput
              label="Nama Pelapor"
              value={namaPelapor}
              onChangeText={(value) => {
                setNamaPelapor(value);
                clearFieldError('namaPelapor');
                if (submitError) setSubmitError(null);
              }}
              placeholder="Contoh: Rahmat Hidayat"
              maxLength={100}
              editable={!submitting}
              error={fieldErrors.namaPelapor}
            />

            <FormInput
              label="Nomor HP / WhatsApp"
              value={noHpPelapor}
              onChangeText={(value) => {
                setNoHpPelapor(value);
                clearFieldError('noHpPelapor');
                if (submitError) setSubmitError(null);
              }}
              placeholder="0812-3456-7890"
              keyboardType="phone-pad"
              maxLength={20}
              editable={!submitting}
              helper="Nomor Anda disamarkan di halaman lacak publik dan hanya dilihat petugas BPBD."
              error={fieldErrors.noHpPelapor}
            />
          </View>

          {submitError ? (
            <View style={styles.errorBox} accessibilityLiveRegion="polite">
              <Ionicons
                name="alert-circle-outline"
                size={20}
                color={Colors.onDangerContainer}
              />
              <Text style={styles.errorText}>{submitError}</Text>
            </View>
          ) : null}

          {idConflict ? (
            <View style={styles.conflictCard}>
              <Text style={styles.conflictText}>
                ID laporan ini sudah tercatat di server dengan isi yang berbeda. Buat ID
                laporan baru untuk mengirim ulang data form saat ini.
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Buat ID Laporan Baru"
                disabled={submitting}
                onPress={handleResetRequestId}
                style={({ pressed }) => [
                  styles.resetIdButton,
                  pressed && styles.pressed,
                  submitting && styles.disabled,
                ]}>
                <Ionicons name="refresh-outline" size={18} color={Colors.primary} />
                <Text style={styles.resetIdButtonText}>Buat ID Laporan Baru</Text>
              </Pressable>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Kirim Laporan Bencana"
            disabled={submitting}
            onPress={() => {
              void handleSubmit();
            }}
            style={({ pressed }) => [
              styles.submitButton,
              pressed && styles.pressed,
              submitting && styles.disabled,
            ]}>
            {submitting ? (
              <ActivityIndicator size="small" color={Colors.onPrimary} />
            ) : (
              <>
                <Ionicons name="send-outline" size={20} color={Colors.onPrimary} />
                <Text style={styles.submitButtonText}>Kirim Laporan Bencana</Text>
              </>
            )}
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>

      <KameraBuktiModal
        visible={cameraVisible}
        pengirimanId={0}
        title="Foto Kondisi Bencana"
        caption="Pastikan kondisi kejadian dan lingkungan sekitar terlihat jelas."
        fileNamePrefix="bencana"
        permissionDescription="Izinkan akses kamera untuk memotret kondisi kejadian bencana di lokasi Anda."
        onClose={() => setCameraVisible(false)}
        onCaptured={(captured) => {
          setFoto({
            uri: captured.uri,
            fileName: captured.fileName,
            mimeType: captured.mimeType,
          });
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  flex: {
    flex: 1,
  },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.pageMargin,
    backgroundColor: Colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: Colors.outlineVariant,
  },
  headerTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: '700',
    color: Colors.text,
    textAlign: 'center',
  },
  headerSpacer: {
    width: 72,
  },
  scrollContent: {
    paddingHorizontal: Spacing.pageMargin,
    paddingTop: Spacing.lg,
    paddingBottom: Spacing.section,
    gap: Spacing.lg,
  },
  card: {
    backgroundColor: Colors.surface,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    padding: Spacing.lg,
    gap: Spacing.md,
  },
  cardTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: Colors.text,
  },
  cardSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
    marginTop: -Spacing.sm,
  },
  fieldGroup: {
    gap: Spacing.xs,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  helperText: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.textSecondary,
  },
  fieldError: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.danger,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  chip: {
    minHeight: 48,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipPrimaryActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  chipTextActive: {
    color: Colors.onPrimary,
  },
  unitInputWrap: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surface,
    paddingHorizontal: Spacing.md,
  },
  unitInputError: {
    borderColor: Colors.danger,
  },
  unitInput: {
    flex: 1,
    minHeight: 48,
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    color: Colors.text,
  },
  unitSuffix: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  gpsBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  gpsBannerText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: Colors.textSecondary,
  },
  mapPreviewWrap: {
    height: 160,
    borderRadius: Radius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
  },
  mapPreview: {
    flex: 1,
  },
  mapCoordPill: {
    position: 'absolute',
    left: Spacing.sm,
    bottom: Spacing.sm,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 4,
    borderRadius: Radius.md,
    backgroundColor: 'rgba(255, 255, 255, 0.94)',
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
  },
  mapCoordText: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
    color: Colors.text,
  },
  gpsButton: {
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
  gpsButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.onPrimaryContainer,
  },
  photoPreviewBox: {
    borderRadius: Radius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  photoPreview: {
    width: '100%',
    height: 190,
  },
  photoOverlayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    backgroundColor: Colors.surface,
    borderTopWidth: 1,
    borderTopColor: Colors.outlineVariant,
  },
  photoNamePill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  photoNameText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    fontFamily: MonoFont,
    color: Colors.text,
  },
  removePhotoButton: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.md,
    backgroundColor: Colors.dangerContainer,
  },
  photoEmptyBox: {
    height: 116,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    borderRadius: Radius.lg,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  photoEmptyText: {
    fontSize: 13,
    color: Colors.textSecondary,
  },
  photoButtonRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  photoSourceBtn: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  photoCameraBtn: {
    backgroundColor: Colors.primaryContainer,
    borderColor: Colors.primaryContainer,
  },
  photoCameraText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.onPrimaryContainer,
  },
  photoGalleryBtn: {
    backgroundColor: Colors.surfaceLow,
    borderColor: Colors.outlineVariant,
  },
  photoGalleryText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.primary,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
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
    backgroundColor: Colors.surfaceLow,
  },
  conflictText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  resetIdButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
    paddingHorizontal: Spacing.md,
  },
  resetIdButtonText: {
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
    paddingHorizontal: Spacing.lg,
  },
  submitButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.onPrimary,
  },
  pressed: {
    opacity: 0.82,
  },
  disabled: {
    opacity: 0.55,
  },
});
