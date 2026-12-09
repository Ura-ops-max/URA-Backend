import axios from 'axios';

// ─────────────────────────────────────────────────────────────
// Address → map point, for couriers that need coordinates (Chowdeck).
// Uses the Google Geocoding API when GOOGLE_MAPS_API_KEY is set; without it,
// every lookup returns null and callers carry on with the address text.
// Results are cached in memory (addresses repeat a lot: one shop, many quotes).
// Never log the key.
// ─────────────────────────────────────────────────────────────

export interface LatLng {
  lat: number;
  lng: number;
}

const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';

export const isGeocodingConfigured = (): boolean => Boolean(process.env.GOOGLE_MAPS_API_KEY);

/** Roughly Nigeria. Points outside are junk (a wrong match, or 0,0). */
export function isInNigeria(lat: unknown, lng: unknown): boolean {
  const la = Number(lat);
  const lo = Number(lng);
  return (
    lat != null &&
    lng != null &&
    Number.isFinite(la) &&
    Number.isFinite(lo) &&
    la >= 4 &&
    la <= 14 &&
    lo >= 2.5 &&
    lo <= 15
  );
}

/**
 * A match only as precise as a whole city or state is no use to a rider:
 * the price would be wrong and the rider would go to the city centre.
 */
const TOO_BROAD = new Set([
  'country',
  'administrative_area_level_1',
  'administrative_area_level_2',
  'locality',
  'colloquial_area',
  'political',
]);
const isTooBroad = (types: unknown): boolean =>
  !Array.isArray(types) || types.length === 0 || types.every(t => TOO_BROAD.has(String(t)));

/** The HTTP client (tests replace `get`). */
export const geocodeHttp = {
  get: (url: string, config: Parameters<typeof axios.get>[1]) => axios.get(url, config),
};

const CACHE_MAX = 500;
const cache = new Map<string, LatLng | null>();

/** Only for tests. */
export const clearGeocodeCache = () => cache.clear();

const normaliseKey = (address: string) => address.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The map point for a Nigerian address, or null when there is no key, no
 * match, only a city-wide match, or Google fails. Never throws.
 */
export async function geocodeAddress(address: unknown): Promise<LatLng | null> {
  const text = String(address ?? '').trim();
  if (!text || !isGeocodingConfigured()) return null;

  const key = normaliseKey(text);
  if (cache.has(key)) return cache.get(key) ?? null;

  let result: LatLng | null = null;
  try {
    const { data } = await geocodeHttp.get(GEOCODE_URL, {
      params: {
        address: /nigeria/i.test(text) ? text : `${text}, Nigeria`,
        components: 'country:NG',
        region: 'ng',
        key: process.env.GOOGLE_MAPS_API_KEY,
      },
      timeout: 8_000,
    });
    const first = data?.status === 'OK' ? data.results?.[0] : null;
    const loc = first?.geometry?.location;
    if (first && !isTooBroad(first.types) && isInNigeria(loc?.lat, loc?.lng)) {
      result = { lat: Number(loc.lat), lng: Number(loc.lng) };
    } else if (data?.status && data.status !== 'OK' && data.status !== 'ZERO_RESULTS') {
      // e.g. REQUEST_DENIED (bad key) or OVER_QUERY_LIMIT. Don't cache those.
      console.warn(`[geocode] Google said ${data.status}`);
      return null;
    }
  } catch (err) {
    console.warn('[geocode] lookup failed:', (err as Error).message);
    return null;
  }

  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, result);
  return result;
}
