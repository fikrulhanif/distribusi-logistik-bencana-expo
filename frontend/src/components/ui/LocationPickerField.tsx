import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Location from 'expo-location';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import MapView, {
  type MapPressEvent,
  type PoiClickEvent,
  type Region,
} from 'react-native-maps';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Badge } from '@/components/ui/Badge';
import { FormInput } from '@/components/ui/FormInput';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import { parseDecimalInput } from '@/utils/format';
import { parseCoordinatesFromText } from '@/utils/locationParser';

interface LocationPickerFieldProps {
  lat: string;
  lng: string;
  onChangeCoords: (lat: string, lng: string) => void;
  onSuggestAddress?: (address: string) => void;
  error?: string;
  disabled?: boolean;
}

interface Coordinate {
  latitude: number;
  longitude: number;
}

interface NominatimSearchResult {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
}

const PADANG_CENTER: Coordinate = {
  latitude: -0.9471,
  longitude: 100.4172,
};

const PADANG_REGION: Region = {
  ...PADANG_CENTER,
  latitudeDelta: 0.08,
  longitudeDelta: 0.08,
};

const NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const NOMINATIM_HEADERS = {
  Accept: 'application/json',
  'User-Agent': 'LogiSiagaPadang/1.0',
};

function parseCoordinateValue(raw: string, min: number, max: number): number | null {
  const parsed = parseDecimalInput(raw, 7);
  if (parsed.error || parsed.value === null) return null;
  if (parsed.value < min || parsed.value > max) return null;
  return parsed.value;
}

function formatReverseGeocodeAddress(address: Location.LocationGeocodedAddress): string {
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
    address.postalCode,
  ];

  const uniqueParts: string[] = [];
  for (const part of rawParts) {
    const normalized = part?.trim();
    if (!normalized) continue;
    if (uniqueParts.some((existing) => existing.toLowerCase() === normalized.toLowerCase())) {
      continue;
    }
    uniqueParts.push(normalized);
  }

  if (uniqueParts.length > 0) return uniqueParts.join(', ');
  return address.formattedAddress?.trim() || address.name?.trim() || '';
}

