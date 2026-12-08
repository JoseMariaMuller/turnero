import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/mail/mailer.js';
import { Booking } from '../src/models/Booking.js';
import { createNotifier, describeWhen } from '../src/services/notifications.js';
import { createBusiness, createUser, dayFromNow, slotAt, testConfig, TZ, useDb } from './helpers.js';

useDb();

const silent = { info() {}, warn() {}, error() {} };
const HOUR = 60 * 60 * 1000;
const CRON_SECRET = 'secreto-del-cron-con-mas-de-32-caracteres';

function setup(overrides = {}) {
  const config = testConfig(overrides);
  const app = createApp({ config, logger: silent });
  return { config, app, inbox: app.locals.mailer.inbox };
}

async function scene({ verified = true } = {}) {
  const owner = await createUser({ role: 'owner' });
  const business = await createBusiness(owner, { name: 'Barbería de Prueba' });
  const customer = await createUser({ emailVerified: verified });
  return { business, customer };
}

async function book(app, customer, business, time = '10:00', offset = 2) {
  const res = await request(app)
    .post('/api/bookings')
    .set(customer.auth)
    .send({ businessId: business.id, startsAt: slotAt(time, { offset }) });
  expect(res.status).toBe(201);
  await app.locals.background.idle();
  return res.body.booking;
}

describe('mail de confirmación', () => {
  it('al reservar, le llega al cliente con el negocio, el día, la hora y el link a sus turnos', async () => {
    const { app, inbox } = setup();
    const { business, customer } = await scene();
    await book(app, customer, business);

    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ to: customer.user.email, subject: 'Turno confirmado en Barbería de Prueba' });
    expect(inbox[0].text).toContain(`quedó reservado para el ${describeWhen(slotAt('10:00'), TZ)}`);
    expect(inbox[0].text).toMatch(/Para ver o cancelar tus turnos: http:\/\/127\.0\.0\.1:\d+\/mis-turnos/);
  });

  it('al cambiar el turno, avisa el horario anterior y el nuevo', async () => {
    const { app, inbox } = setup();
    const { business, customer } = await scene();
    const booking = await book(app, customer, business);
    await request(app)
      .post(`/api/bookings/${booking.id}/reschedule`)
      .set(customer.auth)
      .send({ startsAt: slotAt('11:30') });
    await app.locals.background.idle();

    expect(inbox.at(-1).subject).toBe('Tu turno en Barbería de Prueba cambió');
    expect(inbox.at(-1).text).toContain('a las 10:00 al');
    expect(inbox.at(-1).text).toContain('a las 11:30.');
  });

  it('por defecto no le escribe a un email sin confirmar; con BOOKING_EMAILS=all sí', async () => {
    const strict = setup();
    const first = await scene({ verified: false });
    await book(strict.app, first.customer, first.business);
    expect(strict.inbox).toHaveLength(0);

    const open = setup({ BOOKING_EMAILS: 'all' });
    const second = await scene({ verified: false });
    await book(open.app, second.customer, second.business);
    expect(open.inbox).toHaveLength(1);
  });

  it('con BOOKING_EMAILS=off no manda nada', async () => {
    const { app, inbox } = setup({ BOOKING_EMAILS: 'off' });
    const { business, customer } = await scene();
    await book(app, customer, business);
    expect(inbox).toHaveLength(0);
    expect(app.locals.notifier.enabled).toBe(false);
  });

  it('si el mail falla, la reserva queda hecha igual y se registra el error', async () => {
    const config = testConfig();
    const logger = { info() {}, warn() {}, error: vi.fn() };
    const mailer = { transport: 'smtp', enabled: true, send: vi.fn().mockRejectedValue(new Error('SMTP caído')) };
    const app = createApp({ config, logger, mailer });
    const { business, customer } = await scene();
    await book(app, customer, business);
    expect(await Booking.countDocuments({ status: 'confirmed' })).toBe(1);
    expect(logger.error).toHaveBeenCalledWith('background_failed', expect.objectContaining({ task: 'booking_email' }));
  });
});

