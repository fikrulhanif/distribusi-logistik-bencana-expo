import { Ionicons } from '@expo/vector-icons';
import * as Linking from 'expo-linking';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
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
import { Badge } from '@/components/ui/Badge';
import { FilterChips, type FilterChipOption } from '@/components/ui/FilterChips';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { fetchAdminLaporanBencanaList } from '@/services/laporanBencanaService';
import type { PoskoPetaItem } from '@/types/admin';
import {
  getJenisBencanaLabel,
  getStatusLaporanMeta,
  getTingkatUrgensiColor,
  getTingkatUrgensiLabel,
  type LaporanBencanaAdminItemOut,
} from '@/types/laporanBencana';
import type { PengirimanPosko } from '@/types/posko';
import { formatQuantity, formatScore } from '@/utils/format';
import { getUrgencyColor } from '@/utils/posko';
import {
  buildGoogleMapsMultiStopUrl,
  buildRouteCacheKey,
  fetchOsrmRoadRoute,
  formatDistanceKm,
  groupActiveDeliveryStops,
  optimizeDeliveryRoute,
  PADANG_CENTER,
  resolveCurrentOrigin,
  type GeoCoordinate,
  type OriginSource,
  type OsrmRoadRoute,
  type RouteMode,
} from '@/utils/routeOptimizer';
import { getHeaderSubtitle } from '@/utils/user';

type UrgencyFilter = 'all' | 'sangat_mendesak' | 'siaga' | 'aman';
type MapMode = 'tugas' | 'semua';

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

