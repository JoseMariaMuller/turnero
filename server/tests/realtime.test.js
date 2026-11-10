import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createHub } from '../src/realtime/hub.js';
import { createBusiness, createUser, listen, slotAt, testConfig, useDb } from './helpers.js';

useDb();

let api;
const sockets = [];

beforeAll(async () => {
  api = await listen({ WS_MAX_PER_IP: '8' });
});
afterAll(async () => {
  await api.close();
});
afterEach(async () => {
  await Promise.all(sockets.splice(0).map((ws) => closeSocket(ws)));
});

function closeSocket(ws) {
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => {
    ws.once('close', resolve);
    ws.terminate();
  });
}

/** Cliente de prueba con cola de mensajes para esperar el siguiente sin perder ninguno. */
function connect(url = api.wsUrl, options = {}) {
  const ws = new WebSocket(url, options);
  sockets.push(ws);
  const queue = [];
  const waiters = [];
  ws.on('message', (data) => {
    const message = JSON.parse(data.toString());
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });
  const next = (ms = 3000) =>
    new Promise((resolve, reject) => {
      if (queue.length > 0) return resolve(queue.shift());
      const timer = setTimeout(() => reject(new Error('no llegó ningún mensaje')), ms);
      waiters.push((message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  const opened = new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.once('error', reject);
  });
  const say = (payload) => ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
  const closed = new Promise((resolve) => ws.once('close', (code) => resolve(code)));
  return { ws, next, opened, say, closed, queue };
}

async function subscriber(businessId) {
  const client = connect();
  await client.opened;
  client.say({ type: 'subscribe', businessId });
  expect(await client.next()).toEqual({ type: 'subscribed', businessId });
  return client;
}

const book = (user, businessId, startsAt) =>
  fetch(`${api.url}/api/bookings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...user.auth },
    body: JSON.stringify({ businessId, startsAt }),
  }).then(async (res) => ({ status: res.status, body: await res.json() }));

describe('avisos en tiempo real', () => {
  it('quien mira un negocio se entera al instante de una reserva y de su cancelación', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const ana = await createUser();
    const watcher = await subscriber(business.id);
    const startsAt = slotAt('10:30');

    const { body } = await book(ana, business.id, startsAt);
    const booked = await watcher.next();
    expect(booked).toEqual({
      type: 'slot.booked',
      businessId: business.id,
      startsAt,
      day: body.booking.day,
      time: '10:30',
    });
    // El aviso es público: no lleva datos de quien reservó.
    expect(JSON.stringify(booked)).not.toContain(ana.id);

    await fetch(`${api.url}/api/bookings/${body.booking.id}`, { method: 'DELETE', headers: ana.auth });
    expect(await watcher.next()).toMatchObject({ type: 'slot.released', startsAt });
  });

  it('en una carrera de 20, cada espectador recibe un único aviso de ocupado', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const watchers = await Promise.all([subscriber(business.id), subscriber(business.id), subscriber(business.id)]);
    const rivals = await Promise.all(Array.from({ length: 20 }, () => createUser()));

    const results = await Promise.all(rivals.map((user) => book(user, business.id, slotAt('16:00'))));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);

    for (const watcher of watchers) {
      expect((await watcher.next()).type).toBe('slot.booked');
      await expect(watcher.next(300)).rejects.toThrow();
    }
  });

  it('no avisa a quien mira otro negocio ni a quien se desuscribió', async () => {
    const owner = await createUser({ role: 'owner' });
    const business = await createBusiness(owner);
    const other = await createBusiness(owner);
    const elsewhere = await subscriber(other.id);
    const gone = await subscriber(business.id);
    gone.say({ type: 'unsubscribe', businessId: business.id });
    expect(await gone.next()).toEqual({ type: 'unsubscribed', businessId: business.id });

    await book(await createUser(), business.id, slotAt('09:00'));
    await expect(elsewhere.next(300)).rejects.toThrow();
    await expect(gone.next(100)).rejects.toThrow();
    expect(api.hub.publish(business.id, { type: 'x' })).toBe(0);
  });
});

describe('protocolo y límites del canal', () => {
  it('responde con error a mensajes inválidos sin cerrar la conexión', async () => {
    const client = connect();
    await client.opened;
    for (const bad of ['no es json', { type: 'subscribe', businessId: 'corto' }, { type: 'bailar' }, 'null']) {
      client.say(bad);
      expect(await client.next()).toEqual({ type: 'error', code: 'BAD_MESSAGE' });
    }
    client.say({ type: 'unsubscribe', businessId: 'f'.repeat(24) });
    expect((await client.next()).type).toBe('unsubscribed');
  });

  it('limita las suscripciones por conexión', async () => {
    const client = connect();
    await client.opened;
    const id = (n) => String(n).repeat(24);
    for (let i = 1; i <= 5; i += 1) {
      client.say({ type: 'subscribe', businessId: id(i) });
      expect((await client.next()).type).toBe('subscribed');
    }
    client.say({ type: 'subscribe', businessId: id(6) });
    expect(await client.next()).toEqual({ type: 'error', code: 'TOO_MANY_SUBSCRIPTIONS' });
    // Repetir una suscripción existente no cuenta doble.
    client.say({ type: 'subscribe', businessId: id(1) });
    expect((await client.next()).type).toBe('subscribed');
    expect(api.hub.stats().rooms).toBe(5);
  });

  it('corta a quien inunda de mensajes', async () => {
    const client = connect();
    await client.opened;
    for (let i = 0; i < 40; i += 1) client.say({ type: 'bailar' });
    expect(await client.closed).toBe(1008);
  });

  it('corta a quien manda mensajes demasiado grandes', async () => {
    const client = connect();
    await client.opened;
    client.say('x'.repeat(5000));
    expect(await client.closed).toBe(1009);
  });

  it('rechaza otras rutas, otros orígenes y el exceso de conexiones por IP', async () => {
    await expect(connect(api.wsUrl.replace('/ws', '/otra')).opened).rejects.toThrow('HTTP 404');
    await expect(connect(api.wsUrl, { origin: 'https://sitio-malo.example' }).opened).rejects.toThrow('HTTP 403');
    await connect(api.wsUrl, { origin: api.url }).opened;

    const extra = Array.from({ length: 7 }, () => connect());
    await Promise.all(extra.map((client) => client.opened));
    await expect(connect().opened).rejects.toThrow('HTTP 503');
  });

  it('libera el cupo y las salas cuando el cliente se va', async () => {
    const client = await subscriber('a'.repeat(24));
    expect(api.hub.stats()).toEqual({ connections: 1, rooms: 1 });
    await closeSocket(client.ws);
    await vi.waitFor(() => expect(api.hub.stats()).toEqual({ connections: 0, rooms: 0 }));
  });

  it('el latido mantiene a los vivos y corta a los que no responden', async () => {
    const alive = connect();
    const dead = connect(api.wsUrl, { autoPong: false });
    await Promise.all([alive.opened, dead.opened]);

    api.hub.heartbeat();
    await new Promise((resolve) => setTimeout(resolve, 150));
    api.hub.heartbeat();

    expect(await dead.closed).toBe(1006);
    expect(alive.ws.readyState).toBe(WebSocket.OPEN);
  });
});

describe('hub sin servidor', () => {
  const logger = { info() {}, warn: vi.fn(), error() {} };

  it('publicar en una sala vacía no hace nada y cerrar sin adjuntar no falla', async () => {
    const hub = createHub({ config: testConfig(), logger });
    expect(hub.publish('a'.repeat(24), { type: 'x' })).toBe(0);
    await hub.close();
  });

  it('toma la IP del proxy de confianza para el cupo por IP', async () => {
    const proxied = await listen({ TRUST_PROXY: '1', WS_MAX_PER_IP: '1' });
    try {
      const first = connect(proxied.wsUrl, { headers: { 'x-forwarded-for': '9.9.9.9, 1.2.3.4' } });
      await first.opened;
      const sameIp = connect(proxied.wsUrl, { headers: { 'x-forwarded-for': '8.8.8.8, 1.2.3.4' } });
      await expect(sameIp.opened).rejects.toThrow('HTTP 503');
      const otherIp = connect(proxied.wsUrl, { headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } });
      await otherIp.opened;
      const noHeader = connect(proxied.wsUrl);
      await noHeader.opened;
      await Promise.all([first, otherIp, noHeader].map((client) => closeSocket(client.ws)));
    } finally {
      await proxied.close();
    }
  });
});
