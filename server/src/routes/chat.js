import { Router } from 'express';
import { z } from 'zod';
import { AppError, notFound } from '../lib/errors.js';
import { slugString, validate } from '../middleware/validate.js';
import { Business } from '../models/Business.js';

// Topes del historial: alcanzan para una charla de turnos y acotan los tokens por pedido.
export const MAX_MESSAGES = 20;
export const MAX_TEXT = 1000;
// Cubre el peor caso válido (20 × 1000 caracteres de 3 bytes en UTF-8, unos 60 kB) más el JSON.
export const CHAT_BODY_LIMIT = '64kb';

const message = z.strictObject({
  role: z.enum(['user', 'model']),
  text: z.string().trim().min(1, 'El mensaje está vacío').max(MAX_TEXT, `Máximo ${MAX_TEXT} caracteres`),
});

const chatBody = z.strictObject({
  businessSlug: slugString,
  messages: z
    .array(message)
    .min(1, 'Escribí un mensaje')
    .max(MAX_MESSAGES, 'La conversación es demasiado larga')
    .refine((messages) => messages.at(-1)?.role === 'user', 'El último mensaje tiene que ser del cliente'),
});

/**
 * POST /api/chat: el cliente manda el historial (sin estado en el servidor)
 * y recibe la próxima respuesta del asistente del negocio. Si el asistente
 * preparó un turno, una cancelación o un cambio, viene `proposal`: el cliente
 * lo confirma con la API de turnos de siempre. La sesión es opcional: con ella,
 * el asistente puede ver y tocar los turnos de esa persona (y de nadie más).
 */
/**
 * @param {{
 *   assistant: { reply: Function } | null,
 *   limiter: Function,
 *   budget: { take: () => Promise<boolean> },
 *   optionalAuth: Function,
 *   ownerService: { recordChat: Function },
 *   background: { run: Function },
 * }} deps
 */
export function chatRoutes({ assistant, limiter, budget, optionalAuth, ownerService, background }) {
  const router = Router();

  // Antes de validar y de tocar la base: sin clave no hay nada que hacer.
  const requireAssistant = (_req, _res, next) =>
    assistant
      ? next()
      : next(new AppError(503, 'AI_DISABLED', 'El asistente no está configurado en este servidor'));

  // La página lo consulta para no mostrar el chat si el servidor no tiene clave. No gasta cuota.
  router.get('/', (_req, res) => {
    res.json({ enabled: Boolean(assistant) });
  });

  router.post('/', requireAssistant, limiter, optionalAuth, validate({ body: chatBody }), async (req, res) => {
    const { businessSlug, messages } = req.valid.body;
    // Se busca antes de llamar al modelo: un negocio inexistente no gasta cuota.
    const business = await Business.findOne({ slug: businessSlug, active: true }).lean();
    if (!business) throw notFound('Ese negocio no existe');
    // Recién acá se gasta cupo del día: los pedidos inválidos no cuentan.
    if (!(await budget.take())) {
      throw new AppError(
        429,
        'AI_DAILY_LIMIT',
        'El asistente llegó al límite de consultas de hoy. Podés reservar eligiendo día y horario en la agenda',
      );
    }

    const { text, proposal } = await assistant.reply({ business, messages, userId: req.user?.id ?? null });
    res.json({ reply: { role: 'model', text }, ...(proposal ? { proposal } : {}) });
    // Para el panel del dueño: una conversación nueva es la que trae un solo mensaje del cliente.
    const firstMessage = messages.filter((message) => message.role === 'user').length === 1;
    background.run('chat_stat', () => ownerService.recordChat({ business, firstMessage }));
  });

  return router;
}
