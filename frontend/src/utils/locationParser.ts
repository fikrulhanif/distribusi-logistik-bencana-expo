export interface ParsedCoordinates {
  lat: number;
  lng: number;
}

const COORD_TOKEN = '([+-]?\\d+(?:\\.\\d+)?)';

function isValidCoordinate(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function buildCoordinates(rawLat: string, rawLng: string): ParsedCoordinates | null {
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!isValidCoordinate(lat, lng)) return null;
  return {
    lat: Number(lat.toFixed(7)),
    lng: Number(lng.toFixed(7)),
  };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Mem-parsing koordinat dari teks clipboard:
 * 1. Pasangan koordinat langsung: "-0.9471234, 100.4171234"
 * 2. Parameter data Google Maps "!3dlat!4dlng" (koordinat pin lokasi sebenarnya)
 * 3. URL Google Maps dengan query "?q=lat,lng" atau "?query=lat,lng"
 * 4. URL Google Maps dengan segmen "@lat,lng" (pusat kamera)
 *
 * Urutan ini penting: pada URL tempat Google Maps, "@lat,lng" adalah pusat kamera
 * sementara "!3d...!4d..." adalah koordinat pin lokasi sebenarnya.
 */
export function parseCoordinatesFromText(text: string): ParsedCoordinates | null {
  const raw = text.trim();
  if (!raw) return null;

  const directMatch = raw.match(new RegExp(`^${COORD_TOKEN}\\s*,\\s*${COORD_TOKEN}$`));
  if (directMatch) {
    return buildCoordinates(directMatch[1], directMatch[2]);
  }

  const decoded = safeDecode(raw);
  const variants = decoded === raw ? [raw] : [raw, decoded];

  for (const variant of variants) {
    const dataMatch = variant.match(
      new RegExp(`[!&]3d${COORD_TOKEN}!4d${COORD_TOKEN}`)
    );
    if (dataMatch) {
      const parsed = buildCoordinates(dataMatch[1], dataMatch[2]);
      if (parsed) return parsed;
    }

    const queryMatch = variant.match(
      new RegExp(
        `[?&](?:q|query)=(?:loc:)?${COORD_TOKEN}\\s*,\\s*${COORD_TOKEN}(?:[&#]|$)`
      )
    );
    if (queryMatch) {
      const parsed = buildCoordinates(queryMatch[1], queryMatch[2]);
      if (parsed) return parsed;
    }

    const atMatch = variant.match(
      new RegExp(`@${COORD_TOKEN},\\s*${COORD_TOKEN}(?:[,/?#]|$)`)
    );
    if (atMatch) {
      const parsed = buildCoordinates(atMatch[1], atMatch[2]);
      if (parsed) return parsed;
    }
  }

  return null;
}
