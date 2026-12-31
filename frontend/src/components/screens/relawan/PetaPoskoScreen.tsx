import { Ionicons } from '@expo/vector-icons';
import * as Linking from 'expo-linking';
import * as Location from 'expo-location';
import { useFocusEffect, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import MapView, { Marker, Polyline, type Region } from 'react-native-maps';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { BackLink } from '@/components/ui/BackLink';
import { FilterChips, type FilterChipOption } from '@/components/ui/FilterChips';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { PoskoPetaItem } from '@/types/admin';
import { formatQuantity, formatScore } from '@/utils/format';
import { getUrgencyColor } from '@/utils/posko';
import { getHeaderSubtitle } from '@/utils/user';

type UrgencyFilter = 'all' | 'sangat_mendesak' | 'siaga' | 'aman';
type OriginSource = 'gps' | 'fallback';

interface Coordinate {
  latitude: number;
  longitude: number;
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

const FILTER_OPTIONS: FilterChipOption<UrgencyFilter>[] = [
  { label: 'Semua', value: 'all' },
  { label: 'Mendesak', value: 'sangat_mendesak' },
  { label: 'Siaga', value: 'siaga' },
  { label: 'Aman', value: 'aman' },
];

const SHORT_URGENCY_LABEL: Record<string, string> = {
  sangat_mendesak: 'Mendesak',
  siaga: 'Siaga',
  aman: 'Aman',
};

function getShortUrgencyLabel(status: string | null | undefined): string {
  if (status && SHORT_URGENCY_LABEL[status]) return SHORT_URGENCY_LABEL[status];
  return 'Belum Dihitung';
}

function getUrgencyBadgePalette(status: string | null | undefined) {
  if (status === 'sangat_mendesak') {
    return {
      backgroundColor: Colors.statusMendesak,
      textColor: Colors.onPrimary,
      dotColor: Colors.onPrimary,
    };
  }
  if (status === 'siaga') {
    return {
      backgroundColor: Colors.warningContainer,
      textColor: Colors.onWarningContainer,
      dotColor: Colors.statusSiaga,
    };
  }
  if (status === 'aman') {
    return {
      backgroundColor: Colors.successContainer,
      textColor: Colors.onSuccessContainer,
      dotColor: Colors.statusAman,
    };
  }
  return {
    backgroundColor: Colors.surfaceLow,
    textColor: Colors.textSecondary,
    dotColor: Colors.secondary,
  };
}

function formatDistanceKm(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-';
  return `${new Intl.NumberFormat('id-ID', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(value)} km`;
}

async function resolveCurrentOrigin(): Promise<{
  coordinate: Coordinate;
  source: OriginSource;
  notice: string | null;
}> {
  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (permission.status !== 'granted') {
      return {
        coordinate: PADANG_CENTER,
        source: 'fallback',
        notice:
          'Izin lokasi belum diberikan. Jarak Haversine dihitung dari pusat Kota Padang.',
      };
    }

    try {
      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      if (
        Number.isFinite(position.coords.latitude) &&
        Number.isFinite(position.coords.longitude)
      ) {
        return {
          coordinate: {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
          },
          source: 'gps',
          notice: null,
        };
      }
    } catch {
      // Lanjut coba lokasi terakhir yang tersimpan di perangkat.
    }

    try {
      const lastKnown = await Location.getLastKnownPositionAsync({
        maxAge: 120000,
      });
      if (
        lastKnown &&
        Number.isFinite(lastKnown.coords.latitude) &&
        Number.isFinite(lastKnown.coords.longitude)
      ) {
        return {
          coordinate: {
            latitude: lastKnown.coords.latitude,
            longitude: lastKnown.coords.longitude,
          },
          source: 'gps',
          notice: 'Menggunakan posisi GPS terakhir yang tersimpan di perangkat.',
        };
      }
    } catch {
      // Gunakan fallback pusat Kota Padang di bawah.
    }

    return {
      coordinate: PADANG_CENTER,
      source: 'fallback',
      notice:
        'Sinyal GPS belum tersedia. Jarak Haversine dihitung dari pusat Kota Padang.',
    };
  } catch {
    return {
      coordinate: PADANG_CENTER,
      source: 'fallback',
      notice:
        'Lokasi perangkat tidak dapat diakses. Jarak Haversine dihitung dari pusat Kota Padang.',
    };
  }
}

interface PetaPoskoScreenProps {
  showBackLink?: boolean;
  fallbackHref?: Href;
}

export function PetaPoskoScreen({
  showBackLink = false,
  fallbackHref = '/beranda' as Href,
}: PetaPoskoScreenProps) {
  const { user } = useAuth();
  const mapRef = useRef<MapView | null>(null);
  const mapReadyRef = useRef(false);
  const pendingFitRef = useRef<{ items: PoskoPetaItem[]; originCoord: Coordinate } | null>(null);
  const fitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const urgencyFilterRef = useRef<UrgencyFilter>('all');
  const hasLoadedRef = useRef(false);
  const hasFittedRef = useRef(false);
  const requestSeqRef = useRef(0);
  const tracksTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [poskoList, setPoskoList] = useState<PoskoPetaItem[]>([]);
  const [selectedPoskoId, setSelectedPoskoId] = useState<number | null>(null);
  const [urgencyFilter, setUrgencyFilter] = useState<UrgencyFilter>('all');

  const [origin, setOrigin] = useState<Coordinate>(PADANG_CENTER);
  const [originSource, setOriginSource] = useState<OriginSource>('fallback');
  const [locationNotice, setLocationNotice] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tracksViewChanges, setTracksViewChanges] = useState(Platform.OS === 'android');

  const pulseTracksViewChanges = useCallback(() => {
    if (Platform.OS !== 'android') return;
    if (tracksTimerRef.current) clearTimeout(tracksTimerRef.current);
    setTracksViewChanges(true);
    tracksTimerRef.current = setTimeout(() => {
      setTracksViewChanges(false);
      tracksTimerRef.current = null;
    }, 450);
  }, []);

  useEffect(() => {
    urgencyFilterRef.current = urgencyFilter;
  }, [urgencyFilter]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    tracksTimerRef.current = setTimeout(() => {
      setTracksViewChanges(false);
      tracksTimerRef.current = null;
    }, 450);
    return () => {
      if (tracksTimerRef.current) {
        clearTimeout(tracksTimerRef.current);
        tracksTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      if (fitTimerRef.current) {
        clearTimeout(fitTimerRef.current);
        fitTimerRef.current = null;
      }
    };
  }, []);

  const filteredPosko = useMemo(() => {
    if (urgencyFilter === 'all') return poskoList;
    return poskoList.filter((item) => item.status_urgensi === urgencyFilter);
  }, [poskoList, urgencyFilter]);

  const selectedPosko = useMemo(() => {
    if (filteredPosko.length === 0) return null;
    if (selectedPoskoId !== null) {
      const found = filteredPosko.find((item) => item.id === selectedPoskoId);
      if (found) return found;
    }
    return filteredPosko[0];
  }, [filteredPosko, selectedPoskoId]);

  const fitMapToMarkers = useCallback(
    (items: PoskoPetaItem[], originCoord: Coordinate) => {
      if (!mapRef.current || !mapReadyRef.current) {
        pendingFitRef.current = { items, originCoord };
        return;
      }
      pendingFitRef.current = null;
      const coordinates: Coordinate[] = [
        originCoord,
        ...items
          .filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lng))
          .map((item) => ({ latitude: item.lat, longitude: item.lng })),
      ];
      if (coordinates.length < 2) {
        mapRef.current.animateToRegion(
          {
            ...originCoord,
            latitudeDelta: 0.08,
            longitudeDelta: 0.08,
          },
          300
        );
        return;
      }
      mapRef.current.fitToCoordinates(coordinates, {
        edgePadding: { top: 48, right: 48, bottom: 48, left: 48 },
        animated: true,
      });
    },
    []
  );

  const handleMapReady = useCallback(() => {
    mapReadyRef.current = true;
    const pending = pendingFitRef.current;
    if (pending) {
      pendingFitRef.current = null;
      fitMapToMarkers(pending.items, pending.originCoord);
    }
  }, [fitMapToMarkers]);

  const loadData = useCallback(
    async (showLoader: boolean, shouldFit: boolean) => {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      if (showLoader) setLoading(true);
      try {
        const resolved = await resolveCurrentOrigin();
        if (requestSeqRef.current !== requestId) return;

        const { data } = await api.get<PoskoPetaItem[]>('/posko/peta', {
          params: {
            lat: resolved.coordinate.latitude,
            lng: resolved.coordinate.longitude,
          },
        });
        if (requestSeqRef.current !== requestId) return;

        setOrigin(resolved.coordinate);
        setOriginSource(resolved.source);
        setLocationNotice(resolved.notice);
        setPoskoList(data);
        setSelectedPoskoId((prev) => {
          if (prev !== null && data.some((item) => item.id === prev)) return prev;
          return data[0]?.id ?? null;
        });
        setError(null);
        hasLoadedRef.current = true;
        pulseTracksViewChanges();

        if (shouldFit || !hasFittedRef.current) {
          hasFittedRef.current = true;
          const activeFilter = urgencyFilterRef.current;
          const itemsToFit =
            activeFilter === 'all'
              ? data
              : data.filter((item) => item.status_urgensi === activeFilter);
          if (fitTimerRef.current) clearTimeout(fitTimerRef.current);
          fitTimerRef.current = setTimeout(() => {
            fitTimerRef.current = null;
            fitMapToMarkers(itemsToFit, resolved.coordinate);
          }, 250);
        }
      } catch (err) {
        if (requestSeqRef.current !== requestId) return;
        setError(getApiErrorMessage(err, 'Gagal memuat data peta posko.'));
      } finally {
        if (requestSeqRef.current === requestId) {
          setLoading(false);
          setRefreshing(false);
          setLocating(false);
        }
      }
    },
    [fitMapToMarkers, pulseTracksViewChanges]
  );

  useFocusEffect(
    useCallback(() => {
      void loadData(!hasLoadedRef.current, !hasFittedRef.current);
      return () => {
        requestSeqRef.current += 1;
        if (fitTimerRef.current) {
          clearTimeout(fitTimerRef.current);
          fitTimerRef.current = null;
        }
      };
    }, [loadData])
  );

  const handleRefresh = () => {
    setRefreshing(true);
    void loadData(false, false);
  };

  const handleRefreshLocation = () => {
    if (locating) return;
    setLocating(true);
    void loadData(false, true);
  };

  const handleSelectPosko = (posko: PoskoPetaItem) => {
    setSelectedPoskoId(posko.id);
    pulseTracksViewChanges();
    if (Number.isFinite(posko.lat) && Number.isFinite(posko.lng)) {
      mapRef.current?.animateToRegion(
        {
          latitude: posko.lat,
          longitude: posko.lng,
          latitudeDelta: 0.05,
          longitudeDelta: 0.05,
        },
        300
      );
    }
  };

  const handleOpenGoogleMaps = async (posko: PoskoPetaItem) => {
    if (!Number.isFinite(posko.lat) || !Number.isFinite(posko.lng)) {
      Alert.alert(
        'Koordinat Tidak Valid',
        'Lokasi posko ini belum memiliki koordinat yang dapat dibuka di Google Maps.'
      );
      return;
    }

    const url = `https://www.google.com/maps/dir/?api=1&destination=${posko.lat},${posko.lng}&travelmode=driving`;
    try {
      const supported = await Linking.canOpenURL(url);
      if (!supported) {
        Alert.alert(
          'Tidak Dapat Membuka Peta',
          'Perangkat tidak memiliki aplikasi untuk membuka tautan rute Google Maps.'
        );
        return;
      }
      await Linking.openURL(url);
    } catch {
      Alert.alert(
        'Gagal Membuka Rute',
        'Terjadi kendala saat membuka Google Maps. Pastikan aplikasi Google Maps atau browser tersedia.'
      );
    }
  };

  const selectedPalette = selectedPosko
    ? getUrgencyBadgePalette(selectedPosko.status_urgensi)
    : null;

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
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
        {showBackLink ? <BackLink fallbackHref={fallbackHref} /> : null}
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Peta Posko Kota Padang</Text>
          <View style={styles.legendRow}>
            <LegendItem color={Colors.statusMendesak} label="Mendesak" />
            <LegendItem color={Colors.statusSiaga} label="Siaga" />
            <LegendItem color={Colors.statusAman} label="Aman" />
          </View>
        </View>

        {locationNotice ? (
          <View style={styles.noticeBox}>
            <Ionicons name="location-outline" size={18} color={Colors.primary} />
            <Text style={styles.noticeText}>{locationNotice}</Text>
          </View>
        ) : null}

        {loading ? <LoadingState message="Memuat lokasi dan data posko..." /> : null}

        {!loading && error ? (
          <ErrorState message={error} onRetry={() => void loadData(true, true)} />
        ) : null}

        {!loading && !error ? (
          <>
            <View style={styles.mapFrame}>
              <MapView
                ref={mapRef}
                style={styles.map}
                initialRegion={PADANG_REGION}
                onMapReady={handleMapReady}
                showsUserLocation={originSource === 'gps'}
                showsMyLocationButton={false}
                toolbarEnabled={false}>
                {originSource === 'fallback' ? (
                  <Marker
                    key={`origin-${originSource}`}
                    coordinate={origin}
                    title="Pusat Kota Padang"
                    description="Titik referensi jarak Haversine sementara"
                    anchor={{ x: 0.5, y: 0.5 }}
                    tracksViewChanges={tracksViewChanges}>
                    <View collapsable={false} style={styles.originMarker}>
                      <View style={styles.originDot} />
                    </View>
                  </Marker>
                ) : null}

                {selectedPosko &&
                Number.isFinite(selectedPosko.lat) &&
                Number.isFinite(selectedPosko.lng) ? (
                  <Polyline
                    coordinates={[
                      origin,
                      {
                        latitude: selectedPosko.lat,
                        longitude: selectedPosko.lng,
                      },
                    ]}
                    strokeColor={Colors.primary}
                    strokeWidth={2.5}
                    lineDashPattern={[6, 6]}
                  />
                ) : null}

                {filteredPosko.map((posko) => {
                  const isSelected = selectedPosko?.id === posko.id;
                  const markerColor = getUrgencyColor(posko.status_urgensi);
                  return (
                    <Marker
                      key={`${posko.id}-${posko.status_urgensi}-${isSelected ? 'sel' : 'def'}`}
                      coordinate={{ latitude: posko.lat, longitude: posko.lng }}
                      title={posko.nama_posko}
                      description={`Skor ${formatScore(posko.skor_prioritas)} • ${getShortUrgencyLabel(posko.status_urgensi)} • ${formatDistanceKm(posko.jarak_km)}`}
                      onPress={() => {
                        setSelectedPoskoId(posko.id);
                        pulseTracksViewChanges();
                      }}
                      anchor={{ x: 0.5, y: 0.5 }}
                      zIndex={isSelected ? 10 : 1}
                      tracksViewChanges={tracksViewChanges}>
                      <View
                        collapsable={false}
                        style={[
                          styles.markerOuter,
                          isSelected && styles.markerOuterSelected,
                          isSelected && { backgroundColor: `${markerColor}33` },
                        ]}>
                        <View
                          style={[
                            styles.markerDot,
                            isSelected && styles.markerDotSelected,
                            { backgroundColor: markerColor },
                          ]}
                        />
                      </View>
                    </Marker>
                  );
                })}
              </MapView>

              <View style={styles.mapControls}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Tampilkan semua posko di peta"
                  onPress={() => fitMapToMarkers(filteredPosko, origin)}
                  style={({ pressed }) => [
                    styles.mapControlButton,
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons name="scan-outline" size={20} color={Colors.primary} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Perbarui lokasi GPS"
                  onPress={handleRefreshLocation}
                  disabled={locating}
                  style={({ pressed }) => [
                    styles.mapControlButton,
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons
                    name={locating ? 'hourglass-outline' : 'locate-outline'}
                    size={20}
                    color={Colors.primary}
                  />
                </Pressable>
              </View>
            </View>

            {selectedPosko && selectedPalette ? (
              <View style={styles.detailCard}>
                <View style={styles.detailHeader}>
                  <Text style={styles.detailTitle}>{selectedPosko.nama_posko}</Text>
                  <View
                    style={[
                      styles.scoreBadge,
                      { backgroundColor: selectedPalette.backgroundColor },
                    ]}>
                    <View
                      style={[
                        styles.scoreBadgeDot,
                        { backgroundColor: selectedPalette.dotColor },
                      ]}
                    />
                    <Text
                      style={[
                        styles.scoreBadgeText,
                        { color: selectedPalette.textColor },
                      ]}>
                      Skor {formatScore(selectedPosko.skor_prioritas)} •{' '}
                      {getShortUrgencyLabel(selectedPosko.status_urgensi)}
                    </Text>
                  </View>
                </View>

                <Text style={styles.detailMeta}>
                  {selectedPosko.alamat} •{' '}
                  {formatQuantity(selectedPosko.jml_pengungsi, 0)} Pengungsi
                </Text>

                <View style={styles.distanceRow}>
                  <Text style={styles.distanceLabel}>Jarak Lurus (Haversine)</Text>
                  <Text style={styles.distanceValue}>
                    {formatDistanceKm(selectedPosko.jarak_km)}
                  </Text>
                </View>

                <View style={styles.divider} />

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Buka rute Google Maps ke ${selectedPosko.nama_posko}`}
                  onPress={() => void handleOpenGoogleMaps(selectedPosko)}
                  style={({ pressed }) => [
                    styles.routeButton,
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons name="navigate" size={20} color={Colors.onPrimary} />
                  <Text style={styles.routeButtonText}>Buka Rute di Google Maps</Text>
                </Pressable>
              </View>
            ) : null}

            <View style={styles.listSection}>
              <Text style={styles.sectionTitle}>Daftar Prioritas Posko</Text>
              <FilterChips
                options={FILTER_OPTIONS}
                selected={urgencyFilter}
                onChange={(value) => {
                  setUrgencyFilter(value);
                  const nextList =
                    value === 'all'
                      ? poskoList
                      : poskoList.filter((item) => item.status_urgensi === value);
                  if (
                    nextList.length > 0 &&
                    !nextList.some((item) => item.id === selectedPoskoId)
                  ) {
                    setSelectedPoskoId(nextList[0].id);
                  }
                  pulseTracksViewChanges();
                  fitMapToMarkers(nextList, origin);
                }}
              />

              {filteredPosko.length === 0 ? (
                <EmptyState
                  icon="map-outline"
                  title={
                    poskoList.length === 0
                      ? 'Belum Ada Posko Aktif'
                      : 'Tidak Ada Posko pada Filter Ini'
                  }
                  message={
                    poskoList.length === 0
                      ? 'Posko aktif yang terdaftar akan tampil di peta dan daftar prioritas ini.'
                      : 'Pilih kategori urgensi lain untuk melihat posko lainnya.'
                  }
                />
              ) : (
                <View style={styles.poskoList}>
                  {filteredPosko.map((posko) => {
                    const isSelected = selectedPosko?.id === posko.id;
                    const color = getUrgencyColor(posko.status_urgensi);
                    return (
                      <Pressable
                        key={posko.id}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isSelected }}
                        accessibilityLabel={`Pilih ${posko.nama_posko}`}
                        onPress={() => handleSelectPosko(posko)}
                        style={({ pressed }) => [
                          styles.poskoItem,
                          isSelected && styles.poskoItemSelected,
                          pressed && styles.pressed,
                        ]}>
                        <View style={styles.poskoItemLeft}>
                          <View
                            style={[styles.poskoDot, { backgroundColor: color }]}
                          />
                          <View style={styles.poskoItemText}>
                            <Text style={styles.poskoItemName} numberOfLines={1}>
                              {posko.nama_posko}
                            </Text>
                            <Text style={styles.poskoItemMeta} numberOfLines={1}>
                              {formatQuantity(posko.jml_pengungsi, 0)} /{' '}
                              {formatQuantity(posko.kapasitas_jiwa, 0)} jiwa •{' '}
                              {getShortUrgencyLabel(posko.status_urgensi)}
                            </Text>
                          </View>
                        </View>
                        <View style={styles.poskoItemRight}>
                          <Text style={styles.poskoItemScore}>
                            Skor {formatScore(posko.skor_prioritas)}
                          </Text>
                          <Text style={styles.poskoItemDistance}>
                            {formatDistanceKm(posko.jarak_km)}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

function LegendItem({ color, label }: { color: string; label: string }) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.legendDot, { backgroundColor: color }]} />
      <Text style={styles.legendLabel}>{label}</Text>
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
    gap: Spacing.sm,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: Colors.text,
    letterSpacing: -0.25,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: Spacing.lg,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  legendDot: {
    width: 10,
    height: 10,
    borderRadius: Radius.full,
  },
  legendLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  noticeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.primaryContainer,
  },
  noticeText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onPrimaryContainer,
  },
  mapFrame: {
    position: 'relative',
    height: 310,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    overflow: 'hidden',
    backgroundColor: Colors.surfaceContainer,
  },
  map: {
    flex: 1,
  },
  mapControls: {
    position: 'absolute',
    top: Spacing.md,
    right: Spacing.md,
    gap: Spacing.sm,
  },
  mapControlButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  originMarker: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(15, 61, 94, 0.2)',
  },
  originDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: Colors.onPrimary,
    backgroundColor: Colors.primary,
  },
  markerOuter: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  markerOuterSelected: {
    width: 34,
    height: 34,
    borderRadius: 17,
  },
  markerDot: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: Colors.onPrimary,
  },
  markerDotSelected: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2.5,
  },
  detailCard: {
    backgroundColor: Colors.surface,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    padding: Spacing.lg,
    gap: Spacing.md,
  },
  detailHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  detailTitle: {
    flex: 1,
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 24,
    color: Colors.text,
  },
  scoreBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 5,
    borderRadius: Radius.md,
    flexShrink: 0,
  },
  scoreBadgeDot: {
    width: 8,
    height: 8,
    borderRadius: Radius.full,
  },
  scoreBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  detailMeta: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  distanceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  distanceLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  distanceValue: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  divider: {
    height: 1,
    backgroundColor: Colors.surfaceContainer,
  },
  routeButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  routeButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.onPrimary,
  },
  listSection: {
    gap: Spacing.sm,
    marginTop: Spacing.xs,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  poskoList: {
    gap: Spacing.sm,
  },
  poskoItem: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  poskoItemSelected: {
    borderWidth: 2,
    borderColor: Colors.primary,
    backgroundColor: Colors.surfaceLow,
  },
  poskoItemLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  poskoDot: {
    width: 12,
    height: 12,
    borderRadius: Radius.full,
    flexShrink: 0,
  },
  poskoItemText: {
    flex: 1,
    gap: 2,
  },
  poskoItemName: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.text,
  },
  poskoItemMeta: {
    fontSize: 12,
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  poskoItemRight: {
    alignItems: 'flex-end',
    gap: 2,
  },
  poskoItemScore: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.text,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  poskoItemDistance: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  pressed: {
    opacity: 0.85,
  },
});
