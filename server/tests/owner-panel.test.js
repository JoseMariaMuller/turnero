import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createGeminiClient } from '../src/ai/gemini.js';
import { createApp } from '../src/app.js';
import { Block } from '../src/models/Block.js';
import { Booking } from '../src/models/Booking.js';
import { ChatStat } from '../src/models/ChatStat.js';
import { createOwnerService } from '../src/services/owner.js';
import { createBusiness, createUser, dayFromNow, slotAt, testConfig, useDb } from './helpers.js';

useDb();

const silent = { info() {}, warn() {}, error() {} };

function appWithHub() {
  const hub = { publish: vi.fn() };
  return { hub, app: createApp({ config: testConfig(), hub, logger: silent }) };
}
const { app } = appWithHub();

async function scene() {
  const owner = await createUser({ role: 'owner' });
  const business = await createBusiness(owner);
  const customer = await createUser();
  return { owner, business, customer };
}

const blockAt = (user, business, startsAt, target = app) =>
  request(target).post(`/api/businesses/${business.id}/blocks`).set(user.auth).send({ startsAt });

const bookAt = (user, business, startsAt) =>
  request(app).post('/api/bookings').set(user.auth).send({ businessId: business.id, startsAt });

describe('bloquear horarios', () => {
  it('el dueño bloquea un horario libre: para los clientes queda ocupado y no se puede reservar', async () => {
    const { owner, business, customer } = await scene();
    const res = await blockAt(owner, business, slotAt('10:00'));
    expect(res.status).toBe(201);
    expect(res.body.block).toMatchObject({ day: dayFromNow(2), time: '10:00' });

    const availability = await request(app).get(`/api/businesses/${business.slug}/availability?date=${dayFromNow(2)}`);
    expect(availability.body.slots.find((slot) => slot.time === '10:00').status).toBe('taken');

    const booking = await bookAt(customer, business, slotAt('10:00'));
    expect(booking.status).toBe(409);
    expect(booking.body.error.code).toBe('SLOT_TAKEN');
  });

  it('avisa en vivo el bloqueo y el desbloqueo, como un horario que se ocupa y se libera', async () => {
    const { hub, app: liveApp } = appWithHub();
    const { owner, business } = await scene();
    const { body } = await blockAt(owner, business, slotAt('10:00'), liveApp);
    await request(liveApp).delete(`/api/businesses/${business.id}/blocks/${body.block.id}`).set(owner.auth);
    expect(hub.publish.mock.calls.map(([, event]) => [event.type, event.time])).toEqual([
      ['slot.booked', '10:00'],
      ['slot.released', '10:00'],
    ]);
  });

  it('desbloquear deja el horario libre otra vez', async () => {
    const { owner, business, customer } = await scene();
    const { body } = await blockAt(owner, business, slotAt('10:00'));
    const res = await request(app).delete(`/api/businesses/${business.id}/blocks/${body.block.id}`).set(owner.auth);
    expect(res.status).toBe(200);
    expect((await bookAt(customer, business, slotAt('10:00'))).status).toBe(201);
    const again = await request(app).delete(`/api/businesses/${business.id}/blocks/${body.block.id}`).set(owner.auth);
    expect(again.status).toBe(404);
  });

  it('no bloquea un horario con turno, uno ya bloqueado, uno pasado ni uno fuera de la grilla', async () => {
    const { owner, business, customer } = await scene();
    await bookAt(customer, business, slotAt('10:00'));
    expect((await blockAt(owner, business, slotAt('10:00'))).body.error.code).toBe('SLOT_TAKEN');
    await blockAt(owner, business, slotAt('11:00'));
    expect((await blockAt(owner, business, slotAt('11:00'))).body.error.code).toBe('ALREADY_BLOCKED');
    expect((await blockAt(owner, business, new Date(Date.now() - 3_600_000).toISOString())).body.error.code).toBe(
      'SLOT_IN_PAST',
    );
    expect((await blockAt(owner, business, slotAt('10:15'))).body.error.code).toBe('INVALID_SLOT');
  });

  it('solo el dueño del negocio: otro dueño recibe 403 y un cliente 403', async () => {
    const { business, customer } = await scene();
    const otherOwner = await createUser({ role: 'owner' });
    expect((await blockAt(otherOwner, business, slotAt('10:00'))).status).toBe(403);
    expect((await blockAt(customer, business, slotAt('10:00'))).status).toBe(403);
  });

  it('si una reserva y un bloqueo se cruzan, nunca quedan los dos', async () => {
    const { owner, business, customer } = await scene();
    const ownerService = createOwnerService();
    // El bloqueo se escribe "a la vez" que la reserva: el turno aparece justo después del insert.
    const original = Block.create.bind(Block);
    const spy = vi.spyOn(Block, 'create').mockImplementationOnce(async (doc) => {
      const created = await original(doc);
      await Booking.create({
        business: business._id,
        user: customer.user._id,
        startsAt: doc.startsAt,
        day: doc.day,
        time: doc.time,
      });
      return created;
    });
    await expect(
      ownerService.block({ business, startsAt: new Date(slotAt('10:00')), userId: owner.id }),
    ).rejects.toMatchObject({ code: 'SLOT_TAKEN' });
    spy.mockRestore();
    expect(await Block.countDocuments()).toBe(0);
    expect(await Booking.countDocuments({ status: 'confirmed' })).toBe(1);
  });

  it('y al revés: si el bloqueo aparece después de insertar la reserva, la reserva se borra', async () => {
    const { owner, business, customer } = await scene();
    const original = Booking.create.bind(Booking);
    const spy = vi.spyOn(Booking, 'create').mockImplementationOnce(async (doc) => {
      const created = await original(doc);
      await Block.create({ business: business._id, startsAt: doc.startsAt, day: doc.day, time: doc.time, createdBy: owner.user._id });
      return created;
    });
    const res = await bookAt(customer, business, slotAt('10:00'));
    spy.mockRestore();
    expect(res.status).toBe(409);
    expect(await Booking.countDocuments()).toBe(0);
    expect(await Block.countDocuments()).toBe(1);
  });
});

