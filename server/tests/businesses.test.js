import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Business } from '../src/models/Business.js';
import { createBusiness, createUser, dayFromNow, slotAt, testConfig, useDb } from './helpers.js';

useDb();

const config = testConfig();
const app = createApp({ config });

const weekdays = (open, close) => [1, 2, 3, 4, 5].map((weekday) => ({ weekday, open, close }));
const payload = (patch = {}) => ({
  name: 'Peluquería Ñandú',
  category: 'Peluquería',
  slotMinutes: 30,
  schedule: weekdays(600, 780),
  ...patch,
});
const book = (user, businessId, startsAt) =>
  request(app).post('/api/bookings').set(user.auth).send({ businessId, startsAt });

describe('crear negocio', () => {
  it('una cuenta de negocio lo crea con slug legible y valores por defecto', async () => {
    const owner = await createUser({ role: 'owner' });
    const res = await request(app).post('/api/businesses').set(owner.auth).send(payload());
    expect(res.status).toBe(201);
    expect(res.body.business).toMatchObject({
      name: 'Peluquería Ñandú',
      slug: 'peluqueria-nandu',
      timezone: 'America/Argentina/Buenos_Aires',
      maxAdvanceDays: 30,
      description: '',
    });
    expect(res.body.business).not.toHaveProperty('owner');
  });

  it('resuelve nombres repetidos con un sufijo', async () => {
    const owner = await createUser({ role: 'owner' });
    await request(app).post('/api/businesses').set(owner.auth).send(payload());
    const res = await request(app).post('/api/businesses').set(owner.auth).send(payload());
    expect(res.status).toBe(201);
    expect(res.body.business.slug).toMatch(/^peluqueria-nandu-[a-f0-9]{4}$/);
  });

  it('un cliente no puede crear negocios y sin sesión tampoco', async () => {
    const customer = await createUser();
    expect((await request(app).post('/api/businesses').set(customer.auth).send(payload())).status).toBe(403);
    expect((await request(app).post('/api/businesses').send(payload())).status).toBe(401);
  });

  it('limita la cantidad de negocios por cuenta', async () => {
    const owner = await createUser({ role: 'owner' });
    for (let i = 0; i < 5; i += 1) await createBusiness(owner);
    const res = await request(app).post('/api/businesses').set(owner.auth).send(payload());
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('BUSINESS_LIMIT');
  });

  it.each([
    ['franja invertida', { schedule: [{ weekday: 1, open: 780, close: 600 }] }],
    ['franja más corta que el turno', { slotMinutes: 60, schedule: [{ weekday: 1, open: 600, close: 630 }] }],
    [
      'franjas superpuestas',
      {
        schedule: [
          { weekday: 1, open: 600, close: 720 },
          { weekday: 1, open: 660, close: 780 },
        ],
      },
    ],
    ['sin franjas', { schedule: [] }],
    ['día inexistente', { schedule: [{ weekday: 7, open: 600, close: 720 }] }],
    ['duración no múltiplo de 5', { slotMinutes: 33 }],
    ['zona horaria inventada', { timezone: 'Marte/Olimpo' }],
    ['campo extra', { owner: 'a'.repeat(24) }],
    ['nombre corto', { name: 'x' }],
  ])('valida: %s', async (_label, patch) => {
    const owner = await createUser({ role: 'owner' });
    const res = await request(app).post('/api/businesses').set(owner.auth).send(payload(patch));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('consultar negocios', () => {
  it('lista públicamente solo los activos, por nombre', async () => {
    const owner = await createUser({ role: 'owner' });
    await createBusiness(owner, { name: 'Zeta' });
    await createBusiness(owner, { name: 'Alfa' });
    await createBusiness(owner, { name: 'Oculto', active: false });
    const res = await request(app).get('/api/businesses');
    expect(res.status).toBe(200);
    expect(res.body.businesses.map((b) => b.name)).toEqual(['Alfa', 'Zeta']);
  });

  it('devuelve el detalle por slug, y 404 o 400 si no corresponde', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    expect((await request(app).get(`/api/businesses/${business.slug}`)).body.business.id).toBe(business.id);
    expect((await request(app).get('/api/businesses/no-existe')).status).toBe(404);
    expect((await request(app).get('/api/businesses/Con_Mayúsculas')).status).toBe(400);
  });

  it('"mine" lista solo los negocios propios', async () => {
    const owner = await createUser({ role: 'owner' });
    const other = await createUser({ role: 'owner' });
    await createBusiness(owner, { name: 'Mío' });
    await createBusiness(other, { name: 'Ajeno' });
    const res = await request(app).get('/api/businesses/mine').set(owner.auth);
    expect(res.body.businesses.map((b) => b.name)).toEqual(['Mío']);
    expect((await request(app).get('/api/businesses/mine')).status).toBe(401);
  });
});

describe('disponibilidad', () => {
  it('muestra cada horario como libre u ocupado sin revelar quién reservó', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const ana = await createUser();
    await book(ana, business.id, slotAt('10:30'));

    const res = await request(app).get(`/api/businesses/${business.slug}/availability?date=${dayFromNow(2)}`);
    expect(res.status).toBe(200);
    expect(res.body.day).toBe(dayFromNow(2));
    expect(res.body.slots).toHaveLength(24);
    const slot = res.body.slots.find((s) => s.time === '10:30');
    expect(slot).toEqual({ startsAt: slotAt('10:30'), time: '10:30', status: 'taken', mine: false });
    expect(res.body.slots.filter((s) => s.status === 'free')).toHaveLength(23);
    expect(JSON.stringify(res.body)).not.toContain(ana.user.email);
  });

  it('con sesión marca el turno propio; un token inválido pide renovar la sesión', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const ana = await createUser();
    const leo = await createUser();
    const { body } = await book(ana, business.id, slotAt('10:30'));
    const url = `/api/businesses/${business.slug}/availability?date=${dayFromNow(2)}`;
    const find = (res) => res.body.slots.find((s) => s.time === '10:30');

    expect(find(await request(app).get(url).set(ana.auth))).toMatchObject({ mine: true, bookingId: body.booking.id });
    expect(find(await request(app).get(url).set(leo.auth))).toMatchObject({ mine: false });
    const garbage = await request(app).get(url).set('Authorization', 'Bearer basura');
    expect(garbage.status).toBe(401);
    expect(garbage.body.error.code).toBe('INVALID_TOKEN');
  });

  it('sin fecha usa hoy y marca como pasados los horarios que ya empezaron', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner, { schedule: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, open: 0, close: 1440 })) });
    const res = await request(app).get(`/api/businesses/${business.slug}/availability`);
    expect(res.body.day).toBe(res.body.today);
    expect(res.body.slots[0].status).toBe('past');
    expect(res.body.lastDay).toBe(dayFromNow(30));
  });

  it('rechaza fechas inválidas, pasadas o fuera de la agenda abierta', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const get = (date) => request(app).get(`/api/businesses/${business.slug}/availability?date=${date}`);
    expect((await get('2026-02-30')).status).toBe(400);
    expect((await get(dayFromNow(-1))).body.error.code).toBe('OUT_OF_RANGE');
    expect((await get(dayFromNow(31))).body.error.code).toBe('OUT_OF_RANGE');
    expect((await request(app).get(`/api/businesses/${business.slug}/availability?otro=1`)).status).toBe(400);
    expect((await request(app).get('/api/businesses/no-existe/availability')).status).toBe(404);
  });
});

