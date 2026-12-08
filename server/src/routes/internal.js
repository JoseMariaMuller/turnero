import { createHash, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { AppError } from '../lib/errors.js';

const digest = (value) => createHash('sha256').update(value).digest();

/**
 * Tareas que dispara un cron externo gratis (por ejemplo cron-job.org): en el
 * plan gratis de Render el servidor se duerme sin visitas y su propio
 * temporizador no corre. Solo existe si hay CRON_SECRET, y pide ese secreto.
 *
 * @param {{ secret: string, notifier: { sendDueReminders: Function }, limiter: Function }} deps
 */
export function internalRoutes({ secret, notifier, limiter }) {
  const router = Router();
  const expected = digest(`Bearer ${secret}`);

  router.use(limiter, (req, _res, next) => {
    // Comparación en tiempo constante sobre hashes del mismo largo.
    const given = digest(req.get('authorization') ?? '');
    if (!timingSafeEqual(given, expected)) return next(new AppError(401, 'UNAUTHORIZED', 'Falta el secreto del cron'));
    return next();
  });

  router.post('/reminders', async (_req, res) => {
    res.json(await notifier.sendDueReminders());
  });

  return router;
}
