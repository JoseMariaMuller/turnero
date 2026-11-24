import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';

export const REFRESH_COOKIE = 'tl_rt';

const email = z.string().trim().toLowerCase().max(254).email('Email inválido');

// El máximo evita que una contraseña gigante se use para gastar CPU en el hash.
const password = z
  .string()
  .min(10, 'La contraseña necesita al menos 10 caracteres')
  .max(128, 'La contraseña es demasiado larga');

const registerBody = z.strictObject({
  name: z.string().trim().min(2, 'Decinos tu nombre').max(80),
  email,
  password,
  // "admin" no se puede pedir: solo se asigna por configuración o desde otro admin.
  role: z.enum(['customer', 'owner']).default('customer'),
});

const loginBody = z.strictObject({ email, password: z.string().min(1).max(200) });
const emptyBody = z.strictObject({});
const passwordBody = z.strictObject({ currentPassword: z.string().min(1).max(200), newPassword: password });
const deleteBody = z.strictObject({ password: z.string().min(1).max(200) });
const forgotBody = z.strictObject({ email });
// El token es base64url de 32 bytes (43 caracteres). Los topes cortan basura antes de consultar la base.
const linkToken = z.string().regex(/^[A-Za-z0-9_-]{20,128}$/, 'Link inválido');
const resetBody = z.strictObject({ token: linkToken, password });
const verifyBody = z.strictObject({ token: linkToken });

export function authRoutes({
  config,
  limiters,
  authService,
  accountService,
  recoveryService,
  background,
  authenticate,
}) {
  const router = Router();

  // La cookie solo viaja a /api/auth, nunca a JavaScript ni a otros sitios.
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.cookieSecure,
    path: '/api/auth',
  };
  const setRefresh = (res, token) => res.cookie(REFRESH_COOKIE, token, { ...cookieOptions, maxAge: config.refreshTtlMs });
  const clearRefresh = (res) => res.clearCookie(REFRESH_COOKIE, cookieOptions);
  const publicSession = ({ user, accessToken }) => ({ user, accessToken });
  // Los links de los emails apuntan al origen público. Fuera de producción puede no estar definido:
  // ahí se usa el del pedido, que en producción no es confiable (lo elige quien llama).
  const linkOrigin = (req) => config.publicOrigin ?? `${req.protocol}://${req.get('host')}`;

  router.post('/register', limiters.register, validate({ body: registerBody }), async (req, res) => {
    const session = await authService.register(req.valid.body);
    setRefresh(res, session.refreshToken);
    // El mail de verificación sale después de responder: registrarse no espera al servidor de correo.
    const origin = linkOrigin(req);
    background.run('verification_email', () =>
      recoveryService.sendVerification({ userId: session.user.id, origin }),
    );
    res.status(201).json(publicSession(session));
  });

  router.post('/login', limiters.login, limiters.loginAccount, validate({ body: loginBody }), async (req, res) => {
    const session = await authService.login(req.valid.body);
    setRefresh(res, session.refreshToken);
    res.json(publicSession(session));
  });

  router.post('/refresh', limiters.refresh, validate({ body: emptyBody }), async (req, res) => {
    try {
      const session = await authService.refresh(req.cookies?.[REFRESH_COOKIE]);
      setRefresh(res, session.refreshToken);
      res.json(publicSession(session));
    } catch (err) {
      clearRefresh(res);
      throw err;
    }
  });

  router.post('/logout', validate({ body: emptyBody }), async (req, res) => {
    await authService.logout(req.cookies?.[REFRESH_COOKIE]);
    clearRefresh(res);
    res.status(204).end();
  });

  router.get('/me', authenticate, async (req, res) => {
    res.json({ user: await authService.me(req.user.id) });
  });

  // Mismo límite que el login: acá también se puede adivinar la contraseña actual.
  router.post('/password', authenticate, limiters.login, validate({ body: passwordBody }), async (req, res) => {
    const session = await accountService.changePassword({ userId: req.user.id, ...req.valid.body });
    setRefresh(res, session.refreshToken);
    res.json(publicSession(session));
  });

  router.delete('/me', authenticate, limiters.login, validate({ body: deleteBody }), async (req, res) => {
    await accountService.deleteAccount({ userId: req.user.id, password: req.valid.body.password });
    clearRefresh(res);
    res.status(204).end();
  });

  /**
   * Pide el link para elegir una contraseña nueva. Responde lo mismo exista o
   * no la cuenta, y lo hace antes de buscarla: ni el texto ni el tiempo de
   * respuesta dicen si ese email está registrado.
   */
  router.post(
    '/password/forgot',
    limiters.recovery,
    limiters.recoveryAccount,
    validate({ body: forgotBody }),
    (req, res) => {
      recoveryService.assertMailEnabled();
      const origin = linkOrigin(req);
      background.run('reset_email', () => recoveryService.requestPasswordReset({ email: req.valid.body.email, origin }));
      res.status(202).json({ message: 'Si hay una cuenta con ese email, te mandamos un link para elegir una contraseña nueva' });
    },
  );

  // Mismo límite que el login: probar tokens a ciegas es adivinar una credencial.
  router.post('/password/reset', limiters.login, validate({ body: resetBody }), async (req, res) => {
    await recoveryService.resetPassword(req.valid.body);
    clearRefresh(res);
    res.status(204).end();
  });

  router.post('/email/verify', limiters.login, validate({ body: verifyBody }), async (req, res) => {
    await recoveryService.verifyEmail(req.valid.body);
    res.status(204).end();
  });

  /** Reenvía el link de verificación a la cuenta con sesión. */
  router.post('/email/verification', authenticate, limiters.verification, validate({ body: emptyBody }), async (req, res) => {
    recoveryService.assertMailEnabled();
    const sent = await recoveryService.sendVerification({ userId: req.user.id, origin: linkOrigin(req) });
    res.status(202).json({ sent });
  });

  return router;
}