describe('recordatorios', () => {
  /** Notifier con el reloj en `hoursBefore` horas antes del turno de pasado mañana a las 10:00. */
  function notifierAt(hoursBefore, overrides = {}) {
    const config = testConfig(overrides);
    const mailer = createMailer({ config, logger: silent });
    const now = new Date(new Date(slotAt('10:00')).getTime() - hoursBefore * HOUR);
    return { notifier: createNotifier({ config, mailer, logger: silent, clock: () => now }), inbox: mailer.inbox, now };
  }

  /** Turno reservado `hoursAgo` horas antes del turno (por defecto, con tres días de anticipación). */
  async function existingBooking(customer, business, { createdHoursBefore = 72, ...fields } = {}) {
    const startsAt = new Date(slotAt('10:00'));
    const booking = await Booking.create({
      business: business._id,
      user: customer.user._id,
      startsAt,
      day: dayFromNow(2),
      time: '10:00',
      ...fields,
    });
    const createdAt = new Date(startsAt.getTime() - createdHoursBefore * HOUR);
    await Booking.collection.updateOne({ _id: booking._id }, { $set: { createdAt } });
    return booking;
  }

  it('el día anterior manda un recordatorio, una sola vez', async () => {
    const { business, customer } = await scene();
    const booking = await existingBooking(customer, business);
    const { notifier, inbox, now } = notifierAt(20);

    expect(await notifier.sendDueReminders()).toEqual({ sent: 1 });
    expect(await notifier.sendDueReminders()).toEqual({ sent: 0 });
    expect(inbox).toHaveLength(1);
    expect(inbox[0].subject).toBe('Recordatorio: tu turno en Barbería de Prueba');
    expect(inbox[0].text).toContain(describeWhen(booking.startsAt, TZ));
    expect((await Booking.findById(booking._id).lean()).reminderSentAt).toEqual(now);
  });

  it('todavía no lo manda si falta más que REMINDER_HOURS_BEFORE, ni después del turno', async () => {
    const { business, customer } = await scene();
    await existingBooking(customer, business);
    expect(await notifierAt(30).notifier.sendDueReminders()).toEqual({ sent: 0 });
    expect(await notifierAt(30, { REMINDER_HOURS_BEFORE: '48' }).notifier.sendDueReminders()).toEqual({ sent: 1 });
    expect(await notifierAt(-1).notifier.sendDueReminders()).toEqual({ sent: 0 });
  });

  it('no recuerda un turno reservado dentro de la ventana (la confirmación es reciente) ni uno cancelado', async () => {
    const { business, customer } = await scene();
    await existingBooking(customer, business, { createdHoursBefore: 5 });
    const other = await createUser({ emailVerified: true });
    await existingBooking(other, business, { status: 'cancelled', time: '11:00' });
    expect(await notifierAt(3).notifier.sendDueReminders()).toEqual({ sent: 0 });
  });

  it('respeta BOOKING_EMAILS: sin email confirmado no lo manda, pero lo marca para no reintentar', async () => {
    const { business, customer } = await scene({ verified: false });
    const booking = await existingBooking(customer, business);
    expect(await notifierAt(20).notifier.sendDueReminders()).toEqual({ sent: 0 });
    expect((await Booking.findById(booking._id).lean()).reminderSentAt).toBeInstanceOf(Date);
    expect(await notifierAt(20, { BOOKING_EMAILS: 'off' }).notifier.sendDueReminders()).toEqual({ sent: 0 });
  });

  it('si el envío falla, lo registra y no lo repite en la próxima pasada', async () => {
    const { business, customer } = await scene();
    await existingBooking(customer, business);
    const config = testConfig();
    const logger = { info() {}, warn() {}, error: vi.fn() };
    const mailer = { enabled: true, send: vi.fn().mockRejectedValue(new Error('SMTP caído')) };
    const now = new Date(new Date(slotAt('10:00')).getTime() - 20 * HOUR);
    const notifier = createNotifier({ config, mailer, logger, clock: () => now });

    expect(await notifier.sendDueReminders()).toEqual({ sent: 0 });
    expect(logger.error).toHaveBeenCalledWith('reminder_failed', expect.objectContaining({ error: 'SMTP caído' }));
    await notifier.sendDueReminders();
    expect(mailer.send).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/internal/reminders (cron externo)', () => {
  it('sin CRON_SECRET la ruta no existe', async () => {
    const { app } = setup();
    expect((await request(app).post('/api/internal/reminders')).status).toBe(404);
  });

  it('con CRON_SECRET pide el secreto y manda los pendientes', async () => {
    const { app } = setup({ CRON_SECRET });
    expect((await request(app).post('/api/internal/reminders')).status).toBe(401);
    expect((await request(app).post('/api/internal/reminders').set('Authorization', 'Bearer otro')).status).toBe(401);

    const res = await request(app).post('/api/internal/reminders').set('Authorization', `Bearer ${CRON_SECRET}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sent: 0 });
  });

  it('un CRON_SECRET corto es un error de configuración', () => {
    expect(() => testConfig({ CRON_SECRET: 'corto' })).toThrow('CRON_SECRET');
  });
});

describe('describeWhen', () => {
  it('escribe el día y la hora en la zona del negocio', () => {
    expect(describeWhen('2026-12-08T13:00:00Z', TZ)).toBe('martes 8 de diciembre a las 10:00');
  });
});
