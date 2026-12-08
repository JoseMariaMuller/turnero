import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

const bookingSchema = new mongoose.Schema(
  {
    business: { type: ObjectId, ref: 'Business', required: true },
    user: { type: ObjectId, ref: 'User', required: true },
    startsAt: { type: Date, required: true },
    // Día y hora locales del negocio, desnormalizados al reservar.
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    time: { type: String, required: true, match: /^\d{2}:\d{2}$/ },
    status: { type: String, enum: ['confirmed', 'cancelled'], default: 'confirmed' },
    cancelledAt: { type: Date },
    cancelledBy: { type: ObjectId, ref: 'User' },
    // Cuándo salió el recordatorio por mail; sin valor, todavía no salió.
    reminderSentAt: { type: Date },
  },
  { timestamps: true },
);

/**
 * Corazón de la garantía de concurrencia: MongoDB rechaza el segundo insert
 * confirmado para el mismo (negocio, horario). El filtro parcial deja que un
 * turno cancelado libere el horario sin borrar historial.
 */
bookingSchema.index(
  { business: 1, startsAt: 1 },
  { unique: true, partialFilterExpression: { status: 'confirmed' }, name: 'uniq_active_slot' },
);

/** Una persona, un turno activo por negocio por día. También lo arbitra el índice. */
bookingSchema.index(
  { business: 1, user: 1, day: 1 },
  { unique: true, partialFilterExpression: { status: 'confirmed' }, name: 'uniq_user_day' },
);

bookingSchema.index({ user: 1, startsAt: -1 });
bookingSchema.index({ business: 1, day: 1 });
/** Para buscar los turnos confirmados que necesitan recordatorio. */
bookingSchema.index({ startsAt: 1 }, { partialFilterExpression: { status: 'confirmed' }, name: 'confirmed_by_start' });

export function toPublicBooking(b) {
  return {
    id: b._id.toString(),
    // Con populate, un negocio borrado llega como null.
    businessId: (b.business?._id ?? b.business)?.toString() ?? null,
    startsAt: b.startsAt.toISOString(),
    day: b.day,
    time: b.time,
    status: b.status,
  };
}

export const Booking = mongoose.model('Booking', bookingSchema);
