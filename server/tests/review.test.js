/** Tests agregados durante la revisión hostil: contraseñas, moderación y diagnóstico. */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { hashPassword, verifyPassword } from '../src/lib/password.js';
import { Booking } from '../src/models/Booking.js';
import { createBusiness, createUser, listen, slotAt, testConfig, useDb } from './helpers.js';

useDb();

const app = createApp({ config: testConfig() });

describe('hash de contraseñas', () => {
  it('guarda el costo en el hash, usa sal distinta cada vez y verifica', async () => {
    const a = await hashPassword('una-clave-larga-1', 10);
    const b = await hashPassword('una-clave-larga-1', 10);
    expect(a).toMatch(/^scrypt\$10\$[\w-]{22}\$[\w-]{86}$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword('una-clave-larga-1', a)).toBe(true);
    expect(await verifyPassword('una-clave-larga-2', a)).toBe(false);
  });

  it('un hash generado con otro costo sigue verificando', async () => {
    const strong = await hashPassword('otra-clave-larga', 12);
    expect(await verifyPassword('otra-clave-larga', strong)).toBe(true);
  });

  it('trata igual las formas equivalentes de un mismo carácter Unicode', async () => {
    const composed = 'contraseña-larga';
    const decomposed = 'contraseña-larga';
    expect(await verifyPassword(decomposed, await hashPassword(composed, 10))).toBe(true);
  });

  it.each([
    ['vacío', ''],
    ['de otro esquema', '$2a$12$abcdefghijklmnopqrstuv'],
    ['con costo fuera de rango', 'scrypt$30$c2Fs$a2V5'],
    ['con costo no numérico', 'scrypt$x$c2Fs$a2V5'],
    ['incompleto', 'scrypt$10$c2Fs'],
    ['con clave de otro largo', 'scrypt$10$c2Fs$a2V5'],
    ['indefinido', undefined],
  ])('rechaza un hash %s sin lanzar', async (_label, stored) => {
    expect(await verifyPassword('lo-que-sea-123', stored)).toBe(false);
  });
});

describe('moderación de negocios', () => {
  it('un admin da de baja un negocio: deja de listarse y de aceptar reservas', async () => {
    const admin = await createUser({ role: 'admin' });
    const owner = await createUser({ role: 'owner' });
    const customer = await createUser();
    const business = await createBusiness(owner);

    const off = await request(app).patch(`/api/admin/businesses/${business.id}`).set(admin.auth).send({ active: false });
    expect(off.status).toBe(200);
    expect(off.body.business.active).toBe(false);

    expect((await request(app).get('/api/businesses')).body.businesses).toEqual([]);
    expect((await request(app).get(`/api/businesses/${business.slug}/availability`)).status).toBe(404);
    const attempt = await request(app)
      .post('/api/bookings')
      .set(customer.auth)
      .send({ businessId: business.id, startsAt: slotAt('10:00') });
    expect(attempt.status).toBe(404);
    expect(await Booking.countDocuments()).toBe(0);

    // El admin lo sigue viendo y puede reactivarlo.
    const all = await request(app).get('/api/admin/businesses').set(admin.auth);
    expect(all.body.businesses).toHaveLength(1);
    const on = await request(app).patch(`/api/admin/businesses/${business.id}`).set(admin.auth).send({ active: true });
    expect(on.body.business.active).toBe(true);
    expect((await request(app).get('/api/businesses')).body.businesses).toHaveLength(1);
  });

  it('quien administra un negocio no puede reactivarlo ni moderar', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner, { active: false });
    const viaAdmin = await request(app).patch(`/api/admin/businesses/${business.id}`).set(owner.auth).send({ active: true });
    expect(viaAdmin.status).toBe(403);
    const viaOwn = await request(app).patch(`/api/businesses/${business.id}`).set(owner.auth).send({ active: true });
    expect(viaOwn.status).toBe(400);
    expect((await request(app).get('/api/admin/businesses').set(owner.auth)).status).toBe(403);
  });

  it('valida el cuerpo y el id', async () => {
    const admin = await createUser({ role: 'admin' });
    const url = `/api/admin/businesses/${'a'.repeat(24)}`;
    expect((await request(app).patch(url).set(admin.auth).send({ active: true })).status).toBe(404);
    expect((await request(app).patch(url).set(admin.auth).send({ active: 'sí' })).status).toBe(400);
    expect((await request(app).patch(url).set(admin.auth).send({ active: true, name: 'x' })).status).toBe(400);
  });
});

describe('diagnóstico de proxy', () => {
  it('sin proxy de confianza ignora X-Forwarded-For; con uno, toma el último salto', async () => {
    const admin = await createUser({ role: 'admin' });
    const direct = await request(app).get('/api/admin/diagnostics').set(admin.auth).set('X-Forwarded-For', '1.1.1.1');
    expect(direct.status).toBe(200);
    expect(direct.body.ip).not.toBe('1.1.1.1');
    expect(direct.body.forwardedFor).toBe('1.1.1.1');
    expect(direct.body.realtime).toBeNull();

    const proxied = createApp({ config: testConfig({ TRUST_PROXY: '1' }) });
    const res = await request(proxied)
      .get('/api/admin/diagnostics')
      .set(admin.auth)
      .set('X-Forwarded-For', '6.6.6.6, 2.2.2.2')
      .set('X-Forwarded-Proto', 'https');
    // Un cliente no puede falsear su IP anteponiendo valores a la cabecera.
    expect(res.body.ip).toBe('2.2.2.2');
    expect(res.body.protocol).toBe('https');
  });

  it('informa el estado del canal en vivo y exige rol admin', async () => {
    const api = await listen();
    try {
      const admin = await createUser({ role: 'admin' });
      const customer = await createUser();
      const ok = await fetch(`${api.url}/api/admin/diagnostics`, { headers: admin.auth });
      expect((await ok.json()).realtime).toEqual({ connections: 0, rooms: 0 });
      expect((await fetch(`${api.url}/api/admin/diagnostics`, { headers: customer.auth })).status).toBe(403);
    } finally {
      await api.close();
    }
  });
});
