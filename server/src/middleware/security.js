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
      keyGenerator: (req) => `email:${String(req.body?.email ?? '').trim().toLowerCase().slice(0, 254)}`,
    }),
    register: limiter({ windowMs: 60 * MINUTE, limit: config.rateLimit.register, message: wait }),
    refresh: limiter({ windowMs: 15 * MINUTE, limit: config.rateLimit.refresh, message: wait }),
    // Va después de authenticate: limita por cuenta, no por IP compartida.
    booking: limiter({
      windowMs: MINUTE,
      limit: config.rateLimit.booking,
      message: 'Estás reservando demasiado rápido. Esperá un minuto',
      keyGenerator: (req) => `user:${req.user.id}`,
    }),
  };
}
