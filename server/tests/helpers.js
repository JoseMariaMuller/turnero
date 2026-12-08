import { randomUUID } from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, inject } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { ensureIndexes } from '../src/db.js';
import { hashPassword } from '../src/lib/password.js';
import { addDays, localParts, zonedToUtc } from '../src/lib/time.js';
import { Business } from '../src/models/Business.js';
import { User } from '../src/models/User.js';
import { createHub } from '../src/realtime/hub.js';
import { createTokenService } from '../src/services/tokens.js';

export const TZ = 'America/Argentina/Buenos_Aires';
export const PASSWORD = 'clave-de-prueba-123';

export function testConfig(overrides = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    JWT_ACCESS_SECRET: 'secreto-de-test-con-mas-de-32-caracteres-ok',
    SCRYPT_LOG_N: '10',
    RATE_LIMIT_GLOBAL_MAX: '100000',
    RATE_LIMIT_LOGIN_MAX: '100000',
    RATE_LIMIT_LOGIN_ACCOUNT_MAX: '100000',
    RATE_LIMIT_REGISTER_MAX: '100000',
    RATE_LIMIT_REFRESH_MAX: '100000',
    RATE_LIMIT_BOOKING_MAX: '100000',
    RATE_LIMIT_RECOVERY_MAX: '100000',
    RATE_LIMIT_RECOVERY_ACCOUNT_MAX: '100000',
    MAIL_TRANSPORT: 'memory',
    ...overrides,
  });
}

/** Conecta a una base aislada por archivo, con índices reales, y la limpia entre tests. */
export function useDb() {
  beforeAll(async () => {
    await mongoose.connect(inject('mongoUri'), { dbName: `t_${randomUUID().slice(0, 8)}` });
    await ensureIndexes();
  });
  beforeEach(async () => {
    const collections = await mongoose.connection.db.collections();
    await Promise.all(collections.map((collection) => collection.deleteMany({})));
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
}

let counter = 0;

export async function createUser({ role = 'customer', config = testConfig(), ...fields } = {}) {
  counter += 1;
  const user = await User.create({
    name: `Persona ${counter}`,
    email: `persona${counter}-${randomUUID().slice(0, 6)}@test.dev`,
    passwordHash: await hashPassword(PASSWORD, 10),
    role,
    ...fields,
  });
  const token = createTokenService(config).signAccess(user);
  return { user, id: user._id.toString(), token, auth: { Authorization: `Bearer ${token}` } };
}

const everyDay = (open, close) => [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, open, close }));

export async function createBusiness(owner, fields = {}) {
  counter += 1;
  return Business.create({
    name: `Negocio ${counter}`,
    slug: `negocio-${counter}-${randomUUID().slice(0, 6)}`,
    category: 'Barbería',
    owner: owner.user?._id ?? owner,
    timezone: TZ,
    slotMinutes: 30,
    schedule: everyDay(8 * 60, 20 * 60),
    ...fields,
  });
}

/** Día local del negocio a `offset` días de hoy. */
export const dayFromNow = (offset = 2, timeZone = TZ) => addDays(localParts(new Date(), timeZone).day, offset);

/** Instante ISO de un horario local, por defecto pasado mañana. */
export function slotAt(time = '10:00', { offset = 2, timeZone = TZ } = {}) {
  const [h, m] = time.split(':').map(Number);
  return zonedToUtc(dayFromNow(offset, timeZone), h * 60 + m, timeZone).toISOString();
}

/** Levanta la app en un puerto real, con WebSockets, para pruebas de concurrencia y tiempo real. */
export async function listen(overrides = {}) {
  const config = testConfig(overrides);
  const logger = { info() {}, warn() {}, error() {} };
  const hub = createHub({ config, logger });
  const app = createApp({ config, hub, logger });
  const server = http.createServer(app);
  hub.attach(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    config,
    hub,
    server,
    url: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    async close() {
      await hub.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
