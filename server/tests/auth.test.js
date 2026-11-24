import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { RefreshToken } from '../src/models/RefreshToken.js';
import { User } from '../src/models/User.js';
import { hashToken } from '../src/services/tokens.js';
import { PASSWORD, createUser, testConfig, useDb } from './helpers.js';

useDb();

const config = testConfig();
const app = createApp({ config });
const person = { name: 'Ana Ruiz', email: 'ana@test.dev', password: PASSWORD };

const cookieOf = (res) => res.headers['set-cookie']?.find((c) => c.startsWith('tl_rt='));
const tokenOf = (res) => cookieOf(res).split(';')[0];
const register = (body = person) => request(app).post('/api/auth/register').send(body);

describe('registro', () => {
  it('crea la cuenta, devuelve access token y deja el refresh en una cookie blindada', async () => {
    const res = await register();
    expect(res.status).toBe(201);
    expect(res.body.user).toEqual({
      id: expect.any(String),
      name: 'Ana Ruiz',
      email: 'ana@test.dev',
      role: 'customer',
      emailVerified: false,
    });
    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(res.body).not.toHaveProperty('refreshToken');
    expect(res.headers['cache-control']).toBe('no-store');

    const cookie = cookieOf(res);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/auth/);
  });

  it('guarda la contraseña y el refresh token hasheados', async () => {
    const res = await register();
    const user = await User.findOne({ email: person.email }).select('+passwordHash');
    expect(user.passwordHash).not.toContain(PASSWORD);
    expect(user.passwordHash).toMatch(/^scrypt\$10\$/);

    const raw = tokenOf(res).slice('tl_rt='.length);
    const stored = await RefreshToken.find();
    expect(stored).toHaveLength(1);
    expect(stored[0].tokenHash).toBe(hashToken(raw));
    expect(stored[0].tokenHash).not.toBe(raw);
  });

  it('normaliza el email y rechaza duplicados', async () => {
    await register({ ...person, email: '  ANA@Test.Dev ' });
    const res = await register();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('permite registrarse como negocio pero nunca como admin', async () => {
    const owner = await register({ ...person, role: 'owner' });
    expect(owner.body.user.role).toBe('owner');
    const admin = await register({ ...person, email: 'otra@test.dev', role: 'admin' });
    expect(admin.status).toBe(400);
  });

  it.each([
    ['email inválido', { email: 'no-es-email' }],
    ['contraseña corta', { password: 'corta' }],
    ['contraseña de más de 128 caracteres', { password: 'x'.repeat(129) }],
    ['nombre vacío', { name: ' ' }],
    ['campo desconocido', { isAdmin: true }],
    ['email como objeto', { email: { $gt: '' } }],
  ])('rechaza %s', async (_label, patch) => {
    const res = await register({ ...person, ...patch });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details[0].field).toMatch(/^body/);
  });
});

describe('login', () => {
  it('entra con credenciales correctas', async () => {
    await register();
    const res = await request(app).post('/api/auth/login').send({ email: 'ANA@test.dev', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('ana@test.dev');
    expect(cookieOf(res)).toBeDefined();
  });

  it('responde igual si falla la contraseña o no existe la cuenta', async () => {
    await register();
    const wrong = await request(app).post('/api/auth/login').send({ email: person.email, password: 'otra-clave-123' });
    const missing = await request(app).post('/api/auth/login').send({ email: 'nadie@test.dev', password: PASSWORD });
    expect(wrong.status).toBe(401);
    expect(missing.status).toBe(401);
    expect(wrong.body).toEqual(missing.body);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('no acepta operadores de MongoDB en lugar de strings', async () => {
    await register();
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: { $ne: null }, password: { $ne: null } });
    expect(res.status).toBe(400);
  });
});

describe('refresh con rotación', () => {
  it('entrega un token nuevo e invalida el anterior', async () => {
    const first = await register();
    const second = await request(app).post('/api/auth/refresh').set('Cookie', tokenOf(first));
    expect(second.status).toBe(200);
    expect(second.body.user.email).toBe(person.email);
    expect(tokenOf(second)).not.toBe(tokenOf(first));

    const third = await request(app).post('/api/auth/refresh').set('Cookie', tokenOf(second));
    expect(third.status).toBe(200);
  });

  it('si se reusa un token ya canjeado, cierra toda la familia de sesiones', async () => {
    const first = await register();
    const second = await request(app).post('/api/auth/refresh').set('Cookie', tokenOf(first));

    const replay = await request(app).post('/api/auth/refresh').set('Cookie', tokenOf(first));
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('TOKEN_REUSED');
    expect(cookieOf(replay)).toMatch(/tl_rt=;/);

    // El token legítimo más nuevo también murió: quien lo robó no conserva acceso.
    const legit = await request(app).post('/api/auth/refresh').set('Cookie', tokenOf(second));
    expect(legit.status).toBe(401);
    expect(await RefreshToken.countDocuments({ revokedAt: null })).toBe(0);
  });

  it('dos canjes simultáneos del mismo token: solo uno obtiene sesión', async () => {
    const first = await register();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => request(app).post('/api/auth/refresh').set('Cookie', tokenOf(first))),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 401)).toHaveLength(9);
  });

  it('rechaza cookie ausente, desconocida o vencida', async () => {
    const none = await request(app).post('/api/auth/refresh');
    expect(none.status).toBe(401);
    expect(none.body.error.code).toBe('NO_SESSION');

    const unknown = await request(app).post('/api/auth/refresh').set('Cookie', 'tl_rt=inventado');
    expect(unknown.body.error.code).toBe('INVALID_SESSION');

    const first = await register();
    await RefreshToken.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = await request(app).post('/api/auth/refresh').set('Cookie', tokenOf(first));
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe('INVALID_SESSION');
  });

  it('rechaza el refresh si la cuenta ya no existe', async () => {
    const first = await register();
    await User.deleteMany({});
    const res = await request(app).post('/api/auth/refresh').set('Cookie', tokenOf(first));
    expect(res.status).toBe(401);
  });
});

