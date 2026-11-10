import { forbidden, unauthorized } from '../lib/errors.js';
import { User } from '../models/User.js';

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

  /**
   * Exige uno de los roles dados. El rol se lee de la base y no del token: si a
   * alguien le quitan un rol o le borran la cuenta, pierde el acceso a las
   * rutas privilegiadas en el acto, sin esperar a que venza su access token.
   */
  const requireRole =
    (...roles) =>
    async (req, _res, next) => {
      const user = await User.findById(req.user.id).select('role').lean();
      if (!user) return next(unauthorized('INVALID_SESSION', 'La sesión venció. Ingresá de nuevo'));
      req.user.role = user.role;
      return roles.includes(user.role) ? next() : next(forbidden());
    };

  return { authenticate, optionalAuth, requireRole };
}
