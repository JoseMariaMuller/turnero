/** Admin, cabeceras de seguridad, CSRF, archivos estáticos, arranque y datos iniciales. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { bootstrap, DEMO_BUSINESSES, ensureAdmin, seedDemo } from '../src/bootstrap.js';
import { Business } from '../src/models/Business.js';
import { RefreshToken } from '../src/models/RefreshToken.js';
import { User } from '../src/models/User.js';
import { start } from '../src/server.js';
import { gridProblem } from '../src/services/slots.js';
import { PASSWORD, createUser, testConfig, useDb } from './helpers.js';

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

  it('levanta, responde por HTTP y se apaga en orden', async () => {
    // start() abre y cierra su propia conexión: se usa la del archivo para no pisarla.
    const uri = `${inject('mongoUri')}${mongoose.connection.name}`;
    await mongoose.disconnect();
    const running = await start({ config: testConfig({ PORT: '0', MONGODB_URI: uri }) });
    try {
      const res = await fetch(`http://127.0.0.1:${running.port}/api/health`);
      expect(res.status).toBe(200);
    } finally {
      await running.close();
      await running.close();
    }
    expect(mongoose.connection.readyState).toBe(0);
    await mongoose.connect(inject('mongoUri'), { dbName: uri.split('/').pop() });
  });
});
