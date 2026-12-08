/**
 * Levanta Turnero Live contra un MongoDB en memoria, con negocios de muestra.
 * Sirve para desarrollo, la demo local y los tests end-to-end: no hace falta
 * instalar MongoDB ni tener una cuenta de Atlas. Los datos se pierden al cerrar.
 */
import { MongoMemoryServer } from 'mongodb-memory-server';
import { loadConfig, withoutEmpty } from '../src/config.js';
import { loadEnvFile, ROOT_ENV_FILE } from '../src/lib/env.js';
import { start } from '../src/server.js';

// Lee el .env de la raíz (por ejemplo GEMINI_API_KEY) antes de armar la configuración.
loadEnvFile(ROOT_ENV_FILE);

const mongo = await MongoMemoryServer.create();

const config = loadConfig({
  SEED_DEMO: '1',
  SERVE_CLIENT: '1',
  // Sin las vacías: un SEED_DEMO= copiado de .env.example no tiene que apagar los negocios de muestra.
  ...withoutEmpty(process.env),
  NODE_ENV: process.env.NODE_ENV === 'production' ? 'development' : (process.env.NODE_ENV ?? 'development'),
  MONGODB_URI: mongo.getUri('turnero'),
});

const app = await start({ config });
console.log(`Turnero Live en http://localhost:${app.port} (base en memoria)`);

async function shutdown() {
  await app.close();
  await mongo.stop();
  process.exit(0);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
