import mongoose from 'mongoose';
import { AppError, duplicateKeyOn, isDuplicateKey, notFound } from '../lib/errors.js';
import { addDays, isValidDay, localParts } from '../lib/time.js';
import { Block } from '../models/Block.js';
import { Booking, toPublicBooking } from '../models/Booking.js';
import { Business } from '../models/Business.js';
import { generateSlots, resolveSlot } from './slots.js';

/**
 * @param {{ hub?: { publish: Function } | null, clock?: () => Date }} deps
 */
export function createBookingService({ hub = null, clock = () => new Date() } = {}) {
  const today = (business) => localParts(clock(), business.timezone).day;
  const lastDay = (business) => addDays(today(business), business.maxAdvanceDays);

  function assertDayInRange(business, day) {
    if (!isValidDay(day)) throw new AppError(400, 'VALIDATION_ERROR', 'La fecha no es válida');
    if (day < today(business) || day > lastDay(business)) {
      throw new AppError(400, 'OUT_OF_RANGE', 'Esa fecha está fuera de la agenda abierta');
    }
  }

  /** El horario pedido, si existe en la agenda, no pasó y está dentro de los días abiertos. */
  function bookableSlot(business, startsAt) {
    if (startsAt.getTime() <= clock().getTime()) {
      throw new AppError(400, 'SLOT_IN_PAST', 'Ese horario ya pasó');
    }
    const slot = resolveSlot(business, startsAt);
    if (!slot) throw new AppError(400, 'INVALID_SLOT', 'Ese horario no existe en la agenda del negocio');
    if (slot.day > lastDay(business)) {
      throw new AppError(400, 'OUT_OF_RANGE', 'Esa fecha está fuera de la agenda abierta');
    }
    return slot;
  }

  const slotBlocked = () => new AppError(409, 'SLOT_TAKEN', 'Ese horario no está disponible');

  /**
   * Inserta el turno; los índices únicos deciden y sus rechazos se vuelven un 409 claro.
   * Contra un bloqueo del dueño, los dos lados escriben y después miran al otro
   * (ver block en services/owner.js): si después de insertar aparece un bloqueo,
   * el turno se borra y gana el bloqueo. Nunca quedan los dos.
   */
  async function insertBooking({ business, userId, startsAt, slot }) {
    if (await Block.exists({ business: business._id, startsAt })) throw slotBlocked();
    let booking;
    try {
      booking = await Booking.create({ business: business._id, user: userId, startsAt, day: slot.day, time: slot.time });
    } catch (err) {
      if (duplicateKeyOn(err, 'startsAt')) {
        throw new AppError(409, 'SLOT_TAKEN', 'Ese horario se acaba de ocupar');
      }
      if (isDuplicateKey(err)) {
        throw new AppError(409, 'ALREADY_BOOKED_THAT_DAY', 'Ya tenés un turno ese día en este negocio');
      }
      throw err;
    }
    if (await Block.exists({ business: business._id, startsAt })) {
      await Booking.deleteOne({ _id: booking._id });
      throw slotBlocked();
    }
    return booking;
  }

  function publish(type, booking) {
    hub?.publish(booking.business.toString(), {
      type,
      businessId: booking.business.toString(),
      startsAt: booking.startsAt.toISOString(),
      day: booking.day,
      time: booking.time,
    });
  }

  /**
   * Reserva un horario. No hay "consultar y después escribir": se intenta el
   * insert y el índice único decide. Entre N pedidos simultáneos, MongoDB
   * acepta uno y los demás reciben E11000, que acá se vuelve un 409.
   */
  async function book({ userId, businessId, startsAt }) {
    const business = await Business.findOne({ _id: businessId, active: true }).lean();
    if (!business) throw notFound('Ese negocio no existe');

    const slot = bookableSlot(business, startsAt);
    const booking = await insertBooking({ business, userId, startsAt, slot });
    publish('slot.booked', booking);
    return toPublicBooking(booking);
  }

  /** Turno confirmado y futuro de esta persona, o 404 (tampoco se confirma que exista uno ajeno). */
  async function ownUpcoming({ bookingId, userId }) {
    const booking = await Booking.findById(bookingId);
    if (!booking || booking.user.toString() !== userId) throw notFound('Ese turno no existe');
    if (booking.status === 'cancelled') throw new AppError(409, 'ALREADY_CANCELLED', 'Ese turno ya estaba cancelado');
    if (booking.startsAt.getTime() <= clock().getTime()) {
      throw new AppError(400, 'BOOKING_IN_PAST', 'Ese turno ya pasó');
    }
    return booking;
  }

  /**
   * Cambia el horario de un turno propio. El índice "un turno por día" obliga a
   * liberar el viejo antes de tomar el nuevo; si el nuevo falla, el viejo se
   * restituye. Mientras tanto no se avisa nada por el canal en vivo, así que
   * nadie ve el horario viejo libre por esos milisegundos.
   */
  async function reschedule({ bookingId, userId, startsAt }) {
    const current = await ownUpcoming({ bookingId, userId });
    if (current.startsAt.getTime() === startsAt.getTime()) {
      throw new AppError(400, 'SAME_SLOT', 'Tu turno ya es en ese horario');
    }
    const business = await Business.findOne({ _id: current.business, active: true }).lean();
    if (!business) throw notFound('Ese negocio no existe');
    const slot = bookableSlot(business, startsAt);

    const previous = await Booking.findOneAndUpdate(
      { _id: current._id, status: 'confirmed' },
      { $set: { status: 'cancelled', cancelledAt: clock(), cancelledBy: userId } },
      { returnDocument: 'after' },
    );
    if (!previous) throw new AppError(409, 'ALREADY_CANCELLED', 'Ese turno ya estaba cancelado');

    let booking;
    try {
      booking = await insertBooking({ business, userId, startsAt, slot });
    } catch (err) {
      await restore(previous);
      throw err;
    }
    publish('slot.released', previous);
    publish('slot.booked', booking);
    return { booking: toPublicBooking(booking), previous: toPublicBooking(previous) };
  }

  /** Vuelve a confirmar un turno liberado por un cambio que no se pudo hacer. */
  async function restore(booking) {
    try {
      await Booking.updateOne(
        { _id: booking._id, status: 'cancelled' },
        { $set: { status: 'confirmed' }, $unset: { cancelledAt: 1, cancelledBy: 1 } },
      );
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
      // Alguien reservó el horario viejo en esos milisegundos: no hay forma de devolverlo.
      throw new AppError(409, 'RESCHEDULE_LOST', 'No se pudo cambiar el turno y tu horario anterior se ocupó');
    }
  }

  /** Turnos confirmados y futuros de una persona en un negocio, del más próximo al más lejano. */
  async function upcomingFor({ userId, businessId }) {
    const bookings = await Booking.find({
      user: userId,
      business: businessId,
      status: 'confirmed',
      startsAt: mongoose.trusted({ $gt: clock() }),
    })
      .sort({ startsAt: 1 })
      .limit(20)
      .lean();
    return bookings.map(toPublicBooking);
  }

  /** Cancela un turno. Pueden hacerlo quien lo reservó, quien administra el negocio o un admin. */
  async function cancel({ bookingId, actor }) {
    const booking = await Booking.findById(bookingId);
    if (!booking) throw notFound('Ese turno no existe');

    let allowed = booking.user.toString() === actor.id || actor.role === 'admin';
    if (!allowed && actor.role === 'owner') {
      allowed = Boolean(await Business.exists({ _id: booking.business, owner: actor.id }));
    }
    // 404 y no 403: no se confirma la existencia de turnos ajenos.
    if (!allowed) throw notFound('Ese turno no existe');

    if (booking.status === 'cancelled') throw new AppError(409, 'ALREADY_CANCELLED', 'Ese turno ya estaba cancelado');
    if (booking.startsAt.getTime() <= clock().getTime()) {
      throw new AppError(400, 'BOOKING_IN_PAST', 'No se puede cancelar un turno que ya pasó');
    }

    const updated = await Booking.findOneAndUpdate(
      { _id: booking._id, status: 'confirmed' },
      { $set: { status: 'cancelled', cancelledAt: clock(), cancelledBy: actor.id } },
      { returnDocument: 'after' },
    );
    if (!updated) throw new AppError(409, 'ALREADY_CANCELLED', 'Ese turno ya estaba cancelado');

    publish('slot.released', updated);
    return toPublicBooking(updated);
  }

  /** Estado de cada horario de un día. Nunca dice quién reservó, salvo "vos". */
  async function availability({ business, day, userId = null }) {
    const date = day ?? today(business);
    assertDayInRange(business, date);

    const [taken, blocks] = await Promise.all([
      Booking.find({ business: business._id, day: date, status: 'confirmed' }).select('startsAt user').lean(),
      Block.find({ business: business._id, day: date }).select('startsAt').lean(),
    ]);
    const byInstant = new Map(taken.map((b) => [b.startsAt.getTime(), b]));
    // Para los clientes, un horario bloqueado por el dueño se ve ocupado, sin dar el motivo.
    const blocked = new Set(blocks.map((b) => b.startsAt.getTime()));
    const now = clock().getTime();

    const slots = generateSlots(business, date).map((slot) => {
      const booking = byInstant.get(slot.startsAt.getTime());
      let status = 'free';
      if (booking || blocked.has(slot.startsAt.getTime())) status = 'taken';
      else if (slot.startsAt.getTime() <= now) status = 'past';
      const mine = Boolean(booking && userId && booking.user.toString() === userId);
      return {
        startsAt: slot.startsAt.toISOString(),
        time: slot.time,
        status,
        mine,
        ...(mine ? { bookingId: booking._id.toString() } : {}),
      };
    });

    return { day: date, today: today(business), lastDay: lastDay(business), slots };
  }

  async function listMine(userId) {
    const bookings = await Booking.find({ user: userId })
      .sort({ startsAt: -1 })
      .limit(100)
      .populate('business', 'name slug category')
      .lean();
    const now = clock().getTime();
    return bookings.map((b) => ({
      ...toPublicBooking(b),
      upcoming: b.status === 'confirmed' && b.startsAt.getTime() > now,
      business: b.business
        ? { id: b.business._id.toString(), name: b.business.name, slug: b.business.slug, category: b.business.category }
        : null,
    }));
  }

  /** Agenda del día para quien administra el negocio: incluye nombre y email de cada cliente. */
  /**
   * Agenda del dueño para un día: los turnos con el cliente, y cada horario con
   * su estado (free, booked, blocked o past) para poder bloquear y desbloquear.
   */
  async function agenda({ business, day }) {
    const date = day ?? today(business);
    if (!isValidDay(date)) throw new AppError(400, 'VALIDATION_ERROR', 'La fecha no es válida');
    const [bookings, blocks] = await Promise.all([
      Booking.find({ business: business._id, day: date, status: 'confirmed' })
        .sort({ startsAt: 1 })
        .populate('user', 'name email')
        .lean(),
      Block.find({ business: business._id, day: date }).lean(),
    ]);
    const booked = new Set(bookings.map((b) => b.startsAt.getTime()));
    const blockByInstant = new Map(blocks.map((b) => [b.startsAt.getTime(), b]));
    const now = clock().getTime();
    const slots = generateSlots(business, date).map(({ startsAt, time }) => {
      const at = startsAt.getTime();
      const block = blockByInstant.get(at);
      let status = 'free';
      if (booked.has(at)) status = 'booked';
      else if (block) status = 'blocked';
      else if (at <= now) status = 'past';
      return { startsAt: startsAt.toISOString(), time, status, ...(block ? { blockId: block._id.toString() } : {}) };
    });
    return {
      day: date,
      today: today(business),
      lastDay: lastDay(business),
      bookings: bookings.map((b) => ({
        ...toPublicBooking(b),
        customer: b.user ? { name: b.user.name, email: b.user.email } : null,
      })),
      slots,
    };
  }

  return { book, reschedule, ownUpcoming, upcomingFor, cancel, availability, listMine, agenda };
}
