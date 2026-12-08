import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { Booking } from '../src/models/Booking.js';
import { createBusiness, createUser, dayFromNow, slotAt, testConfig, useDb } from './helpers.js';

useDb();

function appWithHub() {
  const hub = { publish: vi.fn() };
  return { hub, app: createApp({ config: testConfig(), hub }) };
}

const { app } = appWithHub();

async function scene() {
  const owner = await createUser({ role: 'owner' });
  const business = await createBusiness(owner);
  const customer = await createUser();
  return { owner, business, customer };
}

const book = (user, businessId, startsAt, target = app) =>
  request(target).post('/api/bookings').set(user.auth).send({ businessId, startsAt });

const move = (user, bookingId, startsAt, target = app) =>
  request(target).post(`/api/bookings/${bookingId}/reschedule`).set(user.auth).send({ startsAt });

async function bookedAt(user, business, time, options = {}, target = app) {
  const res = await book(user, business.id, slotAt(time, options), target);
  expect(res.status).toBe(201);
  return res.body.booking;
}

describe('cambiar de horario un turno propio', () => {
  it('libera el horario viejo y toma el nuevo, el mismo día', async () => {
    const { business, customer } = await scene();
    const booking = await bookedAt(customer, business, '10:00');

    const res = await move(customer, booking.id, slotAt('11:30'));

    expect(res.status).toBe(200);
    expect(res.body.previous).toMatchObject({ id: booking.id, time: '10:00', status: 'cancelled' });
    expect(res.body.booking).toMatchObject({ day: dayFromNow(2), time: '11:30', status: 'confirmed' });
    const confirmed = await Booking.find({ status: 'confirmed' }).lean();
    expect(confirmed.map((b) => b.time)).toEqual(['11:30']);
  });

  it('también a otro día', async () => {
    const { business, customer } = await scene();
    const booking = await bookedAt(customer, business, '10:00');
    const res = await move(customer, booking.id, slotAt('09:00', { offset: 3 }));
    expect(res.status).toBe(200);
    expect(res.body.booking).toMatchObject({ day: dayFromNow(3), time: '09:00' });
  });

  it('avisa en vivo que se liberó el viejo y se ocupó el nuevo', async () => {
    const { hub, app: liveApp } = appWithHub();
    const { business, customer } = await scene();
    const booking = await bookedAt(customer, business, '10:00', {}, liveApp);
    hub.publish.mockClear();

    await move(customer, booking.id, slotAt('11:00'), liveApp);

    expect(hub.publish.mock.calls.map(([, event]) => [event.type, event.time])).toEqual([
      ['slot.released', '10:00'],
      ['slot.booked', '11:00'],
    ]);
  });

  it('si el horario nuevo está ocupado, responde 409 y el turno viejo queda como estaba', async () => {
    const { business, customer } = await scene();
    const other = await createUser();
    const booking = await bookedAt(customer, business, '10:00');
    await bookedAt(other, business, '11:00');

    const res = await move(customer, booking.id, slotAt('11:00'));

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLOT_TAKEN');
    const kept = await Booking.findById(booking.id).lean();
    expect(kept.status).toBe('confirmed');
    expect(kept.cancelledAt).toBeUndefined();
  });

  it('si ese día ya tiene otro turno en el negocio, responde 409 y no pierde el viejo', async () => {
    const { business, customer } = await scene();
    const booking = await bookedAt(customer, business, '10:00');
    await bookedAt(customer, business, '10:00', { offset: 3 });

    const res = await move(customer, booking.id, slotAt('12:00', { offset: 3 }));

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_BOOKED_THAT_DAY');
    expect((await Booking.findById(booking.id).lean()).status).toBe('confirmed');
  });

  it('si en ese instante alguien toma el horario viejo, lo avisa con RESCHEDULE_LOST', async () => {
    const { business, customer } = await scene();
    const other = await createUser();
    const booking = await bookedAt(customer, business, '10:00');
    const original = Booking.create.bind(Booking);
    const spy = vi.spyOn(Booking, 'create').mockImplementationOnce(async () => {
      // Mientras el viejo está liberado, otra persona lo reserva; el nuevo falla.
      await original({
        business: business._id,
        user: other.user._id,
        startsAt: new Date(slotAt('10:00')),
        day: dayFromNow(2),
        time: '10:00',
      });
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000, keyPattern: { startsAt: 1 } });
    });

    const res = await move(customer, booking.id, slotAt('11:00'));
    spy.mockRestore();

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('RESCHEDULE_LOST');
  });

  it('no deja cambiar un turno ajeno: 404, sin confirmar que existe', async () => {
    const { business, customer } = await scene();
    const other = await createUser();
    const booking = await bookedAt(customer, business, '10:00');
    const res = await move(other, booking.id, slotAt('11:00'));
    expect(res.status).toBe(404);
    expect((await Booking.findById(booking.id).lean()).status).toBe('confirmed');
  });

  it('pide sesión', async () => {
    const { business, customer } = await scene();
    const booking = await bookedAt(customer, business, '10:00');
    const res = await request(app).post(`/api/bookings/${booking.id}/reschedule`).send({ startsAt: slotAt('11:00') });
    expect(res.status).toBe(401);
  });

  it('rechaza el mismo horario, uno fuera de la grilla, uno pasado y un turno cancelado', async () => {
    const { business, customer } = await scene();
    const booking = await bookedAt(customer, business, '10:00');

    expect((await move(customer, booking.id, slotAt('10:00'))).body.error.code).toBe('SAME_SLOT');
    expect((await move(customer, booking.id, slotAt('10:15'))).body.error.code).toBe('INVALID_SLOT');
    expect((await move(customer, booking.id, new Date(Date.now() - 3_600_000).toISOString())).body.error.code).toBe(
      'SLOT_IN_PAST',
    );

    await request(app).delete(`/api/bookings/${booking.id}`).set(customer.auth);
    expect((await move(customer, booking.id, slotAt('11:00'))).body.error.code).toBe('ALREADY_CANCELLED');
  });

  it('no cambia un turno que ya pasó', async () => {
    const { business, customer } = await scene();
    const past = await Booking.create({
      business: business._id,
      user: customer.user._id,
      startsAt: new Date(Date.now() - 3_600_000),
      day: dayFromNow(0),
      time: '08:00',
    });
    const res = await move(customer, past._id.toString(), slotAt('11:00'));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BOOKING_IN_PAST');
  });

  it('valida el cuerpo: startsAt obligatorio y sin campos de más', async () => {
    const { business, customer } = await scene();
    const booking = await bookedAt(customer, business, '10:00');
    const res = await request(app)
      .post(`/api/bookings/${booking.id}/reschedule`)
      .set(customer.auth)
      .send({ startsAt: slotAt('11:00'), user: 'otro' });
    expect(res.status).toBe(400);
  });
});
