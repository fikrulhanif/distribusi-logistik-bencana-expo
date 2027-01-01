import * as Location from 'expo-location';

import type { PoskoPetaItem } from '@/types/admin';
import type { PengirimanPosko } from '@/types/posko';
import { calculateHaversineMeters } from '@/utils/maps';

export interface GeoCoordinate {
  latitude: number;
  longitude: number;
}

export type RouteMode = 'terpendek' | 'prioritas';
export type OriginSource = 'gps' | 'fallback';

export interface ResolvedOrigin {
  coordinate: GeoCoordinate;
  source: OriginSource;
  notice: string | null;
}

export interface ActiveDeliveryStop {
  poskoId: number;
  namaPosko: string;
  latitude: number;
  longitude: number;
  shipments: PengirimanPosko[];
  statusUrgensi: string | null;
  skorPrioritas: number | null;
}

export interface OptimizedDeliveryStop extends ActiveDeliveryStop {
  orderNumber: number;
  legDistanceKm: number;
  cumulativeDistanceKm: number;
}

export interface OptimizedRouteResult {
  stops: OptimizedDeliveryStop[];
  totalHaversineKm: number;
}

export interface OsrmRoadRoute {
  coordinates: GeoCoordinate[];
  distanceKm: number;
  durationMinutes: number;
}

export const PADANG_CENTER: GeoCoordinate = {
  latitude: -0.9471,
  longitude: 100.4172,
};

const OSRM_TIMEOUT_MS = 3000;
const OSRM_COOLDOWN_MS = 3 * 60 * 1000;
const OSRM_CACHE_MAX_ENTRIES = 30;

const osrmCache = new Map<string, OsrmRoadRoute>();
let osrmCooldownUntil = 0;

export function formatDistanceKm(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-';
  return `${new Intl.NumberFormat('id-ID', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(value)} km`;
}

export function calculateHaversineKm(a: GeoCoordinate, b: GeoCoordinate): number {
  return calculateHaversineMeters(a.latitude, a.longitude, b.latitude, b.longitude) / 1000;
}

export async function resolveCurrentOrigin(): Promise<ResolvedOrigin> {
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

export function groupActiveDeliveryStops(
  pengirimanList: PengirimanPosko[],
  poskoMap?: Map<number, PoskoPetaItem>
): ActiveDeliveryStop[] {
  const grouped = new Map<number, ActiveDeliveryStop>();

  for (const shipment of pengirimanList) {
    if (shipment.status !== 'dalam_perjalanan') continue;
    if (shipment.dilaporkan_gagal_at != null) continue;

    const existing = grouped.get(shipment.posko_id);
    if (existing) {
      existing.shipments.push(shipment);
      continue;
    }

    const poskoInfo = poskoMap?.get(shipment.posko_id);
    const lat =
      typeof shipment.posko_lat === 'number' && Number.isFinite(shipment.posko_lat)
        ? shipment.posko_lat
        : poskoInfo && Number.isFinite(poskoInfo.lat)
          ? poskoInfo.lat
          : null;
    const lng =
      typeof shipment.posko_lng === 'number' && Number.isFinite(shipment.posko_lng)
        ? shipment.posko_lng
        : poskoInfo && Number.isFinite(poskoInfo.lng)
          ? poskoInfo.lng
          : null;

    if (lat === null || lng === null) continue;

    grouped.set(shipment.posko_id, {
      poskoId: shipment.posko_id,
      namaPosko: shipment.nama_posko,
      latitude: lat,
      longitude: lng,
      shipments: [shipment],
      statusUrgensi: poskoInfo?.status_urgensi ?? null,
      skorPrioritas: poskoInfo?.skor_prioritas ?? null,
    });
  }

  return Array.from(grouped.values());
}

function nearestNeighborIndices(
  distFromStart: number[],
  distMatrix: number[][]
): { order: number[]; cost: number } {
  const n = distFromStart.length;
  const visited = new Array<boolean>(n).fill(false);
  const order: number[] = [];
  let cost = 0;
  let prev = -1;

  for (let step = 0; step < n; step += 1) {
    let bestIdx = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i += 1) {
      if (visited[i]) continue;
      const d = prev === -1 ? distFromStart[i] : distMatrix[prev][i];
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    visited[bestIdx] = true;
    order.push(bestIdx);
    cost += bestDist;
    prev = bestIdx;
  }

  return { order, cost };
}

function improveWithTwoOpt(
  order: number[],
  distFromStart: number[],
  distMatrix: number[][]
): number[] {
  const n = order.length;
  const best = [...order];
  let improved = true;

  while (improved) {
    improved = false;
    for (let i = 0; i < n - 1; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const beforeI = i === 0 ? distFromStart[best[i]] : distMatrix[best[i - 1]][best[i]];
        const newBeforeI = i === 0 ? distFromStart[best[j]] : distMatrix[best[i - 1]][best[j]];

        const afterJ = j < n - 1 ? distMatrix[best[j]][best[j + 1]] : 0;
        const newAfterJ = j < n - 1 ? distMatrix[best[i]][best[j + 1]] : 0;

        const delta = newBeforeI + newAfterJ - (beforeI + afterJ);
        if (delta < -1e-9) {
          let left = i;
          let right = j;
          while (left < right) {
            const tmp = best[left];
            best[left] = best[right];
            best[right] = tmp;
            left += 1;
            right -= 1;
          }
          improved = true;
        }
      }
    }
  }

  return best;
}

