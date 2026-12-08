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
  /**
   * Exige un access token válido y deja { id, role } en req.user.
   *
   * Además de la firma y el vencimiento, compara la versión de sesión del token
   * con la de la cuenta. Cerrar sesión, cambiar la contraseña o cambiar de rol
   * suben esa versión, y todo access token emitido antes deja de servir en el
   * acto, sin esperar a que venza. Cuesta una consulta por clave primaria en
   * cada pedido autenticado (medida en docs/INFORME.md); la misma consulta trae
   * el rol, así que tampoco se confía en el rol que viaja dentro del token.
   */
  async function authenticate(req, _res, next) {
    const token = bearer(req);
    if (!token) throw unauthorized();
    const claims = tokens.verifyAccess(token);

    const user = await User.findById(claims.id).select('role sessionVersion').lean();
    if (!user) throw unauthorized('INVALID_SESSION', 'La sesión venció. Ingresá de nuevo');
    // Las cuentas anteriores a este campo no lo tienen guardado: valen como versión 0.
    if ((user.sessionVersion ?? 0) !== claims.sessionVersion) {
      throw unauthorized('SESSION_REVOKED', 'La sesión se cerró. Ingresá de nuevo');
    }
    req.user = { id: claims.id, role: user.role };
    next();
  }

  /**
   * Para rutas públicas que se personalizan si hay sesión. Sin token sigue como
   * anónimo; con un token vencido o revocado responde 401 para que el cliente
   * renueve la sesión en vez de recibir en silencio una respuesta sin personalizar.
   */
  function optionalAuth(req, res, next) {
    return bearer(req) ? authenticate(req, res, next) : next();
  }

  /** Exige uno de los roles dados. El rol es el de la base, leído recién en authenticate. */
  const requireRole =
    (...roles) =>
    (req, _res, next) =>
      roles.includes(req.user.role) ? next() : next(forbidden());

  return { authenticate, optionalAuth, requireRole };
}
