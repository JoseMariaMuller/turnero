import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { addDays } from '../lib/time.js';

/**
 * Herramientas que el modelo puede pedir. Ninguna escribe en la base: las de
 * consulta solo leen, y crearTurno, cancelarTurno y reprogramarTurno arman una
 * propuesta que el cliente confirma con un botón. La confirmación va por la API
 * de turnos de siempre, que exige sesión y vuelve a validar todo.
 *
 * Las que tocan turnos existentes trabajan solo con los turnos de quien tiene la
 * sesión iniciada en el chat, y solo con los de este negocio.
 */

const fecha = z
  .string({ error: 'Falta la fecha' })
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha tiene que tener formato AAAA-MM-DD');
const hora = z.string({ error: 'Falta la hora' }).regex(/^\d{2}:\d{2}$/, 'La hora tiene que tener formato HH:MM');
const turno = z
  .string({ error: 'Falta el turno' })
  .regex(/^[a-f0-9]{24}$/i, 'El turno tiene que ser uno de los que devolvió verMisTurnos');

const argsSchemas = {
  verDisponibilidad: z.object({ fecha }),
  crearTurno: z.object({ fecha, hora }),
  verMisTurnos: z.object({}),
  cancelarTurno: z.object({ turno }),
  reprogramarTurno: z.object({ turno, fecha, hora }),
};

const TURNO_DESCRIPTION = 'Id del turno, tal como lo devolvió verMisTurnos.';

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
  {
    type: 'function',
    name: 'verMisTurnos',
    description:
      'Devuelve los próximos turnos del cliente en este negocio, con su id. Necesita que el cliente haya iniciado sesión.',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function',
    name: 'cancelarTurno',
    description:
      'Prepara la cancelación de un turno del cliente para que la confirme con un botón. No lo cancela: se cancela recién cuando el cliente confirma.',
    parameters: {
      type: 'object',
      properties: { turno: { type: 'string', description: TURNO_DESCRIPTION } },
      required: ['turno'],
    },
  },
  {
    type: 'function',
    name: 'reprogramarTurno',
    description:
      'Prepara el cambio de un turno del cliente a otro día u horario, para que lo confirme con un botón. No lo cambia: se cambia recién cuando el cliente confirma.',
    parameters: {
      type: 'object',
      properties: {
        turno: { type: 'string', description: TURNO_DESCRIPTION },
        fecha: { type: 'string', description: 'Nuevo día, en formato AAAA-MM-DD.' },
        hora: { type: 'string', description: 'Nueva hora de inicio, en formato HH:MM, tal como la devolvió verDisponibilidad.' },
      },
      required: ['turno', 'fecha', 'hora'],
    },
  },
];

const SLOT_ERRORS = {
  taken: 'Ese horario está ocupado',
  past: 'Ese horario ya pasó',
};

// Días que se miran hacia adelante para sugerir otro con lugar, y horarios que se le pasan al modelo.
export const LOOKAHEAD_DAYS = 7;
export const MAX_SUGGESTED = 12;

const NEEDS_LOGIN = {
  error: 'El cliente no inició sesión. Para ver, cancelar o cambiar sus turnos tiene que ingresar con su cuenta.',
  necesitaIngresar: true,
};

/**
 * @param {{ bookingService: {
 *   availability: Function, upcomingFor: Function, ownUpcoming: Function,
 * } }} deps
 */
