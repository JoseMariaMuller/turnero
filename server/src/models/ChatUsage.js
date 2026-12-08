import mongoose from 'mongoose';

/** Mensajes al asistente por día (UTC), para el tope global diario. Un documento por día. */
const chatUsageSchema = new mongoose.Schema({
  // "2026-12-07": el día UTC del contador.
  day: { type: String, required: true, unique: true },
  count: { type: Number, required: true, default: 0 },
  expiresAt: { type: Date, required: true },
});

// MongoDB borra solo los contadores de días que ya pasaron.
chatUsageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const ChatUsage = mongoose.model('ChatUsage', chatUsageSchema);
