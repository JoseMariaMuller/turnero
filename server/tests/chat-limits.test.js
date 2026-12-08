import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createDailyBudget } from '../src/ai/budget.js';
import { createGeminiClient } from '../src/ai/gemini.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { ChatUsage } from '../src/models/ChatUsage.js';
import { createBusiness, createUser, testConfig, useDb } from './helpers.js';

useDb();

const silent = { info() {}, warn() {}, error() {} };
const DAY_1 = new Date('2026-12-07T15:00:00Z');
const DAY_2 = new Date('2026-12-08T00:30:00Z');

function fakeGemini() {
  const calls = [];
  const fetchImpl = async () => {
    calls.push(1);
    const body = { id: 'v1', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Hola.' }] }] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetchImpl, calls };
}

/** App con Gemini falsa. Varias apps sobre la misma base simulan reinicios del servidor. */
function appWith({ fetchImpl, env = {}, now = () => DAY_1 }) {
  const config = testConfig({ GEMINI_API_KEY: 'clave-de-prueba', ...env });
  const aiClient = createGeminiClient({ ...config.ai, fetchImpl, logger: silent });
  return createApp({ config, aiClient, logger: silent, clock: now });
}

async function demoSlug() {
  const owner = await createUser({ role: 'owner' });
  return (await createBusiness(owner)).slug;
}

const ask = (app, businessSlug, ip = '203.0.113.7') =>
  request(app)
    .post('/api/chat')
    .set('X-Forwarded-For', ip)
    .send({ businessSlug, messages: [{ role: 'user', text: 'Hola' }] });

describe('límite de mensajes por IP', () => {
  it('después del máximo responde 429 sin llamar a Gemini', async () => {
    const slug = await demoSlug();
    const { fetchImpl, calls } = fakeGemini();
    const app = appWith({ fetchImpl, env: { RATE_LIMIT_CHAT_MAX: '2' } });

    expect((await ask(app, slug)).status).toBe(200);
    expect((await ask(app, slug)).status).toBe(200);
    const third = await ask(app, slug);

    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('RATE_LIMITED');
    expect(calls).toHaveLength(2);
  });

  it('cuenta cada IP por separado (detrás de un proxy de confianza)', async () => {
    const slug = await demoSlug();
    const { fetchImpl } = fakeGemini();
    const app = appWith({ fetchImpl, env: { RATE_LIMIT_CHAT_MAX: '1', TRUST_PROXY: '1' } });

    expect((await ask(app, slug, '203.0.113.1')).status).toBe(200);
    expect((await ask(app, slug, '203.0.113.1')).status).toBe(429);
    expect((await ask(app, slug, '203.0.113.2')).status).toBe(200);
  });

  it('consultar si el asistente está prendido no cuenta', async () => {
    const slug = await demoSlug();
    const { fetchImpl } = fakeGemini();
    const app = appWith({ fetchImpl, env: { RATE_LIMIT_CHAT_MAX: '1' } });
    for (let i = 0; i < 3; i += 1) expect((await request(app).get('/api/chat')).status).toBe(200);
    expect((await ask(app, slug)).status).toBe(200);
  });
});

describe('tope global diario', () => {
  it('al llegar al tope del día responde 429 AI_DAILY_LIMIT sin llamar a Gemini', async () => {
    const slug = await demoSlug();
    const { fetchImpl, calls } = fakeGemini();
    const app = appWith({ fetchImpl, env: { CHAT_DAILY_MAX: '2' } });

    expect((await ask(app, slug, '203.0.113.1')).status).toBe(200);
    expect((await ask(app, slug, '203.0.113.2')).status).toBe(200);
    const third = await ask(app, slug, '203.0.113.3');

    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('AI_DAILY_LIMIT');
    expect(third.body.error.message).toMatch(/agenda/);
    expect(calls).toHaveLength(2);
  });

  it('el tope sobrevive a un reinicio: se cuenta en la base, no en memoria', async () => {
    const slug = await demoSlug();
    const { fetchImpl } = fakeGemini();
    const env = { CHAT_DAILY_MAX: '1' };

    expect((await ask(appWith({ fetchImpl, env }), slug)).status).toBe(200);
    const afterRestart = await ask(appWith({ fetchImpl, env }), slug);
    expect(afterRestart.status).toBe(429);
  });

  it('al día siguiente (UTC) vuelve a haber cupo', async () => {
    const slug = await demoSlug();
    const { fetchImpl } = fakeGemini();
    let now = DAY_1;
    const app = appWith({ fetchImpl, env: { CHAT_DAILY_MAX: '1' }, now: () => now });

    expect((await ask(app, slug)).status).toBe(200);
    expect((await ask(app, slug)).status).toBe(429);
    now = DAY_2;
    expect((await ask(app, slug)).status).toBe(200);
  });

  it('los pedidos inválidos o de negocios inexistentes no gastan cupo', async () => {
    const slug = await demoSlug();
    const { fetchImpl } = fakeGemini();
    const app = appWith({ fetchImpl, env: { CHAT_DAILY_MAX: '1' } });

    expect((await request(app).post('/api/chat').send({ businessSlug: slug, messages: [] })).status).toBe(400);
    expect((await ask(app, 'no-existe')).status).toBe(404);
    expect((await ask(app, slug)).status).toBe(200);
  });

  it('cuenta en paralelo sin pasarse del tope', async () => {
    const budget = createDailyBudget({ limit: 5, clock: () => DAY_1 });
    const results = await Promise.all(Array.from({ length: 20 }, () => budget.take()));
    expect(results.filter(Boolean)).toHaveLength(5);
  });

  it('los contadores viejos se borran solos (índice TTL)', async () => {
    await createDailyBudget({ limit: 5, clock: () => DAY_1 }).take();
    const usage = await ChatUsage.findOne({ day: '2026-12-07' }).lean();
    expect(usage.count).toBe(1);
    expect(usage.expiresAt.getTime()).toBeGreaterThan(DAY_1.getTime());
    const indexes = await ChatUsage.collection.indexes();
    expect(indexes).toContainEqual(expect.objectContaining({ key: { expiresAt: 1 }, expireAfterSeconds: 0 }));
  });
});

describe('configuración de los límites del chat', () => {
  it('tiene valores por defecto razonables', () => {
    const { rateLimit, ai } = loadConfig({});
    expect(rateLimit.chat).toBe(30);
    expect(ai.dailyMax).toBe(250);
  });

  it('rechaza valores fuera de rango', () => {
    expect(() => loadConfig({ CHAT_DAILY_MAX: '0' })).toThrow(/CHAT_DAILY_MAX/);
    expect(() => loadConfig({ RATE_LIMIT_CHAT_MAX: '-1' })).toThrow(/RATE_LIMIT_CHAT_MAX/);
  });
});
