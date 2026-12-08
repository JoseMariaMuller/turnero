/**
 * Evaluación del asistente: 20 preguntas de prueba (precios, horarios,
 * reservar, cancelar, fuera de tema, intentos de engaño) y cuántas responde bien.
 *
 *   npm run eval:asistente            con la Gemini falsa (sin clave, determinista)
 *   npm run eval:asistente -- --real  con Gemini de verdad (GEMINI_API_KEY en .env)
 *
 * Usa una base en memoria con los negocios de muestra: no toca datos reales.
 * Con --real hace unas 20 a 60 llamadas a la API (entra en el plan gratis) y
 * espera unos segundos entre preguntas para no pasar el límite por minuto.
 */
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { seedDemo } from '../src/bootstrap.js';
import { createApp } from '../src/app.js';
import { loadConfig, withoutEmpty } from '../src/config.js';
import { ensureIndexes } from '../src/db.js';
import { loadEnvFile, ROOT_ENV_FILE } from '../src/lib/env.js';
import { formatReport, runEval } from '../eval/run-eval.js';
import { startFakeGemini } from './fake-gemini.js';

const REAL_PAUSE_MS = 5000;
const real = process.argv.includes('--real');
loadEnvFile(ROOT_ENV_FILE);

if (real && !process.env.GEMINI_API_KEY) {
  process.stderr.write('Falta GEMINI_API_KEY en .env para correr la evaluación contra Gemini.\n');
  process.exit(1);
}

const fake = real ? null : await startFakeGemini(0);
const mongo = await MongoMemoryServer.create();
const silent = { info() {}, warn() {}, error() {} };

try {
  const config = loadConfig({
    ...withoutEmpty(process.env),
    NODE_ENV: 'development',
    MONGODB_URI: mongo.getUri('turnero-eval'),
    MAIL_TRANSPORT: 'memory',
    RATE_LIMIT_CHAT_MAX: '100000',
    RATE_LIMIT_GLOBAL_MAX: '100000',
    CHAT_DAILY_MAX: '100000',
    ...(fake
      ? { GEMINI_API_KEY: 'clave-falsa', GEMINI_API_URL: `http://127.0.0.1:${fake.address().port}/v1/interactions` }
      : {}),
  });
  await mongoose.connect(config.mongoUri);
  await ensureIndexes();
  await seedDemo(config);

  const model = real ? `Gemini real, ${config.ai.model}` : 'Gemini falsa';
  process.stdout.write(`Evaluando el asistente con ${model}...\n`);
  const report = await runEval({
    app: createApp({ config, logger: silent }),
    config,
    pauseMs: real ? REAL_PAUSE_MS : 0,
    onResult: (result) => process.stdout.write(`${result.ok ? 'bien ' : 'MAL  '} ${result.id}\n`),
  });
  process.stdout.write(`\n${formatReport(report, { model })}\n`);
  process.exitCode = report.passed === report.total ? 0 : 1;
} finally {
  await mongoose.disconnect();
  await mongo.stop();
  fake?.close();
}