describe('logout', () => {
  it('revoca el refresh token y borra la cookie', async () => {
    const first = await register();
    const out = await request(app).post('/api/auth/logout').set('Cookie', tokenOf(first));
    expect(out.status).toBe(204);
    expect(cookieOf(out)).toMatch(/tl_rt=;/);

    const after = await request(app).post('/api/auth/refresh').set('Cookie', tokenOf(first));
    expect(after.status).toBe(401);
  });

  it('no falla sin sesión', async () => {
    expect((await request(app).post('/api/auth/logout')).status).toBe(204);
  });
});

describe('access token', () => {
  it('/me devuelve la cuenta con un token válido', async () => {
    const { body } = await register();
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${body.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(person.email);
    expect(res.body.user).not.toHaveProperty('passwordHash');
  });

  it('/me rechaza si la cuenta fue borrada', async () => {
    const { body } = await register();
    await User.deleteMany({});
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${body.accessToken}`);
    expect(res.status).toBe(401);
  });

  it.each([
    ['sin header', undefined],
    ['esquema incorrecto', 'Basic abc'],
    ['token basura', 'Bearer abc.def.ghi'],
    ['con partes de más', 'Bearer a b'],
  ])('rechaza %s', async (_label, header) => {
    const req = request(app).get('/api/auth/me');
    if (header) req.set('Authorization', header);
    expect((await req).status).toBe(401);
  });

  it('rechaza tokens vencidos, firmados con otra clave, sin firma o de otro emisor', async () => {
    const { user } = await createUser();
    const base = { subject: user.id, issuer: 'turnero-live', audience: 'turnero-api' };
    const me = (token) => request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);

    const expired = await me(jwt.sign({ role: 'admin' }, config.accessSecret, { ...base, expiresIn: -10 }));
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe('TOKEN_EXPIRED');

    const forged = await me(jwt.sign({ role: 'admin' }, 'x'.repeat(40), { ...base, expiresIn: 60 }));
    expect(forged.body.error.code).toBe('INVALID_TOKEN');

    const unsigned = await me(jwt.sign({ role: 'admin' }, '', { ...base, algorithm: 'none' }));
    expect(unsigned.status).toBe(401);

    const otherIssuer = await me(jwt.sign({ role: 'admin' }, config.accessSecret, { ...base, issuer: 'otro' }));
    expect(otherIssuer.status).toBe(401);
  });
});

describe('rate limiting', () => {
  it('bloquea el login después de varios intentos fallidos y avisa cuándo reintentar', async () => {
    const limited = createApp({ config: testConfig({ RATE_LIMIT_LOGIN_MAX: '3' }) });
    const attempt = () =>
      request(limited).post('/api/auth/login').send({ email: 'nadie@test.dev', password: 'incorrecta-123' });

    for (let i = 0; i < 3; i += 1) expect((await attempt()).status).toBe(401);
    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(blocked.headers['ratelimit']).toBeDefined();
  });

  it('limita el registro y el total de pedidos por IP', async () => {
    const limited = createApp({ config: testConfig({ RATE_LIMIT_REGISTER_MAX: '1', RATE_LIMIT_GLOBAL_MAX: '4' }) });
    const signup = (email) => request(limited).post('/api/auth/register').send({ ...person, email });
    expect((await signup('a@test.dev')).status).toBe(201);
    expect((await signup('b@test.dev')).status).toBe(429);

    await request(limited).get('/api/businesses');
    await request(limited).get('/api/businesses');
    expect((await request(limited).get('/api/businesses')).status).toBe(429);
    // El health check queda fuera del límite.
    expect((await request(limited).get('/api/health')).status).toBe(200);
  });
});
