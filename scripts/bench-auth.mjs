/**
 * Mide cuánto cuesta un pedido autenticado: latencia y consultas a MongoDB.
 * Sirve para comparar antes y después de un cambio en el middleware de sesión.
 *
 *   node scripts/bench-auth.mjs
 *
 * Usa un MongoDB en memoria en la misma máquina: la latencia de red a la base
 * es casi cero. En producción cada consulta extra suma un viaje de ida y vuelta
 * a la base (con Atlas en la misma región, del orden de 1 a 5 ms).
 */
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

// Las dependencias viven en el workspace del servidor.
const require = createRequire(new URL('../server/package.json', import.meta.url));
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { loadConfig } = await import('../server/src/config.js');
const { start } = await import('../server/src/server.js');

const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 3000);
const WARMUP = 300;
const CONCURRENCY = 20;

const mongo = await MongoMemoryServer.create();
const config = loadConfig({
  NODE_ENV: 'development',
  PORT: '0',
  MONGODB_URI: mongo.getUri('bench'),
  LOG_LEVEL: 'silent',
  SCRYPT_LOG_N: '10',
  MAIL_TRANSPORT: 'none',
  RATE_LIMIT_GLOBAL_MAX: '100000',
  RATE_LIMIT_REGISTER_MAX: '100000',
});
const app = await start({ config });
const base = `http://127.0.0.1:${app.port}`;

let queries = 0;
mongoose.set('debug', () => {
  queries += 1;
});

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))];
const ms = (value) => `${value.toFixed(2)} ms`;

try {
  const registered = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Bench', email: 'bench@test.dev', password: 'clave-de-bench-123' }),
  });
  const { accessToken } = await registered.json();
  const headers = { Authorization: `Bearer ${accessToken}` };
  const routes = [
    ['GET /api/bookings/mine (con sesión)', '/api/bookings/mine', headers],
    ['GET /api/businesses (sin sesión, referencia)', '/api/businesses', {}],
  ];

  console.log(`Node ${process.version}, ${ROUNDS} pedidos por medición, MongoDB en memoria local\n`);
  for (const [label, path, routeHeaders] of routes) {
    const hit = async () => {
      const started = performance.now();
      const res = await fetch(base + path, { headers: routeHeaders });
      await res.arrayBuffer();
      if (res.status !== 200) throw new Error(`${path} respondió ${res.status}`);
      return performance.now() - started;
    };
    for (let i = 0; i < WARMUP; i += 1) await hit();

    queries = 0;
    const serial = [];
    for (let i = 0; i < ROUNDS; i += 1) serial.push(await hit());
    const perRequest = queries / ROUNDS;
    serial.sort((a, b) => a - b);

    const startedAll = performance.now();
    let remaining = ROUNDS;
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        while (remaining > 0) {
          remaining -= 1;
          await hit();
        }
      }),
    );
    const throughput = ROUNDS / ((performance.now() - startedAll) / 1000);

    console.log(label);
    console.log(`  consultas a MongoDB por pedido: ${perRequest.toFixed(2)}`);
    console.log(
      `  de a uno: mediana ${ms(percentile(serial, 50))}, p95 ${ms(percentile(serial, 95))}, p99 ${ms(percentile(serial, 99))}`,
    );
    console.log(`  ${CONCURRENCY} en paralelo: ${Math.round(throughput)} pedidos por segundo\n`);
  }
} finally {
  await app.close();
  await mongo.stop();
}
