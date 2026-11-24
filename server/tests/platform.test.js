/** Admin, cabeceras de seguridad, CSRF, archivos estáticos, arranque y datos iniciales. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { bootstrap, DEMO_BUSINESSES, ensureAdmin, seedDemo } from '../src/bootstrap.js';
import { Booking } from '../src/models/Booking.js';
import { Business } from '../src/models/Business.js';
import { RefreshToken } from '../src/models/RefreshToken.js';
import { User } from '../src/models/User.js';
import { HEADERS_TIMEOUT_MS, REQUEST_TIMEOUT_MS, start } from '../src/server.js';
import { gridProblem } from '../src/services/slots.js';
import { PASSWORD, createBusiness, createUser, slotAt, testConfig, useDb } from './helpers.js';

useDb();

const config = testConfig();
const app = createApp({ config });

describe('administración', () => {
  it('solo un admin lista cuentas', async () => {
    const admin = await createUser({ role: 'admin' });
    const owner = await createUser({ role: 'owner' });
    const res = await request(app).get('/api/admin/users').set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.users).toHaveLength(2);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect((await request(app).get('/api/admin/users').set(owner.auth)).status).toBe(403);
    expect((await request(app).get('/api/admin/users')).status).toBe(401);
    // La fecha de alta sirve para ver cuentas creadas en ráfaga.
    expect(Date.parse(res.body.users[0].createdAt)).toBeGreaterThan(Date.now() - 60_000);
  });

  it('lista los negocios con la cuenta que los administra, aunque esa cuenta ya no exista', async () => {
    const admin = await createUser({ role: 'admin' });
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const orphan = await createBusiness(new mongoose.Types.ObjectId(), { active: false });

    const res = await request(app).get('/api/admin/businesses').set(admin.auth);
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.businesses.map((b) => [b.id, b]));
    expect(byId[business.id].owner).toEqual({ id: owner.id, name: owner.user.name, email: owner.user.email });
    expect(Date.parse(byId[business.id].createdAt)).not.toBeNaN();
    expect(byId[orphan.id]).toMatchObject({ owner: null, active: false });
  });

  it('lista los turnos de todos los negocios con quién reservó, y filtra por estado', async () => {
    const admin = await createUser({ role: 'admin' });
    const owner = await createUser({ role: 'owner' });
    const ana = await createUser();
    const leo = await createUser();
    const business = await createBusiness(owner);
    const book = (who, time) =>
      request(app).post('/api/bookings').set(who.auth).send({ businessId: business.id, startsAt: slotAt(time) });
    const first = await book(ana, '10:00');
    await book(leo, '11:00');
    await request(app).delete(`/api/bookings/${first.body.booking.id}`).set(ana.auth);

    const all = await request(app).get('/api/admin/bookings').set(admin.auth);
    expect(all.status).toBe(200);
    // Del más reciente al más viejo.
    expect(all.body.bookings.map((b) => [b.time, b.status])).toEqual([
      ['11:00', 'confirmed'],
      ['10:00', 'cancelled'],
    ]);
    expect(all.body.bookings[0].customer).toEqual({ id: leo.id, name: leo.user.name, email: leo.user.email });
    expect(all.body.bookings[0].business).toEqual({ id: business.id, name: business.name, slug: business.slug });

    const cancelled = await request(app).get('/api/admin/bookings?status=cancelled').set(admin.auth);
    expect(cancelled.body.bookings.map((b) => b.time)).toEqual(['10:00']);

    // Si la cuenta o el negocio ya no existen, el turno se lista igual, sin esos datos.
    await User.deleteOne({ _id: leo.id });
    await Business.deleteOne({ _id: business.id });
    const orphaned = await request(app).get('/api/admin/bookings?status=confirmed').set(admin.auth);
    expect(orphaned.body.bookings[0]).toMatchObject({ customer: null, business: null, businessId: null });
  });

  it('los turnos de administración exigen ser admin y validan el filtro', async () => {
    const admin = await createUser({ role: 'admin' });
    const owner = await createUser({ role: 'owner' });
    expect((await request(app).get('/api/admin/bookings').set(owner.auth)).status).toBe(403);
    expect((await request(app).get('/api/admin/bookings')).status).toBe(401);
    expect((await request(app).get('/api/admin/bookings?status=todos').set(admin.auth)).status).toBe(400);
    expect((await request(app).get('/api/admin/bookings?status[$ne]=x').set(admin.auth)).status).toBe(400);
    expect((await request(app).get('/api/admin/bookings?limit=9999').set(admin.auth)).status).toBe(400);
    expect(await Booking.countDocuments()).toBe(0);
  });

  it('cambia el rol de otra cuenta y le cierra las sesiones', async () => {
    const admin = await createUser({ role: 'admin' });
    const login = await request(app).post('/api/auth/register').send({ name: 'Leo', email: 'leo@test.dev', password: PASSWORD });
    const id = login.body.user.id;

    const res = await request(app).patch(`/api/admin/users/${id}/role`).set(admin.auth).send({ role: 'owner' });
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('owner');
    expect(await RefreshToken.countDocuments({ user: id, revokedAt: null })).toBe(0);
  });

  it('no deja cambiarse el rol a uno mismo ni usar roles inventados', async () => {
    const admin = await createUser({ role: 'admin' });
    const other = await createUser();
    const self = await request(app).patch(`/api/admin/users/${admin.id}/role`).set(admin.auth).send({ role: 'customer' });
    expect(self.body.error.code).toBe('CANNOT_CHANGE_OWN_ROLE');
    const bad = await request(app).patch(`/api/admin/users/${other.id}/role`).set(admin.auth).send({ role: 'root' });
    expect(bad.status).toBe(400);
    const missing = await request(app).patch(`/api/admin/users/${'e'.repeat(24)}/role`).set(admin.auth).send({ role: 'owner' });
    expect(missing.status).toBe(404);
  });
});

describe('endurecimiento HTTP', () => {
  it('envía cabeceras de seguridad y no revela la tecnología', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    const csp = res.headers['content-security-policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).toContain("img-src 'self';");
    expect(csp).not.toContain('data:');
    // Fuera de producción se sirve por HTTP: forzar HTTPS rompería la app local.
    expect(csp).not.toContain('upgrade-insecure-requests');
  });

  it('en producción la CSP fuerza HTTPS en todo lo que carga la página', async () => {
    const prod = createApp({
      config: testConfig({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://localhost/x',
        PUBLIC_ORIGIN: 'https://turnero.example.com',
        MAIL_TRANSPORT: 'none',
        LOG_LEVEL: 'silent',
      }),
    });
    const res = await request(prod).get('/api/health');
    expect(res.headers['content-security-policy']).toContain('upgrade-insecure-requests');
  });

  it('agrega el origen WebSocket público a la CSP cuando se configura', async () => {
    const prod = createApp({ config: testConfig({ PUBLIC_ORIGIN: 'https://turnero.example.com' }) });
    const res = await request(prod).get('/api/health');
    expect(res.headers['content-security-policy']).toContain('wss://turnero.example.com');
  });

  it('rechaza pedidos que modifican estado desde otro origen', async () => {
    const evil = await request(app).post('/api/auth/logout').set('Origin', 'https://sitio-malo.example');
    expect(evil.status).toBe(403);
    expect(evil.body.error.code).toBe('BAD_ORIGIN');
    const same = await request(app).post('/api/auth/logout').set('Host', 'turnero.test').set('Origin', 'http://turnero.test');
    expect(same.status).toBe(204);
    // Las lecturas no se bloquean: no cambian nada.
    expect((await request(app).get('/api/businesses').set('Origin', 'https://sitio-malo.example')).status).toBe(200);
  });

  it('rechaza JSON roto y cuerpos enormes', async () => {
    const broken = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{"email":');
    expect(broken.status).toBe(400);
    expect(broken.body.error.code).toBe('INVALID_JSON');

    const huge = await request(app).post('/api/auth/login').send({ email: 'a@b.co', password: 'x'.repeat(20_000) });
    expect(huge.status).toBe(413);
    expect(huge.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('un operador de MongoDB dentro de un filtro se trata como valor, salvo que el código lo marque como propio', async () => {
    const user = await createUser();
    // Aunque un objeto { $ne: null } esquivara la validación de la ruta, no funciona como operador.
    const injected = await User.findOne({ email: { $ne: null } }).catch(() => null);
    expect(injected).toBeNull();
    const trusted = await User.findOne({ email: mongoose.trusted({ $ne: null }) });
    expect(trusted.id).toBe(user.id);
  });

  it('responde 404 en JSON para rutas de API inexistentes', async () => {
    const res = await request(app).get('/api/no-existe');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect((await request(app).get('/cualquier-cosa')).status).toBe(404);
  });

  it('el health check informa si la base no responde', async () => {
    const spy = vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(0);
    const res = await request(app).get('/api/health');
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('degraded');
  });

  it('un error inesperado devuelve 500 sin detalles internos', async () => {
    const spy = vi.spyOn(Business, 'find').mockImplementation(() => {
      throw new Error('mongodb://usuario:clave@host');
    });
    const res = await request(app).get('/api/businesses');
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('clave');
  });
});

describe('cliente estático', () => {
  let dist;
  let web;

  beforeAll(() => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'turnero-dist-'));
    fs.mkdirSync(path.join(dist, 'assets'));
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>Turnero</title>');
    fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), 'console.log(1)');
    web = createApp({ config: { ...testConfig({ SERVE_CLIENT: '1' }), clientDist: dist } });
  });
  afterAll(() => fs.rmSync(dist, { recursive: true, force: true }));

  it('sirve los assets con caché inmutable y el HTML sin caché', async () => {
    const asset = await request(web).get('/assets/app-abc123.js');
    expect(asset.status).toBe(200);
    expect(asset.headers['cache-control']).toContain('immutable');

    const page = await request(web).get('/n/barberia-el-gallo');
    expect(page.status).toBe(200);
    expect(page.text).toContain('<title>Turnero</title>');
    expect(page.headers['cache-control']).toBe('no-cache');
  });

  it('no disfraza de HTML un archivo inexistente ni una ruta de API', async () => {
    expect((await request(web).get('/assets/no-existe.js')).status).toBe(404);
    expect((await request(web).get('/api/no-existe')).body.error.code).toBe('NOT_FOUND');
    expect((await request(web).post('/n/algo')).status).toBe(404);
  });

  it('si falta el build responde 500 controlado', async () => {
    const broken = createApp({ config: { ...testConfig({ SERVE_CLIENT: '1' }), clientDist: path.join(dist, 'nada') } });
    const res = await request(broken).get('/');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
  });
});

describe('datos iniciales', () => {
  it('los negocios de muestra tienen agendas válidas', () => {
    for (const business of DEMO_BUSINESSES) expect(gridProblem(business)).toBeNull();
  });

  it('crea el admin una sola vez', async () => {
    const withAdmin = testConfig({ ADMIN_EMAIL: 'jefa@test.dev', ADMIN_PASSWORD: 'clave-de-admin-123' });
    expect(await ensureAdmin(config)).toBeNull();
    const created = await ensureAdmin(withAdmin);
    expect(created.role).toBe('admin');
    expect((await ensureAdmin(withAdmin)).id).toBe(created.id);
    expect(await User.countDocuments({ role: 'admin' })).toBe(1);

    const login = await request(app).post('/api/auth/login').send({ email: 'jefa@test.dev', password: 'clave-de-admin-123' });
    expect(login.status).toBe(200);
    // El email del admin lo cargó quien opera el sitio: nace verificado.
    expect(login.body.user.emailVerified).toBe(true);
  });

  it('siembra la demo solo si no hay negocios, sin credenciales conocidas', async () => {
    expect(await seedDemo(config)).toEqual({ created: 3 });
    expect(await seedDemo(config)).toEqual({ created: 0 });
    expect(await Business.countDocuments()).toBe(3);

    const owner = await User.findOne({ role: 'owner' });
    for (const guess of ['password', 'demo', 'demo-negocios', PASSWORD]) {
      const res = await request(app).post('/api/auth/login').send({ email: owner.email, password: guess });
      expect(res.status).toBe(401);
    }
  });

  it('reutiliza la cuenta de muestra si ya existía', async () => {
    await seedDemo(config);
    await Business.deleteMany({});
    await seedDemo(config);
    expect(await User.countDocuments({ role: 'owner' })).toBe(1);
  });

  it('bootstrap hace ambas cosas según la configuración', async () => {
    const logger = { info: vi.fn() };
    await bootstrap(testConfig({ SEED_DEMO: '1', ADMIN_EMAIL: 'jefa@test.dev', ADMIN_PASSWORD: 'clave-de-admin-123' }), logger);
    expect(logger.info).toHaveBeenCalledWith('admin_ready', { email: 'jefa@test.dev' });
    expect(logger.info).toHaveBeenCalledWith('demo_seeded', { businesses: 3 });

    logger.info.mockClear();
    await bootstrap(config, logger);
    expect(logger.info).not.toHaveBeenCalled();
  });
});

describe('arranque del servidor', () => {
  it('exige MONGODB_URI', async () => {
    await expect(start({ config: testConfig() })).rejects.toThrow(/MONGODB_URI/);
  });

  it('en producción no arranca sin PUBLIC_ORIGIN y dice por qué', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('JWT_ACCESS_SECRET', 'secreto-de-test-con-mas-de-32-caracteres-ok');
    vi.stubEnv('MONGODB_URI', 'mongodb://127.0.0.1:1/nunca-se-conecta');
    vi.stubEnv('PUBLIC_ORIGIN', undefined);
    vi.stubEnv('RENDER_EXTERNAL_URL', undefined);
    try {
      // Falla al leer la configuración, antes de tocar la base o abrir el puerto.
      await expect(start()).rejects.toThrow(/Falta PUBLIC_ORIGIN/);
      expect(mongoose.connection.readyState).toBe(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('levanta, responde por HTTP y se apaga en orden', async () => {
    // start() abre y cierra su propia conexión: se usa la del archivo para no pisarla.
    const uri = `${inject('mongoUri')}${mongoose.connection.name}`;
    await mongoose.disconnect();
    const running = await start({ config: testConfig({ PORT: '0', MONGODB_URI: uri }) });
    try {
      const res = await fetch(`http://127.0.0.1:${running.port}/api/health`);
      expect(res.status).toBe(200);
      // Topes contra conexiones lentas: las cabeceras vencen antes que el pedido entero.
      expect(running.server.headersTimeout).toBe(HEADERS_TIMEOUT_MS);
      expect(running.server.requestTimeout).toBe(REQUEST_TIMEOUT_MS);
      expect(HEADERS_TIMEOUT_MS).toBeLessThan(REQUEST_TIMEOUT_MS);
    } finally {
      await running.close();
      await running.close();
    }
    expect(mongoose.connection.readyState).toBe(0);
    await mongoose.connect(inject('mongoUri'), { dbName: uri.split('/').pop() });
  });
});