describe('agenda del negocio', () => {
  it('quien administra ve quién reservó cada turno', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const ana = await createUser({ name: 'Ana Ruiz' });
    await book(ana, business.id, slotAt('10:30'));

    const res = await request(app).get(`/api/businesses/${business.id}/bookings?date=${dayFromNow(2)}`).set(owner.auth);
    expect(res.status).toBe(200);
    expect(res.body.bookings).toHaveLength(1);
    expect(res.body.bookings[0]).toMatchObject({ time: '10:30', customer: { name: 'Ana Ruiz', email: ana.user.email } });

    const todayRes = await request(app).get(`/api/businesses/${business.id}/bookings`).set(owner.auth);
    expect(todayRes.body.day).toBe(todayRes.body.today);
    expect(todayRes.body.bookings).toEqual([]);
  });

  it('otros negocios y clientes no acceden; un admin sí', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const url = `/api/businesses/${business.id}/bookings`;
    expect((await request(app).get(url).set((await createUser({ role: 'owner' })).auth)).status).toBe(403);
    expect((await request(app).get(url).set((await createUser()).auth)).status).toBe(403);
    expect((await request(app).get(url).set((await createUser({ role: 'admin' })).auth)).status).toBe(200);
    expect((await request(app).get(url)).status).toBe(401);
    expect((await request(app).get(`/api/businesses/${'c'.repeat(24)}/bookings`).set(owner.auth)).status).toBe(404);
  });
});

describe('editar negocio', () => {
  it('cambia datos descriptivos', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const res = await request(app)
      .patch(`/api/businesses/${business.id}`)
      .set(owner.auth)
      .send({ name: 'Nuevo nombre', description: 'Con descripción' });
    expect(res.status).toBe(200);
    expect(res.body.business).toMatchObject({ name: 'Nuevo nombre', description: 'Con descripción', slug: business.slug });
  });

  it('cambia la grilla solo si no hay turnos futuros', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const ana = await createUser();
    const url = `/api/businesses/${business.id}`;

    expect((await request(app).patch(url).set(owner.auth).send({ slotMinutes: 60 })).status).toBe(200);
    expect((await Business.findById(business.id)).slotMinutes).toBe(60);

    await book(ana, business.id, slotAt('10:00'));
    const blocked = await request(app).patch(url).set(owner.auth).send({ slotMinutes: 30 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('HAS_FUTURE_BOOKINGS');
    // Lo descriptivo se puede seguir editando.
    expect((await request(app).patch(url).set(owner.auth).send({ category: 'Estética' })).status).toBe(200);
  });

  it('valida la grilla resultante contra los datos ya guardados', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner, { schedule: [{ weekday: 1, open: 600, close: 660 }] });
    const res = await request(app).patch(`/api/businesses/${business.id}`).set(owner.auth).send({ slotMinutes: 120 });
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].message).toMatch(/alcanzar/);
  });

  it('rechaza cambios vacíos, campos prohibidos y a quien no es dueño', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const url = `/api/businesses/${business.id}`;
    expect((await request(app).patch(url).set(owner.auth).send({})).status).toBe(400);
    expect((await request(app).patch(url).set(owner.auth).send({ slug: 'otro' })).status).toBe(400);
    expect((await request(app).patch(url).set(owner.auth).send({ owner: owner.id })).status).toBe(400);
    const rival = await createUser({ role: 'owner' });
    expect((await request(app).patch(url).set(rival.auth).send({ name: 'Robado' })).status).toBe(403);
    expect((await request(app).patch(`/api/businesses/${'d'.repeat(24)}`).set(owner.auth).send({ name: 'Nada' })).status).toBe(404);
  });
});
