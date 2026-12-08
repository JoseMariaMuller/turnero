import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createGeminiClient } from '../src/ai/gemini.js';
import { LOOKAHEAD_DAYS, MAX_SUGGESTED } from '../src/ai/tools.js';
import { createApp } from '../src/app.js';
import { zonedToUtc } from '../src/lib/time.js';
import { Booking } from '../src/models/Booking.js';
import { createBusiness, createUser, testConfig, TZ, useDb } from './helpers.js';

useDb();

const silent = { info() {}, warn() {}, error() {} };
// Lunes 7 de diciembre de 2026, 10:00 en Buenos Aires.
const NOW = new Date('2026-12-07T13:00:00Z');
const TODAY = '2026-12-07';
const TOMORROW = '2026-12-08';
const WEDNESDAY = '2026-12-09';

const step = (content) => ({ id: 'v1_test', status: 'completed', steps: content });
const text = (value) => step([{ type: 'model_output', content: [{ type: 'text', text: value }] }]);
const call = (name, args) => step([{ type: 'function_call', id: 'llamada-1', name, arguments: args }]);

function scripted(...script) {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    calls.push(JSON.parse(init.body));
    const body = script[Math.min(calls.length, script.length) - 1];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetchImpl, calls };
}

function appWith(fetchImpl) {
  const config = testConfig({ GEMINI_API_KEY: 'clave-de-prueba' });
  const aiClient = createGeminiClient({ ...config.ai, fetchImpl, logger: silent });
  return createApp({ config, aiClient, logger: silent, clock: () => NOW });
}

/** Lo que el servidor le devolvió al modelo después de ejecutar la tool. */
const toolData = (calls) => JSON.parse(calls[1].input.find((s) => s.type === 'function_result').result[0].text);

function ask(app, slug, { user = null, textValue = 'Quiero cambiar mi turno' } = {}) {
  const req = request(app).post('/api/chat');
  if (user) req.set(user.auth);
  return req.send({ businessSlug: slug, messages: [{ role: 'user', text: textValue }] });
}

async function setup() {
  const owner = await createUser({ role: 'owner' });
  const business = await createBusiness(owner);
  const customer = await createUser();
  return { owner, business, customer };
}

function bookingFor(user, business, day, time, fields = {}) {
  const [h, m] = time.split(':').map(Number);
  return Booking.create({
    business: business._id,
    user: user.user._id,
    startsAt: zonedToUtc(day, h * 60 + m, TZ),
    day,
    time,
    ...fields,
  });
}

