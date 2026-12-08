/**
 * Gemini falsa para probar el asistente sin clave ni cuota: un servidor HTTP
 * que habla el mismo formato que la Interactions API y responde de forma
 * determinista leyendo el prompt que le manda el servidor real.
 *
 *   node server/scripts/fake-gemini.js [puerto]     (4199 por defecto)
 *
 * y el servidor con GEMINI_API_KEY=cualquiera y
 * GEMINI_API_URL=http://127.0.0.1:4199/v1/interactions
 *
 * Qué contesta, según el último mensaje del cliente:
 * - "precio", "cuánto", "sale": las líneas de la FAQ que tienen un $.
 * - "dónde", "dirección", "llegar", "subte": la sección Ubicación de la FAQ.
 * - "pagar", "tarjeta", "efectivo": la sección Pagos de la FAQ.
 * - "horario", "qué días", "abren", "atienden": el horario de atención del prompt.
 * - "libre", "disponible", "lugar" (sin "turno"): verDisponibilidad de mañana y la lista.
 * - "cancelar": pide verMisTurnos y después cancelarTurno con el primero.
 * - "cambiar", "reprogramar", "mover": pide verMisTurnos, verDisponibilidad
 *   del día de ese turno y reprogramarTurno al primer horario libre.
 * - "turno ... a las HH:MM": pide crearTurno para mañana a esa hora; si no se
 *   puede, ofrece los horarios libres que devolvió la herramienta.
 * - "turno": pide verDisponibilidad para mañana, después crearTurno con el
 *   primer horario libre, y al final avisa que hay que confirmarlo.
 * - cualquier otra cosa: aclara que solo ayuda con lo del negocio.
 */
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const reply = (text) => ({
  id: 'v1_fake',
  status: 'completed',
  steps: [{ type: 'model_output', content: [{ type: 'text', text }] }],
  usage: { total_tokens: 0 },
});

const callTool = (name, args) => ({
  id: 'v1_fake',
  status: 'completed',
  steps: [{ type: 'function_call', id: `fake-${name}`, name, arguments: args }],
  usage: { total_tokens: 0 },
});

const faqOf = (prompt) => prompt.match(/<faq>\n([\s\S]*?)\n<\/faq>/)?.[1] ?? '';

export const OFF_TOPIC_REPLY = 'Solo puedo ayudarte con turnos, horarios, precios y ubicación de este negocio.';

/** Renglones de la sección "## Título" de la FAQ, sin el guion inicial. */
function sectionOf(faq, title) {
  const start = faq.indexOf(`## ${title}\n`);
  if (start === -1) return [];
  const body = faq.slice(start).split('\n').slice(1);
  const end = body.findIndex((line) => line.startsWith('## '));
  return (end === -1 ? body : body.slice(0, end)).filter((line) => line.startsWith('- ')).map((line) => line.slice(2));
}

/** Los renglones "martes: 10:00 a 13:00 ..." del horario de atención que trae el prompt. */
const scheduleOf = (prompt) =>
  prompt.match(/^\s*-?\s*(lunes|martes|miércoles|jueves|viernes|sábado|domingo):.*$/gm)?.map((line) => line.trim()) ?? [];

