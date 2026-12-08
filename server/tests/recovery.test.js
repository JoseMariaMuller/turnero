/** Recuperación de contraseña, verificación de email, envío de mails y su abuso. */
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createBackground } from '../src/lib/background.js';
import { createMailer } from '../src/mail/mailer.js';
import { resetEmail, verifyEmail } from '../src/mail/templates.js';
import { EmailToken } from '../src/models/EmailToken.js';
import { RefreshToken } from '../src/models/RefreshToken.js';
import { User } from '../src/models/User.js';
import { hashToken } from '../src/services/tokens.js';
import { PASSWORD, testConfig, useDb } from './helpers.js';

useDb();

const NEW_PASSWORD = 'clave-recuperada-789';
const silent = { info() {}, warn() {}, error() {} };
const cookieOf = (res) => res.headers['set-cookie']?.find((c) => c.startsWith('tl_rt='))?.split(';')[0];
const tokenIn = (mail) => mail.text.match(/token=([\w-]+)/)[1];

/** Una app con su propia bandeja en memoria. `settle()` espera a que salgan los mails pendientes. */
function setup(overrides = {}, extra = {}) {
  const config = testConfig(overrides);
  const app = createApp({ config, logger: silent, ...extra });
  const { mailer, background } = app.locals;
  const api = {
    app,
    config,
    inbox: mailer.inbox,
    settle: () => background.idle(),
    async register(email = 'ana@test.dev', name = 'Ana') {
      const res = await request(app).post('/api/auth/register').send({ name, email, password: PASSWORD });
      await background.idle();
      return { id: res.body.user.id, email, auth: { Authorization: `Bearer ${res.body.accessToken}` }, cookie: cookieOf(res) };
    },
    async forgot(email) {
      const res = await request(app).post('/api/auth/password/forgot').send({ email });
      await background.idle();
      return res;
    },
    reset: (token, password = NEW_PASSWORD) => request(app).post('/api/auth/password/reset').send({ token, password }),
    verify: (token) => request(app).post('/api/auth/email/verify').send({ token }),
    login: (email, password) => request(app).post('/api/auth/login').send({ email, password }),
    mailsTo: (email, subject) => mailer.inbox.filter((m) => m.to === email && m.subject.includes(subject)),
  };
  return api;
}

