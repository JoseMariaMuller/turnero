import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';

const flag = z
  .enum(['0', '1', 'true', 'false'])
  .optional()
  .transform((v) => (v === undefined ? undefined : v === '1' || v === 'true'));

const int = (min, max, fallback) => z.coerce.number().int().min(min).max(max).default(fallback);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(0, 65535, 3000),
  MONGODB_URI: z.string().min(1).optional(),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET necesita al menos 32 caracteres').optional(),
  ACCESS_TOKEN_TTL_SECONDS: int(30, 3600, 900),
  REFRESH_TOKEN_TTL_DAYS: int(1, 90, 30),
  // log2 del costo de scrypt: 15 equivale a N=32768 (unos 32 MB por hash).
  SCRYPT_LOG_N: int(10, 20, 15),
  PUBLIC_ORIGIN: z.string().url().optional(),
  // Render la define sola con la URL pública del servicio.
  RENDER_EXTERNAL_URL: z.string().url().optional(),
  // Sin valor por defecto acá: depende del entorno y se resuelve más abajo.
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).optional(),
  SERVE_CLIENT: flag,
  SEED_DEMO: flag,
  ADMIN_EMAIL: z.string().email().optional(),
  ADMIN_PASSWORD: z.string().min(12).max(72).optional(),
  LOG_LEVEL: z.enum(['silent', 'error', 'warn', 'info']).optional(),
  RATE_LIMIT_GLOBAL_MAX: int(1, 100000, 1500),
  RATE_LIMIT_LOGIN_MAX: int(1, 100000, 10),
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: int(1, 100000, 20),
  RATE_LIMIT_REGISTER_MAX: int(1, 100000, 10),
  RATE_LIMIT_REFRESH_MAX: int(1, 100000, 120),
  RATE_LIMIT_BOOKING_MAX: int(1, 100000, 20),
  WS_MAX_CONNECTIONS: int(1, 100000, 500),
  WS_MAX_PER_IP: int(1, 100000, 20),
});

/**
 * Lee y valida la configuración. Falla al arrancar, no en el primer request:
 * un secreto ausente en producción tiene que impedir el deploy.
 */
export function loadConfig(env = process.env) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Configuración inválida. ${detail}`);
  }
  const e = parsed.data;
  const isProd = e.NODE_ENV === 'production';

  if (isProd && !e.JWT_ACCESS_SECRET) throw new Error('Configuración inválida. Falta JWT_ACCESS_SECRET');
  if (isProd && !e.MONGODB_URI) throw new Error('Configuración inválida. Falta MONGODB_URI');
  if (Boolean(e.ADMIN_EMAIL) !== Boolean(e.ADMIN_PASSWORD)) {
    throw new Error('Configuración inválida. ADMIN_EMAIL y ADMIN_PASSWORD van juntos');
  }

  return Object.freeze({
    env: e.NODE_ENV,
    isProd,
    port: e.PORT,
    mongoUri: e.MONGODB_URI,
    // Fuera de producción el secreto se genera en cada arranque: nunca hay uno fijo en el repo.
    accessSecret: e.JWT_ACCESS_SECRET ?? randomBytes(48).toString('hex'),
    accessTtlSeconds: e.ACCESS_TOKEN_TTL_SECONDS,
    refreshTtlMs: e.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    passwordCost: e.SCRYPT_LOG_N,
    publicOrigin: e.PUBLIC_ORIGIN ? new URL(e.PUBLIC_ORIGIN).origin : null,
    // Orígenes WebSocket que se declaran en la CSP (algunos navegadores no los deducen de 'self').
    wsOrigins: [e.PUBLIC_ORIGIN, e.RENDER_EXTERNAL_URL]
      .filter(Boolean)
      .map((url) => new URL(url).origin.replace(/^http/, 'ws')),
    trustProxy: e.TRUST_PROXY ?? (isProd ? 1 : 0),
    cookieSecure: isProd,
    serveClient: e.SERVE_CLIENT ?? isProd,
    clientDist: path.resolve(import.meta.dirname, '../../client/dist'),
    seedDemo: e.SEED_DEMO ?? false,
    admin: e.ADMIN_EMAIL ? { email: e.ADMIN_EMAIL.toLowerCase(), password: e.ADMIN_PASSWORD } : null,
    logLevel: e.LOG_LEVEL ?? (e.NODE_ENV === 'test' ? 'silent' : 'info'),
    rateLimit: Object.freeze({
      global: e.RATE_LIMIT_GLOBAL_MAX,
      login: e.RATE_LIMIT_LOGIN_MAX,
      loginAccount: e.RATE_LIMIT_LOGIN_ACCOUNT_MAX,
      register: e.RATE_LIMIT_REGISTER_MAX,
      refresh: e.RATE_LIMIT_REFRESH_MAX,
      booking: e.RATE_LIMIT_BOOKING_MAX,
    }),
    ws: Object.freeze({
      maxConnections: e.WS_MAX_CONNECTIONS,
      maxPerIp: e.WS_MAX_PER_IP,
      heartbeatMs: 30_000,
    }),
  });
}
