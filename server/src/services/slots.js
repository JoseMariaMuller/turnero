import { localParts, minutesToTime, weekdayOf, zonedToUtc } from '../lib/time.js';

/**
 * Los horarios no se guardan: se derivan de la agenda del negocio.
 * Solo existe un documento cuando alguien reserva.
 */
export function generateSlots(business, day) {
  const weekday = weekdayOf(day);
  const slots = [];
  const seen = new Set();
  const ranges = business.schedule
    .filter((range) => range.weekday === weekday)
    .sort((a, b) => a.open - b.open);

  for (const range of ranges) {
    for (let start = range.open; start + business.slotMinutes <= range.close; start += business.slotMinutes) {
      const startsAt = zonedToUtc(day, start, business.timezone);
      if (!startsAt || seen.has(startsAt.getTime())) continue;
      seen.add(startsAt.getTime());
      slots.push({ startsAt, time: minutesToTime(start) });
    }
  }
  return slots;
}

/**
 * Valida que un instante sea un horario real del negocio.
 * Devuelve { day, time } en hora local o null.
 */
export function resolveSlot(business, startsAt) {
  const { day } = localParts(startsAt, business.timezone);
  const match = generateSlots(business, day).find((slot) => slot.startsAt.getTime() === startsAt.getTime());
  return match ? { day, time: match.time } : null;
}

/** Explica por qué una agenda no sirve, o null si está bien. */
export function gridProblem({ slotMinutes, schedule }) {
  const byDay = new Map();
  for (const range of schedule) {
    if (range.open >= range.close) return 'Cada franja tiene que abrir antes de cerrar';
    if (range.close - range.open < slotMinutes) return 'Cada franja tiene que alcanzar para un turno';
    const list = byDay.get(range.weekday) ?? [];
    if (list.some((other) => range.open < other.close && other.open < range.close)) {
      return 'Las franjas de un mismo día no pueden superponerse';
    }
    list.push(range);
    byDay.set(range.weekday, list);
  }
  return null;
}
