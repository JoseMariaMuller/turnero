import mongoose from 'mongoose';

export const EMAIL_TOKEN_PURPOSES = Object.freeze(['reset', 'verify']);

/**
 * Link de un solo uso mandado por email: para elegir una contraseña nueva
 * (`reset`) o para confirmar que el email es de quien creó la cuenta (`verify`).
 */
const emailTokenSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    purpose: { type: String, enum: EMAIL_TOKEN_PURPOSES, required: true },
    // Solo el SHA-256: quien lea la base no puede armar el link.
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// MongoDB borra solo los vencidos.
emailTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const EmailToken = mongoose.model('EmailToken', emailTokenSchema);
