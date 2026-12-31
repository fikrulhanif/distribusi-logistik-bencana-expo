import type { BadgeTone } from '@/components/ui/Badge';

const EARTH_RADIUS_METERS = 6371000;
const RADIUS_POSKO_METERS = 200;

export function buildGoogleMapsPinUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
}

export function calculateHaversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRadians = (value: number) => (value * Math.PI) / 180;
  const deltaLat = toRadians(lat2 - lat1);
  const deltaLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(deltaLng / 2) ** 2;
  const clampedA = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));
  return EARTH_RADIUS_METERS * c;
}

export function formatCoordinate(value: number): string {
  return value.toFixed(6);
}

export interface JarakSerahTerimaMeta {
  label: string;
  tone: BadgeTone;
  withinRadius: boolean;
}

export function getJarakSerahTerimaMeta(
  distanceMeters: number
): JarakSerahTerimaMeta {
  if (distanceMeters <= RADIUS_POSKO_METERS) {
    return {
      label: `Dalam radius posko (${Math.round(distanceMeters)} m)`,
      tone: 'success',
      withinRadius: true,
    };
  }

  if (distanceMeters < 1000) {
    return {
      label: `Berjarak ${Math.round(distanceMeters)} m dari titik posko`,
      tone: 'warning',
      withinRadius: false,
    };
  }

  const km = new Intl.NumberFormat('id-ID', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(distanceMeters / 1000);

  return {
    label: `Berjarak ${km} km dari titik posko`,
    tone: 'warning',
    withinRadius: false,
  };
}
