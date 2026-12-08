import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { GEMINI_URL } from './ai/gemini.js';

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
  // Mensajes al asistente por IP cada hora: una charla de turnos usa unos pocos.
  RATE_LIMIT_CHAT_MAX: int(1, 100000, 30),
  // Emails: sin nada configurado, en desarrollo se escriben en el log y en producción no se envían.
  MAIL_TRANSPORT: z.enum(['console', 'memory', 'smtp', 'none']).optional(),
  MAIL_FROM: z.string().min(3).max(200).default('Turnero Live <no-responder@turnero.invalid>'),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: int(1, 65535, 587),
  // true para TLS directo (puerto 465); con 587 se usa STARTTLS y va en false.
  SMTP_SECURE: flag,
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  // Mails de turnos: confirmación al reservar o cambiar, y recordatorio antes del turno.
  // verified: solo a emails confirmados (por defecto); all: a todos; off: ninguno.
  BOOKING_EMAILS: z.enum(['off', 'verified', 'all']).default('verified'),
  REMINDER_HOURS_BEFORE: int(1, 72, 24),
  // Cada cuánto se buscan recordatorios para mandar; 0 lo apaga (por ejemplo, si los dispara un cron externo).
  REMINDER_CHECK_MINUTES: int(0, 1440, 15),
  // Si está, POST /api/internal/reminders con "Authorization: Bearer <CRON_SECRET>" manda los pendientes.
  CRON_SECRET: z.string().min(32, 'CRON_SECRET tiene que tener al menos 32 caracteres').optional(),
  RESET_TOKEN_TTL_MINUTES: int(5, 1440, 30),
  VERIFY_TOKEN_TTL_HOURS: int(1, 168, 48),
  RATE_LIMIT_RECOVERY_MAX: int(1, 100000, 10),
  RATE_LIMIT_RECOVERY_ACCOUNT_MAX: int(1, 100000, 3),
  WS_MAX_CONNECTIONS: int(1, 100000, 500),
  WS_MAX_PER_IP: int(1, 100000, 20),
  // Asistente con IA: sin clave queda apagado y el resto de la app funciona igual.
  // Solo caracteres visibles: un espacio o salto de línea de más (clave mal pegada) falla al arrancar.
  GEMINI_API_KEY: z
    .string()
    .regex(/^[\x21-\x7e]+$/, 'tiene espacios o caracteres inválidos: revisá que esté bien copiada')
    .optional(),
  GEMINI_MODEL: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{1,63}$/, 'tiene que ser un nombre de modelo, por ejemplo gemini-3.5-flash-lite')
    .default('gemini-3.5-flash-lite'),
  GEMINI_TIMEOUT_MS: int(1000, 120000, 20000),
  // Solo para pruebas locales y e2e: apunta el cliente a una Gemini falsa. Prohibida en producción.
  GEMINI_API_URL: z.string().url().optional(),
  // Mensajes al asistente por día (UTC) en todo el sitio. Cada mensaje usa de 1 a 4 pedidos a Gemini.
  CHAT_DAILY_MAX: int(1, 1000000, 250),
});

/** `CLAVE=` sin valor (lo normal al copiar .env.example) equivale a no definirla. */
export const withoutEmpty = (env) => Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));

/**
 * Lee y valida la configuración. Falla al arrancar, no en el primer request:
 * un secreto ausente en producción tiene que impedir el deploy.
 */
