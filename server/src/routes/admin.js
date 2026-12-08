import { Router } from 'express';
import { z } from 'zod';
import { AppError, notFound } from '../lib/errors.js';
import { idParams, validate } from '../middleware/validate.js';
import { Booking, toPublicBooking } from '../models/Booking.js';
import { Business, toPublicBusiness } from '../models/Business.js';
import { ROLES, User } from '../models/User.js';

const roleBody = z.strictObject({ role: z.enum(ROLES) });
const activeBody = z.strictObject({ active: z.boolean() });
const bookingsQuery = z.strictObject({ status: z.enum(['confirmed', 'cancelled']).optional() });

const person = (user) => (user ? { id: user._id.toString(), name: user.name, email: user.email } : null);

export function adminRoutes({ authenticate, requireRole, tokens, hub = null }) {
  const router = Router();
  router.use(authenticate, requireRole('admin'));

  router.get('/users', async (_req, res) => {
    const users = await User.find().sort({ createdAt: -1 }).limit(200);
    res.json({ users: users.map((user) => ({ ...user.toPublic(), createdAt: user.createdAt.toISOString() })) });
  });

  router.patch('/users/:id/role', validate({ params: idParams, body: roleBody }), async (req, res) => {
    if (req.valid.params.id === req.user.id) {
      throw new AppError(400, 'CANNOT_CHANGE_OWN_ROLE', 'No podés cambiar tu propio rol');
    }
    const user = await User.findByIdAndUpdate(
      req.valid.params.id,
      { $set: { role: req.valid.body.role }, $inc: { sessionVersion: 1 } },
      { returnDocument: 'after', runValidators: true },
    );
    if (!user) throw notFound('Esa cuenta no existe');
    // Subir la versión corta en el acto los access tokens emitidos; revocar los refresh obliga a ingresar de nuevo.
    await tokens.revokeAllForUser(user._id);
    res.json({ user: user.toPublic() });
  });

  /** Todos los negocios, incluidos los dados de baja, con la cuenta que los administra. */
  router.get('/businesses', async (_req, res) => {
    const businesses = await Business.find().sort({ createdAt: -1 }).limit(200).populate('owner', 'name email').lean();
    res.json({
      businesses: businesses.map((business) => ({
        ...toPublicBusiness(business),
        owner: person(business.owner),
        createdAt: business.createdAt.toISOString(),
      })),
    });
  });

  /** Los últimos turnos de todos los negocios, con quién reservó. Sirve para investigar un abuso. */
  router.get('/bookings', validate({ query: bookingsQuery }), async (req, res) => {
    const { status } = req.valid.query;
    const bookings = await Booking.find(status ? { status } : {})
      .sort({ startsAt: -1 })
      .limit(200)
      .populate('business', 'name slug')
      .populate('user', 'name email')
      .lean();
    res.json({
      bookings: bookings.map((booking) => ({
        ...toPublicBooking(booking),
        business: booking.business
          ? { id: booking.business._id.toString(), name: booking.business.name, slug: booking.business.slug }
          : null,
        customer: person(booking.user),
      })),
    });
  });

  /**
   * Moderación: cualquiera puede abrir un negocio, así que tiene que haber una
   * forma de sacar de la vista pública uno abusivo. Dado de baja deja de
   * listarse y de aceptar reservas; no se borra nada.
   */
  router.patch('/businesses/:id', validate({ params: idParams, body: activeBody }), async (req, res) => {
    const business = await Business.findByIdAndUpdate(
      req.valid.params.id,
      { $set: { active: req.valid.body.active } },
      { returnDocument: 'after' },
    ).lean();
    if (!business) throw notFound('Ese negocio no existe');
    res.json({ business: toPublicBusiness(business) });
  });

  /**
   * Cómo ve el servidor a quien llama. Sirve para comprobar, ya desplegado, que
   * TRUST_PROXY coincide con la cantidad de proxies de la plataforma: si `ip`
   * no es tu IP pública, el rate limit está agrupando a todos los usuarios.
   */
  router.get('/diagnostics', (req, res) => {
    res.json({
      ip: req.ip,
      forwardedFor: req.get('x-forwarded-for') ?? null,
      protocol: req.protocol,
      host: req.get('host') ?? null,
      realtime: hub?.stats() ?? null,
    });
  });

  return router;
}
