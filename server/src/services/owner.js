import mongoose from 'mongoose';
import { AppError, isDuplicateKey, notFound } from '../lib/errors.js';
import { addDays, localParts } from '../lib/time.js';
import { Block, toPublicBlock } from '../models/Block.js';
import { Booking } from '../models/Booking.js';
import { ChatStat } from '../models/ChatStat.js';
import { generateSlots, resolveSlot } from './slots.js';

export const WEEK_DAYS = 7;

/**
 * Lo que ve y hace el dueño en su panel, además de la agenda del día:
 * la semana, los horarios bloqueados y el uso del asistente.
 *
 * @param {{ hub?: { publish: Function } | null, clock?: () => Date }} deps
 */
export function createOwnerService({ hub = null, clock = () => new Date() } = {}) {
  const today = (business) => localParts(clock(), business.timezone).day;

  // Para los clientes un bloqueo es un horario que se ocupa o se libera: mismos avisos en vivo.
  function publish(type, block) {
    hub?.publish(block.business.toString(), {
      type,
      businessId: block.business.toString(),
      startsAt: block.startsAt.toISOString(),
      day: block.day,
      time: block.time,
    });
  }

  /**
   * Bloquea un horario libre. Igual que insertBooking pero al revés: escribe el
   * bloqueo y después mira si hay un turno; si lo hay, borra el bloqueo y avisa.
   */
  async function block({ business, startsAt, userId }) {
    if (startsAt.getTime() <= clock().getTime()) throw new AppError(400, 'SLOT_IN_PAST', 'Ese horario ya pasó');
    const slot = resolveSlot(business, startsAt);
    if (!slot) throw new AppError(400, 'INVALID_SLOT', 'Ese horario no existe en la agenda del negocio');

    const hasBooking = () => Booking.exists({ business: business._id, startsAt, status: 'confirmed' });
    const taken = () => new AppError(409, 'SLOT_TAKEN', 'Ese horario ya tiene un turno. Cancelalo antes de bloquearlo');
    if (await hasBooking()) throw taken();

    let created;
    try {
      created = await Block.create({ business: business._id, startsAt, day: slot.day, time: slot.time, createdBy: userId });
    } catch (err) {
      if (isDuplicateKey(err)) throw new AppError(409, 'ALREADY_BLOCKED', 'Ese horario ya estaba bloqueado');
      throw err;
    }
    if (await hasBooking()) {
      await Block.deleteOne({ _id: created._id });
      throw taken();
    }
    publish('slot.booked', created);
    return toPublicBlock(created);
  }

  async function unblock({ business, blockId }) {
    const removed = await Block.findOneAndDelete({ _id: blockId, business: business._id });
    if (!removed) throw notFound('Ese bloqueo no existe');
    publish('slot.released', removed);
    return toPublicBlock(removed);
  }

  /** Los próximos siete días desde `from` (hoy por defecto), con los turnos de cada uno. */
  async function week({ business, from }) {
    const first = from ?? today(business);
    const days = Array.from({ length: WEEK_DAYS }, (_, offset) => addDays(first, offset));
    const range = mongoose.trusted({ $gte: days[0], $lte: days.at(-1) });
    const [bookings, blocks] = await Promise.all([
      Booking.find({ business: business._id, day: range, status: 'confirmed' })
        .sort({ startsAt: 1 })
        .populate('user', 'name')
        .lean(),
      Block.find({ business: business._id, day: range }).select('day').lean(),
    ]);
    return {
      from: first,
      today: today(business),
      days: days.map((day) => ({
        day,
        slots: generateSlots(business, day).length,
        blocked: blocks.filter((b) => b.day === day).length,
        bookings: bookings
          .filter((b) => b.day === day)
          .map((b) => ({ id: b._id.toString(), time: b.time, customer: b.user?.name ?? null })),
      })),
    };
  }

  /** Suma una conversación (si es el primer mensaje) y un mensaje al día de hoy del negocio. */
  async function recordChat({ business, firstMessage }) {
    const filter = { business: business._id, day: today(business) };
    const update = { $inc: { messages: 1, conversations: firstMessage ? 1 : 0 } };
    try {
      await ChatStat.updateOne(filter, update, { upsert: true });
    } catch (err) {
      // Dos primeros mensajes del día a la vez: uno inserta y el otro reintenta y suma.
      if (!isDuplicateKey(err)) throw err;
      await ChatStat.updateOne(filter, update);
    }
  }

  /** Conversaciones con el asistente: hoy, los últimos siete días y desde siempre. */
  async function chatStats({ business }) {
    const now = today(business);
    const weekStart = addDays(now, -(WEEK_DAYS - 1));
    const stats = await ChatStat.find({ business: business._id }).select('day conversations messages').lean();
    const sum = (rows) =>
      rows.reduce((acc, row) => ({ conversations: acc.conversations + row.conversations, messages: acc.messages + row.messages }), {
        conversations: 0,
        messages: 0,
      });
    return {
      today: sum(stats.filter((row) => row.day === now)),
      week: sum(stats.filter((row) => row.day >= weekStart && row.day <= now)),
      total: sum(stats),
    };
  }

  return { block, unblock, week, recordChat, chatStats };
}
