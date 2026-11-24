import nodemailer from 'nodemailer';

const MAX_INBOX = 200;

/**
 * Envío de emails detrás de una sola función, `send({ to, subject, text })`.
 * El resto del servidor no sabe cómo sale el mail; lo decide la configuración:
 *
 * - `console`: lo escribe en el log. Es el valor por defecto en desarrollo: el
 *   link de recuperación aparece en la terminal y no hace falta ninguna cuenta.
 * - `memory`: lo guarda en una bandeja en memoria que los tests pueden leer.
 * - `smtp`: lo manda por el servidor SMTP de las variables SMTP_*.
 * - `none`: no hay envío configurado. `enabled` queda en false y quien llama
 *   decide qué decirle a la persona, en vez de prometer un mail que no sale.
 *
 * Solo texto plano: los nombres que escriben las personas nunca se interpretan como HTML.
 */
export function createMailer({ config, logger, createSmtp = nodemailer.createTransport }) {
  const { transport, from, smtp } = config.mail;
  const inbox = [];
  let smtpClient = null;

  const senders = {
    async console(message) {
      logger.info('mail', message);
    },
    async memory(message) {
      inbox.push({ ...message, sentAt: new Date().toISOString() });
      if (inbox.length > MAX_INBOX) inbox.shift();
    },
    async smtp(message) {
      smtpClient ??= createSmtp({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass } } : {}),
      });
      await smtpClient.sendMail({ from, ...message });
    },
    async none() {
      // Sin destinatario ni contenido: el log no debe servir para saber quién pidió qué.
      logger.warn('mail_not_sent', { reason: 'no hay transporte de email configurado' });
    },
  };

  return {
    transport,
    enabled: transport !== 'none',
    /** Bandeja de desarrollo. Solo se llena con el transporte `memory`. */
    inbox,
    send: ({ to, subject, text }) => senders[transport]({ to, subject, text }),
  };
}
