/**
 * Utilidades de fecha con zona horaria, sin dependencias.
 *
 * Convención: `day` es un string 'YYYY-MM-DD' en la zona del negocio y los minutos
 * se cuentan desde la medianoche local. Los instantes siempre viajan en UTC.
 */

const formatters = new Map();
const pad = (n) => String(n).padStart(2, '0');

function formatter(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

function wallClock(ms, timeZone) {
  const out = {};
  for (const part of formatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  }
  return out;
}

export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || timeZone.length === 0) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Diferencia (hora local − UTC) en milisegundos para un instante dado. */
export function tzOffsetMs(ms, timeZone) {
  const p = wallClock(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Día y minutos locales de un instante. */
export function localParts(date, timeZone) {
  const p = wallClock(date.getTime(), timeZone);
  return { day: `${p.year}-${pad(p.month)}-${pad(p.day)}`, minutes: p.hour * 60 + p.minute };
}

export function isValidDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** 0 = domingo … 6 = sábado. */
export function weekdayOf(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDays(day, amount) {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + amount));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function minutesToTime(minutes) {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/**
 * Convierte (día local, minutos desde medianoche) al instante UTC.
 * Devuelve null si esa hora no existe ese día (salto de horario de verano).
 */
export function zonedToUtc(day, minutes, timeZone) {
  const [y, m, d] = day.split('-').map(Number);
  const naive = Date.UTC(y, m - 1, d, 0, minutes);
  let utc = naive - tzOffsetMs(naive, timeZone);
  utc = naive - tzOffsetMs(utc, timeZone);
  const result = new Date(utc);
  const check = localParts(result, timeZone);
  const expectedDay = minutes >= 1440 ? addDays(day, 1) : day;
  if (check.day !== expectedDay || check.minutes !== minutes % 1440) return null;
  return result;
}
