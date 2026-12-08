import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { AppError } from '../lib/errors.js';
import { hashPassword } from '../lib/password.js';
import { resetEmail, verifyEmail as verifyEmailText } from '../mail/templates.js';
import { EmailToken } from '../models/EmailToken.js';
import { User } from '../models/User.js';
import { hashToken } from './tokens.js';

/** Un solo mensaje para link desconocido, usado o vencido: no se distingue cuál fue. */
const invalidLink = () => new AppError(400, 'INVALID_LINK', 'Este link no sirve o ya venció. Pedí uno nuevo');

const mailUnavailable = () =>
  new AppError(503, 'MAIL_UNAVAILABLE', 'Este sitio no tiene configurado el envío de emails');

/**
 * Recuperación de contraseña y verificación de email. Las dos cosas son el
 * mismo mecanismo: un link con un token aleatorio de un solo uso, que vence y
 * del que solo se guarda el hash.
 */
export function createRecoveryService({ config, tokens, mailer, clock = () => new Date() }) {
  const { resetTtlMs, verifyTtlMs } = config.mail;

  /** Crea un token y anula los anteriores del mismo tipo: solo sirve el último link pedido. */
  async function issue(userId, purpose, ttlMs) {
    await EmailToken.deleteMany({ user: userId, purpose });
    const raw = randomBytes(32).toString('base64url');
    await EmailToken.create({
      user: userId,
      purpose,
      tokenHash: hashToken(raw),
      expiresAt: new Date(clock().getTime() + ttlMs),
    });
    return raw;
  }

  /**
   * Gasta un token. Es un único findOneAndUpdate: si llegan dos pedidos con el
   * mismo link, solo uno lo encuentra sin usar.
   */
  async function consume(raw, purpose) {
    const now = clock();
    const token = await EmailToken.findOneAndUpdate(
      { tokenHash: hashToken(raw), purpose, usedAt: null, expiresAt: mongoose.trusted({ $gt: now }) },
      { $set: { usedAt: now } },
    );
    if (!token) throw invalidLink();
    return token;
  }

  const link = (origin, path, raw) => `${origin}${path}?token=${raw}`;

  /**
   * Manda el link para elegir una contraseña nueva. Si el email no es de
   * ninguna cuenta no hace nada, y quien llama responde igual en los dos casos.
   */
  async function requestPasswordReset({ email, origin }) {
    const user = await User.findOne({ email });
    if (!user) return false;
    const raw = await issue(user._id, 'reset', resetTtlMs);
    await mailer.send({
      to: user.email,
      ...resetEmail({ name: user.name, link: link(origin, '/restablecer', raw), ttlMinutes: resetTtlMs / 60_000 }),
    });
    return true;
  }

  /**
   * Cambia la contraseña con el link del email y cierra todas las sesiones.
   * Usar el link también prueba que el email es de la persona: queda verificado.
   */
  async function resetPassword({ token, password }) {
    const used = await consume(token, 'reset');
    const user = await User.findById(used.user).select('+passwordHash');
    if (!user) throw invalidLink();
    user.passwordHash = await hashPassword(password, config.passwordCost);
    user.emailVerified = true;
    user.sessionVersion += 1;
    await user.save();
    await tokens.revokeAllForUser(user._id);
  }

  /** Manda el link de verificación. No hace nada si el email ya estaba verificado. */
  async function sendVerification({ userId, origin }) {
    const user = await User.findById(userId);
    if (!user || user.emailVerified) return false;
    const raw = await issue(user._id, 'verify', verifyTtlMs);
    await mailer.send({
      to: user.email,
      ...verifyEmailText({
        name: user.name,
        link: link(origin, '/verificar-email', raw),
        ttlMinutes: verifyTtlMs / 60_000,
      }),
    });
    return true;
  }

  async function verifyEmail({ token }) {
    const used = await consume(token, 'verify');
    const { matchedCount } = await User.updateOne({ _id: used.user }, { $set: { emailVerified: true } });
    if (matchedCount === 0) throw invalidLink();
  }

  /** Para las rutas que no pueden cumplir sin email: avisan en vez de prometer un mail que no sale. */
  function assertMailEnabled() {
    if (!mailer.enabled) throw mailUnavailable();
  }

  return { requestPasswordReset, resetPassword, sendVerification, verifyEmail, assertMailEnabled };
}
