import { Router } from 'express';
import { z } from 'zod';
import { AppError, notFound } from '../lib/errors.js';
import { idParams, validate } from '../middleware/validate.js';
import { ROLES, User } from '../models/User.js';

const roleBody = z.strictObject({ role: z.enum(ROLES) });

export function adminRoutes({ authenticate, requireRole, tokens }) {
  const router = Router();
  router.use(authenticate, requireRole('admin'));

  router.get('/users', async (_req, res) => {
    const users = await User.find().sort({ createdAt: -1 }).limit(200);
    res.json({ users: users.map((user) => user.toPublic()) });
  });

  router.patch('/users/:id/role', validate({ params: idParams, body: roleBody }), async (req, res) => {
    if (req.valid.params.id === req.user.id) {
      throw new AppError(400, 'CANNOT_CHANGE_OWN_ROLE', 'No podés cambiar tu propio rol');
    }
    const user = await User.findByIdAndUpdate(
      req.valid.params.id,
      { $set: { role: req.valid.body.role } },
      { returnDocument: 'after', runValidators: true },
    );
    if (!user) throw notFound('Esa cuenta no existe');
    // El rol viaja dentro del access token: se cierran las sesiones para que el cambio rija al renovar.
    await tokens.revokeAllForUser(user._id);
    res.json({ user: user.toPublic() });
  });

  return router;
}