describe('pedir el link de recuperación', () => {
  it('manda un link de un solo uso y guarda solo su hash', async () => {
    const t = setup();
    const ana = await t.register();

    const res = await t.forgot(ana.email);
    expect(res.status).toBe(202);
    const [mail] = t.mailsTo(ana.email, 'contraseña nueva');
    expect(mail.text).toContain('Hola, Ana:');
    expect(mail.text).toMatch(/http:\/\/127\.0\.0\.1:\d+\/restablecer\?token=[\w-]{43}\n/);
    expect(mail.text).toContain('vence en 30 minutos');

    const raw = tokenIn(mail);
    const stored = await EmailToken.findOne({ user: ana.id, purpose: 'reset' }).lean();
    expect(stored.tokenHash).toBe(hashToken(raw));
    expect(JSON.stringify(stored)).not.toContain(raw);
    expect(stored.usedAt).toBeNull();
    expect(stored.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 60_000);
    expect(stored.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(30 * 60_000);
  });

  it('responde exactamente igual si el email no es de ninguna cuenta, y no manda nada', async () => {
    const t = setup();
    const ana = await t.register();
    const known = await t.forgot(ana.email);
    const unknown = await t.forgot('nadie@test.dev');

    expect(unknown.status).toBe(known.status);
    expect(unknown.body).toEqual(known.body);
    expect(unknown.body.message).toMatch(/^Si hay una cuenta con ese email/);
    expect(t.mailsTo('nadie@test.dev', '')).toEqual([]);
    expect(await EmailToken.countDocuments({ purpose: 'reset' })).toBe(1);
  });

  it('normaliza el email y valida el cuerpo', async () => {
    const t = setup();
    const ana = await t.register();
    expect((await t.forgot('  ANA@Test.dev ')).status).toBe(202);
    expect(t.mailsTo(ana.email, 'contraseña nueva')).toHaveLength(1);

    const post = (body) => request(t.app).post('/api/auth/password/forgot').send(body);
    expect((await post({ email: 'no-es-email' })).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect((await post({ email: { $ne: null } })).status).toBe(400);
    expect((await post({ email: ana.email, role: 'admin' })).status).toBe(400);
  });

  it('en producción el link usa el origen público y no la cabecera Host del pedido', async () => {
    const t = setup({ PUBLIC_ORIGIN: 'https://turnos.ejemplo.com' });
    const ana = await t.register();
    await request(t.app)
      .post('/api/auth/password/forgot')
      .set('Host', 'sitio-malo.example')
      .set('Origin', 'https://turnos.ejemplo.com')
      .send({ email: ana.email });
    await t.settle();
    const [mail] = t.mailsTo(ana.email, 'contraseña nueva');
    expect(mail.text).toContain('https://turnos.ejemplo.com/restablecer?token=');
    expect(mail.text).not.toContain('sitio-malo');
  });

  it('pedir otro link anula el anterior', async () => {
    const t = setup();
    const ana = await t.register();
    await t.forgot(ana.email);
    await t.forgot(ana.email);
    const [first, second] = t.mailsTo(ana.email, 'contraseña nueva').map(tokenIn);
    expect(first).not.toBe(second);
    expect(await EmailToken.countDocuments({ user: ana.id, purpose: 'reset' })).toBe(1);

    expect((await t.reset(first)).status).toBe(400);
    expect((await t.reset(second)).status).toBe(204);
  });

  it('si el servidor de correo falla, la respuesta no cambia y el error queda registrado', async () => {
    const config = testConfig();
    const logger = { ...silent, error: vi.fn() };
    const mailer = { transport: 'smtp', enabled: true, inbox: [], send: vi.fn().mockRejectedValue(new Error('SMTP caído')) };
    const app = createApp({ config, logger, mailer });
    await request(app).post('/api/auth/register').send({ name: 'Ana', email: 'ana@test.dev', password: PASSWORD });

    const res = await request(app).post('/api/auth/password/forgot').send({ email: 'ana@test.dev' });
    await app.locals.background.idle();
    expect(res.status).toBe(202);
    expect(mailer.send).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith('background_failed', { task: 'reset_email', error: 'SMTP caído' });
    // Con SMTP no existe la bandeja de desarrollo.
    expect((await request(app).get('/api/dev/mailbox')).status).toBe(404);
  });

  it('sin envío de emails configurado lo dice, en vez de prometer un mail que no sale', async () => {
    const t = setup({ MAIL_TRANSPORT: 'none' });
    const ana = await t.register();
    expect(ana.id).toBeTruthy();

    const res = await t.forgot(ana.email);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('MAIL_UNAVAILABLE');
    // No depende de que la cuenta exista.
    expect((await t.forgot('nadie@test.dev')).body).toEqual(res.body);

    const resend = await request(t.app).post('/api/auth/email/verification').set(ana.auth).send({});
    expect(resend.status).toBe(503);
    expect(await EmailToken.countDocuments({ purpose: 'reset' })).toBe(0);
  });
});

describe('elegir la contraseña nueva', () => {
  it('cambia la contraseña, cierra todas las sesiones y deja el email verificado', async () => {
    const t = setup();
    const ana = await t.register();
    const otherDevice = await t.login(ana.email, PASSWORD);
    await t.forgot(ana.email);
    const token = tokenIn(t.mailsTo(ana.email, 'contraseña nueva')[0]);

    const res = await t.reset(token);
    expect(res.status).toBe(204);
    expect(res.headers['set-cookie']?.[0]).toMatch(/^tl_rt=;/);

    expect((await t.login(ana.email, PASSWORD)).status).toBe(401);
    const login = await t.login(ana.email, NEW_PASSWORD);
    expect(login.status).toBe(200);
    expect(login.body.user.emailVerified).toBe(true);
    for (const old of [ana.cookie, cookieOf(otherDevice)]) {
      expect((await request(t.app).post('/api/auth/refresh').set('Cookie', old)).status).toBe(401);
    }
    const stored = await User.findById(ana.id).select('+passwordHash');
    expect(stored.passwordHash).toMatch(/^scrypt\$/);
    expect(stored.passwordHash).not.toContain(NEW_PASSWORD);
  });

  it('el link no sirve dos veces', async () => {
    const t = setup();
    const ana = await t.register();
    await t.forgot(ana.email);
    const token = tokenIn(t.mailsTo(ana.email, 'contraseña nueva')[0]);

    expect((await t.reset(token)).status).toBe(204);
    const again = await t.reset(token, 'otra-clave-distinta-000');
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('INVALID_LINK');
    expect((await t.login(ana.email, NEW_PASSWORD)).status).toBe(200);
    expect((await t.login(ana.email, 'otra-clave-distinta-000')).status).toBe(401);
    expect((await EmailToken.findOne({ user: ana.id, purpose: 'reset' })).usedAt).toBeInstanceOf(Date);
  });

  it('dos usos simultáneos del mismo link: solo uno cambia la contraseña', async () => {
    const t = setup();
    const ana = await t.register();
    await t.forgot(ana.email);
    const token = tokenIn(t.mailsTo(ana.email, 'contraseña nueva')[0]);

    const results = await Promise.all([
      t.reset(token, 'clave-del-primero-111'),
      t.reset(token, 'clave-del-segundo-222'),
      t.reset(token, 'clave-del-tercero-333'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 400, 400]);
    const winner = ['clave-del-primero-111', 'clave-del-segundo-222', 'clave-del-tercero-333'][
      results.findIndex((r) => r.status === 204)
    ];
    expect((await t.login(ana.email, winner)).status).toBe(200);
  });

  it('un link vencido responde igual que uno inventado o uno usado', async () => {
    let now = new Date();
    const t = setup({}, { clock: () => now });
    const ana = await t.register();
    await t.forgot(ana.email);
    const token = tokenIn(t.mailsTo(ana.email, 'contraseña nueva')[0]);

    // Un minuto antes de vencer todavía se rechaza la contraseña inválida sin gastar el link...
    now = new Date(now.getTime() + 29 * 60_000);
    expect((await t.reset(token, 'corta')).status).toBe(400);
    expect((await EmailToken.findOne({ user: ana.id })).usedAt).toBeNull();
    // ...y pasada la media hora ya no sirve.
    now = new Date(now.getTime() + 2 * 60_000);
    const expired = await t.reset(token);
    const unknown = await t.reset('a'.repeat(43));
    expect(expired.status).toBe(400);
    expect(expired.body).toEqual(unknown.body);
    expect(expired.body.error.message).toBe('Este link no sirve o ya venció. Pedí uno nuevo');
    expect((await t.login(ana.email, PASSWORD)).status).toBe(200);
  });

  it('valida el token y la contraseña antes de tocar la base', async () => {
    const t = setup();
    const post = (body) => request(t.app).post('/api/auth/password/reset').send(body);
    const good = 'b'.repeat(43);
    for (const body of [
      { token: good },
      { token: good, password: 'corta' },
      { token: good, password: 'x'.repeat(129) },
      { token: 'corto', password: NEW_PASSWORD },
      { token: `${good}/../x`, password: NEW_PASSWORD },
      { token: 'c'.repeat(129), password: NEW_PASSWORD },
      { token: { $ne: null }, password: NEW_PASSWORD },
      { token: good, password: NEW_PASSWORD, role: 'admin' },
    ]) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('un link de verificación no sirve para cambiar la contraseña, ni al revés', async () => {
    const t = setup();
    const ana = await t.register();
    await t.forgot(ana.email);
    const verifyToken = tokenIn(t.mailsTo(ana.email, 'Confirmá tu email')[0]);
    const resetToken = tokenIn(t.mailsTo(ana.email, 'contraseña nueva')[0]);

    expect((await t.reset(verifyToken)).status).toBe(400);
    expect((await t.verify(resetToken)).status).toBe(400);
    // Ninguno de los dos se gastó por el intento cruzado.
    expect((await t.verify(verifyToken)).status).toBe(204);
    expect((await t.reset(resetToken)).status).toBe(204);
  });

  it('si la cuenta se borró después de pedir el link, el link ya no sirve', async () => {
    const t = setup();
    const ana = await t.register();
    await t.forgot(ana.email);
    const token = tokenIn(t.mailsTo(ana.email, 'contraseña nueva')[0]);

    // Borrar la cuenta desde la app se lleva también los links pendientes.
    const gone = await request(t.app).delete('/api/auth/me').set(ana.auth).send({ password: PASSWORD });
    expect(gone.status).toBe(204);
    expect(await EmailToken.countDocuments()).toBe(0);
    expect((await t.reset(token)).body.error.code).toBe('INVALID_LINK');

    // Y si la cuenta desaparece por fuera (un borrado directo en la base), tampoco.
    const leo = await t.register('leo@test.dev', 'Leo');
    await t.forgot(leo.email);
    const orphan = tokenIn(t.mailsTo(leo.email, 'contraseña nueva')[0]);
    const orphanVerify = tokenIn(t.mailsTo(leo.email, 'Confirmá tu email')[0]);
    await User.deleteOne({ _id: leo.id });
    expect((await t.reset(orphan)).body.error.code).toBe('INVALID_LINK');
    expect((await t.verify(orphanVerify)).body.error.code).toBe('INVALID_LINK');
  });
});

describe('abuso de la recuperación', () => {
  it('limita los pedidos de link por IP', async () => {
    const t = setup({ RATE_LIMIT_RECOVERY_MAX: '3' });
    const statuses = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await t.forgot(`persona${i}@test.dev`)).status);
    expect(statuses).toEqual([202, 202, 202, 429, 429]);
    const blocked = await t.forgot('otra@test.dev');
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('limita los mails a un mismo destinatario, exista o no la cuenta, sin frenar a los demás', async () => {
    const t = setup({ RATE_LIMIT_RECOVERY_ACCOUNT_MAX: '2' });
    const ana = await t.register();

    const toAna = [];
    // Variantes del mismo email cuentan como el mismo destinatario.
    for (const email of [ana.email, 'ANA@test.dev', ' ana@test.dev ']) toAna.push((await t.forgot(email)).status);
    expect(toAna).toEqual([202, 202, 429]);
    expect(t.mailsTo(ana.email, 'contraseña nueva')).toHaveLength(2);

    const toNobody = [];
    for (let i = 0; i < 3; i += 1) toNobody.push((await t.forgot('nadie@test.dev')).status);
    // El límite no distingue cuentas reales de inventadas: tampoco sirve para averiguar cuáles existen.
    expect(toNobody).toEqual(toAna);

    expect((await t.forgot('leo@test.dev')).status).toBe(202);
  });

  it('limita los intentos de adivinar un link', async () => {
    const t = setup({ RATE_LIMIT_LOGIN_MAX: '3' });
    const statuses = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await t.reset(String(i).repeat(43))).status);
    expect(statuses).toEqual([400, 400, 400, 429, 429]);
    // El mismo cupo cubre los links de verificación.
    expect((await t.verify('z'.repeat(43))).status).toBe(429);
  });

  it('limita los reenvíos de verificación por cuenta', async () => {
    const t = setup({ RATE_LIMIT_RECOVERY_ACCOUNT_MAX: '2' });
    const ana = await t.register();
    const leo = await t.register('leo@test.dev', 'Leo');
    const resend = (who) => request(t.app).post('/api/auth/email/verification').set(who.auth).send({});
    expect([(await resend(ana)).status, (await resend(ana)).status, (await resend(ana)).status]).toEqual([202, 202, 429]);
    expect((await resend(leo)).status).toBe(202);
  });
});

describe('verificación de email', () => {
  it('al registrarse llega un link; abrirlo deja el email verificado', async () => {
    const t = setup();
    const ana = await t.register();
    const me = () => request(t.app).get('/api/auth/me').set(ana.auth);
    expect((await me()).body.user.emailVerified).toBe(false);

    const [mail] = t.mailsTo(ana.email, 'Confirmá tu email');
    expect(mail.text).toMatch(/\/verificar-email\?token=[\w-]{43}\n/);
    expect(mail.text).toContain('vence en 2 días');
    const token = tokenIn(mail);
    expect((await EmailToken.findOne({ user: ana.id, purpose: 'verify' })).tokenHash).toBe(hashToken(token));

    expect((await t.verify(token)).status).toBe(204);
    expect((await me()).body.user.emailVerified).toBe(true);
    // No cierra sesiones: verificar no es una acción de seguridad sobre la cuenta.
    expect(await RefreshToken.countDocuments({ user: ana.id, revokedAt: null })).toBe(1);

    const again = await t.verify(token);
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('INVALID_LINK');
  });

  it('el link vence', async () => {
    let now = new Date();
    const t = setup({ VERIFY_TOKEN_TTL_HOURS: '1' }, { clock: () => now });
    const ana = await t.register();
    const token = tokenIn(t.mailsTo(ana.email, 'Confirmá tu email')[0]);
    now = new Date(now.getTime() + 61 * 60_000);
    expect((await t.verify(token)).status).toBe(400);
    expect((await User.findById(ana.id)).emailVerified).toBe(false);
  });

  it('se puede pedir otro link con sesión; el anterior deja de servir', async () => {
    const t = setup();
    const ana = await t.register();
    const first = tokenIn(t.mailsTo(ana.email, 'Confirmá tu email')[0]);

    const res = await request(t.app).post('/api/auth/email/verification').set(ana.auth).send({});
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ sent: true });
    const second = tokenIn(t.mailsTo(ana.email, 'Confirmá tu email')[1]);

    expect((await t.verify(first)).status).toBe(400);
    expect((await t.verify(second)).status).toBe(204);

    // Ya verificado, no se manda nada más.
    const after = await request(t.app).post('/api/auth/email/verification').set(ana.auth).send({});
    expect(after.body).toEqual({ sent: false });
    expect(t.mailsTo(ana.email, 'Confirmá tu email')).toHaveLength(2);
  });

  it('reenviar exige sesión y no acepta campos', async () => {
    const t = setup();
    const ana = await t.register();
    expect((await request(t.app).post('/api/auth/email/verification').send({})).status).toBe(401);
    const extra = await request(t.app).post('/api/auth/email/verification').set(ana.auth).send({ email: 'otro@test.dev' });
    expect(extra.status).toBe(400);
    expect((await t.verify('corto')).status).toBe(400);
  });

  it('el registro no espera al envío ni falla si el mail no sale', async () => {
    const mailer = { transport: 'smtp', enabled: true, inbox: [], send: vi.fn().mockRejectedValue(new Error('sin red')) };
    const logger = { ...silent, error: vi.fn() };
    const app = createApp({ config: testConfig(), logger, mailer });
    const res = await request(app).post('/api/auth/register').send({ name: 'Ana', email: 'ana@test.dev', password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.body.user.emailVerified).toBe(false);
    await app.locals.background.idle();
    expect(logger.error).toHaveBeenCalledWith('background_failed', { task: 'verification_email', error: 'sin red' });
  });
});

describe('bandeja de desarrollo', () => {
  it('muestra los mails, del más nuevo al más viejo, y filtra por destinatario', async () => {
    const t = setup();
    await t.register('ana@test.dev', 'Ana');
    await t.register('leo@test.dev', 'Leo');
    await t.forgot('ana@test.dev');

    const all = await request(t.app).get('/api/dev/mailbox');
    expect(all.status).toBe(200);
    expect(all.body.messages.map((m) => m.to)).toEqual(['ana@test.dev', 'leo@test.dev', 'ana@test.dev']);
    expect(all.body.messages[0].subject).toContain('contraseña nueva');
    expect(Date.parse(all.body.messages[0].sentAt)).not.toBeNaN();

    const onlyLeo = await request(t.app).get('/api/dev/mailbox?to=LEO@test.dev');
    expect(onlyLeo.body.messages).toHaveLength(1);
    expect((await request(t.app).get('/api/dev/mailbox?to[$ne]=x')).status).toBe(400);
    expect((await request(t.app).get('/api/dev/mailbox?limit=1')).status).toBe(400);
  });

  it('no existe con ningún otro transporte', async () => {
    for (const transport of ['console', 'none']) {
      const { app } = setup({ MAIL_TRANSPORT: transport });
      expect((await request(app).get('/api/dev/mailbox')).status).toBe(404);
    }
  });
});

describe('transportes de email', () => {
  const message = { to: 'ana@test.dev', subject: 'Asunto', text: 'Cuerpo' };
  const mailerFor = (env, extra = {}) => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    return { logger, mailer: createMailer({ config: loadConfig(env), logger, ...extra }) };
  };

  it('console: escribe el mail en el log, para leer el link en la terminal', async () => {
    const { mailer, logger } = mailerFor({});
    expect(mailer.transport).toBe('console');
    await mailer.send({ ...message, extra: 'no se filtra al log' });
    expect(logger.info).toHaveBeenCalledWith('mail', message);
    expect(mailer.inbox).toEqual([]);
  });

  it('memory: guarda los últimos 200', async () => {
    const { mailer } = mailerFor({ MAIL_TRANSPORT: 'memory' });
    for (let i = 0; i < 205; i += 1) await mailer.send({ ...message, subject: `Mail ${i}` });
    expect(mailer.inbox).toHaveLength(200);
    expect(mailer.inbox[0].subject).toBe('Mail 5');
    expect(mailer.inbox.at(-1)).toMatchObject({ to: 'ana@test.dev', subject: 'Mail 204', text: 'Cuerpo' });
  });

  it('smtp: se conecta una sola vez con los datos de las variables de entorno', async () => {
    const sendMail = vi.fn().mockResolvedValue({});
    const createSmtp = vi.fn(() => ({ sendMail }));
    const { mailer } = mailerFor(
      {
        SMTP_HOST: 'smtp.ejemplo.com',
        SMTP_PORT: '465',
        SMTP_USER: 'usuario',
        SMTP_PASS: 'clave-smtp',
        MAIL_FROM: 'Turnos <turnos@ejemplo.com>',
      },
      { createSmtp },
    );
    expect(mailer.transport).toBe('smtp');
    expect(mailer.enabled).toBe(true);
    expect(createSmtp).not.toHaveBeenCalled();

    await mailer.send(message);
    await mailer.send(message);
    expect(createSmtp).toHaveBeenCalledTimes(1);
    expect(createSmtp).toHaveBeenCalledWith({
      host: 'smtp.ejemplo.com',
      port: 465,
      secure: true,
      auth: { user: 'usuario', pass: 'clave-smtp' },
    });
    expect(sendMail).toHaveBeenLastCalledWith({ from: 'Turnos <turnos@ejemplo.com>', ...message });
  });

  it('smtp sin usuario: no manda credenciales, y con 587 usa STARTTLS', async () => {
    const createSmtp = vi.fn(() => ({ sendMail: vi.fn().mockResolvedValue({}) }));
    const { mailer } = mailerFor({ SMTP_HOST: 'localhost' }, { createSmtp });
    await mailer.send(message);
    expect(createSmtp).toHaveBeenCalledWith({ host: 'localhost', port: 587, secure: false });
  });

  it('smtp: usa nodemailer de verdad si no se le inyecta otra cosa', async () => {
    // Puerto 1 de la propia máquina: nadie escucha, así que falla al conectar sin salir a la red.
    const { mailer } = mailerFor({ SMTP_HOST: '127.0.0.1', SMTP_PORT: '1' });
    await expect(mailer.send(message)).rejects.toThrow();
  });

  it('none: no manda ni registra a quién iba', async () => {
    const { mailer, logger } = mailerFor({ MAIL_TRANSPORT: 'none' });
    expect(mailer.enabled).toBe(false);
    await mailer.send(message);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('ana@test.dev');
  });
});

describe('configuración de email', () => {
  const prod = {
    NODE_ENV: 'production',
    JWT_ACCESS_SECRET: 'secreto-de-test-con-mas-de-32-caracteres-ok',
    MONGODB_URI: 'mongodb://x',
    PUBLIC_ORIGIN: 'https://turnos.ejemplo.com',
  };

  it('elige el transporte según el entorno', () => {
    expect(loadConfig({}).mail).toMatchObject({ transport: 'console', smtp: null });
    expect(loadConfig({ SMTP_HOST: 'smtp.ejemplo.com' }).mail.transport).toBe('smtp');
    expect(loadConfig({ SMTP_HOST: 'smtp.ejemplo.com', MAIL_TRANSPORT: 'memory' }).mail.transport).toBe('memory');
    // En producción, sin SMTP no se envía nada: los links nunca terminan en un log.
    expect(loadConfig(prod).mail.transport).toBe('none');
    expect(loadConfig({ ...prod, SMTP_HOST: 'smtp.ejemplo.com' }).mail.transport).toBe('smtp');
  });

  it('lee los vencimientos y el remitente', () => {
    const { mail } = loadConfig({ RESET_TOKEN_TTL_MINUTES: '10', VERIFY_TOKEN_TTL_HOURS: '24', SMTP_HOST: 'h', SMTP_SECURE: 'true' });
    expect(mail.resetTtlMs).toBe(10 * 60_000);
    expect(mail.verifyTtlMs).toBe(24 * 3_600_000);
    expect(mail.smtp).toEqual({ host: 'h', port: 587, secure: true, user: null, pass: null });
    expect(mail.from).toContain('Turnero Live');
  });

  it('rechaza combinaciones que no pueden funcionar o que son inseguras', () => {
    expect(() => loadConfig({ MAIL_TRANSPORT: 'smtp' })).toThrow(/SMTP_HOST/);
    expect(() => loadConfig({ SMTP_HOST: 'h', SMTP_USER: 'u' })).toThrow(/van juntos/);
    expect(() => loadConfig({ ...prod, MAIL_TRANSPORT: 'console' })).toThrow(/solo para desarrollo/);
    expect(() => loadConfig({ ...prod, MAIL_TRANSPORT: 'memory' })).toThrow(/solo para desarrollo/);
    expect(() => loadConfig({ MAIL_TRANSPORT: 'paloma' })).toThrow(/Configuración inválida/);
  });
});

describe('textos de los emails', () => {
  it('dicen cuánto dura el link en la unidad que corresponde', () => {
    const base = { name: 'Ana', link: 'https://x/y?token=abc' };
    expect(resetEmail({ ...base, ttlMinutes: 30 }).text).toContain('vence en 30 minutos');
    expect(resetEmail({ ...base, ttlMinutes: 180 }).text).toContain('vence en 3 horas');
    expect(verifyEmail({ ...base, ttlMinutes: 24 * 60 }).text).toContain('vence en 24 horas');
    expect(verifyEmail({ ...base, ttlMinutes: 7 * 24 * 60 }).text).toContain('vence en 7 días');
    for (const mail of [resetEmail({ ...base, ttlMinutes: 30 }), verifyEmail({ ...base, ttlMinutes: 60 })]) {
      expect(mail.subject).toContain('Turnero Live');
      expect(mail.text).toContain('Hola, Ana:');
      expect(mail.text).toContain(base.link);
    }
  });
});

describe('trabajo en segundo plano', () => {
  it('registra los errores sin propagarlos y deja esperar a que termine todo', async () => {
    const logger = { error: vi.fn() };
    const background = createBackground(logger);
    const done = [];
    background.run('lento', async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      // Una tarea puede encolar otra: idle() también la espera.
      background.run('encadenada', async () => done.push('encadenada'));
      done.push('lento');
    });
    background.run('roto', () => {
      throw new Error('falló');
    });
    background.run('raro', () => Promise.reject('texto suelto'));
    await background.idle();
    expect(done).toEqual(['lento', 'encadenada']);
    expect(logger.error).toHaveBeenCalledWith('background_failed', { task: 'roto', error: 'falló' });
    expect(logger.error).toHaveBeenCalledWith('background_failed', { task: 'raro', error: 'texto suelto' });
    await background.idle();
  });
});
