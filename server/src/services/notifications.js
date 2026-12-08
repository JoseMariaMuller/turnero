import mongoose from 'mongoose';
import { bookingConfirmedEmail, bookingReminderEmail } from '../mail/templates.js';
import { Booking } from '../models/Booking.js';
import { Business } from '../models/Business.js';
import { User } from '../models/User.js';

// Recordatorios por pasada: acota el trabajo si el servidor estuvo apagado mucho tiempo.
export const REMINDER_BATCH = 100;
const HOUR_MS = 60 * 60 * 1000;

/** "martes 8 de diciembre a las 10:00", en la hora del negocio. */
export function describeWhen(startsAt, timeZone) {
  const date = new Date(startsAt);
  const day = new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone }).format(
    date,
  );
  const time = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(
    date,
  );
  return `${day.replace(',', '')} a las ${time}`;
}

/**
 * Mails de turnos: confirmación al reservar o cambiar, y recordatorio antes
 * del turno. Salen por el mailer de siempre (SMTP de un plan gratis, o el log
 * en desarrollo). Por defecto solo a emails confirmados: así nadie puede usar
 * una cuenta con el email de otra persona para llenarle la casilla.
 */
export function createNotifier({ config, mailer, logger, clock = () => new Date() }) {
  const { bookingEmails, reminderHoursBefore } = config.notifications;
  const enabled = bookingEmails !== 'off' && mailer.enabled;
  const myBookingsLink = (origin) => (origin ? `${origin}/mis-turnos` : null);

  /** Destinatario y negocio del turno; null si no corresponde mandarle mail. */
  async function recipient(userId, businessId) {
    const [user, business] = await Promise.all([User.findById(userId).lean(), Business.findById(businessId).lean()]);
    if (!user || !business) return null;
    if (bookingEmails === 'verified' && !user.emailVerified) return null;
    return { user, business };
  }

  /**
   * Confirmación de un turno recién reservado o cambiado (`previous` es el turno anterior).
   * @param {string} userId
   * @param {{ businessId: string, startsAt: string }} booking Como lo devuelve la API.
   */
  async function bookingConfirmed(userId, booking, { previous = null, origin = config.publicOrigin } = {}) {
    if (!enabled) return false;
    const found = await recipient(userId, booking.businessId);
    if (!found) return false;
    const { user, business } = found;
    const zone = business.timezone;
    await mailer.send({
      to: user.email,
      ...bookingConfirmedEmail({
        name: user.name,
        businessName: business.name,
        when: describeWhen(booking.startsAt, zone),
        previous: previous ? describeWhen(previous.startsAt, zone) : null,
        link: myBookingsLink(origin),
      }),
    });
    return true;
  }

  /**
   * Manda los recordatorios de los turnos que empiezan dentro de las próximas
   * REMINDER_HOURS_BEFORE horas. No recuerda los reservados ya dentro de esa
   * ventana: la confirmación es reciente. Cada turno se marca antes de enviar,
   * con un update atómico, así dos servidores (o dos pasadas) no lo mandan dos veces.
   */
  async function sendDueReminders() {
    if (!enabled) return { sent: 0 };
    const now = clock();
    const windowMs = reminderHoursBefore * HOUR_MS;
    // reminderSentAt: null también encuentra los turnos donde el campo no existe.
    const due = await Booking.find({
      status: 'confirmed',
      startsAt: mongoose.trusted({ $gt: now, $lte: new Date(now.getTime() + windowMs) }),
      reminderSentAt: null,
    })
      .sort({ startsAt: 1 })
      .limit(REMINDER_BATCH)
      .lean();

    let sent = 0;
    for (const booking of due) {
      const claimed = await Booking.findOneAndUpdate(
        { _id: booking._id, status: 'confirmed', reminderSentAt: null },
        { $set: { reminderSentAt: now } },
      );
      if (!claimed) continue;
      // Reservado ya dentro de la ventana: queda marcado, sin mail.
      if (booking.createdAt.getTime() > booking.startsAt.getTime() - windowMs) continue;
      try {
        const found = await recipient(booking.user, booking.business);
        if (!found) continue;
        await mailer.send({
          to: found.user.email,
          ...bookingReminderEmail({
            name: found.user.name,
            businessName: found.business.name,
            when: describeWhen(booking.startsAt, found.business.timezone),
            link: myBookingsLink(config.publicOrigin),
          }),
        });
        sent += 1;
      } catch (err) {
        // Queda marcado igual: mejor un recordatorio perdido que uno repetido en cada pasada.
        logger.error('reminder_failed', { booking: booking._id.toString(), error: err.message });
      }
    }
    if (sent > 0) logger.info('reminders_sent', { sent });
    return { sent };
  }

  return { enabled, bookingConfirmed, sendDueReminders };
}