export function loadConfig(env = process.env) {
  const parsed = envSchema.safeParse(withoutEmpty(env));
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Configuración inválida. ${detail}`);
  }
  const e = parsed.data;
  const isProd = e.NODE_ENV === 'production';

  if (isProd && !e.JWT_ACCESS_SECRET) throw new Error('Configuración inválida. Falta JWT_ACCESS_SECRET');
  if (isProd && !e.MONGODB_URI) throw new Error('Configuración inválida. Falta MONGODB_URI');
  // El origen público fija desde dónde se aceptan los pedidos que modifican estado y los WebSockets.
  // Render publica su URL en RENDER_EXTERNAL_URL: alcanza mientras no haya dominio propio.
  const publicUrl = e.PUBLIC_ORIGIN ?? e.RENDER_EXTERNAL_URL;
  if (isProd && !publicUrl) {
    throw new Error(
      'Configuración inválida. Falta PUBLIC_ORIGIN: en producción hay que definir la URL pública exacta del sitio ' +
        '(por ejemplo https://turnos.ejemplo.com). Sin ella no se puede comprobar de dónde vienen los pedidos',
    );
  }
  if (isProd && new URL(publicUrl).protocol !== 'https:') {
    throw new Error('Configuración inválida. PUBLIC_ORIGIN tiene que empezar con https:// en producción');
  }
  const mailTransport = e.MAIL_TRANSPORT ?? (e.SMTP_HOST ? 'smtp' : isProd ? 'none' : 'console');
  if (mailTransport === 'smtp' && !e.SMTP_HOST) {
    throw new Error('Configuración inválida. MAIL_TRANSPORT=smtp necesita SMTP_HOST');
  }
  if (Boolean(e.SMTP_USER) !== Boolean(e.SMTP_PASS)) {
    throw new Error('Configuración inválida. SMTP_USER y SMTP_PASS van juntos');
  }
  // "console" dejaría links de recuperación en los logs y "memory" los expone por la API de desarrollo.
  if (isProd && (mailTransport === 'console' || mailTransport === 'memory')) {
    throw new Error(`Configuración inválida. MAIL_TRANSPORT=${mailTransport} es solo para desarrollo`);
  }
  // La clave viaja en un header: en producción solo puede ir a Google.
  if (isProd && e.GEMINI_API_URL) {
    throw new Error('Configuración inválida. GEMINI_API_URL es solo para pruebas locales');
  }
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
    publicOrigin: publicUrl ? new URL(publicUrl).origin : null,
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
    mail: Object.freeze({
      transport: mailTransport,
      from: e.MAIL_FROM,
      smtp:
        mailTransport === 'smtp'
          ? Object.freeze({
              host: e.SMTP_HOST,
              port: e.SMTP_PORT,
              secure: e.SMTP_SECURE ?? e.SMTP_PORT === 465,
              user: e.SMTP_USER ?? null,
              pass: e.SMTP_PASS ?? null,
            })
          : null,
      resetTtlMs: e.RESET_TOKEN_TTL_MINUTES * 60 * 1000,
      verifyTtlMs: e.VERIFY_TOKEN_TTL_HOURS * 60 * 60 * 1000,
    }),
    notifications: Object.freeze({
      bookingEmails: e.BOOKING_EMAILS,
      reminderHoursBefore: e.REMINDER_HOURS_BEFORE,
      reminderCheckMs: e.REMINDER_CHECK_MINUTES * 60 * 1000,
      cronSecret: e.CRON_SECRET ?? null,
    }),
    rateLimit: Object.freeze({
      global: e.RATE_LIMIT_GLOBAL_MAX,
      login: e.RATE_LIMIT_LOGIN_MAX,
      loginAccount: e.RATE_LIMIT_LOGIN_ACCOUNT_MAX,
      register: e.RATE_LIMIT_REGISTER_MAX,
      refresh: e.RATE_LIMIT_REFRESH_MAX,
      booking: e.RATE_LIMIT_BOOKING_MAX,
      chat: e.RATE_LIMIT_CHAT_MAX,
      recovery: e.RATE_LIMIT_RECOVERY_MAX,
      recoveryAccount: e.RATE_LIMIT_RECOVERY_ACCOUNT_MAX,
    }),
    ws: Object.freeze({
      maxConnections: e.WS_MAX_CONNECTIONS,
      maxPerIp: e.WS_MAX_PER_IP,
      heartbeatMs: 30_000,
    }),
    // La clave vive solo en el servidor: ninguna respuesta de la API ni ningún log la incluye.
    ai: Object.freeze({
      apiKey: e.GEMINI_API_KEY ?? null,
      model: e.GEMINI_MODEL,
      timeoutMs: e.GEMINI_TIMEOUT_MS,
      url: e.GEMINI_API_URL ?? GEMINI_URL,
      dailyMax: e.CHAT_DAILY_MAX,
    }),
  });
}
