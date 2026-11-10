import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Booking } from '../src/models/Booking.js';
import { createBusiness, createUser, dayFromNow, slotAt, testConfig, useDb } from './helpers.js';

useDb();

const app = createApp({ config: testConfig() });

async function scene() {
  const owner = await createUser({ role: 'owner' });
  const business = await createBusiness(owner);
  const customer = await createUser();
  return { owner, business, customer };
}

const book = (user, businessId, startsAt, target = app) =>
  request(target).post('/api/bookings').set(user.auth).send({ businessId, startsAt });

describe('reservar', () => {
  it('reserva un horario libre y guarda día y hora locales del negocio', async () => {
    const { business, customer } = await scene();
    const res = await book(customer, business.id, slotAt('10:30'));
    expect(res.status).toBe(201);
    expect(res.body.booking).toEqual({
      id: expect.any(String),
      businessId: business.id,
      startsAt: slotAt('10:30'),
      day: dayFromNow(2),
      time: '10:30',
      status: 'confirmed',
    });
  });

  it('el segundo que pide el mismo horario recibe 409 SLOT_TAKEN', async () => {
    const { business, customer } = await scene();
    const other = await createUser();
    await book(customer, business.id, slotAt('10:30'));
    const res = await book(other, business.id, slotAt('10:30'));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLOT_TAKEN');
  });

  it('una persona no acumula dos turnos el mismo día en el mismo negocio', async () => {
    const { business, customer, owner } = await scene();
    await book(customer, business.id, slotAt('10:30'));
    const sameDay = await book(customer, business.id, slotAt('15:00'));
    expect(sameDay.status).toBe(409);
    expect(sameDay.body.error.code).toBe('ALREADY_BOOKED_THAT_DAY');

    // Otro día y otro negocio siguen disponibles.
    expect((await book(customer, business.id, slotAt('10:30', { offset: 3 }))).status).toBe(201);
    const elsewhere = await createBusiness(owner);
    expect((await book(customer, elsewhere.id, slotAt('10:30'))).status).toBe(201);
  });

  it('exige sesión', async () => {
    const { business } = await scene();
    const res = await request(app).post('/api/bookings').send({ businessId: business.id, startsAt: slotAt() });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rechaza horarios fuera de la grilla, pasados o más allá de la agenda abierta', async () => {
    const { business, customer } = await scene();
    const offGrid = await book(customer, business.id, slotAt('10:15'));
    expect(offGrid.body.error.code).toBe('INVALID_SLOT');

    const closed = await book(customer, business.id, slotAt('07:00'));
    expect(closed.body.error.code).toBe('INVALID_SLOT');

    const past = await book(customer, business.id, slotAt('10:00', { offset: -1 }));
    expect(past.status).toBe(400);
    expect(past.body.error.code).toBe('SLOT_IN_PAST');

    const tooFar = await book(customer, business.id, slotAt('10:00', { offset: 31 }));
    expect(tooFar.body.error.code).toBe('OUT_OF_RANGE');
    expect(await Booking.countDocuments()).toBe(0);
  });

  it('rechaza negocios inexistentes o inactivos', async () => {
    const { business, customer } = await scene();
    const missing = await book(customer, 'a'.repeat(24), slotAt());
    expect(missing.status).toBe(404);

    business.active = false;
    await business.save();
    expect((await book(customer, business.id, slotAt())).status).toBe(404);
  });

  it.each([
    ['id malformado', { businessId: '123' }],
    ['fecha malformada', { startsAt: 'mañana a las 10' }],
    ['operador de MongoDB', { businessId: { $ne: null } }],
    ['campo extra', { userId: 'a'.repeat(24) }],
  ])('valida el cuerpo: %s', async (_label, patch) => {
    const { business, customer } = await scene();
    const res = await request(app)
      .post('/api/bookings')
      .set(customer.auth)
      .send({ businessId: business.id, startsAt: slotAt(), ...patch });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('limita la cantidad de reservas por minuto de una misma cuenta', async () => {
    const limited = createApp({ config: testConfig({ RATE_LIMIT_BOOKING_MAX: '2' }) });
    const { business, customer } = await scene();
    const other = await createUser();
    expect((await book(customer, business.id, slotAt('09:00'), limited)).status).toBe(201);
    expect((await book(customer, business.id, slotAt('09:30'), limited)).status).toBe(409);
    expect((await book(customer, business.id, slotAt('10:00'), limited)).status).toBe(429);
    // El límite es por cuenta: otra persona no queda bloqueada.
    expect((await book(other, business.id, slotAt('10:00'), limited)).status).toBe(201);
  });
});

describe('cancelar', () => {
  it('quien reservó puede cancelar, y el horario vuelve a estar libre', async () => {
    const { business, customer } = await scene();
    const other = await createUser();
    const { body } = await book(customer, business.id, slotAt('10:30'));

    const res = await request(app).delete(`/api/bookings/${body.booking.id}`).set(customer.auth);
    expect(res.status).toBe(200);
    expect(res.body.booking.status).toBe('cancelled');

    expect((await book(other, business.id, slotAt('10:30'))).status).toBe(201);
    // Y quien canceló puede volver a reservar ese día.
    expect((await book(customer, business.id, slotAt('11:00'))).status).toBe(201);
  });

  it('el negocio y un admin también pueden cancelar', async () => {
    const { business, customer, owner } = await scene();
    const admin = await createUser({ role: 'admin' });
    const a = await book(customer, business.id, slotAt('10:30'));
    const b = await book(customer, business.id, slotAt('10:30', { offset: 3 }));

    expect((await request(app).delete(`/api/bookings/${a.body.booking.id}`).set(owner.auth)).status).toBe(200);
    expect((await request(app).delete(`/api/bookings/${b.body.booking.id}`).set(admin.auth)).status).toBe(200);
    const stored = await Booking.findById(a.body.booking.id);
    expect(stored.cancelledBy.toString()).toBe(owner.id);
  });

  it('nadie más puede cancelar, y la respuesta no confirma que el turno existe', async () => {
    const { business, customer } = await scene();
    const stranger = await createUser();
    const otherOwner = await createUser({ role: 'owner' });
    const { body } = await book(customer, business.id, slotAt('10:30'));

    for (const intruder of [stranger, otherOwner]) {
      const res = await request(app).delete(`/api/bookings/${body.booking.id}`).set(intruder.auth);
      expect(res.status).toBe(404);
    }
    expect((await Booking.findById(body.booking.id)).status).toBe('confirmed');
  });

  it('rechaza cancelar dos veces, turnos pasados, ids inexistentes o inválidos', async () => {
    const { business, customer } = await scene();
    const { body } = await book(customer, business.id, slotAt('10:30'));
    const url = `/api/bookings/${body.booking.id}`;
    await request(app).delete(url).set(customer.auth);

    const again = await request(app).delete(url).set(customer.auth);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_CANCELLED');

    const old = await Booking.create({
      business: business._id,
      user: customer.user._id,
      startsAt: new Date(slotAt('10:00', { offset: -2 })),
      day: dayFromNow(-2),
      time: '10:00',
    });
    const past = await request(app).delete(`/api/bookings/${old.id}`).set(customer.auth);
    expect(past.body.error.code).toBe('BOOKING_IN_PAST');

    expect((await request(app).delete(`/api/bookings/${'b'.repeat(24)}`).set(customer.auth)).status).toBe(404);
    expect((await request(app).delete('/api/bookings/no-es-id').set(customer.auth)).status).toBe(400);
  });
});

describe('mis turnos', () => {
  it('lista solo los turnos propios con datos del negocio', async () => {
    const { business, customer } = await scene();
    const other = await createUser();
    await book(customer, business.id, slotAt('10:30'));
    await book(other, business.id, slotAt('11:00'));

    const res = await request(app).get('/api/bookings/mine').set(customer.auth);
    expect(res.status).toBe(200);
    expect(res.body.bookings).toHaveLength(1);
    expect(res.body.bookings[0]).toMatchObject({
      time: '10:30',
      upcoming: true,
      business: { name: business.name, slug: business.slug },
    });
  });

  it('marca como no vigentes los cancelados y tolera negocios borrados', async () => {
    const { business, customer } = await scene();
    const { body } = await book(customer, business.id, slotAt('10:30'));
    await request(app).delete(`/api/bookings/${body.booking.id}`).set(customer.auth);
    await business.deleteOne();

    const res = await request(app).get('/api/bookings/mine').set(customer.auth);
    expect(res.body.bookings[0]).toMatchObject({ upcoming: false, status: 'cancelled', business: null });
  });
});
