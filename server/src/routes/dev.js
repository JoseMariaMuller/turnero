import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';

const mailboxQuery = z.strictObject({ to: z.string().trim().toLowerCase().max(254).optional() });

/**
 * Bandeja de desarrollo: los emails que el servidor "mandó" con el transporte
 * en memoria. Permite probar la recuperación de contraseña de punta a punta
 * sin un servidor de correo. No se monta con ningún otro transporte.
 */
export function devRoutes({ mailer }) {
  const router = Router();

  router.get('/mailbox', validate({ query: mailboxQuery }), (req, res) => {
    const { to } = req.valid.query;
    const messages = mailer.inbox.filter((message) => !to || message.to === to);
    res.json({ messages: messages.toReversed() });
  });

  return router;
}
