import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { createApp } from './app.js';
import { bootstrap } from './bootstrap.js';
import { loadConfig } from './config.js';
import { connectDb, disconnectDb, ensureIndexes } from './db.js';
import { loadEnvFile, ROOT_ENV_FILE } from './lib/env.js';
import { createLogger } from './lib/logger.js';
import { createHub } from './realtime/hub.js';

/*
 * Topes contra conexiones lentas a propósito (slowloris): cuánto puede tardar un
 * cliente en mandar las cabeceras y el pedido entero. Los cuerpos pesan a lo sumo
 * 10 kB (64 kB el chat), así que 30 s sobran hasta en una red mala. No afectan a los WebSockets:
 * una vez hecho el upgrade, la conexión deja de ser un pedido HTTP.
 */
export const HEADERS_TIMEOUT_MS = 15_000;
export const REQUEST_TIMEOUT_MS = 30_000;

/** Conecta la base, garantiza índices y recién entonces empieza a escuchar. */
export async function start({ config = loadConfig(), logger = createLogger(config.logLevel) } = {}) {
  if (!config.mongoUri) throw new Error('Falta MONGODB_URI');
  await connectDb(config.mongoUri);
  await ensureIndexes();
  await bootstrap(config, logger);

  const hub = createHub({ config, logger });
  const app = createApp({ config, hub, logger });
  const server = http.createServer(app);
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  hub.attach(server);

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, resolve);
  });
  const { port } = server.address();
  logger.info('listening', { port, env: config.env });

  // Recordatorios de turnos: una pasada al arrancar y después cada REMINDER_CHECK_MINUTES.
  const { notifier } = app.locals;
  const remind = () =>
    notifier.sendDueReminders().catch((err) => logger.error('reminders_failed', { error: err.message }));
  let reminderTimer = null;
  if (notifier.enabled && config.notifications.reminderCheckMs > 0) {
    remind();
    reminderTimer = setInterval(remind, config.notifications.reminderCheckMs);
    reminderTimer.unref();
  }

  let closing = null;
  /** Apagado ordenado: deja de aceptar, cierra sockets y suelta la base. */
  function close() {
    closing ??= (async () => {
      clearInterval(reminderTimer);
      await hub.close();
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      });
      await disconnectDb();
      logger.info('stopped');
    })();
    return closing;
  }

  return { app, server, hub, port, close };
}

/* v8 ignore start -- punto de entrada del proceso, se ejercita en e2e y en producción */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Solo al arrancar el proceso: los tests arman su configuración a mano y no leen el .env.
  loadEnvFile(ROOT_ENV_FILE);
  start()
    .then(({ close }) => {
      for (const signal of ['SIGTERM', 'SIGINT']) {
        process.once(signal, () => {
          const force = setTimeout(() => process.exit(1), 10_000);
          force.unref();
          close().then(() => process.exit(0));
        });
      }
    })
    .catch((err) => {
      console.error(JSON.stringify({ level: 'error', msg: 'startup_failed', error: err.message }));
      process.exit(1);
    });
}
/* v8 ignore stop */