function orderByShortestOpenTsp(
  origin: GeoCoordinate,
  stops: ActiveDeliveryStop[]
): ActiveDeliveryStop[] {
  const n = stops.length;
  if (n <= 1) return [...stops];

  const distFromStart = stops.map((stop) => calculateHaversineKm(origin, stop));
  const distMatrix: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) =>
      i === j ? 0 : calculateHaversineKm(stops[i], stops[j])
    )
  );

  const initial = nearestNeighborIndices(distFromStart, distMatrix);

  if (n <= 8) {
    let bestCost = initial.cost;
    let bestOrder = initial.order;
    const visited = new Array<boolean>(n).fill(false);
    const current: number[] = [];

    const search = (depth: number, prevIdx: number, accCost: number) => {
      if (depth === n) {
        if (accCost < bestCost) {
          bestCost = accCost;
          bestOrder = [...current];
        }
        return;
      }

      for (let i = 0; i < n; i += 1) {
        if (visited[i]) continue;
        const stepCost = prevIdx === -1 ? distFromStart[i] : distMatrix[prevIdx][i];
        const nextCost = accCost + stepCost;
        if (nextCost >= bestCost) continue;
        visited[i] = true;
        current.push(i);
        search(depth + 1, i, nextCost);
        current.pop();
        visited[i] = false;
      }
    };

    search(0, -1, 0);
    return bestOrder.map((idx) => stops[idx]);
  }

  const improvedOrder = improveWithTwoOpt(initial.order, distFromStart, distMatrix);
  return improvedOrder.map((idx) => stops[idx]);
}

function getPriorityTier(stop: ActiveDeliveryStop): number {
  if (
    stop.statusUrgensi === 'sangat_mendesak' ||
    (stop.skorPrioritas !== null && stop.skorPrioritas >= 70)
  ) {
    return 0;
  }
  if (
    stop.statusUrgensi === 'siaga' ||
    (stop.skorPrioritas !== null && stop.skorPrioritas >= 40)
  ) {
    return 1;
  }
  return 2;
}

export function optimizeDeliveryRoute(
  origin: GeoCoordinate,
  stops: ActiveDeliveryStop[],
  mode: RouteMode = 'terpendek'
): OptimizedRouteResult {
  if (stops.length === 0) {
    return { stops: [], totalHaversineKm: 0 };
  }

  let ordered: ActiveDeliveryStop[] = [];
  if (mode === 'prioritas') {
    const tier0 = stops.filter((stop) => getPriorityTier(stop) === 0);
    const tier1 = stops.filter((stop) => getPriorityTier(stop) === 1);
    const tier2 = stops.filter((stop) => getPriorityTier(stop) === 2);

    let cursor: GeoCoordinate = origin;
    for (const group of [tier0, tier1, tier2]) {
      if (group.length === 0) continue;
      const groupOrdered = orderByShortestOpenTsp(cursor, group);
      ordered = ordered.concat(groupOrdered);
      const last = groupOrdered[groupOrdered.length - 1];
      cursor = { latitude: last.latitude, longitude: last.longitude };
    }
  } else {
    ordered = orderByShortestOpenTsp(origin, stops);
  }

  let totalKm = 0;
  let prev: GeoCoordinate = origin;
  const resultStops: OptimizedDeliveryStop[] = ordered.map((stop, index) => {
    const legDistanceKm = calculateHaversineKm(prev, stop);
    totalKm += legDistanceKm;
    prev = { latitude: stop.latitude, longitude: stop.longitude };
    return {
      ...stop,
      orderNumber: index + 1,
      legDistanceKm,
      cumulativeDistanceKm: totalKm,
    };
  });

  return {
    stops: resultStops,
    totalHaversineKm: totalKm,
  };
}

