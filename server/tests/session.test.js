/** Revocación inmediata del access token con la versión de sesión de la cuenta. */
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { createTokenService } from '../src/services/tokens.js';
import { PASSWORD, createBusiness, createUser, slotAt, testConfig, useDb } from './helpers.js';

useDb();

const config = testConfig();
const app = createApp({ config, logger: { info() {}, warn() {}, error() {} } });
const NEW_PASSWORD = 'otra-clave-distinta-456';
const cookieOf = (res) => res.headers['set-cookie']?.find((c) => c.startsWith('tl_rt='))?.split(';')[0];
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const tokenIn = (mail) => mail.text.match(/token=([\w-]+)/)[1];

async function signUp(email = 'ana@test.dev') {
  const res = await request(app).post('/api/auth/register').send({ name: 'Ana', email, password: PASSWORD });
  await app.locals.background.idle();
  return { id: res.body.user.id, email, token: res.body.accessToken, auth: bearer(res.body.accessToken), cookie: cookieOf(res) };
}
const login = (email, password = PASSWORD) => request(app).post('/api/auth/login').send({ email, password });
const mine = (auth) => request(app).get('/api/bookings/mine').set(auth);

describe('revocación inmediata del access token', () => {
  it('cerrar sesión invalida en el acto el access token, que antes seguía sirviendo hasta vencer', async () => {
    const ana = await signUp();
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    expect((await mine(ana.auth)).status).toBe(200);

    expect((await request(app).post('/api/auth/logout').set('Cookie', ana.cookie)).status).toBe(204);

    const after = await mine(ana.auth);
    expect(after.status).toBe(401);
    expect(after.body.error.code).toBe('SESSION_REVOKED');
    // Tampoco puede actuar: el token copiado de una pestaña cerrada no reserva nada.
    const book = await request(app)
      .post('/api/bookings')
      .set(ana.auth)
      .send({ businessId: business.id, startsAt: slotAt('10:00') });
    expect(book.status).toBe(401);
    // Y las rutas públicas que se personalizan avisan, en vez de responder como anónimo.
    const personalised = await request(app).get(`/api/businesses/${business.slug}/availability`).set(ana.auth);
    expect(personalised.status).toBe(401);
    expect((await request(app).get(`/api/businesses/${business.slug}/availability`)).status).toBe(200);
  });

  it('los otros dispositivos pierden el access token pero renuevan solos con su refresh', async () => {
    const phone = await signUp();
    const laptopLogin = await login(phone.email);
    const laptop = { auth: bearer(laptopLogin.body.accessToken), cookie: cookieOf(laptopLogin) };

    await request(app).post('/api/auth/logout').set('Cookie', phone.cookie);

    expect((await mine(laptop.auth)).body.error.code).toBe('SESSION_REVOKED');
    const renewed = await request(app).post('/api/auth/refresh').set('Cookie', laptop.cookie);
    expect(renewed.status).toBe(200);
    expect((await mine(bearer(renewed.body.accessToken))).status).toBe(200);
    // El dispositivo que cerró sesión no puede renovar.
    expect((await request(app).post('/api/auth/refresh').set('Cookie', phone.cookie)).status).toBe(401);
  });

  it('cerrar sesión sin cookie, o con una ya revocada, no toca la versión de nadie', async () => {
    const ana = await signUp();
    await request(app).post('/api/auth/logout');
    await request(app).post('/api/auth/logout').set('Cookie', 'tl_rt=inventado');
    expect((await mine(ana.auth)).status).toBe(200);

    await request(app).post('/api/auth/logout').set('Cookie', ana.cookie);
    await request(app).post('/api/auth/logout').set('Cookie', ana.cookie);
    expect((await User.findById(ana.id)).sessionVersion).toBe(1);
  });

  it('cambiar la contraseña invalida los access tokens anteriores; el nuevo sirve', async () => {
    const ana = await signUp();
    const other = await login(ana.email);
    const res = await request(app)
      .post('/api/auth/password')
      .set(ana.auth)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);

    for (const stale of [ana.auth, bearer(other.body.accessToken)]) {
      expect((await mine(stale)).body.error.code).toBe('SESSION_REVOKED');
    }
    expect((await mine(bearer(res.body.accessToken))).status).toBe(200);
    // Con el token viejo tampoco se puede volver a cambiar la contraseña.
    const retry = await request(app)
      .post('/api/auth/password')
      .set(ana.auth)
      .send({ currentPassword: NEW_PASSWORD, newPassword: PASSWORD });
    expect(retry.status).toBe(401);
  });

  it('elegir una contraseña nueva por email invalida los access tokens anteriores', async () => {
    const ana = await signUp();
    await request(app).post('/api/auth/password/forgot').send({ email: ana.email });
    await app.locals.background.idle();
    const mail = app.locals.mailer.inbox.findLast((m) => m.to === ana.email && m.subject.includes('contraseña nueva'));
    const reset = await request(app).post('/api/auth/password/reset').send({ token: tokenIn(mail), password: NEW_PASSWORD });
    expect(reset.status).toBe(204);

    expect((await mine(ana.auth)).body.error.code).toBe('SESSION_REVOKED');
    const fresh = await login(ana.email, NEW_PASSWORD);
    expect((await mine(bearer(fresh.body.accessToken))).status).toBe(200);
  });

  it('cambiar el rol de una cuenta le corta el access token en el acto', async () => {
    const admin = await createUser({ role: 'admin' });
    const ana = await signUp();
    const change = await request(app).patch(`/api/admin/users/${ana.id}/role`).set(admin.auth).send({ role: 'owner' });
    expect(change.status).toBe(200);

    expect((await mine(ana.auth)).body.error.code).toBe('SESSION_REVOKED');
    expect((await request(app).get('/api/businesses/mine').set(ana.auth)).status).toBe(401);
    const fresh = await login(ana.email);
    expect((await request(app).get('/api/businesses/mine').set(bearer(fresh.body.accessToken))).status).toBe(200);
  });

  it('el rol sale de la base, no del token', async () => {
    const owner = await createUser({ role: 'owner' });
    // Baja de rol hecha por fuera de la app (sin subir la versión): el token todavía dice "owner".
    await User.updateOne({ _id: owner.id }, { $set: { role: 'customer' } });
    const res = await request(app).get('/api/businesses/mine').set(owner.auth);
    expect(res.status).toBe(403);
    expect((await mine(owner.auth)).status).toBe(200);
  });

  it('una cuenta borrada pierde el acceso en todas las rutas', async () => {
    const ana = await signUp();
    await User.deleteOne({ _id: ana.id });
    const res = await mine(ana.auth);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_SESSION');
  });

  it('un token emitido antes de que existiera la versión sigue sirviendo hasta el primer cierre', async () => {
    const ana = await signUp();
    // Cuenta y token como los de antes del cambio: sin el campo en la base ni en el token.
    await User.collection.updateOne({ email: ana.email }, { $unset: { sessionVersion: '' } });
    const legacy = jwt.sign({ role: 'customer' }, config.accessSecret, {
      subject: ana.id,
      expiresIn: 900,
      issuer: 'turnero-live',
      audience: 'turnero-api',
      algorithm: 'HS256',
    });
    expect(jwt.decode(legacy)).not.toHaveProperty('sv');
    expect((await mine(bearer(legacy))).status).toBe(200);

    await request(app).post('/api/auth/logout').set('Cookie', ana.cookie);
    expect((await mine(bearer(legacy))).body.error.code).toBe('SESSION_REVOKED');
    expect((await User.findById(ana.id)).sessionVersion).toBe(1);
  });

  it('un token con una versión que la cuenta todavía no alcanzó tampoco sirve', async () => {
    const ana = await signUp();
    const future = jwt.sign({ role: 'customer', sv: 7 }, config.accessSecret, {
      subject: ana.id,
      expiresIn: 900,
      issuer: 'turnero-live',
      audience: 'turnero-api',
      algorithm: 'HS256',
    });
    expect((await mine(bearer(future))).body.error.code).toBe('SESSION_REVOKED');
  });

  it('las cuentas guardadas antes del cambio valen como versión 0 al ingresar y al cambiar la contraseña', async () => {
    const ana = await signUp();
    await User.collection.updateOne({ email: ana.email }, { $unset: { sessionVersion: '' } });
    const fresh = await login(ana.email);
    expect(jwt.decode(fresh.body.accessToken).sv).toBe(0);
    expect(jwt.decode(createTokenService(config).signAccess({ _id: ana.id, role: 'customer' })).sv).toBe(0);

    const res = await request(app)
      .post('/api/auth/password')
      .set(bearer(fresh.body.accessToken))
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(jwt.decode(res.body.accessToken).sv).toBe(1);
    expect((await mine(bearer(res.body.accessToken))).status).toBe(200);
  });

  it('el access token lleva la versión y no datos personales', async () => {
    const ana = await signUp();
    const payload = jwt.decode(ana.token);
    expect(payload).toMatchObject({ sub: ana.id, role: 'customer', sv: 0 });
    expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'role', 'sub', 'sv']);
  });
});
