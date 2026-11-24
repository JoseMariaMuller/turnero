import mongoose from 'mongoose';
import { AppError, unauthorized } from '../lib/errors.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { Booking } from '../models/Booking.js';
import { Business } from '../models/Business.js';
import { EmailToken } from '../models/EmailToken.js';
import { RefreshToken } from '../models/RefreshToken.js';
import { User } from '../models/User.js';

/**
 * Operaciones sobre la propia cuenta. Las dos piden la contraseña actual: un
 * access token robado, por sí solo, no alcanza para tomar ni destruir la cuenta.
 */
export function createAccountService({ config, tokens, hub = null, clock = () => new Date() }) {
  async function verified(userId, password) {
    const user = await User.findById(userId).select('+passwordHash');
    if (!user) throw unauthorized('INVALID_SESSION', 'La sesión venció. Ingresá de nuevo');
    if (!(await verifyPassword(password, user.passwordHash))) {
      // 400 y no 401: la sesión es válida, lo incorrecto es el dato enviado.
      throw new AppError(400, 'WRONG_PASSWORD', 'La contraseña actual no es correcta');
    }
    return user;
  }

  /** Cancela turnos futuros y avisa en vivo que esos horarios quedaron libres. */
  async function releaseBookings(filter, cancelledBy) {
    const now = clock();
    const bookings = await Booking.find({
      ...filter,
      status: 'confirmed',
      startsAt: mongoose.trusted({ $gt: now }),
    }).lean();
    if (bookings.length === 0) return 0;
    await Booking.updateMany(
      { _id: mongoose.trusted({ $in: bookings.map((b) => b._id) }), status: 'confirmed' },
      { $set: { status: 'cancelled', cancelledAt: now, cancelledBy } },
    );
    for (const booking of bookings) {
      hub?.publish(booking.business.toString(), {
        type: 'slot.released',
        businessId: booking.business.toString(),
        startsAt: booking.startsAt.toISOString(),
        day: booking.day,
        time: booking.time,
      });
    }
    return bookings.length;
  }

  /**
   * Cambia la contraseña y cierra todas las sesiones abiertas, en todos los
   * dispositivos. Devuelve una sesión nueva para el dispositivo que hizo el cambio.
   */
  async function changePassword({ userId, currentPassword, newPassword }) {
    const user = await verified(userId, currentPassword);
    if (currentPassword === newPassword) {
      throw new AppError(400, 'SAME_PASSWORD', 'La contraseña nueva tiene que ser distinta de la actual');
    }
    user.passwordHash = await hashPassword(newPassword, config.passwordCost);
    // Los access tokens ya emitidos dejan de servir en el acto; el que se devuelve abajo lleva la versión nueva.
    user.sessionVersion += 1;
    await user.save();
    await tokens.revokeAllForUser(user._id);
    return {
      user: user.toPublic(),
      accessToken: tokens.signAccess(user),
      refreshToken: await tokens.issueRefresh(user._id),
    };
  }

  /**
   * Borra la cuenta y sus datos personales. Los turnos futuros se cancelan (y
   * los horarios se liberan), los negocios propios se dan de baja y los turnos
   * pasados quedan sin datos de la persona.
   */
  async function deleteAccount({ userId, password }) {
    const user = await verified(userId, password);

    await releaseBookings({ user: user._id }, user._id);
    const businesses = await Business.find({ owner: user._id }).select('_id').lean();
    if (businesses.length > 0) {
      const ids = businesses.map((b) => b._id);
      await Business.updateMany({ _id: mongoose.trusted({ $in: ids }) }, { $set: { active: false } });
      await releaseBookings({ business: mongoose.trusted({ $in: ids }) }, user._id);
    }
    await RefreshToken.deleteMany({ user: user._id });
    await EmailToken.deleteMany({ user: user._id });
    await user.deleteOne();
  }

  return { changePassword, deleteAccount };
}
