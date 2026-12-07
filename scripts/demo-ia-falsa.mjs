// Demo completa con el asistente prendido y sin clave de Gemini: levanta la Gemini falsa
// (server/scripts/fake-gemini.js) y el servidor con base en memoria apuntando a ella.
// Uso: npm run demo:ia-falsa
import { startFakeGemini } from '../server/scripts/fake-gemini.js';

const FAKE_PORT = Number(process.env.FAKE_GEMINI_PORT ?? 4199);

await startFakeGemini(FAKE_PORT);
process.env.GEMINI_API_KEY = 'clave-falsa-demo';
process.env.GEMINI_API_URL = `http://127.0.0.1:${FAKE_PORT}/v1/interactions`;
process.stdout.write(`Asistente con Gemini falsa en el puerto ${FAKE_PORT}. Probá "¿cuánto sale?", "¿dónde quedan?" o "quiero un turno".\n`);

await import('../server/scripts/memory-server.js');
