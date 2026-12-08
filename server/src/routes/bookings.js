import { Router } from 'express';
import { z } from 'zod';
import { idParams, objectId, validate } from '../middleware/validate.js';

const startsAt = z
  .string()
  .datetime({ message: 'Horario inválido' })
  .transform((value) => new Date(value));

const bookBody = z.strictObject({ businessId: objectId, startsAt });
const rescheduleBody = z.strictObject({ startsAt });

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

  // Cambiar de horario un turno propio (lo usa la tarjeta "Confirmar cambio" del asistente).
  router.post(
    '/:id/reschedule',
    limiters.booking,
    validate({ params: idParams, body: rescheduleBody }),
    async (req, res) => {
      const result = await bookingService.reschedule({
        bookingId: req.valid.params.id,
        userId: req.user.id,
        startsAt: req.valid.body.startsAt,
      });
      res.json(result);
    },
  );

  router.delete('/:id', validate({ params: idParams }), async (req, res) => {
    const booking = await bookingService.cancel({ bookingId: req.valid.params.id, actor: req.user });
    res.json({ booking });
  });

  return router;
}
