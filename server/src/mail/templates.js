/** Textos de los emails. Texto plano, en el mismo tono que la interfaz. */

const duration = (minutes) => {
  if (minutes < 120) return `${minutes} minutos`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} horas` : `${Math.round(hours / 24)} días`;
};

export function resetEmail({ name, link, ttlMinutes }) {
  return {
    subject: 'Elegí una contraseña nueva para Turnero Live',
    text: [
      `Hola, ${name}:`,
      '',
      'Alguien pidió cambiar la contraseña de tu cuenta de Turnero Live. Si fuiste vos, entrá a este link y elegí una nueva:',
      '',
      link,
      '',
      `El link sirve una sola vez y vence en ${duration(ttlMinutes)}.`,
      'Si no fuiste vos, no hagas nada: tu contraseña sigue siendo la misma.',
    ].join('\n'),
  };
}

export function verifyEmail({ name, link, ttlMinutes }) {
  return {
    subject: 'Confirmá tu email en Turnero Live',
    text: [
      `Hola, ${name}:`,
      '',
      'Para confirmar que este email es tuyo, entrá a este link:',
      '',
      link,
      '',
      `El link sirve una sola vez y vence en ${duration(ttlMinutes)}.`,
      'Si no creaste una cuenta en Turnero Live, ignorá este mensaje.',
    ].join('\n'),
  };
}

const signOff = (link) => (link ? ['', `Para ver o cancelar tus turnos: ${link}`] : []);

/** Confirmación al reservar; con `previous`, avisa que el turno cambió de horario. */
export function bookingConfirmedEmail({ name, businessName, when, previous = null, link = null }) {
  return {
    subject: previous ? `Tu turno en ${businessName} cambió` : `Turno confirmado en ${businessName}`,
    text: [
      `Hola, ${name}:`,
      '',
      previous
        ? `Tu turno en ${businessName} pasó del ${previous} al ${when}.`
        : `Tu turno en ${businessName} quedó reservado para el ${when}.`,
      'Si no podés ir, cancelalo así otra persona puede usar el horario.',
      ...signOff(link),
    ].join('\n'),
  };
}

export function bookingReminderEmail({ name, businessName, when, link = null }) {
  return {
    subject: `Recordatorio: tu turno en ${businessName}`,
    text: [
      `Hola, ${name}:`,
      '',
      `Te recordamos tu turno en ${businessName}: ${when}.`,
      'Si no podés ir, cancelalo así otra persona puede usar el horario.',
      ...signOff(link),
    ].join('\n'),
  };
}
