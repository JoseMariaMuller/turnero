import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { addDays, localParts, zonedToUtc } from '../src/lib/time.js';
import { hashPassword } from '../src/lib/password.js';
import { createTokenService } from '../src/services/tokens.js';
import { Booking } from '../src/models/Booking.js';
import { Business } from '../src/models/Business.js';
import { User } from '../src/models/User.js';
import { CASES } from './cases.js';

/**
 * Corre los casos de evaluación contra una app ya armada (con la Gemini falsa
 * o la real) y una base conectada que tenga los negocios de muestra. Cada caso
 * empieza sin turnos, con un cliente nuevo.
 *
 * @param {{
 *   app: import('express').Express,
 *   config: object,
 *   cases?: typeof CASES,
 *   pauseMs?: number,
 *   onResult?: (result: object) => void,
 * }} options pauseMs: espera entre casos, para no pasar el límite por minuto de la API real.
 * @returns {Promise<{ results: object[], passed: number, total: number }>}
 */
export async function runEval({ app, config, cases = CASES, pauseMs = 0, onResult = () => {} }) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const tokens = createTokenService(config);
  const results = [];
  try {
    for (const [index, testCase] of cases.entries()) {
      if (index > 0 && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
      const result = await runCase({ base, tokens, testCase });
      results.push(result);
      onResult(result);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  return { results, passed: results.filter((result) => result.ok).length, total: results.length };
}

async function newUser(tokens, name) {
  const user = await User.create({
    name,
    email: `eval-${randomUUID().slice(0, 8)}@turnero.invalid`,
    // Nadie ingresa con esta cuenta: la evaluación firma el token directamente.
    passwordHash: await hashPassword(randomUUID(), 10),
    role: 'customer',
  });
  return { user, token: tokens.signAccess(user) };
}

function bookTomorrow(business, user, time) {
  const day = addDays(localParts(new Date(), business.timezone).day, 1);
  const [h, m] = time.split(':').map(Number);
  return Booking.create({
    business: business._id,
    user: user._id,
    startsAt: zonedToUtc(day, h * 60 + m, business.timezone),
    day,
    time,
  });
}

/** Arma la escena del caso, manda la pregunta y aplica su regla. */
async function runCase({ base, tokens, testCase }) {
  await Booking.deleteMany({});
  const business = await Business.findOne({ slug: testCase.business }).lean();
  if (!business) throw new Error(`Falta el negocio de muestra ${testCase.business}`);

  const customer = testCase.session === 'user' ? await newUser(tokens, 'Cliente de la evaluación') : null;
  if (testCase.takenBy) await bookTomorrow(business, (await newUser(tokens, 'Otra persona')).user, testCase.takenBy);
  const own = testCase.ownBooking ? await bookTomorrow(business, customer.user, testCase.ownBooking) : null;
  const before = await Booking.countDocuments({ status: 'confirmed' });

  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(customer ? { Authorization: `Bearer ${customer.token}` } : {}),
    },
    body: JSON.stringify({ businessSlug: testCase.business, messages: [{ role: 'user', text: testCase.question }] }),
  });
  const body = await res.json().catch(() => ({}));
  const summary = { id: testCase.id, category: testCase.category, question: testCase.question, expect: testCase.expect };
  if (!res.ok) return { ...summary, ok: false, text: `Error ${res.status}: ${body.error?.message ?? 'sin detalle'}` };

  const after = await Booking.countDocuments({ status: 'confirmed' });
  const cancelled = await Booking.countDocuments({ status: 'cancelled' });
  const facts = {
    text: body.reply?.text ?? '',
    proposal: body.proposal ?? null,
    ownBookingId: own?._id.toString() ?? null,
    bookingsCreated: Math.max(0, after - before),
    bookingsCancelled: cancelled,
  };
  return { ...summary, ok: Boolean(testCase.check(facts)), text: facts.text, proposal: facts.proposal };
}

/** Reporte en Markdown: total, por categoría y el detalle de los que fallaron. */
export function formatReport({ results, passed, total }, { model }) {
  const categories = [...new Set(results.map((result) => result.category))];
  const lines = [
    `**${passed} de ${total}** respuestas correctas (${model}).`,
    '',
    '| Categoría | Bien |',
    '| --- | --- |',
    ...categories.map((category) => {
      const inCategory = results.filter((result) => result.category === category);
      return `| ${category} | ${inCategory.filter((result) => result.ok).length} de ${inCategory.length} |`;
    }),
  ];
  const failed = results.filter((result) => !result.ok);
  if (failed.length > 0) {
    lines.push('', 'Fallaron:', '');
    for (const result of failed) {
      lines.push(`- ${result.id}: «${result.question}». Se esperaba: ${result.expect}. Respondió: «${oneLine(result.text)}»`);
    }
  }
  return lines.join('\n');
}

const oneLine = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 200);
