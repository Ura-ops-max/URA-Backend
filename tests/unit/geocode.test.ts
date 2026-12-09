/** Address → map point (Google Geocoding faked). */
import { clearGeocodeCache, geocodeAddress, geocodeHttp, isInNigeria } from '@/services/geocode.service';

const ENV = { ...process.env };
const ok = (types: string[], lat = 6.6, lng = 3.35) => ({
  data: { status: 'OK', results: [{ types, geometry: { location: { lat, lng } } }] },
});
let get: jest.SpyInstance;

beforeEach(() => {
  process.env.GOOGLE_MAPS_API_KEY = 'gk';
  clearGeocodeCache();
  get = jest.spyOn(geocodeHttp, 'get');
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  process.env = { ...ENV };
  jest.restoreAllMocks();
});

it('no key: no lookup', async () => {
  delete process.env.GOOGLE_MAPS_API_KEY;
  expect(await geocodeAddress('31 Allen Ave, Ikeja, Lagos')).toBeNull();
  expect(get).not.toHaveBeenCalled();
});

it('a street match: its point, asked for in Nigeria', async () => {
  get.mockResolvedValue(ok(['street_address']));
  expect(await geocodeAddress('31 Allen Ave, Ikeja, Lagos')).toEqual({ lat: 6.6, lng: 3.35 });
  expect(get.mock.calls[0][1].params).toMatchObject({
    address: '31 Allen Ave, Ikeja, Lagos, Nigeria',
    components: 'country:NG',
    key: 'gk',
  });
});

it('the same address again: from the cache', async () => {
  get.mockResolvedValue(ok(['premise']));
  await geocodeAddress('31 Allen Ave');
  await geocodeAddress('  31  allen ave ');
  expect(get).toHaveBeenCalledTimes(1);
});

it('only the whole city matched: no point (a rider can\'t use it)', async () => {
  get.mockResolvedValue(ok(['locality', 'political']));
  expect(await geocodeAddress('Lagos')).toBeNull();
});

it('a point outside Nigeria: no point', async () => {
  get.mockResolvedValue(ok(['street_address'], 51.5, -0.1));
  expect(await geocodeAddress('31 Allen Ave')).toBeNull();
});

it('Google refuses (bad key): no point, not cached', async () => {
  get.mockResolvedValue({ data: { status: 'REQUEST_DENIED' } });
  expect(await geocodeAddress('31 Allen Ave')).toBeNull();
  get.mockResolvedValue(ok(['street_address']));
  expect(await geocodeAddress('31 Allen Ave')).toEqual({ lat: 6.6, lng: 3.35 });
});

it('network error: no point, never throws', async () => {
  get.mockRejectedValue(new Error('timeout'));
  expect(await geocodeAddress('31 Allen Ave')).toBeNull();
});

it('Nigeria bounds', () => {
  expect(isInNigeria(6.6, 3.35)).toBe(true);
  expect(isInNigeria(0, 0)).toBe(false);
  expect(isInNigeria(null, null)).toBe(false);
});
