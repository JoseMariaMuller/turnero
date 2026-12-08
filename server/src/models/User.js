import mongoose from 'mongoose';

export const ROLES = Object.freeze(['customer', 'owner', 'admin']);

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ROLES, default: 'customer' },
    // Sube al cerrar sesión, cambiar la contraseña o el rol: invalida los access tokens ya emitidos.
    sessionVersion: { type: Number, default: 0 },
    // Pasa a true cuando la persona abre un link mandado a ese email.
    emailVerified: { type: Boolean, default: false },
  },
  { timestamps: true },
);

/** Lo único del usuario que sale por la API. */
userSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id.toString(),
    name: this.name,
    email: this.email,
    role: this.role,
    emailVerified: this.emailVerified,
  };
};

export const User = mongoose.model('User', userSchema);
