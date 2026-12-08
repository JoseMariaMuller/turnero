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
 * - "dónde", "dirección", "ubicación": la línea "Dirección:" de la FAQ.
 * - "turno": pide verDisponibilidad para mañana, después crearTurno con el
 *   primer horario libre, y al final avisa que hay que confirmarlo.
 * - cualquier otra cosa: un saludo.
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

/** "Hoy es lunes 2026-12-07 ..." → "2026-12-08". */
function tomorrowFrom(prompt) {
  const today = prompt.match(/Hoy es \S+ (\d{4}-\d{2}-\d{2})/)?.[1];
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** Decide la próxima respuesta a partir del pedido completo. */
export function respond({ system_instruction: prompt = '', input = [] }) {
  const lastUser = input.findLast((step) => step.type === 'user_input')?.content?.[0]?.text?.toLowerCase() ?? '';
  const results = input.filter((step) => step.type === 'function_result');
  const lastResult = results.at(-1);

  if (lastResult?.name === 'verDisponibilidad') {
    const { fecha, libres = [] } = JSON.parse(lastResult.result[0].text);
    if (libres.length === 0) return reply(`El ${fecha} no hay horarios libres. ¿Probamos otro día?`);
    return callTool('crearTurno', { fecha, hora: libres[0] });
  }
  if (lastResult?.name === 'crearTurno') {
    const data = JSON.parse(lastResult.result[0].text);
    if (data.error) return reply(`No pude prepararlo: ${data.error}.`);
    return reply(`Te dejé listo el turno del ${data.fecha} a las ${data.hora}. Tocá "Confirmar turno" para reservarlo.`);
  }

  const faq = faqOf(prompt);
  if (/precio|cu[aá]nto|sale/.test(lastUser)) {
    const prices = faq.split('\n').filter((line) => line.includes('$'));
    return reply(prices.length > 0 ? prices.join('\n') : 'No tengo los precios, consultalo con el negocio.');
  }
  if (/d[oó]nde|direcci[oó]n|ubicaci[oó]n/.test(lastUser)) {
    const address = faq.split('\n').find((line) => line.includes('Dirección'));
    return reply(address ?? 'No tengo la dirección, consultala con el negocio.');
  }
  if (/turno/.test(lastUser)) return callTool('verDisponibilidad', { fecha: tomorrowFrom(prompt) });
  return reply('¡Hola! Soy el asistente de prueba. ¿En qué te ayudo?');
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
