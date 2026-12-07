import { rateLimit } from 'express-rate-limit';
import { AppError } from '../lib/errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const MINUTE = 60 * 1000;

/** ¿El header Origin corresponde a esta misma aplicación? */
export function isAllowedOrigin(origin, host, config) {
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (config.publicOrigin) return url.origin === config.publicOrigin;
  return url.host === host;
}

/**
 * Segunda barrera contra CSRF (la primera es SameSite=Strict en la cookie):
 * un navegador siempre manda Origin en los pedidos que modifican estado, y si
 * viene de otro sitio se rechaza. Los clientes que no son navegadores no lo mandan.
 */
export function originGuard(config) {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const origin = req.get('origin');
    if (!origin || isAllowedOrigin(origin, req.get('host'), config)) return next();
    return next(new AppError(403, 'BAD_ORIGIN', 'Origen no permitido'));
  };
}

/** Clave de rate limit por el email enviado, exista o no la cuenta: no revela nada. */
const emailKey = (req) => `email:${String(req.body?.email ?? '').trim().toLowerCase().slice(0, 254)}`;

function limiter({ windowMs, limit, message, ...rest }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMITED', message)),
    ...rest,
  });
}

export function createLimiters(config) {
  const wait = 'Demasiados intentos. Esperá un momento y probá de nuevo';
  return {
    global: limiter({ windowMs: 15 * MINUTE, limit: config.rateLimit.global, message: wait }),
    // Solo cuentan los intentos fallidos: quien entra bien no se queda afuera.
    login: limiter({
      windowMs: 15 * MINUTE,
      limit: config.rateLimit.login,
      message: wait,
      skipSuccessfulRequests: true,
    }),
    // Por cuenta y no por IP: frena a quien prueba contraseñas de una misma cuenta desde muchas IP.
    // Costo asumido: alguien puede bloquear por un rato el login de una cuenta ajena.
    loginAccount: limiter({
      windowMs: 15 * MINUTE,
      limit: config.rateLimit.loginAccount,
      message: 'Demasiados intentos para esta cuenta. Esperá unos minutos y probá de nuevo',
      skipSuccessfulRequests: true,
      keyGenerator: emailKey,
    }),
    register: limiter({ windowMs: 60 * MINUTE, limit: config.rateLimit.register, message: wait }),
    refresh: limiter({ windowMs: 15 * MINUTE, limit: config.rateLimit.refresh, message: wait }),
    // Pedidos de link por email. Por IP, para que nadie use el sitio para mandar correo en masa...
    recovery: limiter({ windowMs: 60 * MINUTE, limit: config.rateLimit.recovery, message: wait }),
    // ...y por destinatario, para que nadie le llene la casilla a otra persona.
    recoveryAccount: limiter({
      windowMs: 60 * MINUTE,
      limit: config.rateLimit.recoveryAccount,
      message: 'Ya te mandamos varios emails. Revisá tu casilla o esperá una hora para pedir otro',
      keyGenerator: emailKey,
    }),
    // Va después de authenticate: el reenvío de verificación se limita por cuenta.
    verification: limiter({
      windowMs: 60 * MINUTE,
      limit: config.rateLimit.recoveryAccount,
      message: 'Ya te mandamos varios emails. Revisá tu casilla o esperá una hora para pedir otro',
      keyGenerator: (req) => `user:${req.user.id}`,
    }),
    // Mensajes al asistente: cada uno gasta cuota de Gemini. Por IP, porque el chat no pide cuenta.
    chat: limiter({
      windowMs: 60 * MINUTE,
      limit: config.rateLimit.chat,
      message: 'Mandaste muchos mensajes seguidos. Esperá un rato y probá de nuevo',
    }),
    // Va después de authenticate: limita por cuenta, no por IP compartida.
    booking: limiter({
      windowMs: MINUTE,
      limit: config.rateLimit.booking,
      message: 'Estás reservando demasiado rápido. Esperá un minuto',
      keyGenerator: (req) => `user:${req.user.id}`,
    }),
  };
}
