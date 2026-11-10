import { Router } from 'express';
import { z } from 'zod';
import { idParams, objectId, validate } from '../middleware/validate.js';

const bookBody = z.strictObject({
  businessId: objectId,
  startsAt: z
    .string()
    .datetime({ message: 'Horario inválido' })
    .transform((value) => new Date(value)),
});

export function bookingRoutes({ authenticate, limiters, bookingService }) {
  const router = Router();
  router.use(authenticate);

  router.get('/mine', async (req, res) => {
    res.json({ bookings: await bookingService.listMine(req.user.id) });
  });

  router.post('/', limiters.booking, validate({ body: bookBody }), async (req, res) => {
    const booking = await bookingService.book({ userId: req.user.id, ...req.valid.body });
    res.status(201).json({ booking });
  });

  router.delete('/:id', validate({ params: idParams }), async (req, res) => {
    const booking = await bookingService.cancel({ bookingId: req.valid.params.id, actor: req.user });
    res.json({ booking });
  });

  return router;
}