export function createTools({ bookingService }) {
  async function freeTimes(business, day) {
    const { slots } = await bookingService.availability({ business, day });
    return { slots, libres: slots.filter((slot) => slot.status === 'free').map((slot) => slot.time) };
  }

  /** El primer día con lugar después de `day`, dentro de la agenda abierta; null si no hay. */
  async function nextDayWithRoom(business, day) {
    for (let offset = 1; offset <= LOOKAHEAD_DAYS; offset += 1) {
      const candidate = addDays(day, offset);
      try {
        const { libres } = await freeTimes(business, candidate);
        if (libres.length > 0) return { fecha: candidate, libres: libres.slice(0, MAX_SUGGESTED) };
      } catch (err) {
        // Pasado el último día de la agenda abierta no hay nada más que mirar.
        if (err instanceof AppError && err.status < 500) return null;
        throw err;
      }
    }
    return null;
  }

  /** Qué ofrecer cuando el horario pedido no se puede: lo libre de ese día, o el próximo día con lugar. */
  async function alternatives(business, day, libres) {
    if (libres.length > 0) return { libres: libres.slice(0, MAX_SUGGESTED) };
    const next = await nextDayWithRoom(business, day);
    return next ? { libres: [], proximoDiaConLugar: next } : { libres: [] };
  }

  /** El horario pedido si está libre; si no, el error con las alternativas para ofrecer. */
  async function freeSlot(business, day, time) {
    const { slots, libres } = await freeTimes(business, day);
    const slot = slots.find((candidate) => candidate.time === time);
    if (slot?.status === 'free') return { slot };
    const error = slot ? SLOT_ERRORS[slot.status] : 'Ese horario no existe en la agenda del negocio';
    return { failure: { error, fecha: day, ...(await alternatives(business, day, libres)) } };
  }

  async function verDisponibilidad(business, { fecha: day }) {
    const { slots, libres } = await freeTimes(business, day);
    const data = { fecha: day, libres, ...(slots.length === 0 ? { cerrado: true } : {}) };
    if (libres.length > 0) return { data };
    const next = await nextDayWithRoom(business, day);
    return { data: next ? { ...data, proximoDiaConLugar: next } : data };
  }

  async function crearTurno(business, { fecha: day, hora: time }) {
    const { slot, failure } = await freeSlot(business, day, time);
    if (failure) return { data: failure };
    return {
      data: { estado: 'esperando_confirmacion_del_cliente', fecha: day, hora: time },
      proposal: { kind: 'book', businessId: business._id.toString(), startsAt: slot.startsAt, day, time },
    };
  }

  async function verMisTurnos(business, _args, { userId }) {
    if (!userId) return { data: NEEDS_LOGIN };
    const bookings = await bookingService.upcomingFor({ userId, businessId: business._id });
    const turnos = bookings.map((booking) => ({ turno: booking.id, fecha: booking.day, hora: booking.time }));
    return { data: turnos.length > 0 ? { turnos } : { turnos, aviso: 'El cliente no tiene turnos próximos acá' } };
  }

  /** Turno propio, futuro y de este negocio; si no, un error para el modelo que no revela turnos ajenos. */
  async function ownBooking(business, bookingId, userId) {
    const booking = await bookingService.ownUpcoming({ bookingId, userId });
    if (booking.business.toString() !== business._id.toString()) {
      throw new AppError(404, 'NOT_FOUND', 'Ese turno no existe');
    }
    return booking;
  }

  async function cancelarTurno(business, { turno: bookingId }, { userId }) {
    if (!userId) return { data: NEEDS_LOGIN };
    const booking = await ownBooking(business, bookingId, userId);
    return {
      data: { estado: 'esperando_confirmacion_del_cliente', fecha: booking.day, hora: booking.time },
      proposal: {
        kind: 'cancel',
        bookingId,
        businessId: business._id.toString(),
        startsAt: booking.startsAt.toISOString(),
        day: booking.day,
        time: booking.time,
      },
    };
  }

  async function reprogramarTurno(business, { turno: bookingId, fecha: day, hora: time }, { userId }) {
    if (!userId) return { data: NEEDS_LOGIN };
    const booking = await ownBooking(business, bookingId, userId);
    if (booking.day === day && booking.time === time) return { data: { error: 'El turno ya es en ese horario' } };
    const { slot, failure } = await freeSlot(business, day, time);
    if (failure) return { data: failure };
    return {
      data: {
        estado: 'esperando_confirmacion_del_cliente',
        antes: { fecha: booking.day, hora: booking.time },
        fecha: day,
        hora: time,
      },
      proposal: {
        kind: 'reschedule',
        bookingId,
        businessId: business._id.toString(),
        startsAt: slot.startsAt,
        day,
        time,
        from: { day: booking.day, time: booking.time, startsAt: booking.startsAt.toISOString() },
      },
    };
  }

  const handlers = { verDisponibilidad, crearTurno, verMisTurnos, cancelarTurno, reprogramarTurno };

  /**
   * Ejecuta un function_call del modelo. Los errores esperables (argumentos
   * malos, fecha fuera de agenda, turno ajeno) vuelven como dato para que el
   * modelo se corrija; cualquier otro error sí corta el pedido.
   *
   * @param {object} business
   * @param {{ name: string, arguments?: object }} call
   * @param {{ userId?: string | null }} [context] Quién tiene la sesión iniciada en el chat.
   * @returns {Promise<{ data: object, proposal?: object }>}
   */
  async function run(business, { name, arguments: args }, { userId = null } = {}) {
    const handler = Object.hasOwn(handlers, name) ? handlers[name] : null;
    if (!handler) return { data: { error: `La herramienta ${name} no existe` } };

    const parsed = argsSchemas[name].safeParse(args ?? {});
    if (!parsed.success) return { data: { error: parsed.error.issues.map((issue) => issue.message).join('; ') } };

    try {
      return await handler(business, parsed.data, { userId });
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
