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

  /**
   * Para rutas públicas que se personalizan si hay sesión. Sin token sigue como
   * anónimo; con un token vencido responde 401 para que el cliente renueve la
   * sesión en vez de recibir en silencio una respuesta sin personalizar.
   */
  function optionalAuth(req, res, next) {
    return bearer(req) ? authenticate(req, res, next) : next();
  }

  const requireRole =
    (...roles) =>
    (req, _res, next) =>
      roles.includes(req.user?.role) ? next() : next(forbidden());

  return { authenticate, optionalAuth, requireRole };
}