export function buildGoogleMapsMultiStopUrl(
  origin: GeoCoordinate | null,
  stops: GeoCoordinate[]
): string | null {
  if (stops.length === 0) return null;

  const originQuery = origin
    ? `&origin=${origin.latitude},${origin.longitude}`
    : '';
  if (stops.length === 1) {
    return `https://www.google.com/maps/dir/?api=1${originQuery}&destination=${stops[0].latitude},${stops[0].longitude}&travelmode=driving`;
  }

  const destination = stops[stops.length - 1];
  const waypoints = stops
    .slice(0, -1)
    .map((stop) => `${stop.latitude},${stop.longitude}`)
    .join('%7C');

  return `https://www.google.com/maps/dir/?api=1${originQuery}&destination=${destination.latitude},${destination.longitude}&waypoints=${waypoints}&travelmode=driving`;
}

export function buildRouteCacheKey(
  origin: GeoCoordinate,
  stops: GeoCoordinate[]
): string {
  return [origin, ...stops]
    .map((coord) => `${coord.latitude.toFixed(4)},${coord.longitude.toFixed(4)}`)
    .join(';');
}

interface OsrmApiResponse {
  code?: string;
  routes?: {
    distance?: number;
    duration?: number;
    geometry?: {
      type?: string;
      coordinates?: [number, number][];
    };
  }[];
}

export async function fetchOsrmRoadRoute(
  origin: GeoCoordinate,
  stops: GeoCoordinate[],
  externalSignal?: AbortSignal
): Promise<OsrmRoadRoute | null> {
  if (stops.length === 0 || externalSignal?.aborted) return null;

  const cacheKey = buildRouteCacheKey(origin, stops);
  const cached = osrmCache.get(cacheKey);
  if (cached) return cached;

  if (Date.now() < osrmCooldownUntil) return null;

  const coordsParam = [origin, ...stops]
    .map((coord) => `${coord.longitude},${coord.latitude}`)
    .join(';');
  const url = `https://router.project-osrm.org/route/v1/driving/${coordsParam}?overview=simplified&geometries=geojson`;

  const controller = new AbortController();
  let abortedByCaller = false;
  const onExternalAbort = () => {
    abortedByCaller = true;
    controller.abort();
  };

  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timeoutId = setTimeout(() => {
    controller.abort();
  }, OSRM_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      osrmCooldownUntil = Date.now() + OSRM_COOLDOWN_MS;
      return null;
    }

    const data = (await response.json()) as OsrmApiResponse;
    const route = data.routes?.[0];
    const rawCoords = route?.geometry?.coordinates;

    if (
      data.code !== 'Ok' ||
      !route ||
      !Array.isArray(rawCoords) ||
      rawCoords.length < 2 ||
      typeof route.distance !== 'number' ||
      !Number.isFinite(route.distance) ||
      typeof route.duration !== 'number' ||
      !Number.isFinite(route.duration)
    ) {
      osrmCooldownUntil = Date.now() + OSRM_COOLDOWN_MS;
      return null;
    }

    const coordinates: GeoCoordinate[] = [];
    for (const pair of rawCoords) {
      if (
        Array.isArray(pair) &&
        pair.length >= 2 &&
        typeof pair[0] === 'number' &&
        typeof pair[1] === 'number' &&
        Number.isFinite(pair[0]) &&
        Number.isFinite(pair[1])
      ) {
        coordinates.push({ latitude: pair[1], longitude: pair[0] });
      }
    }

    if (coordinates.length < 2) {
      osrmCooldownUntil = Date.now() + OSRM_COOLDOWN_MS;
      return null;
    }

    const result: OsrmRoadRoute = {
      coordinates,
      distanceKm: route.distance / 1000,
      durationMinutes: Math.max(1, Math.round(route.duration / 60)),
    };

    if (osrmCache.size >= OSRM_CACHE_MAX_ENTRIES) {
      const oldestKey = osrmCache.keys().next().value;
      if (oldestKey !== undefined) osrmCache.delete(oldestKey);
    }
    osrmCache.set(cacheKey, result);
    return result;
  } catch {
    if (!abortedByCaller) {
      osrmCooldownUntil = Date.now() + OSRM_COOLDOWN_MS;
    }
    return null;
  } finally {
    clearTimeout(timeoutId);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
