import { Router } from 'express';
import { z } from 'zod';
import { dayString, idParams, objectId, validate } from '../middleware/validate.js';
import { findOwned } from './businesses.js';

const weekQuery = z.strictObject({ from: dayString.optional() });
const blockBody = z.strictObject({
  startsAt: z
    .string()
    .datetime({ message: 'Horario inválido' })
    .transform((value) => new Date(value)),
});
const blockParams = z.strictObject({ id: objectId, blockId: objectId });

/**
 * Panel del dueño, bajo /api/businesses/:id: la semana, bloquear horarios y
 * el uso del asistente. Solo para el dueño del negocio (o un admin).
 *
 * @param {{ authenticate: Function, requireRole: Function, limiters: object, ownerService: object }} deps
 */
export function ownerRoutes({ authenticate, requireRole, limiters, ownerService }) {
  const router = Router();
  const ownerOnly = [authenticate, requireRole('owner', 'admin')];

  router.get('/:id/week', ...ownerOnly, validate({ params: idParams, query: weekQuery }), async (req, res) => {
    const business = await findOwned(req.valid.params.id, req.user);
    res.json(await ownerService.week({ business, from: req.valid.query.from }));
  });

  router.post(
    '/:id/blocks',
    ...ownerOnly,
    limiters.booking,
    validate({ params: idParams, body: blockBody }),
    async (req, res) => {
      const business = await findOwned(req.valid.params.id, req.user);
      const block = await ownerService.block({ business, startsAt: req.valid.body.startsAt, userId: req.user.id });
      res.status(201).json({ block });
    },
  );

  router.delete('/:id/blocks/:blockId', ...ownerOnly, validate({ params: blockParams }), async (req, res) => {
    const business = await findOwned(req.valid.params.id, req.user);
    res.json({ block: await ownerService.unblock({ business, blockId: req.valid.params.blockId }) });
  });

  router.get('/:id/stats', ...ownerOnly, validate({ params: idParams }), async (req, res) => {
    const business = await findOwned(req.valid.params.id, req.user);
    res.json({ assistant: await ownerService.chatStats({ business }) });
  });

  return router;
}
