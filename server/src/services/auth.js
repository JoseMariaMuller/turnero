import { AppError, isDuplicateKey, unauthorized } from '../lib/errors.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { User } from '../models/User.js';

export function createAuthService({ config, tokens }) {
  let dummyHash;

  async function session(user) {
    return {
      user: user.toPublic(),
      accessToken: tokens.signAccess(user),
      refreshToken: await tokens.issueRefresh(user._id),
    };
  }

  async function register({ name, email, password, role }) {
    const passwordHash = await hashPassword(password, config.passwordCost);
    let user;
    try {
      user = await User.create({ name, email, passwordHash, role });
    } catch (err) {
      if (isDuplicateKey(err)) throw new AppError(409, 'EMAIL_TAKEN', 'Ya hay una cuenta con ese email');
      throw err;
    }
    return session(user);
  }

  async function login({ email, password }) {
    const user = await User.findOne({ email }).select('+passwordHash');
    // Se compara siempre contra algún hash para que el tiempo de respuesta no delate si el email existe.
    dummyHash ??= await hashPassword('no-existe-esta-cuenta', config.passwordCost);
    const ok = await verifyPassword(password, user?.passwordHash ?? dummyHash);
    if (!user || !ok) throw unauthorized('INVALID_CREDENTIALS', 'Email o contraseña incorrectos');
    return session(user);
  }

  async function refresh(rawToken) {
    const { userId, refreshToken } = await tokens.rotate(rawToken);
    const user = await User.findById(userId);
    if (!user) throw unauthorized('INVALID_SESSION', 'La sesión venció. Ingresá de nuevo');
    return { user: user.toPublic(), accessToken: tokens.signAccess(user), refreshToken };
  }

  async function logout(rawToken) {
    await tokens.revoke(rawToken);
  }

  async function me(userId) {
    const user = await User.findById(userId);
    if (!user) throw unauthorized('INVALID_SESSION', 'La sesión venció. Ingresá de nuevo');
    return user.toPublic();
  }

  return { register, login, refresh, logout, me };
}