export function LocationPickerField({
  lat,
  lng,
  onChangeCoords,
  onSuggestAddress,
  error,
  disabled = false,
}: LocationPickerFieldProps) {
  const mapRef = useRef<MapView | null>(null);
  const regionDeltaRef = useRef({
    latitudeDelta: 0.004,
    longitudeDelta: 0.004,
  });
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchRequestSeqRef = useRef(0);

  const [manualOpen, setManualOpen] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [mapSessionKey, setMapSessionKey] = useState(0);
  const [initialRegion, setInitialRegion] = useState<Region>(PADANG_REGION);
  const [candidate, setCandidate] = useState<Coordinate>(PADANG_CENTER);
  const [mapType, setMapType] = useState<'standard' | 'hybrid'>('standard');

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<NominatimSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  const parsedLat = parseCoordinateValue(lat, -90, 90);
  const parsedLng = parseCoordinateValue(lng, -180, 180);
  const hasValidCoords = parsedLat !== null && parsedLng !== null;

  const abortActiveSearch = (resetSearchingState: boolean) => {
    searchRequestSeqRef.current += 1;
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    if (resetSearchingState) setSearching(false);
  };

  useEffect(() => {
    return () => {
      searchRequestSeqRef.current += 1;
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
    };
  }, []);

  const openMapModal = () => {
    if (disabled) return;
    abortActiveSearch(false);
    const startLat = parsedLat ?? PADANG_REGION.latitude;
    const startLng = parsedLng ?? PADANG_REGION.longitude;
    const delta = hasValidCoords ? 0.01 : PADANG_REGION.latitudeDelta;

    const region: Region = {
      latitude: startLat,
      longitude: startLng,
      latitudeDelta: delta,
      longitudeDelta: delta,
    };

    regionDeltaRef.current = {
      latitudeDelta: delta,
      longitudeDelta: delta,
    };
    setCandidate({ latitude: startLat, longitude: startLng });
    setInitialRegion(region);
    setMapSessionKey((prev) => prev + 1);
    setSearchQuery('');
    setSearchResults([]);
    setSearchError(null);
    setModalVisible(true);
  };

  const moveCamera = (
    latitude: number,
    longitude: number,
    latitudeDelta = 0.004,
    longitudeDelta = latitudeDelta
  ) => {
    setCandidate({ latitude, longitude });
    regionDeltaRef.current = {
      latitudeDelta,
      longitudeDelta,
    };
    mapRef.current?.animateToRegion(
      {
        latitude,
        longitude,
        latitudeDelta,
        longitudeDelta,
      },
      300
    );
  };

  const handlePasteFromGoogleMaps = async () => {
    if (disabled) return;
    try {
      const clipboardText = await Clipboard.getStringAsync();
      const parsed = parseCoordinatesFromText(clipboardText);
      if (!parsed) {
        Alert.alert(
          'Koordinat Tidak Ditemukan',
          'Salin angka koordinat langsung dari Google Maps (tekan lama titik lokasi → salin koordinat).'
        );
        return;
      }
      onChangeCoords(parsed.lat.toFixed(7), parsed.lng.toFixed(7));
    } catch {
      Alert.alert(
        'Gagal Membaca Clipboard',
        'Izinkan aplikasi membaca clipboard lalu coba tempel kembali.'
      );
    }
  };

  const handleSearch = async () => {
    const query = searchQuery.trim();
    if (!query) {
      setSearchError('Masukkan nama tempat atau alamat yang ingin dicari.');
      setSearchResults([]);
      return;
    }

    Keyboard.dismiss();
    abortActiveSearch(false);
    const requestId = searchRequestSeqRef.current + 1;
    searchRequestSeqRef.current = requestId;
    const controller = new AbortController();
    searchAbortRef.current = controller;
    setSearching(true);
    setSearchError(null);

    const timeoutId = setTimeout(() => controller.abort(), 12000);
    const url = `${NOMINATIM_SEARCH_URL}?format=json&limit=5&countrycodes=id&viewbox=100.25,-0.75,100.55,-1.15&q=${encodeURIComponent(query)}`;

    try {
      const response = await fetch(url, {
        headers: NOMINATIM_HEADERS,
        signal: controller.signal,
      });
      if (searchRequestSeqRef.current !== requestId) return;
      if (!response.ok) {
        throw new Error(`Nominatim HTTP ${response.status}`);
      }
      const data: unknown = await response.json();
      if (searchRequestSeqRef.current !== requestId) return;
      const rawResults = Array.isArray(data)
        ? (data as Partial<NominatimSearchResult>[])
        : [];
      const validResults = rawResults
        .filter((item) => {
          const latitude = Number(item.lat);
          const longitude = Number(item.lon);
          return (
            typeof item.display_name === 'string' &&
            item.display_name.trim().length > 0 &&
            Number.isFinite(latitude) &&
            Number.isFinite(longitude) &&
            latitude >= -90 &&
            latitude <= 90 &&
            longitude >= -180 &&
            longitude <= 180
          );
        })
        .slice(0, 5) as NominatimSearchResult[];

      if (validResults.length === 0) {
        setSearchResults([]);
        setSearchError(
          'Alamat tidak ditemukan. Coba gunakan nama jalan, sekolah, masjid, atau bangunan terdekat.'
        );
        return;
      }
      setSearchResults(validResults);
    } catch (err) {
      if (searchRequestSeqRef.current !== requestId) return;
      setSearchResults([]);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      setSearchError(
        isAbort
          ? 'Pencarian terlalu lama. Periksa koneksi internet lalu coba lagi.'
          : 'Gagal mencari alamat. Periksa koneksi internet lalu coba lagi.'
      );
    } finally {
      clearTimeout(timeoutId);
      if (searchRequestSeqRef.current === requestId) {
        if (searchAbortRef.current === controller) {
          searchAbortRef.current = null;
        }
        setSearching(false);
      }
    }
  };

  const handleSelectSearchResult = (item: NominatimSearchResult) => {
    const latitude = Number(item.lat);
    const longitude = Number(item.lon);
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      setSearchError('Koordinat hasil pencarian tidak valid.');
      return;
    }
    Keyboard.dismiss();
    setSearchResults([]);
    setSearchError(null);
    moveCamera(latitude, longitude, 0.004);
  };

  const handleLocateMe = async () => {
    if (locating) return;
    setLocating(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') {
        Alert.alert(
          'Izin Lokasi Diperlukan',
          'Aktifkan izin lokasi agar aplikasi dapat menampilkan posisi Anda saat ini di peta.'
        );
        return;
      }

      let coords: Coordinate | null = null;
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
        // Coba gunakan posisi terakhir yang tersimpan di perangkat.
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
          // Biarkan pesan fallback di bawah tampil.
        }
      }

      if (!coords) {
        Alert.alert(
          'Lokasi Tidak Tersedia',
          'Posisi GPS belum dapat ditentukan. Coba lagi di area terbuka atau geser peta secara manual.'
        );
        return;
      }

      moveCamera(coords.latitude, coords.longitude, 0.004);
    } catch {
      Alert.alert(
        'Gagal Mengambil Lokasi',
        'Terjadi kendala saat mengakses GPS. Coba lagi atau geser peta secara manual.'
      );
    } finally {
      setLocating(false);
    }
  };

  const handleMapPress = (event: MapPressEvent) => {
    const { latitude, longitude } = event.nativeEvent.coordinate;
    Keyboard.dismiss();
    moveCamera(
      latitude,
      longitude,
      regionDeltaRef.current.latitudeDelta || 0.004,
      regionDeltaRef.current.longitudeDelta || 0.004
    );
  };

  const handlePoiClick = (event: PoiClickEvent) => {
    const coordinate = event.nativeEvent.coordinate;
    if (!coordinate) return;
    Keyboard.dismiss();
    moveCamera(
      coordinate.latitude,
      coordinate.longitude,
      regionDeltaRef.current.latitudeDelta || 0.004,
      regionDeltaRef.current.longitudeDelta || 0.004
    );
  };

  const suggestAddressFromCoordinates = async (latitude: number, longitude: number) => {
    if (!onSuggestAddress) return;
    try {
      const results = await Location.reverseGeocodeAsync({ latitude, longitude });
      const first = results[0];
      if (!first) return;
      const address = formatReverseGeocodeAddress(first);
      if (address) onSuggestAddress(address);
    } catch {
      // Best-effort: kegagalan reverse geocode tidak boleh memblokir pengguna.
    }
  };

  const handleUsePoint = () => {
    const latitude = candidate.latitude;
    const longitude = candidate.longitude;
    onChangeCoords(latitude.toFixed(7), longitude.toFixed(7));
    setModalVisible(false);
    if (onSuggestAddress) {
      void suggestAddressFromCoordinates(latitude, longitude);
    }
  };

  const closeMapModal = () => {
    Keyboard.dismiss();
    abortActiveSearch(true);
    setModalVisible(false);
  };

  const toggleMapType = () => {
    setMapType((prev) => (prev === 'standard' ? 'hybrid' : 'standard'));
  };

  return (
    <View style={styles.field}>
      <View style={styles.headerBlock}>
        <Text style={styles.label}>Titik Koordinat Peta</Text>
        <Text style={styles.helper}>
          Pilih titik lokasi pada peta layar penuh, tempel koordinat dari Google Maps, atau
          isi manual.
        </Text>
      </View>

      <View style={[styles.previewCard, error ? styles.previewCardError : null]}>
        {hasValidCoords && parsedLat !== null && parsedLng !== null ? (
          <>
            <View style={styles.previewHeader}>
              <Ionicons name="location" size={18} color={Colors.primary} />
              <Text style={styles.previewTitle}>Titik Lokasi Terpilih</Text>
            </View>
            <Text style={styles.coordinateText}>
              {parsedLat.toFixed(7)}, {parsedLng.toFixed(7)}
            </Text>
            <Badge label="Titik lokasi siap" tone="success" />
          </>
        ) : (
          <View style={styles.emptyPreview}>
            <Ionicons name="location-outline" size={20} color={Colors.textSecondary} />
            <Text style={styles.emptyText}>Belum ada titik lokasi dipilih</Text>
          </View>
        )}
      </View>

      {error ? (
        <View style={styles.errorRow}>
          <Ionicons name="alert-circle-outline" size={16} color={Colors.danger} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Pilih di Peta"
        disabled={disabled}
        onPress={openMapModal}
        style={({ pressed }) => [
          styles.primaryButton,
          pressed && styles.pressed,
          disabled && styles.disabled,
        ]}>
        <Ionicons name="map-outline" size={20} color={Colors.onPrimary} />
        <Text style={styles.primaryButtonText}>Pilih di Peta</Text>
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Tempel dari Google Maps"
        disabled={disabled}
        onPress={() => void handlePasteFromGoogleMaps()}
        style={({ pressed }) => [
          styles.outlineButton,
          pressed && styles.pressed,
          disabled && styles.disabled,
        ]}>
        <Ionicons name="clipboard-outline" size={20} color={Colors.primary} />
        <Text style={styles.outlineButtonText}>Tempel dari Google Maps</Text>
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: manualOpen, disabled }}
        accessibilityLabel="Edit koordinat manual"
        disabled={disabled}
        onPress={() => setManualOpen((prev) => !prev)}
        style={({ pressed }) => [
          styles.collapseToggle,
          pressed && styles.pressed,
          disabled && styles.disabled,
        ]}>
        <Text style={styles.collapseToggleText}>Edit koordinat manual</Text>
        <Ionicons
          name={manualOpen ? 'chevron-up' : 'chevron-down'}
          size={18}
          color={Colors.primary}
        />
      </Pressable>

      {manualOpen ? (
        <View style={styles.manualInputs}>
          <FormInput
            label="Latitude"
            value={lat}
            onChangeText={(value) => onChangeCoords(value, lng)}
            placeholder="Contoh: -0.9471234"
            keyboardType="numbers-and-punctuation"
            helper="Rentang -90 sampai 90, maksimal 7 angka desimal."
            editable={!disabled}
          />
          <FormInput
            label="Longitude"
            value={lng}
            onChangeText={(value) => onChangeCoords(lat, value)}
            placeholder="Contoh: 100.4171234"
            keyboardType="numbers-and-punctuation"
            helper="Rentang -180 sampai 180, maksimal 7 angka desimal."
            editable={!disabled}
          />
        </View>
      ) : null}

      <Modal
        visible={modalVisible}
        animationType="slide"
        onRequestClose={closeMapModal}
        statusBarTranslucent>
        <SafeAreaView style={styles.modalSafe} edges={['top', 'bottom']}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Pilih Lokasi di Peta</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Tutup peta"
              hitSlop={8}
              onPress={closeMapModal}
              style={styles.closeButton}>
              <Ionicons name="close" size={24} color={Colors.text} />
            </Pressable>
          </View>

          <View style={styles.searchRow}>
            <TextInput
              value={searchQuery}
              onChangeText={(value) => {
                setSearchQuery(value);
                if (searchError) setSearchError(null);
              }}
              placeholder="Cari alamat atau tempat di Padang..."
              placeholderTextColor={Colors.outline}
              returnKeyType="search"
              onSubmitEditing={() => void handleSearch()}
              editable={!searching}
              style={styles.searchInput}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cari alamat"
              disabled={searching}
              onPress={() => void handleSearch()}
              style={({ pressed }) => [
                styles.searchButton,
                pressed && styles.pressed,
                searching && styles.disabled,
              ]}>
              {searching ? (
                <ActivityIndicator size="small" color={Colors.onPrimary} />
              ) : (
                <Text style={styles.searchButtonText}>Cari</Text>
              )}
            </Pressable>
          </View>

          {searchError ? (
            <View style={styles.searchErrorBox} accessibilityLiveRegion="polite">
              <Ionicons name="alert-circle-outline" size={16} color={Colors.onWarningContainer} />
              <Text style={styles.searchErrorText}>{searchError}</Text>
            </View>
          ) : null}

          {searchResults.length > 0 ? (
            <View style={styles.resultsCard}>
              <ScrollView keyboardShouldPersistTaps="handled" style={styles.resultsScroll}>
                {searchResults.map((item, index) => (
                  <Pressable
                    key={`${item.place_id}-${index}`}
                    accessibilityRole="button"
                    accessibilityLabel={`Pilih hasil pencarian ${item.display_name}`}
                    onPress={() => handleSelectSearchResult(item)}
                    style={({ pressed }) => [
                      styles.resultItem,
                      index > 0 && styles.resultDivider,
                      pressed && styles.pressed,
                    ]}>
                    <Ionicons name="location-outline" size={18} color={Colors.primary} />
                    <Text style={styles.resultText} numberOfLines={2}>
                      {item.display_name}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ) : null}

          <View style={styles.mapWrapper}>
            <MapView
              key={`location-map-${mapSessionKey}`}
              ref={mapRef}
              style={styles.map}
              initialRegion={initialRegion}
              mapType={mapType}
              onRegionChangeComplete={(region) => {
                if (
                  Number.isFinite(region.latitude) &&
                  Number.isFinite(region.longitude)
                ) {
                  regionDeltaRef.current = {
                    latitudeDelta: region.latitudeDelta || 0.004,
                    longitudeDelta: region.longitudeDelta || 0.004,
                  };
                  setCandidate({
                    latitude: region.latitude,
                    longitude: region.longitude,
                  });
                }
              }}
              onPress={handleMapPress}
              onPoiClick={handlePoiClick}
              pitchEnabled={false}
              rotateEnabled={false}
              toolbarEnabled={false}
            />

            <View pointerEvents="none" style={styles.centerPin}>
              <Ionicons name="location-sharp" size={44} color={Colors.statusMendesak} />
            </View>

            <View style={styles.mapControls}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  mapType === 'standard'
                    ? 'Ganti ke mode peta satelit'
                    : 'Ganti ke mode peta standar'
                }
                onPress={toggleMapType}
                style={({ pressed }) => [styles.mapControlButton, pressed && styles.pressed]}>
                <Ionicons name="layers-outline" size={18} color={Colors.primary} />
                <Text style={styles.mapControlText}>
                  {mapType === 'standard' ? 'Standar' : 'Satelit'}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Lokasi Saya"
                disabled={locating}
                onPress={() => void handleLocateMe()}
                style={({ pressed }) => [
                  styles.mapControlButton,
                  pressed && styles.pressed,
                  locating && styles.disabled,
                ]}>
                {locating ? (
                  <ActivityIndicator size="small" color={Colors.primary} />
                ) : (
                  <Ionicons name="locate-outline" size={18} color={Colors.primary} />
                )}
                <Text style={styles.mapControlText}>Lokasi Saya</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.modalFooter}>
            <View style={styles.activeCoordBox}>
              <Text style={styles.activeCoordLabel}>Koordinat Aktif</Text>
              <Text style={styles.activeCoordValue}>
                {candidate.latitude.toFixed(7)}, {candidate.longitude.toFixed(7)}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Gunakan Titik Ini"
              onPress={handleUsePoint}
              style={({ pressed }) => [styles.useButton, pressed && styles.pressed]}>
              <Text style={styles.useButtonText}>Gunakan Titik Ini</Text>
            </Pressable>
          </View>
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    gap: Spacing.sm,
  },
  headerBlock: {
    gap: Spacing.xs,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  helper: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.textSecondary,
  },
  previewCard: {
    gap: Spacing.xs,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  previewCardError: {
    borderColor: Colors.danger,
  },
  previewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  previewTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  coordinateText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.text,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  emptyPreview: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  emptyText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.xs,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    color: Colors.danger,
  },
  primaryButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.onPrimary,
  },
  outlineButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
  },
  outlineButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.primary,
  },
  collapseToggle: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.xs,
  },
  collapseToggleText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.primary,
  },
  manualInputs: {
    gap: Spacing.md,
  },
  pressed: {
    opacity: 0.85,
  },
  disabled: {
    opacity: 0.6,
  },
  modalSafe: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  modalHeader: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: Spacing.pageMargin,
    paddingRight: Spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  modalTitle: {
    flex: 1,
    fontSize: 18,
    fontWeight: '700',
    color: Colors.text,
  },
  closeButton: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.pageMargin,
    paddingTop: Spacing.sm,
    paddingBottom: Spacing.xs,
  },
  searchInput: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
    fontSize: 14,
    color: Colors.text,
  },
  searchButton: {
    minHeight: 48,
    minWidth: 72,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  searchButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.onPrimary,
  },
  searchErrorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.xs,
    marginHorizontal: Spacing.pageMargin,
    marginBottom: Spacing.xs,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.warningContainer,
  },
  searchErrorText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    color: Colors.onWarningContainer,
  },
  resultsCard: {
    marginHorizontal: Spacing.pageMargin,
    marginBottom: Spacing.xs,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
    overflow: 'hidden',
  },
  resultsScroll: {
    maxHeight: 200,
  },
  resultItem: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
  },
  resultDivider: {
    borderTopWidth: 1,
    borderTopColor: Colors.surfaceContainer,
  },
  resultText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.text,
  },
  mapWrapper: {
    flex: 1,
    position: 'relative',
    backgroundColor: Colors.surfaceContainer,
  },
  map: {
    flex: 1,
  },
  centerPin: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    marginLeft: -22,
    marginTop: -44,
  },
  mapControls: {
    position: 'absolute',
    top: Spacing.md,
    right: Spacing.md,
    gap: Spacing.sm,
  },
  mapControlButton: {
    minHeight: 48,
    minWidth: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  mapControlText: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.primary,
  },
  modalFooter: {
    gap: Spacing.sm,
    paddingHorizontal: Spacing.pageMargin,
    paddingTop: Spacing.md,
    paddingBottom: Spacing.md,
    borderTopWidth: 1,
    borderTopColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  activeCoordBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.surfaceLow,
  },
  activeCoordLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  activeCoordValue: {
    flexShrink: 1,
    textAlign: 'right',
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  useButton: {
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  useButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.onPrimary,
  },
});