const ROUTE_MODE_OPTIONS: FilterChipOption<RouteMode>[] = [
  { label: 'Rute Terpendek', value: 'terpendek' },
  { label: 'Prioritas Mendesak', value: 'prioritas' },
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

interface PetaPoskoScreenProps {
  showBackLink?: boolean;
  fallbackHref?: Href;
  enableLaporanLayer?: boolean;
}

export function PetaPoskoScreen({
  showBackLink = false,
  fallbackHref = '/beranda' as Href,
  enableLaporanLayer = false,
}: PetaPoskoScreenProps) {
  const { user } = useAuth();
  const router = useRouter();
  const isRelawan = user?.role === 'relawan';
  const canShowLaporanLayer = enableLaporanLayer && !isRelawan;

  const mapRef = useRef<MapView | null>(null);
  const mapReadyRef = useRef(false);
  const pendingFitCoordsRef = useRef<GeoCoordinate[] | null>(null);
  const fitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const urgencyFilterRef = useRef<UrgencyFilter>('all');
  const mapModeRef = useRef<MapMode>(isRelawan ? 'tugas' : 'semua');
  const routeModeRef = useRef<RouteMode>('terpendek');
  const hasLoadedRef = useRef(false);
  const hasInitializedModeRef = useRef(false);
  const hasFittedRef = useRef(false);
  const requestSeqRef = useRef(0);
  const tracksTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [poskoList, setPoskoList] = useState<PoskoPetaItem[]>([]);
  const [pengirimanList, setPengirimanList] = useState<PengirimanPosko[]>([]);
  const [laporanList, setLaporanList] = useState<LaporanBencanaAdminItemOut[]>([]);
  const [showLaporanLayer, setShowLaporanLayer] = useState(true);
  const [selectedLaporanId, setSelectedLaporanId] = useState<number | null>(null);
  const [laporanNotice, setLaporanNotice] = useState<string | null>(null);
  const [selectedPoskoId, setSelectedPoskoId] = useState<number | null>(null);
  const [selectedStopPoskoId, setSelectedStopPoskoId] = useState<number | null>(null);
  const [urgencyFilter, setUrgencyFilter] = useState<UrgencyFilter>('all');
  const [mapMode, setMapMode] = useState<MapMode>(isRelawan ? 'tugas' : 'semua');
  const [routeMode, setRouteMode] = useState<RouteMode>('terpendek');
  const [osrmState, setOsrmState] = useState<{
    key: string;
    route: OsrmRoadRoute;
  } | null>(null);

  const [origin, setOrigin] = useState<GeoCoordinate>(PADANG_CENTER);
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
    mapModeRef.current = mapMode;
  }, [mapMode]);

  useEffect(() => {
    routeModeRef.current = routeMode;
  }, [routeMode]);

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

  const poskoMap = useMemo(() => {
    const map = new Map<number, PoskoPetaItem>();
    for (const posko of poskoList) {
      map.set(posko.id, posko);
    }
    return map;
  }, [poskoList]);

  const activeStops = useMemo(
    () => (isRelawan ? groupActiveDeliveryStops(pengirimanList, poskoMap) : []),
    [isRelawan, pengirimanList, poskoMap]
  );

  const optimizedRoute = useMemo(
    () => optimizeDeliveryRoute(origin, activeStops, routeMode),
    [origin, activeStops, routeMode]
  );

  const totalShipmentsInStops = useMemo(
    () => activeStops.reduce((sum, stop) => sum + stop.shipments.length, 0),
    [activeStops]
  );

  const unmappedActiveShipments = useMemo(() => {
    if (!isRelawan) return [];
    const mappedIds = new Set<number>();
    for (const stop of activeStops) {
      for (const shipment of stop.shipments) {
        mappedIds.add(shipment.id);
      }
    }
    return pengirimanList.filter(
      (item) =>
        item.status === 'dalam_perjalanan' &&
        item.dilaporkan_gagal_at == null &&
        !mappedIds.has(item.id)
    );
  }, [isRelawan, pengirimanList, activeStops]);

  const showTaskMode = isRelawan && mapMode === 'tugas';

  const routeKey = useMemo(
    () =>
      showTaskMode && optimizedRoute.stops.length > 0
        ? buildRouteCacheKey(origin, optimizedRoute.stops)
        : '',
    [showTaskMode, origin, optimizedRoute.stops]
  );

  useEffect(() => {
    if (!showTaskMode || !routeKey) return;
    const coords = routeKey
      .split(';')
      .map((pair) => pair.split(',').map(Number))
      .filter(
        (nums) => nums.length === 2 && Number.isFinite(nums[0]) && Number.isFinite(nums[1])
      )
      .map(([latitude, longitude]) => ({ latitude, longitude }));
    if (coords.length < 2) return;

    const controller = new AbortController();
    const [reqOrigin, ...reqStops] = coords;

    void fetchOsrmRoadRoute(reqOrigin, reqStops, controller.signal).then((route) => {
      if (controller.signal.aborted || !route) return;
      setOsrmState({ key: routeKey, route });
    });

    return () => {
      controller.abort();
    };
  }, [showTaskMode, routeKey]);

  const activeOsrmRoute =
    showTaskMode && routeKey && osrmState?.key === routeKey ? osrmState.route : null;

  const haversinePolylineCoords = useMemo<GeoCoordinate[]>(() => {
    if (!showTaskMode || optimizedRoute.stops.length === 0) return [];
    return [
      origin,
      ...optimizedRoute.stops.map((stop) => ({
        latitude: stop.latitude,
        longitude: stop.longitude,
      })),
    ];
  }, [showTaskMode, origin, optimizedRoute.stops]);

  const showLaporanLayerRef = useRef(true);

  useEffect(() => {
    showLaporanLayerRef.current = showLaporanLayer;
  }, [showLaporanLayer]);

  const filteredPosko = useMemo(() => {
    if (urgencyFilter === 'all') return poskoList;
    return poskoList.filter((item) => item.status_urgensi === urgencyFilter);
  }, [poskoList, urgencyFilter]);

  const selectedLaporan = useMemo(() => {
    if (!canShowLaporanLayer || !showLaporanLayer || selectedLaporanId === null) {
      return null;
    }
    return laporanList.find((item) => item.id === selectedLaporanId) ?? null;
  }, [canShowLaporanLayer, showLaporanLayer, selectedLaporanId, laporanList]);

  const selectedPosko = useMemo(() => {
    if (filteredPosko.length === 0) return null;
    if (selectedPoskoId !== null) {
      const found = filteredPosko.find((item) => item.id === selectedPoskoId);
      if (found) return found;
    }
    return filteredPosko[0];
  }, [filteredPosko, selectedPoskoId]);

  const fitMapToCoordinates = useCallback((coordinates: GeoCoordinate[]) => {
    const valid = coordinates.filter(
      (coord) => Number.isFinite(coord.latitude) && Number.isFinite(coord.longitude)
    );
    if (!mapRef.current || !mapReadyRef.current) {
      pendingFitCoordsRef.current = valid;
      return;
    }
    pendingFitCoordsRef.current = null;
    if (valid.length === 0) {
      mapRef.current.animateToRegion(PADANG_REGION, 300);
      return;
    }
    if (valid.length === 1) {
      mapRef.current.animateToRegion(
        {
          ...valid[0],
          latitudeDelta: 0.06,
          longitudeDelta: 0.06,
        },
        300
      );
      return;
    }
    mapRef.current.fitToCoordinates(valid, {
      edgePadding: { top: 56, right: 48, bottom: 56, left: 48 },
      animated: true,
    });
  }, []);

  const fitMapToPoskoList = useCallback(
    (
      items: PoskoPetaItem[],
      originCoord: GeoCoordinate,
      extraLaporan: LaporanBencanaAdminItemOut[] = []
    ) => {
      fitMapToCoordinates([
        originCoord,
        ...items.map((item) => ({ latitude: item.lat, longitude: item.lng })),
        ...extraLaporan.map((item) => ({
          latitude: item.lat,
          longitude: item.lng,
        })),
      ]);
    },
    [fitMapToCoordinates]
  );

  const handleMapReady = useCallback(() => {
    mapReadyRef.current = true;
    const pending = pendingFitCoordsRef.current;
    if (pending) {
      pendingFitCoordsRef.current = null;
      fitMapToCoordinates(pending);
    }
  }, [fitMapToCoordinates]);

  const loadData = useCallback(
    async (showLoader: boolean, shouldFit: boolean) => {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      if (showLoader) setLoading(true);
      try {
        const resolved = await resolveCurrentOrigin();
        if (requestSeqRef.current !== requestId) return;

        const [poskoResponse, pengirimanResponse, laporanResponse] =
          await Promise.all([
            api.get<PoskoPetaItem[]>('/posko/peta', {
              params: {
                lat: resolved.coordinate.latitude,
                lng: resolved.coordinate.longitude,
              },
            }),
            isRelawan
              ? api.get<PengirimanPosko[]>('/pengiriman', {
                  params: { status: 'dalam_perjalanan' },
                })
              : Promise.resolve({ data: [] as PengirimanPosko[] }),
            canShowLaporanLayer
              ? fetchAdminLaporanBencanaList().catch(() => null)
              : Promise.resolve(null),
          ]);
        if (requestSeqRef.current !== requestId) return;

        const poskoData = poskoResponse.data;
        const pengirimanData = pengirimanResponse.data;
        const activeLaporanData =
          canShowLaporanLayer && laporanResponse !== null
            ? laporanResponse.items.filter(
                (item) =>
                  (item.status === 'menunggu' || item.status === 'diproses') &&
                  Number.isFinite(item.lat) &&
                  Number.isFinite(item.lng)
              )
            : null;

        setOrigin(resolved.coordinate);
        setOriginSource(resolved.source);
        setLocationNotice(resolved.notice);
        setPoskoList(poskoData);
        setPengirimanList(pengirimanData);
        if (canShowLaporanLayer) {
          if (activeLaporanData !== null) {
            setLaporanList(activeLaporanData);
            setLaporanNotice(null);
            setSelectedLaporanId((prev) =>
              prev !== null && activeLaporanData.some((item) => item.id === prev)
                ? prev
                : null
            );
          } else {
            setLaporanNotice(
              'Layer laporan bencana aktif sementara gagal dimuat.'
            );
          }
        }
        setSelectedPoskoId((prev) => {
          if (prev !== null && poskoData.some((item) => item.id === prev)) return prev;
          return poskoData[0]?.id ?? null;
        });

        const freshPoskoMap = new Map<number, PoskoPetaItem>();
        for (const p of poskoData) freshPoskoMap.set(p.id, p);
        const freshStops = isRelawan
          ? groupActiveDeliveryStops(pengirimanData, freshPoskoMap)
          : [];

        let effectiveMode: MapMode = mapModeRef.current;
        if (isRelawan && !hasInitializedModeRef.current) {
          effectiveMode = freshStops.length > 0 ? 'tugas' : 'semua';
          mapModeRef.current = effectiveMode;
          setMapMode(effectiveMode);
          hasInitializedModeRef.current = true;
        }

        const freshOptimizedRoute =
          freshStops.length > 0
            ? optimizeDeliveryRoute(
                resolved.coordinate,
                freshStops,
                routeModeRef.current
              )
            : null;

        if (freshOptimizedRoute && freshOptimizedRoute.stops.length > 0) {
          setSelectedStopPoskoId((prev) => {
            if (
              prev !== null &&
              freshOptimizedRoute.stops.some((stop) => stop.poskoId === prev)
            ) {
              return prev;
            }
            return freshOptimizedRoute.stops[0].poskoId;
          });
        } else {
          setSelectedStopPoskoId(null);
        }

        setError(null);
        hasLoadedRef.current = true;
        pulseTracksViewChanges();

        if (shouldFit || !hasFittedRef.current) {
          hasFittedRef.current = true;
          if (fitTimerRef.current) clearTimeout(fitTimerRef.current);
          fitTimerRef.current = setTimeout(() => {
            fitTimerRef.current = null;
            if (
              isRelawan &&
              effectiveMode === 'tugas' &&
              freshOptimizedRoute &&
              freshOptimizedRoute.stops.length > 0
            ) {
              fitMapToCoordinates([
                resolved.coordinate,
                ...freshOptimizedRoute.stops.map((stop) => ({
                  latitude: stop.latitude,
                  longitude: stop.longitude,
                })),
              ]);
            } else {
              const activeFilter = urgencyFilterRef.current;
              const itemsToFit =
                activeFilter === 'all'
                  ? poskoData
                  : poskoData.filter((item) => item.status_urgensi === activeFilter);
              fitMapToPoskoList(
                itemsToFit,
                resolved.coordinate,
                canShowLaporanLayer && showLaporanLayerRef.current
                  ? (activeLaporanData ?? [])
                  : []
              );
            }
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
    [
      canShowLaporanLayer,
      fitMapToCoordinates,
      fitMapToPoskoList,
      isRelawan,
      pulseTracksViewChanges,
    ]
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

  const handleSwitchMapMode = (nextMode: MapMode) => {
    setMapMode(nextMode);
    mapModeRef.current = nextMode;
    pulseTracksViewChanges();
    if (nextMode === 'tugas') {
      if (optimizedRoute.stops.length > 0) {
        fitMapToCoordinates([
          origin,
          ...optimizedRoute.stops.map((stop) => ({
            latitude: stop.latitude,
            longitude: stop.longitude,
          })),
        ]);
      }
    } else {
      fitMapToPoskoList(filteredPosko, origin);
    }
  };

  const handleSwitchRouteMode = (nextRouteMode: RouteMode) => {
    setRouteMode(nextRouteMode);
    routeModeRef.current = nextRouteMode;
    pulseTracksViewChanges();
  };

  const handleFitCurrentView = () => {
    if (showTaskMode) {
      if (optimizedRoute.stops.length > 0) {
        fitMapToCoordinates([
          origin,
          ...optimizedRoute.stops.map((stop) => ({
            latitude: stop.latitude,
            longitude: stop.longitude,
          })),
        ]);
      } else {
        fitMapToCoordinates([origin]);
      }
      return;
    }
    fitMapToPoskoList(
      filteredPosko,
      origin,
      canShowLaporanLayer && showLaporanLayer ? laporanList : []
    );
  };

  const handleToggleLaporanLayer = () => {
    const nextVisible = !showLaporanLayer;
    setShowLaporanLayer(nextVisible);
    if (!nextVisible) {
      setSelectedLaporanId(null);
    }
    pulseTracksViewChanges();
    fitMapToPoskoList(
      filteredPosko,
      origin,
      canShowLaporanLayer && nextVisible ? laporanList : []
    );
  };

  const handleSelectPosko = (posko: PoskoPetaItem) => {
    setSelectedLaporanId(null);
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

  const handleSelectStop = (poskoId: number, latitude: number, longitude: number) => {
    setSelectedStopPoskoId(poskoId);
    pulseTracksViewChanges();
    if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
      mapRef.current?.animateToRegion(
        {
          latitude,
          longitude,
          latitudeDelta: 0.045,
          longitudeDelta: 0.045,
        },
        300
      );
    }
  };

  const handleOpenExternalUrl = async (url: string, errorTitle: string) => {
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
        errorTitle,
        'Terjadi kendala saat membuka Google Maps. Pastikan aplikasi Google Maps atau browser tersedia.'
      );
    }
  };

  const handleOpenGoogleMaps = (posko: PoskoPetaItem) => {
    if (!Number.isFinite(posko.lat) || !Number.isFinite(posko.lng)) {
      Alert.alert(
        'Koordinat Tidak Valid',
        'Lokasi posko ini belum memiliki koordinat yang dapat dibuka di Google Maps.'
      );
      return;
    }
    const url = `https://www.google.com/maps/dir/?api=1&destination=${posko.lat},${posko.lng}&travelmode=driving`;
    void handleOpenExternalUrl(url, 'Gagal Membuka Rute');
  };

  const handleOpenMultiStopMaps = () => {
    const url = buildGoogleMapsMultiStopUrl(
      originSource === 'gps' ? origin : null,
      optimizedRoute.stops.map((stop) => ({
        latitude: stop.latitude,
        longitude: stop.longitude,
      }))
    );
    if (!url) {
      Alert.alert(
        'Belum Ada Tujuan',
        'Tidak ada stop pengiriman aktif yang dapat dibuka di Google Maps.'
      );
      return;
    }
    void handleOpenExternalUrl(url, 'Gagal Membuka Rute');
  };

  const openKonfirmasi = (pengirimanId: number) => {
    router.push(`/konfirmasi-pengiriman?id=${pengirimanId}` as Href);
  };

  const selectedPalette = selectedPosko
    ? getUrgencyBadgePalette(selectedPosko.status_urgensi)
    : null;

  const mapModeOptions: FilterChipOption<MapMode>[] = useMemo(
    () => [
      { label: `Tugas Saya (${activeStops.length})`, value: 'tugas' },
      { label: 'Semua Posko', value: 'semua' },
    ],
    [activeStops.length]
  );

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
            {canShowLaporanLayer ? (
              <View style={styles.legendItem}>
                <View style={styles.legendLaporanMarker}>
                  <Ionicons name="warning" size={10} color={Colors.onPrimary} />
                </View>
                <Text style={styles.legendLabel}>Laporan Bencana</Text>
              </View>
            ) : null}
          </View>
        </View>

        {canShowLaporanLayer && !loading && !error ? (
          <View style={styles.layerToggleRow}>
            <Pressable
              accessibilityRole="switch"
              accessibilityState={{ checked: showLaporanLayer }}
              accessibilityLabel={`Tampilkan layer laporan bencana aktif, ${laporanList.length} laporan`}
              onPress={handleToggleLaporanLayer}
              style={({ pressed }) => [
                styles.layerToggleButton,
                showLaporanLayer && styles.layerToggleButtonActive,
                pressed && styles.pressed,
              ]}>
              <Ionicons
                name={showLaporanLayer ? 'warning' : 'warning-outline'}
                size={18}
                color={
                  showLaporanLayer ? Colors.onPrimary : Colors.primary
                }
              />
              <Text
                style={[
                  styles.layerToggleText,
                  showLaporanLayer && styles.layerToggleTextActive,
                ]}>
                Laporan Bencana Aktif ({laporanList.length})
              </Text>
              <Ionicons
                name={showLaporanLayer ? 'eye-outline' : 'eye-off-outline'}
                size={18}
                color={
                  showLaporanLayer ? Colors.onPrimary : Colors.textSecondary
                }
              />
            </Pressable>
          </View>
        ) : null}

        {canShowLaporanLayer && laporanNotice && !loading && !error ? (
          <View style={styles.infoBanner}>
            <Ionicons name="warning-outline" size={18} color={Colors.statusSiaga} />
            <Text style={styles.noticeText}>{laporanNotice}</Text>
          </View>
        ) : null}

        {isRelawan && !loading && !error ? (
          <FilterChips
            options={mapModeOptions}
            selected={mapMode}
            onChange={handleSwitchMapMode}
          />
        ) : null}

        {isRelawan && !loading && !error && mapMode === 'semua' && activeStops.length === 0 ? (
          <View style={styles.infoBanner}>
            <Ionicons name="information-circle-outline" size={18} color={Colors.primary} />
            <Text style={styles.noticeText}>
              Belum ada pengiriman aktif yang ditugaskan.
            </Text>
          </View>
        ) : null}

        {showTaskMode && originSource === 'fallback' && !loading && !error ? (
          <View style={styles.gpsWarningBanner}>
            <View style={styles.gpsWarningContent}>
              <Ionicons name="location-outline" size={18} color={Colors.onWarningContainer} />
              <Text style={styles.gpsWarningText}>
                GPS tidak aktif — urutan dihitung dari pusat Kota Padang
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Muat ulang lokasi GPS"
              onPress={handleRefreshLocation}
              disabled={locating}
              style={({ pressed }) => [
                styles.gpsRetryButton,
                pressed && styles.pressed,
              ]}>
              <Ionicons
                name={locating ? 'hourglass-outline' : 'refresh-outline'}
                size={16}
                color={Colors.primary}
              />
              <Text style={styles.gpsRetryText}>
                {locating ? 'Memuat...' : 'Muat Ulang GPS'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {!showTaskMode && locationNotice ? (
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
            {showTaskMode && optimizedRoute.stops.length >= 2 ? (
              <FilterChips
                options={ROUTE_MODE_OPTIONS}
                selected={routeMode}
                onChange={handleSwitchRouteMode}
              />
            ) : null}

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

                {showTaskMode && !activeOsrmRoute && haversinePolylineCoords.length >= 2 ? (
                  <Polyline
                    coordinates={haversinePolylineCoords}
                    strokeColor={Colors.primary}
                    strokeWidth={3}
                    lineDashPattern={[6, 6]}
                  />
                ) : null}

                {showTaskMode && activeOsrmRoute ? (
                  <Polyline
                    coordinates={activeOsrmRoute.coordinates}
                    strokeColor={Colors.primary}
                    strokeWidth={4}
                  />
                ) : null}

                {showTaskMode
                  ? optimizedRoute.stops.map((stop) => {
                      const isSelected = selectedStopPoskoId === stop.poskoId;
                      const markerColor = stop.statusUrgensi
                        ? getUrgencyColor(stop.statusUrgensi)
                        : Colors.primary;
                      return (
                        <Marker
                          key={`stop-${stop.poskoId}-${stop.orderNumber}-${stop.statusUrgensi ?? 'none'}-${isSelected ? 'sel' : 'def'}`}
                          coordinate={{
                            latitude: stop.latitude,
                            longitude: stop.longitude,
                          }}
                          title={`#${stop.orderNumber} ${stop.namaPosko}`}
                          description={`${stop.shipments.length} surat jalan • ${formatDistanceKm(stop.legDistanceKm)}`}
                          onPress={() => {
                            setSelectedStopPoskoId(stop.poskoId);
                            pulseTracksViewChanges();
                          }}
                          anchor={{ x: 0.5, y: 0.5 }}
                          zIndex={isSelected ? 20 : 10 + (100 - stop.orderNumber)}
                          tracksViewChanges={tracksViewChanges}>
                          <View
                            collapsable={false}
                            style={[
                              styles.numberedMarker,
                              { backgroundColor: markerColor },
                              isSelected && styles.numberedMarkerSelected,
                            ]}>
                            <Text style={styles.numberedMarkerText}>
                              #{stop.orderNumber}
                            </Text>
                          </View>
                        </Marker>
                      );
                    })
                  : null}

                {!showTaskMode &&
                !selectedLaporan &&
                selectedPosko &&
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

                {!showTaskMode
                  ? filteredPosko.map((posko) => {
                      const isSelected = selectedPosko?.id === posko.id;
                      const markerColor = getUrgencyColor(posko.status_urgensi);
                      return (
                        <Marker
                          key={`${posko.id}-${posko.status_urgensi}-${isSelected ? 'sel' : 'def'}`}
                          coordinate={{ latitude: posko.lat, longitude: posko.lng }}
                          title={posko.nama_posko}
                          description={`Skor ${formatScore(posko.skor_prioritas)} • ${getShortUrgencyLabel(posko.status_urgensi)} • ${formatDistanceKm(posko.jarak_km)}`}
                          onPress={() => {
                            setSelectedLaporanId(null);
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
                    })
                  : null}

                {!showTaskMode && canShowLaporanLayer && showLaporanLayer
                  ? laporanList.map((laporan) => {
                      const isSelected = selectedLaporanId === laporan.id;
                      const pinColor = getTingkatUrgensiColor(
                        laporan.tingkat_urgensi
                      );
                      return (
                        <Marker
                          key={`laporan-${laporan.id}-${laporan.status}-${isSelected ? 'sel' : 'def'}`}
                          coordinate={{
                            latitude: laporan.lat,
                            longitude: laporan.lng,
                          }}
                          title={`${laporan.kode_laporan ?? `Laporan #${laporan.id}`} • ${getJenisBencanaLabel(laporan.jenis_bencana)}`}
                          description={`${getTingkatUrgensiLabel(laporan.tingkat_urgensi)} • ${getStatusLaporanMeta(laporan.status).shortLabel} • ${formatQuantity(laporan.estimasi_terdampak, 0)} jiwa`}
                          onPress={() => {
                            setSelectedLaporanId(laporan.id);
                            pulseTracksViewChanges();
                          }}
                          anchor={{ x: 0.5, y: 0.5 }}
                          zIndex={isSelected ? 30 : 15}
                          tracksViewChanges={tracksViewChanges}>
                          <View
                            collapsable={false}
                            style={[
                              styles.laporanMarker,
                              { backgroundColor: pinColor },
                              isSelected && styles.laporanMarkerSelected,
                            ]}>
                            <Ionicons
                              name="warning"
                              size={isSelected ? 16 : 14}
                              color={Colors.onPrimary}
                            />
                          </View>
                        </Marker>
                      );
                    })
                  : null}
              </MapView>

              <View style={styles.mapControls}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    showTaskMode
                      ? 'Tampilkan seluruh rute tugas di peta'
                      : 'Tampilkan semua posko di peta'
                  }
                  onPress={handleFitCurrentView}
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

            {showTaskMode ? (
              optimizedRoute.stops.length === 0 ? (
                <EmptyState
                  icon="car-outline"
                  title="Belum Ada Pengiriman Aktif"
                  message="Belum ada pengiriman aktif yang ditugaskan. Anda dapat memantau seluruh titik posko pada tab Semua Posko."
                />
              ) : (
                <>
                  <View style={styles.detailCard}>
                    <View style={styles.detailHeader}>
                      <View style={styles.summaryTitleBlock}>
                        <Text style={styles.detailTitle}>Rute Pengantaran Aktif</Text>
                        <Text style={styles.detailMeta}>
                          {optimizedRoute.stops.length} titik posko •{' '}
                          {totalShipmentsInStops} surat jalan
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.routeTypeBadge,
                          {
                            backgroundColor: activeOsrmRoute
                              ? Colors.successContainer
                              : Colors.surfaceLow,
                          },
                        ]}>
                        <Text
                          style={[
                            styles.routeTypeBadgeText,
                            {
                              color: activeOsrmRoute
                                ? Colors.onSuccessContainer
                                : Colors.textSecondary,
                            },
                          ]}>
                          {activeOsrmRoute ? 'Jalur Jalan' : 'Garis Lurus'}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.distanceRow}>
                      <Text style={styles.distanceLabel}>Estimasi Total Rute</Text>
                      <Text style={styles.distanceValue}>
                        {activeOsrmRoute
                          ? `${formatDistanceKm(activeOsrmRoute.distanceKm)} · ±${activeOsrmRoute.durationMinutes} mnt (jalur jalan)`
                          : `~${formatDistanceKm(optimizedRoute.totalHaversineKm)} (garis lurus)`}
                      </Text>
                    </View>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        optimizedRoute.stops.length >= 2
                          ? 'Buka rute multi-stop di Google Maps'
                          : 'Buka rute di Google Maps'
                      }
                      onPress={handleOpenMultiStopMaps}
                      style={({ pressed }) => [
                        styles.routeButton,
                        pressed && styles.pressed,
                      ]}>
                      <Ionicons name="navigate" size={20} color={Colors.onPrimary} />
                      <Text style={styles.routeButtonText}>
                        {optimizedRoute.stops.length >= 2
                          ? 'Buka Rute Multi-Stop di Google Maps'
                          : 'Buka Rute di Google Maps'}
                      </Text>
                    </Pressable>
                  </View>

                  <View style={styles.listSection}>
                    <Text style={styles.sectionTitle}>Urutan Stop Pengantaran</Text>
                    <View style={styles.stopList}>
                      {optimizedRoute.stops.map((stop) => {
                        const isSelected = selectedStopPoskoId === stop.poskoId;
                        const markerColor = stop.statusUrgensi
                          ? getUrgencyColor(stop.statusUrgensi)
                          : Colors.primary;
                        const urgencyPalette = getUrgencyBadgePalette(stop.statusUrgensi);
                        const legText =
                          stop.orderNumber === 1
                            ? `${formatDistanceKm(stop.legDistanceKm)} dari ${
                                originSource === 'gps' ? 'posisi Anda' : 'pusat Kota Padang'
                              }`
                            : `${formatDistanceKm(stop.legDistanceKm)} dari Stop #${stop.orderNumber - 1}`;

                        return (
                          <View
                            key={stop.poskoId}
                            style={[
                              styles.stopCard,
                              isSelected && styles.stopCardSelected,
                            ]}>
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={`Sorot stop nomor ${stop.orderNumber} ${stop.namaPosko}`}
                              onPress={() =>
                                handleSelectStop(
                                  stop.poskoId,
                                  stop.latitude,
                                  stop.longitude
                                )
                              }
                              style={styles.stopCardTop}>
                              <View
                                style={[
                                  styles.stopOrderCircle,
                                  { backgroundColor: markerColor },
                                ]}>
                                <Text style={styles.stopOrderText}>
                                  #{stop.orderNumber}
                                </Text>
                              </View>
                              <View style={styles.stopCardInfo}>
                                <Text style={styles.stopCardTitle}>
                                  {stop.namaPosko}
                                </Text>
                                <Text style={styles.stopCardMeta}>{legText}</Text>
                              </View>
                              {stop.statusUrgensi ? (
                                <View
                                  style={[
                                    styles.miniBadge,
                                    { backgroundColor: urgencyPalette.backgroundColor },
                                  ]}>
                                  <Text
                                    style={[
                                      styles.miniBadgeText,
                                      { color: urgencyPalette.textColor },
                                    ]}>
                                    {getShortUrgencyLabel(stop.statusUrgensi)}
                                  </Text>
                                </View>
                              ) : null}
                            </Pressable>

                            {stop.shipments.length === 1 ? (
                              <View style={styles.stopSingleShipment}>
                                <View style={styles.trxPillRow}>
                                  <View style={styles.trxPill}>
                                    <Text style={styles.trxPillText}>
                                      {stop.shipments[0].kode_trx ??
                                        `#${stop.shipments[0].id}`}
                                    </Text>
                                  </View>
                                  <Text style={styles.trxMeta}>
                                    {stop.shipments[0].items.length} jenis barang
                                  </Text>
                                </View>
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel={`Konfirmasi serah-terima ${stop.shipments[0].kode_trx ?? stop.shipments[0].id}`}
                                  onPress={() => openKonfirmasi(stop.shipments[0].id)}
                                  style={({ pressed }) => [
                                    styles.confirmButton,
                                    pressed && styles.pressed,
                                  ]}>
                                  <Ionicons
                                    name="clipboard-outline"
                                    size={18}
                                    color={Colors.primary}
                                  />
                                  <Text style={styles.confirmButtonText}>
                                    Konfirmasi Serah-Terima
                                  </Text>
                                </Pressable>
                              </View>
                            ) : (
                              <View style={styles.stopMultiShipments}>
                                {stop.shipments.map((shipment) => (
                                  <View key={shipment.id} style={styles.shipmentRow}>
                                    <View style={styles.shipmentRowInfo}>
                                      <Text style={styles.trxPillText}>
                                        {shipment.kode_trx ?? `#${shipment.id}`}
                                      </Text>
                                      <Text style={styles.trxMeta}>
                                        {shipment.items.length} jenis barang
                                      </Text>
                                    </View>
                                    <Pressable
                                      accessibilityRole="button"
                                      accessibilityLabel={`Konfirmasi serah-terima ${shipment.kode_trx ?? shipment.id}`}
                                      onPress={() => openKonfirmasi(shipment.id)}
                                      style={({ pressed }) => [
                                        styles.shipmentConfirmButton,
                                        pressed && styles.pressed,
                                      ]}>
                                      <Text style={styles.shipmentConfirmText}>
                                        Konfirmasi Serah-Terima
                                      </Text>
                                    </Pressable>
                                  </View>
                                ))}
                              </View>
                            )}
                          </View>
                        );
                      })}
                    </View>
                  </View>

                  {unmappedActiveShipments.length > 0 ? (
                    <View style={styles.infoBanner}>
                      <Ionicons
                        name="warning-outline"
                        size={18}
                        color={Colors.primary}
                      />
                      <Text style={styles.noticeText}>
                        {unmappedActiveShipments.length} pengiriman aktif belum memiliki
                        koordinat posko lengkap. Buka tab Tugas untuk melihat seluruh
                        surat jalan.
                      </Text>
                    </View>
                  ) : null}
                </>
              )
            ) : (
              <>
                {selectedLaporan ? (
                  <View style={[styles.detailCard, styles.laporanDetailCard]}>
                    <View style={styles.detailHeader}>
                      <View style={styles.summaryTitleBlock}>
                        <Text style={styles.laporanKodeText}>
                          {selectedLaporan.kode_laporan ??
                            `#${selectedLaporan.id}`}
                        </Text>
                        <Text style={styles.detailTitle}>
                          {getJenisBencanaLabel(selectedLaporan.jenis_bencana)}
                        </Text>
                      </View>
                      <Badge
                        label={
                          getStatusLaporanMeta(selectedLaporan.status).shortLabel
                        }
                        tone={getStatusLaporanMeta(selectedLaporan.status).tone}
                      />
                    </View>

                    <Text style={styles.detailMeta}>
                      {selectedLaporan.alamat}
                    </Text>

                    <View style={styles.distanceRow}>
                      <Text style={styles.distanceLabel}>
                        Urgensi {getTingkatUrgensiLabel(selectedLaporan.tingkat_urgensi)}
                      </Text>
                      <Text style={styles.distanceValue}>
                        {formatQuantity(selectedLaporan.estimasi_terdampak, 0)}{' '}
                        jiwa terdampak
                      </Text>
                    </View>

                    <View style={styles.divider} />

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Tinjau laporan ${selectedLaporan.kode_laporan ?? selectedLaporan.id}`}
                      onPress={() =>
                        router.push(
                          `/laporan-bencana/${selectedLaporan.id}` as Href
                        )
                      }
                      style={({ pressed }) => [
                        styles.routeButton,
                        pressed && styles.pressed,
                      ]}>
                      <Ionicons
                        name="document-text-outline"
                        size={20}
                        color={Colors.onPrimary}
                      />
                      <Text style={styles.routeButtonText}>Tinjau Laporan</Text>
                    </Pressable>
                  </View>
                ) : selectedPosko && selectedPalette ? (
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
                      onPress={() => handleOpenGoogleMaps(selectedPosko)}
                      style={({ pressed }) => [
                        styles.routeButton,
                        pressed && styles.pressed,
                      ]}>
                      <Ionicons name="navigate" size={20} color={Colors.onPrimary} />
                      <Text style={styles.routeButtonText}>
                        Buka Rute di Google Maps
                      </Text>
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
                      fitMapToPoskoList(
                        nextList,
                        origin,
                        canShowLaporanLayer && showLaporanLayer
                          ? laporanList
                          : []
                      );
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
            )}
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
  legendLaporanMarker: {
    width: 16,
    height: 16,
    borderRadius: Radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.statusSiaga,
  },
  layerToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  layerToggleButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.full,
    borderWidth: 1.5,
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
  },
  layerToggleButtonActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  layerToggleText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
    fontVariant: ['tabular-nums'],
  },
  layerToggleTextActive: {
    color: Colors.onPrimary,
  },
  laporanMarker: {
    width: 28,
    height: 28,
    borderRadius: Radius.md,
    borderWidth: 2,
    borderColor: Colors.onPrimary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  laporanMarkerSelected: {
    width: 34,
    height: 34,
    borderRadius: Radius.md,
    borderWidth: 3,
  },
  laporanDetailCard: {
    borderWidth: 1.5,
    borderColor: Colors.statusSiaga,
  },
  laporanKodeText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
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
  infoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.secondaryContainer,
  },
  noticeText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onPrimaryContainer,
  },
  gpsWarningBanner: {
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.statusSiaga,
    backgroundColor: Colors.warningContainer,
  },
  gpsWarningContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  gpsWarningText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
    color: Colors.onWarningContainer,
  },
  gpsRetryButton: {
    alignSelf: 'flex-start',
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
  },
  gpsRetryText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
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
  numberedMarker: {
    minWidth: 34,
    height: 34,
    paddingHorizontal: 6,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2.5,
    borderColor: Colors.onPrimary,
  },
  numberedMarkerSelected: {
    minWidth: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 3,
  },
  numberedMarkerText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.onPrimary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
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
  summaryTitleBlock: {
    flex: 1,
    gap: 2,
  },
  detailTitle: {
    flex: 1,
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 24,
    color: Colors.text,
  },
  routeTypeBadge: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 5,
    borderRadius: Radius.md,
    flexShrink: 0,
  },
  routeTypeBadgeText: {
    fontSize: 12,
    fontWeight: '700',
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
    flexWrap: 'wrap',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  distanceLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  distanceValue: {
    fontSize: 14,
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
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  routeButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.onPrimary,
    textAlign: 'center',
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
  stopList: {
    gap: Spacing.md,
  },
  stopCard: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  stopCardSelected: {
    borderWidth: 2,
    borderColor: Colors.primary,
  },
  stopCardTop: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
  },
  stopOrderCircle: {
    minWidth: 38,
    height: 38,
    paddingHorizontal: 6,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopOrderText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.onPrimary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  stopCardInfo: {
    flex: 1,
    gap: 2,
  },
  stopCardTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  stopCardMeta: {
    fontSize: 13,
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  miniBadge: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 4,
    borderRadius: Radius.md,
    flexShrink: 0,
  },
  miniBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  stopSingleShipment: {
    gap: Spacing.sm,
    paddingTop: Spacing.xs,
    borderTopWidth: 1,
    borderTopColor: Colors.surfaceContainer,
  },
  trxPillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  trxPill: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 4,
    borderRadius: Radius.sm,
    backgroundColor: Colors.surfaceLow,
  },
  trxPillText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  trxMeta: {
    fontSize: 12,
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  confirmButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1.5,
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
  },
  confirmButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
  },
  stopMultiShipments: {
    gap: Spacing.sm,
    paddingTop: Spacing.xs,
    borderTopWidth: 1,
    borderTopColor: Colors.surfaceContainer,
  },
  shipmentRow: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  shipmentRowInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  shipmentConfirmButton: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.md,
    borderWidth: 1.5,
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
    paddingHorizontal: Spacing.md,
  },
  shipmentConfirmText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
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