describe('agenda del dueño', () => {
  it('el día trae cada horario con su estado: libre, reservado, bloqueado', async () => {
    const { owner, business, customer } = await scene();
    await bookAt(customer, business, slotAt('10:00'));
    const { body } = await blockAt(owner, business, slotAt('10:30'));

    const res = await request(app).get(`/api/businesses/${business.id}/bookings?date=${dayFromNow(2)}`).set(owner.auth);
    const byTime = Object.fromEntries(res.body.slots.map((slot) => [slot.time, slot]));
    expect(byTime['10:00'].status).toBe('booked');
    expect(byTime['10:30']).toMatchObject({ status: 'blocked', blockId: body.block.id });
    expect(byTime['11:00'].status).toBe('free');
    expect(res.body.bookings).toHaveLength(1);
  });

  it('marca como pasados los horarios de hoy que ya pasaron', async () => {
    const { owner, business } = await scene();
    const res = await request(app).get(`/api/businesses/${business.id}/bookings?date=${dayFromNow(0)}`).set(owner.auth);
    const statuses = new Set(res.body.slots.map((slot) => slot.status));
    expect([...statuses].every((status) => ['past', 'free'].includes(status))).toBe(true);
  });

  it('la semana trae siete días con los turnos, los bloqueos y los horarios de cada uno', async () => {
    const { owner, business, customer } = await scene();
    await bookAt(customer, business, slotAt('10:00'));
    await blockAt(owner, business, slotAt('12:00', { offset: 3 }));

    const res = await request(app).get(`/api/businesses/${business.id}/week`).set(owner.auth);
    expect(res.status).toBe(200);
    expect(res.body.days).toHaveLength(7);
    expect(res.body.from).toBe(dayFromNow(0));
    const dayTwo = res.body.days[2];
    expect(dayTwo).toMatchObject({ day: dayFromNow(2), slots: 24, blocked: 0 });
    expect(dayTwo.bookings).toEqual([{ id: expect.any(String), time: '10:00', customer: customer.user.name }]);
    expect(res.body.days[3].blocked).toBe(1);

    const later = await request(app).get(`/api/businesses/${business.id}/week?from=${dayFromNow(3)}`).set(owner.auth);
    expect(later.body.days[0].day).toBe(dayFromNow(3));
  });
});

describe('conversaciones del asistente', () => {
  const reply = { id: 'v1', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Hola' }] }] };

  function chatApp() {
    const config = testConfig({ GEMINI_API_KEY: 'clave-de-prueba' });
    const fetchImpl = async () => new Response(JSON.stringify(reply), { status: 200 });
    const aiClient = createGeminiClient({ ...config.ai, fetchImpl, logger: silent });
    return createApp({ config, aiClient, logger: silent });
  }

  it('cuenta las conversaciones (primer mensaje) y los mensajes, y el dueño los ve', async () => {
    const { owner, business } = await scene();
    const chat = chatApp();
    const send = (messages) => request(chat).post('/api/chat').send({ businessSlug: business.slug, messages });

    await send([{ role: 'user', text: 'Hola' }]);
    await send([
      { role: 'user', text: 'Hola' },
      { role: 'model', text: 'Hola' },
      { role: 'user', text: '¿Precios?' },
    ]);
    await send([{ role: 'user', text: 'Otra charla' }]);
    await chat.locals.background.idle();

    const res = await request(chat).get(`/api/businesses/${business.id}/stats`).set(owner.auth);
    expect(res.status).toBe(200);
    expect(res.body.assistant.today).toEqual({ conversations: 2, messages: 3 });
    expect(res.body.assistant.week).toEqual({ conversations: 2, messages: 3 });
    expect(res.body.assistant.total).toEqual({ conversations: 2, messages: 3 });
  });

  it('separa hoy, la semana y el total', async () => {
    const { owner, business } = await scene();
    await ChatStat.create([
      { business: business._id, day: dayFromNow(0), conversations: 1, messages: 2 },
      { business: business._id, day: dayFromNow(-3), conversations: 4, messages: 9 },
      { business: business._id, day: dayFromNow(-30), conversations: 10, messages: 20 },
    ]);
    const res = await request(app).get(`/api/businesses/${business.id}/stats`).set(owner.auth);
    expect(res.body.assistant).toEqual({
      today: { conversations: 1, messages: 2 },
      week: { conversations: 5, messages: 11 },
      total: { conversations: 15, messages: 31 },
    });
  });

  it('dos primeros mensajes del día a la vez no pierden ninguno', async () => {
    const { business } = await scene();
    const ownerService = createOwnerService();
    await Promise.all(Array.from({ length: 5 }, () => ownerService.recordChat({ business, firstMessage: true })));
    const [stat] = await ChatStat.find({ business: business._id }).lean();
    expect(stat).toMatchObject({ conversations: 5, messages: 5 });
  });
});
