/** Cambio de contraseña, borrado de cuenta, límite de login por cuenta y rol verificado contra la base. */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { Booking } from '../src/models/Booking.js';
import { Business } from '../src/models/Business.js';
import { RefreshToken } from '../src/models/RefreshToken.js';
import { User } from '../src/models/User.js';
import { PASSWORD, createBusiness, createUser, listen, slotAt, testConfig, useDb } from './helpers.js';

useDb();

const app = createApp({ config: testConfig() });
const NEW_PASSWORD = 'otra-clave-distinta-456';
const cookieOf = (res) => res.headers['set-cookie']?.find((c) => c.startsWith('tl_rt='))?.split(';')[0];

async function signUp(email = 'ana@test.dev', role = 'customer') {
  const res = await request(app).post('/api/auth/register').send({ name: 'Ana', email, password: PASSWORD, role });
  return { auth: { Authorization: `Bearer ${res.body.accessToken}` }, cookie: cookieOf(res), id: res.body.user.id, email };
}
const login = (email, password) => request(app).post('/api/auth/login').send({ email, password });

describe('cambiar la contraseña', () => {
  it('exige la actual, guarda la nueva y cierra las demás sesiones', async () => {
    const ana = await signUp();
    const otherDevice = await login(ana.email, PASSWORD);

    const res = await request(app)
      .post('/api/auth/password')
      .set(ana.auth)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(ana.email);
    expect(res.body).not.toHaveProperty('refreshToken');

    expect((await login(ana.email, PASSWORD)).status).toBe(401);
    expect((await login(ana.email, NEW_PASSWORD)).status).toBe(200);

    // Las sesiones anteriores (este dispositivo y el otro) ya no se pueden renovar...
    for (const old of [ana.cookie, cookieOf(otherDevice)]) {
      expect((await request(app).post('/api/auth/refresh').set('Cookie', old)).status).toBe(401);
    }
    // ...pero el dispositivo que hizo el cambio recibió una sesión nueva.
    expect((await request(app).post('/api/auth/refresh').set('Cookie', cookieOf(res))).status).toBe(200);
  });

  it('rechaza la contraseña actual incorrecta sin tratarlo como sesión vencida', async () => {
    const ana = await signUp();
    const res = await request(app)
      .post('/api/auth/password')
      .set(ana.auth)
      .send({ currentPassword: 'no-es-esta-123', newPassword: NEW_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('WRONG_PASSWORD');
    expect((await login(ana.email, PASSWORD)).status).toBe(200);
  });

  it('valida la nueva, exige que sea distinta y exige sesión', async () => {
    const ana = await signUp();
    const post = (body) => request(app).post('/api/auth/password').set(ana.auth).send(body);
    expect((await post({ currentPassword: PASSWORD, newPassword: 'corta' })).status).toBe(400);
    const same = await post({ currentPassword: PASSWORD, newPassword: PASSWORD });
    expect(same.body.error.code).toBe('SAME_PASSWORD');
    expect((await post({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD, role: 'admin' })).status).toBe(400);
    const anonymous = await request(app)
      .post('/api/auth/password')
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(anonymous.status).toBe(401);
  });

  it('limita los intentos de adivinar la contraseña actual', async () => {
    const limited = createApp({ config: testConfig({ RATE_LIMIT_LOGIN_MAX: '2' }) });
    const ana = await createUser();
    const attempt = () =>
      request(limited).post('/api/auth/password').set(ana.auth).send({ currentPassword: 'adivino-1234', newPassword: NEW_PASSWORD });
    expect((await attempt()).status).toBe(400);
    expect((await attempt()).status).toBe(400);
    expect((await attempt()).status).toBe(429);
  });

  it('si la cuenta ya no existe responde 401', async () => {
    const ana = await signUp();
    await User.deleteMany({});
    const res = await request(app)
      .post('/api/auth/password')
      .set(ana.auth)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(401);
  });
});

describe('borrar la cuenta', () => {
  let api;
  beforeAll(async () => {
    api = await listen();
  });
  afterAll(async () => {
    await api.close();
  });

  it('exige la contraseña', async () => {
    const ana = await signUp();
    const wrong = await request(app).delete('/api/auth/me').set(ana.auth).send({ password: 'no-es-esta-123' });
    expect(wrong.status).toBe(400);
    expect((await request(app).delete('/api/auth/me').set(ana.auth).send({})).status).toBe(400);
    expect((await request(app).delete('/api/auth/me').send({ password: PASSWORD })).status).toBe(401);
    expect(await User.countDocuments()).toBe(1);
  });

  it('borra los datos personales, cierra sesiones y libera los turnos futuros', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const ana = await signUp();
    const booked = await request(app)
      .post('/api/bookings')
      .set(ana.auth)
      .send({ businessId: business.id, startsAt: slotAt('10:00') });
    expect(booked.status).toBe(201);

    const res = await request(app).delete('/api/auth/me').set(ana.auth).send({ password: PASSWORD });
    expect(res.status).toBe(204);
    expect(res.headers['set-cookie'].join()).toMatch(/tl_rt=;/);

    expect(await User.findById(ana.id)).toBeNull();
    expect(await RefreshToken.countDocuments({ user: ana.id })).toBe(0);
    expect((await login(ana.email, PASSWORD)).status).toBe(401);
    expect((await request(app).post('/api/auth/refresh').set('Cookie', ana.cookie)).status).toBe(401);
    // El access token que quedó en circulación ya no sirve para nada personal.
    expect((await request(app).get('/api/auth/me').set(ana.auth)).status).toBe(401);

    const stored = await Booking.findById(booked.body.booking.id);
    expect(stored.status).toBe('cancelled');
    // El horario quedó libre para otra persona.
    const other = await createUser();
    const again = await request(app)
      .post('/api/bookings')
      .set(other.auth)
      .send({ businessId: business.id, startsAt: slotAt('10:00') });
    expect(again.status).toBe(201);
    // Y el email se puede volver a registrar.
    expect((await signUp(ana.email)).id).not.toBe(ana.id);
  });

  it('quien mira el negocio ve liberarse el horario en vivo', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const ana = await createUser();
    await fetch(`${api.url}/api/bookings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...ana.auth },
      body: JSON.stringify({ businessId: business.id, startsAt: slotAt('11:00') }),
    });

    const ws = new WebSocket(api.wsUrl);
    const messages = [];
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
    await new Promise((resolve) => ws.once('open', resolve));
    ws.send(JSON.stringify({ type: 'subscribe', businessId: business.id }));
    await expect.poll(() => messages.length).toBe(1);

    const res = await fetch(`${api.url}/api/auth/me`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', ...ana.auth },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(res.status).toBe(204);
    await expect.poll(() => messages.at(-1)).toMatchObject({ type: 'slot.released', startsAt: slotAt('11:00') });
    ws.terminate();
  });

  it('al borrarse quien administra, sus negocios se dan de baja y sus turnos se cancelan', async () => {
    const owner = await signUp('duenio@test.dev', 'owner');
    const created = await request(app)
      .post('/api/businesses')
      .set(owner.auth)
      .send({
        name: 'Taller',
        category: 'Taller',
        slotMinutes: 30,
        schedule: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, open: 480, close: 1200 })),
      });
    const businessId = created.body.business.id;
    const customer = await createUser();
    const booked = await request(app)
      .post('/api/bookings')
      .set(customer.auth)
      .send({ businessId, startsAt: slotAt('10:00') });

    expect((await request(app).delete('/api/auth/me').set(owner.auth).send({ password: PASSWORD })).status).toBe(204);

    expect((await Business.findById(businessId)).active).toBe(false);
    expect((await request(app).get('/api/businesses')).body.businesses).toEqual([]);
    expect((await Booking.findById(booked.body.booking.id)).status).toBe('cancelled');
    // La clienta conserva el historial aunque el negocio ya no esté.
    const mine = await request(app).get('/api/bookings/mine').set(customer.auth);
    expect(mine.body.bookings[0]).toMatchObject({ status: 'cancelled', upcoming: false });
  });

  it('no toca los turnos que ya pasaron', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const ana = await signUp();
    const old = await Booking.create({
      business: business._id,
      user: ana.id,
      startsAt: new Date(slotAt('10:00', { offset: -3 })),
      day: '2020-01-01',
      time: '10:00',
    });
    await request(app).delete('/api/auth/me').set(ana.auth).send({ password: PASSWORD });
    expect((await Booking.findById(old.id)).status).toBe('confirmed');
    // En la agenda del negocio ese turno viejo queda sin datos de la persona.
    const agenda = await request(app).get(`/api/businesses/${business.id}/bookings?date=2020-01-01`).set(owner.auth);
    expect(agenda.body.bookings[0].customer).toBeNull();
  });
});

describe('límite de login por cuenta', () => {
  it('bloquea los intentos contra una misma cuenta aunque el límite por IP no se alcance', async () => {
    const limited = createApp({ config: testConfig({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: '3' }) });
    await signUp('victima@test.dev');
    const attempt = (email, password = 'adivino-1234') => request(limited).post('/api/auth/login').send({ email, password });

    for (let i = 0; i < 3; i += 1) expect((await attempt('victima@test.dev')).status).toBe(401);
    // Mayúsculas y espacios no esquivan el límite.
    const blocked = await attempt('  VICTIMA@test.dev ');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    // Ni siquiera con la contraseña correcta, hasta que pase la ventana.
    expect((await attempt('victima@test.dev', PASSWORD)).status).toBe(429);
    // Otras cuentas no se ven afectadas.
    await signUp('otra@test.dev');
    expect((await attempt('otra@test.dev', PASSWORD)).status).toBe(200);
  });

  it('los logins correctos no consumen el cupo y un cuerpo malformado no rompe', async () => {
    const limited = createApp({ config: testConfig({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: '2' }) });
    await signUp('ana@test.dev');
    for (let i = 0; i < 5; i += 1) {
      expect((await request(limited).post('/api/auth/login').send({ email: 'ana@test.dev', password: PASSWORD })).status).toBe(200);
    }
    expect((await request(limited).post('/api/auth/login').send({ email: { $ne: null }, password: 'x' })).status).toBe(400);
    expect((await request(limited).post('/api/auth/login').send()).status).toBe(400);
  });
});

describe('el rol se verifica contra la base, no contra el token', () => {
  it('un admin degradado pierde el acceso en el acto, con su token todavía vigente', async () => {
    const admin = await createUser({ role: 'admin' });
    expect((await request(app).get('/api/admin/users').set(admin.auth)).status).toBe(200);
    await User.updateOne({ _id: admin.user._id }, { $set: { role: 'customer' } });
    expect((await request(app).get('/api/admin/users').set(admin.auth)).status).toBe(403);
  });

  it('un negocio degradado a cliente ya no puede crear negocios ni ver agendas', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    await User.updateOne({ _id: owner.user._id }, { $set: { role: 'customer' } });
    expect((await request(app).get('/api/businesses/mine').set(owner.auth)).status).toBe(403);
    expect((await request(app).get(`/api/businesses/${business.id}/bookings`).set(owner.auth)).status).toBe(403);
  });

  it('un ascenso rige sin volver a ingresar, y una cuenta borrada no pasa', async () => {
    const user = await createUser();
    expect((await request(app).get('/api/businesses/mine').set(user.auth)).status).toBe(403);
    await User.updateOne({ _id: user.user._id }, { $set: { role: 'owner' } });
    expect((await request(app).get('/api/businesses/mine').set(user.auth)).status).toBe(200);
    await User.deleteOne({ _id: user.user._id });
    expect((await request(app).get('/api/businesses/mine').set(user.auth)).status).toBe(401);
  });
});

describe('cabeceras', () => {
  it('niega capacidades del navegador que la app no usa', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['permissions-policy']).toContain('camera=()');
    expect(res.headers['permissions-policy']).toContain('geolocation=()');
  });
});
