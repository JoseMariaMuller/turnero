import { z } from 'zod';
import { AppError } from '../lib/errors.js';

/**
 * Herramientas que el modelo puede pedir. Ninguna escribe en la base:
 * verDisponibilidad solo lee, y crearTurno arma una propuesta que el cliente
 * confirma con POST /api/bookings, que exige sesión y vuelve a validar todo.
 */

const fecha = z
  .string({ error: 'Falta la fecha' })
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha tiene que tener formato AAAA-MM-DD');
const hora = z.string({ error: 'Falta la hora' }).regex(/^\d{2}:\d{2}$/, 'La hora tiene que tener formato HH:MM');

const argsSchemas = {
  verDisponibilidad: z.object({ fecha }),
  crearTurno: z.object({ fecha, hora }),
};

export const TOOL_DECLARATIONS = [
  {
    type: 'function',
    name: 'verDisponibilidad',
    description: 'Devuelve los horarios libres del negocio para un día. Usala antes de ofrecer horarios.',
    parameters: {
      type: 'object',
      properties: {
        fecha: { type: 'string', description: 'Día a consultar, en formato AAAA-MM-DD (hora del negocio).' },
      },
      required: ['fecha'],
    },
  },
  {
    type: 'function',
    name: 'crearTurno',
    description:
      'Prepara un turno para que el cliente lo confirme con un botón. No lo reserva: queda tomado recién cuando el cliente confirma.',
    parameters: {
      type: 'object',
      properties: {
        fecha: { type: 'string', description: 'Día del turno, en formato AAAA-MM-DD.' },
        hora: { type: 'string', description: 'Hora de inicio, en formato HH:MM, tal como la devolvió verDisponibilidad.' },
      },
      required: ['fecha', 'hora'],
    },
  },
];

const SLOT_ERRORS = {
  taken: 'Ese horario está ocupado',
  past: 'Ese horario ya pasó',
};

/**
 * @param {{ bookingService: { availability: Function } }} deps
 */
export function createTools({ bookingService }) {
  async function verDisponibilidad(business, { fecha: day }) {
    const { slots } = await bookingService.availability({ business, day });
    const libres = slots.filter((slot) => slot.status === 'free').map((slot) => slot.time);
    return { data: { fecha: day, libres, ...(slots.length === 0 ? { cerrado: true } : {}) } };
  }

  async function crearTurno(business, { fecha: day, hora: time }) {
    const { slots } = await bookingService.availability({ business, day });
    const slot = slots.find((candidate) => candidate.time === time);
    if (!slot) return { data: { error: 'Ese horario no existe en la agenda del negocio' } };
    if (slot.status !== 'free') return { data: { error: SLOT_ERRORS[slot.status] } };

    return {
      data: { estado: 'esperando_confirmacion_del_cliente', fecha: day, hora: time },
      proposal: { businessId: business._id.toString(), startsAt: slot.startsAt, day, time },
    };
  }

  const handlers = { verDisponibilidad, crearTurno };

  /**
   * Ejecuta un function_call del modelo. Los errores esperables (argumentos
   * malos, fecha fuera de agenda) vuelven como dato para que el modelo se
   * corrija; cualquier otro error sí corta el pedido.
   *
   * @returns {Promise<{ data: object, proposal?: object }>}
   */
  async function run(business, { name, arguments: args }) {
    const handler = Object.hasOwn(handlers, name) ? handlers[name] : null;
    if (!handler) return { data: { error: `La herramienta ${name} no existe` } };

    const parsed = argsSchemas[name].safeParse(args ?? {});
    if (!parsed.success) return { data: { error: parsed.error.issues.map((issue) => issue.message).join('; ') } };

    try {
      return await handler(business, parsed.data);
    } catch (err) {
      if (err instanceof AppError && err.status < 500) return { data: { error: err.message } };
      throw err;
    }
  }

  return { declarations: TOOL_DECLARATIONS, run };
}

/** Paso function_result que se le devuelve al modelo. */
export const toFunctionResult = (call, data) => ({
  type: 'function_result',
  name: call.name,
  call_id: call.id,
  result: [{ type: 'text', text: JSON.stringify(data) }],
});
