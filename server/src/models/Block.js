import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Horario que el dueño cerró a mano (un trámite, un feriado propio). Para los
 * clientes se ve ocupado. El índice único evita bloquear dos veces lo mismo;
 * contra las reservas se arbitra en el servicio (ver insertBooking y block).
 */
const blockSchema = new mongoose.Schema(
  {
    business: { type: ObjectId, ref: 'Business', required: true },
    startsAt: { type: Date, required: true },
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    time: { type: String, required: true, match: /^\d{2}:\d{2}$/ },
    createdBy: { type: ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

blockSchema.index({ business: 1, startsAt: 1 }, { unique: true, name: 'uniq_block_slot' });
blockSchema.index({ business: 1, day: 1 });

export const toPublicBlock = (b) => ({
  id: b._id.toString(),
  startsAt: b.startsAt.toISOString(),
  day: b.day,
  time: b.time,
});

export const Block = mongoose.model('Block', blockSchema);
