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

export function authRoutes({ config, limiters, authService, accountService, authenticate }) {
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

  router.post('/register', limiters.register, validate({ body: registerBody }), async (req, res) => {
    const session = await authService.register(req.valid.body);
    setRefresh(res, session.refreshToken);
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

  return router;
}
