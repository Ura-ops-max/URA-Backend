/** PATCH /users/me/business: the shop's map point (GPS pin, or address lookup). */
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

jest.mock('@/config/env.config', () => ({ config: { frontend: { url: 'https://example.test' }, rateLimit: {} } }));
jest.mock('@/services/ai-embed.service', () => ({ embedImageUrl: async () => null }));
jest.mock('@/services/track-event.service', () => ({ trackEvent: async () => undefined }));
jest.mock('@/templates/emails', () => ({ sendOrderEmail: async () => undefined }));
jest.mock('@/middleware/passport-auth', () => ({
  requireAuth: (req: any, res: any, next: any) =>
    req.headers['x-test-user'] ? ((req.user = { _id: req.headers['x-test-user'] }), next()) : res.status(401).json({}),
  optionalProtect: (_req: any, _res: any, next: any) => next(),
}));
const geocode = jest.fn();
jest.mock('@/services/geocode.service', () => {
  const actual = jest.requireActual('@/services/geocode.service');
  return { ...actual, geocodeAddress: (...a: any[]) => geocode(...a) };
});

import userRoutes from '@/routes/user.routes';
import { errorHandler } from '@/middleware/errorHandler';
import { User } from '@/models/user-model';
import { Business } from '@/models/business-model';

const app = express();
app.use(express.json());
app.use('/api/v1/users', userRoutes);
app.use(errorHandler);

let mongo: MongoMemoryServer;
let seller: any;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create(process.env.MONGOMS_SYSTEM_BINARY ? { binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY } } : {});
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  geocode.mockReset().mockResolvedValue(null);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  await Promise.all([User.deleteMany({}), Business.deleteMany({})]);
  seller = await User.create({ firstName: 'Tunde', username: 'loc1', email: 'loc1@example.com' });
  await Business.create({
    owner: seller._id,
    businessName: 'Tunde Boots',
    address: { fullAddress: '31 Allen Ave', city: 'Ikeja', state: 'Lagos' },
    location: { type: 'Point', coordinates: [0, 0] },
  });
});
afterEach(() => jest.restoreAllMocks());

const patch = (body: any) =>
  request(app).patch('/api/v1/users/me/business').set('x-test-user', String(seller._id)).send(body);
const shop = () => Business.findOne({ owner: seller._id }).lean();
const settle = () => new Promise(r => setTimeout(r, 50));

it('"Use my current location": saved as the shop\'s GPS point', async () => {
  const res = await patch({ latitude: 6.6018, longitude: 3.3515 });
  expect(res.status).toBe(200);
  const b: any = await shop();
  expect(b.location.coordinates).toEqual([3.3515, 6.6018]);
  expect(b.locationSource).toBe('gps');
  expect(geocode).not.toHaveBeenCalled();
});

it('a point outside Nigeria is refused', async () => {
  const res = await patch({ latitude: 51.5, longitude: -0.1 });
  expect(res.status).toBe(400);
  expect((await shop() as any).locationSource).toBeUndefined();
});

it('only one of latitude/longitude: refused', async () => {
  expect((await patch({ latitude: 6.6 })).status).toBe(400);
});

it('a new address with no pin: looked up in the background', async () => {
  geocode.mockResolvedValue({ lat: 6.45, lng: 3.6 });
  const res = await patch({ fullAddress: '5 Admiralty Way', city: 'Lekki', state: 'Lagos' });
  expect(res.status).toBe(200);
  await settle();
  expect(geocode).toHaveBeenCalledWith('5 Admiralty Way, Lekki, Lagos');
  const b: any = await shop();
  expect(b.location.coordinates).toEqual([3.6, 6.45]);
  expect(b.locationSource).toBe('address');
});

it('saving the form again without changing the address keeps the GPS pin', async () => {
  await patch({ latitude: 6.6018, longitude: 3.3515 });
  await patch({ businessName: 'Tunde Boots NG', fullAddress: '31 Allen Ave', city: 'Ikeja', state: 'Lagos' });
  await settle();
  expect(geocode).not.toHaveBeenCalled();
  expect(((await shop()) as any).locationSource).toBe('gps');
});
