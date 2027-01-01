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
 * 2. URL Google Maps dengan segmen "@lat,lng"
 * 3. URL Google Maps dengan query "?q=lat,lng" atau "?query=lat,lng"
 * 4. Fallback parameter data Google Maps "!3dlat!4dlng"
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
    const atMatch = variant.match(
      new RegExp(`@${COORD_TOKEN},\\s*${COORD_TOKEN}(?:[,/?#]|$)`)
    );
    if (atMatch) {
      const parsed = buildCoordinates(atMatch[1], atMatch[2]);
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

    const dataMatch = variant.match(
      new RegExp(`[!&]3d${COORD_TOKEN}!4d${COORD_TOKEN}`)
    );
    if (dataMatch) {
      const parsed = buildCoordinates(dataMatch[1], dataMatch[2]);
      if (parsed) return parsed;
    }
  }

  return null;
}
