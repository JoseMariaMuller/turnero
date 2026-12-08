import { isDuplicateKey } from '../lib/errors.js';
import { ChatUsage } from '../models/ChatUsage.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Tope global de mensajes al asistente por día UTC, para que el sitio no
 * agote la cuota de Gemini. Se cuenta en MongoDB y no en memoria: en Render
 * gratis el servidor se apaga al rato de no recibir visitas, y un contador en
 * memoria volvería a cero en cada arranque.
 *
 * @param {{ limit: number, clock?: () => Date }} options
 */
export function createDailyBudget({ limit, clock = () => new Date() }) {
  async function increment(day, expiresAt) {
    return ChatUsage.findOneAndUpdate(
      { day },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt } },
      { upsert: true, returnDocument: 'after', lean: true },
    );
  }

  /**
   * Reserva un mensaje del cupo de hoy. El $inc es atómico: entre pedidos
   * simultáneos nunca se pasa del tope.
   *
   * @returns {Promise<boolean>} true si quedaba cupo.
   */
  async function take() {
    const now = clock();
    const day = now.toISOString().slice(0, 10);
    // Se guarda un día más de lo necesario y después MongoDB lo borra.
    const expiresAt = new Date(Date.parse(`${day}T00:00:00Z`) + 2 * DAY_MS);
    let usage;
    try {
      usage = await increment(day, expiresAt);
    } catch (err) {
      // Dos upserts simultáneos del primer mensaje del día: uno inserta y el otro reintenta y suma.
      if (!isDuplicateKey(err)) throw err;
      usage = await increment(day, expiresAt);
    }
    return usage.count <= limit;
  }

  return { take };
}
