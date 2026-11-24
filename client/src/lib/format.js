/**
 * Fechas para mostrar. Los días ('AAAA-MM-DD') y las horas ('HH:mm') llegan ya
 * en la zona horaria del negocio: acá nunca se usa la zona del navegador.
 */

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const WEEKDAYS_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

const pad = (n) => String(n).padStart(2, '0');

function toDate(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export const isDay = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

export const weekdayOf = (day) => toDate(day).getUTCDay();

export function addDays(day, amount) {
  const date = toDate(day);
  date.setUTCDate(date.getUTCDate() + amount);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** Lista de días desde `from` hasta `to`, ambos incluidos. */
export function dayRange(from, to) {
  const days = [];
  for (let day = from; day <= to && days.length < 120; day = addDays(day, 1)) days.push(day);
  return days;
}

/** "martes 10 de noviembre" */
export function formatDayLong(day) {
  const date = toDate(day);
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} de ${MONTHS[date.getUTCMonth()]}`;
}

/** Fecha de un instante ISO, en UTC: "10 de noviembre de 2026". Para fechas de alta, donde la hora no importa. */
export function formatInstantDay(iso) {
  const date = new Date(iso);
  return `${date.getUTCDate()} de ${MONTHS[date.getUTCMonth()]} de ${date.getUTCFullYear()}`;
}

/** Partes cortas para el selector de días: { weekday: 'mar', number: 10 } */
export function dayParts(day) {
  const date = toDate(day);
  return { weekday: WEEKDAYS_SHORT[date.getUTCDay()], number: date.getUTCDate() };
}

export function minutesToTime(minutes) {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export function timeToMinutes(time) {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

/** "30 minutos", "1 hora", "1 hora y 30 minutos" */
export function formatDuration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hours = h === 0 ? '' : h === 1 ? '1 hora' : `${h} horas`;
  const mins = m === 0 ? '' : `${m} minutos`;
  return hours && mins ? `${hours} y ${mins}` : hours || mins;
}

/** Agrupa horarios en mañana, tarde y noche. */
export function groupByPartOfDay(slots) {
  const groups = [
    { label: 'Mañana', slots: [] },
    { label: 'Tarde', slots: [] },
    { label: 'Noche', slots: [] },
  ];
  for (const slot of slots) {
    const minutes = timeToMinutes(slot.time);
    const index = minutes < 13 * 60 ? 0 : minutes < 20 * 60 ? 1 : 2;
    groups[index].slots.push(slot);
  }
  return groups.filter((group) => group.slots.length > 0);
}
