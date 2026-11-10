import { forbidden, unauthorized } from '../lib/errors.js';

function bearer(req) {
  const header = req.get('authorization');
  if (!header) return null;
  const [scheme, token, ...rest] = header.split(' ');
  if (scheme !== 'Bearer' || !token || rest.length > 0) return null;
  return token;
}

export function createAuthMiddleware(tokens) {
  /** Exige un access token válido y deja { id, role } en req.user. */
  function authenticate(req, _res, next) {
    const token = bearer(req);
    if (!token) return next(unauthorized());
    try {
      req.user = tokens.verifyAccess(token);
      return next();
    } catch (err) {
      return next(err);
    }
  }

  /** Para rutas públicas que se personalizan si hay sesión. Un token inválido se ignora. */
  function optionalAuth(req, _res, next) {
    const token = bearer(req);
    if (token) {
      try {
        req.user = tokens.verifyAccess(token);
      } catch {
        req.user = undefined;
      }
    }
    next();
  }

  const requireRole =
    (...roles) =>
    (req, _res, next) =>
      roles.includes(req.user?.role) ? next() : next(forbidden());

  return { authenticate, optionalAuth, requireRole };
}
