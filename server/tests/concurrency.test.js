/**
 * La prueba que justifica el proyecto: muchos pedidos al mismo horario, al mismo
 * tiempo, por HTTP real contra un MongoDB real. Tiene que ganar exactamente uno.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Booking } from '../src/models/Booking.js';
import { createBusiness, createUser, listen, slotAt, useDb } from './helpers.js';

useDb();

let api;
beforeAll(async () => {
  api = await listen();
});
afterAll(async () => {
  await api.close();
});

const book = (user, businessId, startsAt) =>
  fetch(`${api.url}/api/bookings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...user.auth },
    body: JSON.stringify({ businessId, startsAt }),
  }).then(async (res) => ({ status: res.status, body: await res.json() }));

const users = (n) => Promise.all(Array.from({ length: n }, () => createUser()));

describe('reserva atómica bajo concurrencia', () => {
  it('50 personas piden el mismo horario a la vez: gana exactamente 1', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const rivals = await users(50);
    const startsAt = slotAt('10:00');

    // Todos los pedidos salen en el mismo tick: ninguno espera la respuesta de otro.
    const results = await Promise.all(rivals.map((user) => book(user, business.id, startsAt)));

    const winners = results.filter((r) => r.status === 201);
    const losers = results.filter((r) => r.status === 409);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(49);
    expect(new Set(losers.map((r) => r.body.error.code))).toEqual(new Set(['SLOT_TAKEN']));

    // La base coincide con lo que se respondió: un solo turno confirmado.
    const stored = await Booking.find({ business: business._id, status: 'confirmed' });
    expect(stored).toHaveLength(1);
    expect(stored[0].id).toBe(winners[0].body.booking.id);
  });

  it('se repite en 5 horarios distintos y nunca hay dos ganadores', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const times = ['08:00', '09:30', '12:00', '15:30', '19:30'];

    for (const [round, time] of times.entries()) {
      // Cada ronda usa otro día: la regla de un turno por persona por día no interfiere.
      const startsAt = slotAt(time, { offset: 2 + round });
      const rivals = await users(50);
      const results = await Promise.all(rivals.map((user) => book(user, business.id, startsAt)));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(49);
    }
    expect(await Booking.countDocuments({ business: business._id, status: 'confirmed' })).toBe(times.length);
  });

  it('una misma persona dispara 20 horarios del mismo día: se queda con 1 solo', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const greedy = await createUser();
    const times = Array.from({ length: 20 }, (_, i) => {
      const minutes = 8 * 60 + i * 30;
      return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    });

    const results = await Promise.all(times.map((time) => book(greedy, business.id, slotAt(time))));

    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    const rejected = results.filter((r) => r.status === 409);
    expect(rejected).toHaveLength(19);
    expect(new Set(rejected.map((r) => r.body.error.code))).toEqual(new Set(['ALREADY_BOOKED_THAT_DAY']));
    expect(await Booking.countDocuments({ user: greedy.user._id, status: 'confirmed' })).toBe(1);
  });

  it('al cancelarse un turno, 30 personas compiten por el horario liberado y gana 1', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const first = await createUser();
    const startsAt = slotAt('11:00');

    const original = await book(first, business.id, startsAt);
    expect(original.status).toBe(201);
    const cancelled = await fetch(`${api.url}/api/bookings/${original.body.booking.id}`, {
      method: 'DELETE',
      headers: first.auth,
    });
    expect(cancelled.status).toBe(200);

    const rivals = await users(30);
    const results = await Promise.all(rivals.map((user) => book(user, business.id, startsAt)));

    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await Booking.countDocuments({ business: business._id, startsAt, status: 'confirmed' })).toBe(1);
    expect(await Booking.countDocuments({ business: business._id, startsAt, status: 'cancelled' })).toBe(1);
  });

  it('20 cancelaciones simultáneas del mismo turno: una lo cancela, el resto recibe 409', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const customer = await createUser();
    const { body } = await book(customer, business.id, slotAt('12:30'));

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        fetch(`${api.url}/api/bookings/${body.booking.id}`, { method: 'DELETE', headers: customer.auth }),
      ),
    );

    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(19);
  });

  it('el índice único existe con el filtro parcial esperado', async () => {
    const indexes = await Booking.collection.indexes();
    const slotIndex = indexes.find((index) => index.name === 'uniq_active_slot');
    expect(slotIndex).toMatchObject({
      unique: true,
      key: { business: 1, startsAt: 1 },
      partialFilterExpression: { status: 'confirmed' },
    });
  });
});
