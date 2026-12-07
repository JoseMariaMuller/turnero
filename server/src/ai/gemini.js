import { AppError } from '../lib/errors.js';

/**
 * Cliente mínimo de la Interactions API de Gemini (v1, estable), con fetch y
 * sin SDK. Solo se ocupa del transporte: armar el pedido, cortar si tarda
 * demasiado y traducir las fallas de Google a errores propios de la app.
 *
 * La clave viaja en el header x-goog-api-key y nunca en la URL, así no queda
 * en logs de proxies. Con store=false Google no guarda la conversación: el
 * historial lo manda el cliente en cada pedido.
 */
export const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1/interactions';

// Tope de la respuesta: un chat de turnos no necesita más y cuida la cuota gratis.
const MAX_OUTPUT_TOKENS = 600;

const unavailable = () =>
  new AppError(502, 'AI_UNAVAILABLE', 'El asistente no está disponible ahora. Probá de nuevo en un rato');
const busy = () =>
  new AppError(429, 'AI_BUSY', 'El asistente está recibiendo muchas consultas. Probá de nuevo en un minuto');
const timedOut = () => new AppError(504, 'AI_TIMEOUT', 'El asistente tardó demasiado en responder. Probá de nuevo');

/**
 * @param {{
 *   apiKey: string,
 *   model: string,
 *   timeoutMs: number,
 *   url?: string,
 *   logger: { info: Function, warn: Function, error: Function },
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export function createGeminiClient({ apiKey, model, timeoutMs, url = GEMINI_URL, logger, fetchImpl = fetch }) {
  // Algunos errores de fetch citan el valor del header ("... is an invalid header value"): nunca al log.
  const redact = (text) => String(text).replaceAll(apiKey, '[clave oculta]');

  const isTimeout = (err) => err?.name === 'TimeoutError';

  async function send(payload) {
    try {
      return await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (isTimeout(err)) {
        logger.warn('ai_timeout', { model, timeoutMs });
        throw timedOut();
      }
      logger.error('ai_error', { model, detail: redact(err?.message ?? err) });
      throw unavailable();
    }
  }

  /** El mismo AbortSignal corta la lectura del cuerpo: un cuelgue a mitad de respuesta también es timeout. */
  async function readJson(res) {
    try {
      return await res.json();
    } catch (err) {
      if (isTimeout(err)) {
        logger.warn('ai_timeout', { model, timeoutMs });
        throw timedOut();
      }
      return null;
    }
  }

  /**
   * Crea una interacción y devuelve la respuesta cruda de la API ({ status, steps, usage }).
   *
   * @param {{ systemInstruction: string, input: object[], tools?: object[] }} request
   */
  async function createInteraction({ systemInstruction, input, tools = [] }) {
    const started = Date.now();
    const res = await send({
      model,
      system_instruction: systemInstruction,
      input,
      ...(tools.length > 0 ? { tools } : {}),
      store: false,
      generation_config: { max_output_tokens: MAX_OUTPUT_TOKENS },
    });
    const body = await readJson(res);

    if (!res.ok) {
      // El mensaje de Google ayuda a diagnosticar (clave inválida, modelo inexistente) y no incluye la clave.
      const detail = body?.error?.message ? redact(body.error.message) : null;
      logger.error('ai_error', { model, status: res.status, detail });
      throw res.status === 429 ? busy() : unavailable();
    }
    if (!body || !Array.isArray(body.steps) || body.status === 'failed' || body.status === 'cancelled') {
      logger.error('ai_error', { model, status: res.status, detail: `interacción ${body?.status ?? 'ilegible'}` });
      throw unavailable();
    }

    logger.info('ai_interaction', {
      model,
      status: body.status,
      ms: Date.now() - started,
      tokens: body.usage?.total_tokens ?? null,
    });
    return body;
  }

  return { model, createInteraction };
}
