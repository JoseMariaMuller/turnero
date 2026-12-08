import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Uso del asistente por negocio y por día (hora del negocio), para el panel
 * del dueño. Solo cuenta: no guarda ningún texto de las conversaciones.
 */
const chatStatSchema = new mongoose.Schema({
  business: { type: ObjectId, ref: 'Business', required: true },
  day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  // Conversaciones empezadas (primer mensaje del cliente) y mensajes respondidos.
  conversations: { type: Number, required: true, default: 0 },
  messages: { type: Number, required: true, default: 0 },
});

chatStatSchema.index({ business: 1, day: 1 }, { unique: true, name: 'uniq_chat_stat_day' });

export const ChatStat = mongoose.model('ChatStat', chatStatSchema);