describe('asistente: sesión del cliente', () => {
  it('el prompt dice si el cliente inició sesión', async () => {
    const { business, customer } = await setup();
    const anon = scripted(text('Hola'));
    await ask(appWith(anon.fetchImpl), business.slug);
    expect(anon.calls[0].system_instruction).toContain('El cliente no inició sesión');

    const signed = scripted(text('Hola'));
    await ask(appWith(signed.fetchImpl), business.slug, { user: customer });
    expect(signed.calls[0].system_instruction).toContain('El cliente inició sesión');
  });

  it('con un token vencido o inválido responde 401 para que el cliente renueve la sesión', async () => {
    const { business } = await setup();
    const { fetchImpl, calls } = scripted(text('Hola'));
    const res = await request(appWith(fetchImpl))
      .post('/api/chat')
      .set('Authorization', 'Bearer token-roto')
      .send({ businessSlug: business.slug, messages: [{ role: 'user', text: 'Hola' }] });
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});

describe('asistente: verMisTurnos', () => {
  it('sin sesión pide ingresar', async () => {
    const { business } = await setup();
    const { fetchImpl, calls } = scripted(call('verMisTurnos', {}), text('Ingresá.'));
    await ask(appWith(fetchImpl), business.slug);
    expect(toolData(calls)).toMatchObject({ necesitaIngresar: true });
  });

  it('lista solo los turnos próximos y confirmados del cliente en este negocio', async () => {
    const { owner, business, customer } = await setup();
    const otherBusiness = await createBusiness(owner);
    const stranger = await createUser();
    const mine = await bookingFor(customer, business, TOMORROW, '10:00');
    await bookingFor(customer, business, WEDNESDAY, '09:00', { status: 'cancelled' });
    await bookingFor(customer, business, TODAY, '08:00');
    await bookingFor(customer, otherBusiness, TOMORROW, '11:00');
    await bookingFor(stranger, business, TOMORROW, '12:00');
    const { fetchImpl, calls } = scripted(call('verMisTurnos', {}), text('Tenés uno.'));

    await ask(appWith(fetchImpl), business.slug, { user: customer });

    expect(toolData(calls)).toEqual({ turnos: [{ turno: mine._id.toString(), fecha: TOMORROW, hora: '10:00' }] });
  });

  it('sin turnos próximos lo aclara', async () => {
    const { business, customer } = await setup();
    const { fetchImpl, calls } = scripted(call('verMisTurnos', {}), text('No tenés.'));
    await ask(appWith(fetchImpl), business.slug, { user: customer });
    expect(toolData(calls)).toMatchObject({ turnos: [], aviso: expect.any(String) });
  });
});

describe('asistente: cancelarTurno', () => {
  it('propone la cancelación de un turno propio sin cancelar nada', async () => {
    const { business, customer } = await setup();
    const mine = await bookingFor(customer, business, TOMORROW, '10:00');
    const { fetchImpl, calls } = scripted(call('cancelarTurno', { turno: mine._id.toString() }), text('Confirmalo.'));

    const res = await ask(appWith(fetchImpl), business.slug, { user: customer });

    expect(res.body.proposal).toEqual({
      kind: 'cancel',
      bookingId: mine._id.toString(),
      businessId: business._id.toString(),
      startsAt: zonedToUtc(TOMORROW, 10 * 60, TZ).toISOString(),
      day: TOMORROW,
      time: '10:00',
    });
    expect(toolData(calls)).toMatchObject({ estado: 'esperando_confirmacion_del_cliente' });
    expect((await Booking.findById(mine._id).lean()).status).toBe('confirmed');
  });

  it('un turno ajeno o de otro negocio vuelve como "no existe", sin propuesta', async () => {
    const { owner, business, customer } = await setup();
    const stranger = await createUser();
    const theirs = await bookingFor(stranger, business, TOMORROW, '10:00');
    const otherBusiness = await createBusiness(owner);
    const elsewhere = await bookingFor(customer, otherBusiness, TOMORROW, '11:00');

    for (const booking of [theirs, elsewhere]) {
      const { fetchImpl, calls } = scripted(call('cancelarTurno', { turno: booking._id.toString() }), text('No.'));
      const res = await ask(appWith(fetchImpl), business.slug, { user: customer });
      expect(res.body.proposal).toBeUndefined();
      expect(toolData(calls).error).toMatch(/no existe/);
    }
  });

  it('sin sesión pide ingresar, y un id con otra forma vuelve como error', async () => {
    const { business, customer } = await setup();
    const mine = await bookingFor(customer, business, TOMORROW, '10:00');
    const anon = scripted(call('cancelarTurno', { turno: mine._id.toString() }), text('Ingresá.'));
    await ask(appWith(anon.fetchImpl), business.slug);
    expect(toolData(anon.calls)).toMatchObject({ necesitaIngresar: true });

    const bad = scripted(call('cancelarTurno', { turno: 'el de mañana' }), text('¿Cuál?'));
    await ask(appWith(bad.fetchImpl), business.slug, { user: customer });
    expect(toolData(bad.calls).error).toMatch(/verMisTurnos/);
  });
});

describe('asistente: reprogramarTurno', () => {
  it('propone el cambio con el horario anterior, sin tocar la base', async () => {
    const { business, customer } = await setup();
    const mine = await bookingFor(customer, business, TOMORROW, '10:00');
    const { fetchImpl, calls } = scripted(
      call('reprogramarTurno', { turno: mine._id.toString(), fecha: WEDNESDAY, hora: '11:30' }),
      text('Confirmá el cambio.'),
    );

    const res = await ask(appWith(fetchImpl), business.slug, { user: customer });

    expect(res.body.proposal).toEqual({
      kind: 'reschedule',
      bookingId: mine._id.toString(),
      businessId: business._id.toString(),
      startsAt: zonedToUtc(WEDNESDAY, 11 * 60 + 30, TZ).toISOString(),
      day: WEDNESDAY,
      time: '11:30',
      from: { day: TOMORROW, time: '10:00', startsAt: zonedToUtc(TOMORROW, 10 * 60, TZ).toISOString() },
    });
    expect(toolData(calls)).toMatchObject({ antes: { fecha: TOMORROW, hora: '10:00' }, fecha: WEDNESDAY });
    expect(await Booking.countDocuments({ status: 'confirmed' })).toBe(1);
  });

  it('si el horario nuevo está ocupado, ofrece los libres de ese día', async () => {
    const { business, customer } = await setup();
    const stranger = await createUser();
    const mine = await bookingFor(customer, business, TOMORROW, '10:00');
    await bookingFor(stranger, business, WEDNESDAY, '11:30');
    const { fetchImpl, calls } = scripted(
      call('reprogramarTurno', { turno: mine._id.toString(), fecha: WEDNESDAY, hora: '11:30' }),
      text('Está ocupado.'),
    );

    const res = await ask(appWith(fetchImpl), business.slug, { user: customer });

    expect(res.body.proposal).toBeUndefined();
    const data = toolData(calls);
    expect(data.error).toMatch(/ocupado/);
    expect(data.libres).not.toContain('11:30');
    expect(data.libres).toHaveLength(MAX_SUGGESTED);
  });

  it('pedirlo al mismo horario vuelve como error', async () => {
    const { business, customer } = await setup();
    const mine = await bookingFor(customer, business, TOMORROW, '10:00');
    const { fetchImpl, calls } = scripted(
      call('reprogramarTurno', { turno: mine._id.toString(), fecha: TOMORROW, hora: '10:00' }),
      text('Ya es ese.'),
    );
    await ask(appWith(fetchImpl), business.slug, { user: customer });
    expect(toolData(calls).error).toMatch(/ya es en ese horario/);
  });

  it('sin sesión pide ingresar', async () => {
    const { business, customer } = await setup();
    const mine = await bookingFor(customer, business, TOMORROW, '10:00');
    const { fetchImpl, calls } = scripted(
      call('reprogramarTurno', { turno: mine._id.toString(), fecha: WEDNESDAY, hora: '09:00' }),
      text('Ingresá.'),
    );
    await ask(appWith(fetchImpl), business.slug);
    expect(toolData(calls)).toMatchObject({ necesitaIngresar: true });
  });

  it('la propuesta se confirma con POST /api/bookings/:id/reschedule', async () => {
    const { business, customer } = await setup();
    const mine = await bookingFor(customer, business, TOMORROW, '10:00');
    const { fetchImpl } = scripted(
      call('reprogramarTurno', { turno: mine._id.toString(), fecha: WEDNESDAY, hora: '11:30' }),
      text('Confirmá el cambio.'),
    );
    const app = appWith(fetchImpl);
    const { proposal } = (await ask(app, business.slug, { user: customer })).body;

    const res = await request(app)
      .post(`/api/bookings/${proposal.bookingId}/reschedule`)
      .set(customer.auth)
      .send({ startsAt: proposal.startsAt });

    expect(res.status).toBe(200);
    expect(res.body.booking).toMatchObject({ day: WEDNESDAY, time: '11:30' });
  });
});

describe('asistente: horarios para ofrecer cuando el pedido no se puede', () => {
  // Abre solo lunes de 08:00 a 10:00 y miércoles de 09:00 a 12:00: a las 10:00 del lunes ya no queda nada hoy.
  const schedule = [
    { weekday: 1, open: 8 * 60, close: 10 * 60 },
    { weekday: 3, open: 9 * 60, close: 12 * 60 },
  ];

  it('crearTurno en un horario ocupado devuelve los libres de ese día', async () => {
    const { business } = await setup();
    const stranger = await createUser();
    await bookingFor(stranger, business, TOMORROW, '10:00');
    const { fetchImpl, calls } = scripted(call('crearTurno', { fecha: TOMORROW, hora: '10:00' }), text('Ocupado.'));
    await ask(appWith(fetchImpl), business.slug);
    const data = toolData(calls);
    expect(data).toMatchObject({ error: expect.stringMatching(/ocupado/), fecha: TOMORROW });
    expect(data.libres[0]).toBe('08:00');
    expect(data.libres).not.toContain('10:00');
  });

  it('si ese día no queda nada, sugiere el próximo día con lugar', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner, { schedule });
    const { fetchImpl, calls } = scripted(call('crearTurno', { fecha: TODAY, hora: '09:00' }), text('Ya pasó.'));
    await ask(appWith(fetchImpl), business.slug);
    expect(toolData(calls)).toMatchObject({
      error: expect.stringMatching(/ya pasó/),
      libres: [],
      proximoDiaConLugar: { fecha: WEDNESDAY, libres: ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30'] },
    });
  });

  it('verDisponibilidad en un día cerrado también sugiere el próximo con lugar', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner, { schedule });
    const { fetchImpl, calls } = scripted(call('verDisponibilidad', { fecha: TOMORROW }), text('Cerrado.'));
    await ask(appWith(fetchImpl), business.slug);
    expect(toolData(calls)).toMatchObject({ cerrado: true, libres: [], proximoDiaConLugar: { fecha: WEDNESDAY } });
  });

  it(`si en ${LOOKAHEAD_DAYS} días o hasta el fin de la agenda no hay lugar, no inventa uno`, async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner, { schedule: [schedule[0]], maxAdvanceDays: 3 });
    const { fetchImpl, calls } = scripted(call('verDisponibilidad', { fecha: TOMORROW }), text('Nada.'));
    await ask(appWith(fetchImpl), business.slug);
    const data = toolData(calls);
    expect(data.libres).toEqual([]);
    expect(data.proximoDiaConLugar).toBeUndefined();
  });
});
