import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Preguntas frecuentes de cada negocio: server/src/ai/faq/<slug>.md, y
 * _general.md como respaldo para los negocios que no tienen la suya. El guion
 * bajo hace que la general nunca choque con un slug real.
 *
 * Se leen en cada pedido (son archivos chicos): editar una FAQ no necesita
 * reiniciar el servidor.
 */
export const FAQ_DIR = path.resolve(import.meta.dirname, 'faq');
export const GENERAL_FAQ = '_general.md';
// Unos 1500 tokens: alcanza para una FAQ completa y acota el costo de cada pedido.
export const MAX_FAQ_CHARS = 6000;

// El mismo formato que valida la API: sin puntos ni barras, nunca sale de la carpeta.
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Deja el texto listo para el prompt: sin comentarios HTML (notas para quien
 * edita el archivo) y sin etiquetas <faq>, que delimitan la sección y no
 * pueden aparecer adentro.
 */
export function cleanFaq(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(\/?)faq/gi, '‹$1faq')
    .trim();
}

/**
 * @param {{ dir?: string, logger: { warn: Function, error: Function } }} options
 */
export function createFaqStore({ dir = FAQ_DIR, logger }) {
  /** Contenido del archivo, o null si no existe. Cualquier otro error se propaga. */
  async function readIfExists(name) {
    try {
      return await readFile(path.join(dir, name), 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
  }

  function prepare(name, raw) {
    const text = cleanFaq(raw);
    if (text.length <= MAX_FAQ_CHARS) return text || null;
    logger.warn('faq_truncated', { file: name, chars: text.length, max: MAX_FAQ_CHARS });
    return text.slice(0, MAX_FAQ_CHARS);
  }

  /**
   * FAQ del negocio, la general si no tiene, o null si no hay ninguna.
   * Si un archivo existe pero no se puede leer, lo registra y sigue sin FAQ:
   * el chat responde igual, y el error no queda tapado por la general.
   *
   * @param {string} slug
   * @returns {Promise<string | null>}
   */
  async function forBusiness(slug) {
    const own = SLUG.test(slug) ? `${slug}.md` : null;
    let name = GENERAL_FAQ;
    try {
      let raw = own ? await readIfExists(own) : null;
      if (raw !== null) name = own;
      else raw = await readIfExists(GENERAL_FAQ);
      return raw === null ? null : prepare(name, raw);
    } catch (err) {
      logger.error('faq_error', { file: own ?? GENERAL_FAQ, detail: err?.code ?? String(err) });
      return null;
    }
  }

  return { forBusiness };
}
