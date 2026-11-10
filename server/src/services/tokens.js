import { createHash, randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { unauthorized } from '../lib/errors.js';
import { RefreshToken } from '../models/RefreshToken.js';

const ISSUER = 'turnero-live';
const AUDIENCE = 'turnero-api';
const ALGORITHM = 'HS256';

export const hashToken = (raw) => createHash('sha256').update(raw).digest('hex');

export function createTokenService(config) {
  function signAccess(user) {
    return jwt.sign({ role: user.role }, config.accessSecret, {
      subject: user._id.toString(),
      expiresIn: config.accessTtlSeconds,
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithm: ALGORITHM,
    });
  }

  /** Devuelve { id, role } o lanza 401. Fija el algoritmo para descartar `alg: none` y confusiones. */
  function verifyAccess(token) {
    try {
      const payload = jwt.verify(token, config.accessSecret, {
        algorithms: [ALGORITHM],
        issuer: ISSUER,
        audience: AUDIENCE,
      });
      return { id: payload.sub, role: payload.role };
    } catch (err) {
      if (err.name === 'TokenExpiredError') throw unauthorized('TOKEN_EXPIRED', 'La sesión venció');
      throw unauthorized('INVALID_TOKEN', 'Sesión inválida');
    }
  }

  async function issueRefresh(userId, family = randomUUID()) {
    const raw = randomBytes(48).toString('base64url');
    await RefreshToken.create({
      user: userId,
      tokenHash: hashToken(raw),
      family,
      expiresAt: new Date(Date.now() + config.refreshTtlMs),
    });
    return raw;
  }

  /**
   * Canjea un refresh token por uno nuevo. El canje es un único findOneAndUpdate:
   * si llegan dos pedidos con el mismo token, solo uno lo encuentra vigente.
   * Presentar un token ya canjeado se trata como robo y revoca toda la familia.
   */
  async function rotate(raw) {
    if (typeof raw !== 'string' || raw.length === 0) throw unauthorized('NO_SESSION', 'No hay sesión activa');
    const tokenHash = hashToken(raw);
    const now = new Date();

    const current = await RefreshToken.findOneAndUpdate(
      { tokenHash, revokedAt: null, expiresAt: { $gt: now } },
      { $set: { revokedAt: now } },
    );

    if (!current) {
      const known = await RefreshToken.findOne({ tokenHash });
      if (known?.revokedAt) {
        await RefreshToken.updateMany({ family: known.family, revokedAt: null }, { $set: { revokedAt: now } });
        throw unauthorized('TOKEN_REUSED', 'La sesión se cerró por seguridad. Ingresá de nuevo');
      }
      throw unauthorized('INVALID_SESSION', 'La sesión venció. Ingresá de nuevo');
    }

    const next = await issueRefresh(current.user, current.family);
    return { userId: current.user, refreshToken: next };
  }

  async function revoke(raw) {
    if (typeof raw !== 'string' || raw.length === 0) return;
    await RefreshToken.updateOne({ tokenHash: hashToken(raw), revokedAt: null }, { $set: { revokedAt: new Date() } });
  }

  async function revokeAllForUser(userId) {
    await RefreshToken.updateMany({ user: userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
  }

  return { signAccess, verifyAccess, issueRefresh, rotate, revoke, revokeAllForUser };
}