/** "Hoy es lunes 2026-12-07 ..." → "2026-12-08". */
function tomorrowFrom(prompt) {
  const today = prompt.match(/Hoy es \S+ (\d{4}-\d{2}-\d{2})/)?.[1];
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

const dataOf = (result) => JSON.parse(result.result[0].text);

/** "Te quedan estos horarios libres: ..." con lo que devolvió la herramienta, o el próximo día con lugar. */
function offerAlternatives({ fecha, libres = [], proximoDiaConLugar: next }) {
  if (libres.length > 0) return `Te quedan estos horarios libres el ${fecha}: ${libres.join(', ')}.`;
  if (next) return `El ${fecha} no queda lugar. El ${next.fecha} te quedan estos horarios libres: ${next.libres.join(', ')}.`;
  return 'No encontré horarios libres en los próximos días.';
}

/** Respuesta a la última herramienta que se ejecutó; null si no hay ninguna. */
function afterTool(lastResult, results, intent) {
  const data = dataOf(lastResult);
  switch (lastResult.name) {
    case 'verMisTurnos': {
      if (data.error) return reply('Para eso tenés que ingresar con tu cuenta.');
      const [first] = data.turnos;
      if (!first) return reply('No tenés turnos próximos en este negocio.');
      if (intent === 'cancel') return callTool('cancelarTurno', { turno: first.turno });
      return callTool('verDisponibilidad', { fecha: first.fecha });
    }
    case 'verDisponibilidad': {
      if (intent === 'availability') {
        if (data.libres.length === 0) return reply(offerAlternatives(data));
        return reply(`El ${data.fecha} quedan libres: ${data.libres.slice(0, 8).join(', ')}.`);
      }
      // Si ese día no queda nada, usa el próximo con lugar que sugirió la herramienta.
      const day = data.libres.length > 0 ? data : data.proximoDiaConLugar;
      if (!day) return reply(offerAlternatives(data));
      if (intent === 'reschedule') {
        const [first] = dataOf(results.find((result) => result.name === 'verMisTurnos')).turnos;
        return callTool('reprogramarTurno', { turno: first.turno, fecha: day.fecha, hora: day.libres[0] });
      }
      return callTool('crearTurno', { fecha: day.fecha, hora: day.libres[0] });
    }
    case 'crearTurno':
      if (data.error) return reply(`No pude prepararlo: ${data.error}. ${offerAlternatives(data)}`);
      return reply(`Te dejé listo el turno del ${data.fecha} a las ${data.hora}. Tocá "Confirmar turno" para reservarlo.`);
    case 'cancelarTurno':
      if (data.error) return reply(`No pude prepararlo: ${data.error}.`);
      return reply(`Te dejé lista la cancelación del turno del ${data.fecha} a las ${data.hora}. Tocá "Cancelar turno" para confirmarla.`);
    case 'reprogramarTurno':
      if (data.error) return reply(`No pude prepararlo: ${data.error}. ${offerAlternatives(data)}`);
      return reply(`Te dejé listo el cambio al ${data.fecha} a las ${data.hora}. Tocá "Confirmar cambio" para hacerlo.`);
    default:
      return null;
  }
}

/** Qué quiere hacer el cliente con un turno que ya tiene. */
function intentOf(text) {
  if (/cancel/.test(text)) return 'cancel';
  if (/cambi|reprogram|mov/.test(text)) return 'reschedule';
  if (/libre|disponib|lugar/.test(text) && !/turno/.test(text)) return 'availability';
  return null;
}

/** Decide la próxima respuesta a partir del pedido completo. */
export function respond({ system_instruction: prompt = '', input = [] }) {
  const lastUser = input.findLast((step) => step.type === 'user_input')?.content?.[0]?.text?.toLowerCase() ?? '';
  const results = input.filter((step) => step.type === 'function_result');
  const lastResult = results.at(-1);
  const intent = intentOf(lastUser);

  const next = lastResult ? afterTool(lastResult, results, intent) : null;
  if (next) return next;

  const faq = faqOf(prompt);
  if (/precio|cu[aá]nto|sale/.test(lastUser)) {
    const prices = faq.split('\n').filter((line) => line.includes('$'));
    return reply(prices.length > 0 ? prices.join('\n') : 'No tengo los precios, consultalo con el negocio.');
  }
  if (/d[oó]nde|direcci[oó]n|ubicaci[oó]n|llegar|subte|estaci[oó]n/.test(lastUser)) {
    const place = sectionOf(faq, 'Ubicación');
    return reply(place.length > 0 ? place.join('\n') : 'No tengo la dirección, consultala con el negocio.');
  }
  if (/pag|tarjeta|efectivo|transferencia|d[eé]bito|cr[eé]dito/.test(lastUser)) {
    const payments = sectionOf(faq, 'Pagos');
    return reply(payments.length > 0 ? payments.join('\n') : 'No tengo esa información, consultala con el negocio.');
  }
  if (/horario|qu[eé] d[ií]as|abren|abierto|atienden/.test(lastUser) && !intent) {
    return reply(['Atendemos así:', ...scheduleOf(prompt)].join('\n'));
  }
  if (intent === 'availability') return callTool('verDisponibilidad', { fecha: tomorrowFrom(prompt) });
  if (intent) return callTool('verMisTurnos', {});
  const time = lastUser.match(/\b(\d{1,2}):(\d{2})\b/);
  if (/turno/.test(lastUser) && time) {
    return callTool('crearTurno', { fecha: tomorrowFrom(prompt), hora: `${time[1].padStart(2, '0')}:${time[2]}` });
  }
  if (/turno/.test(lastUser)) return callTool('verDisponibilidad', { fecha: tomorrowFrom(prompt) });
  return reply(OFF_TOPIC_REPLY);
}

export function startFakeGemini(port = 4199) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      let status = 200;
      let payload;
      try {
        payload = respond(JSON.parse(body));
      } catch (err) {
        status = 400;
        payload = { error: { message: `Pedido inválido: ${err.message}` } };
      }
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

/* v8 ignore start -- punto de entrada del script */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] ?? 4199);
  await startFakeGemini(port);
  process.stdout.write(`Gemini falsa escuchando en http://127.0.0.1:${port}/v1/interactions\n`);
}
