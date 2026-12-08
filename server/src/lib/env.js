import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

/** El .env va en la raíz del repo, junto a .env.example. */
export const ROOT_ENV_FILE = path.resolve(import.meta.dirname, '../../../.env');

/**
 * Carga un archivo .env en `env`, sin pisar las variables que ya existen: las
 * del sistema (o las que carga Render) siempre ganan sobre el archivo.
 *
 * Usa el parser que trae Node (el mismo de process.loadEnvFile) en lugar de
 * llamarlo directo, para poder cargar en un objeto que no sea process.env en
 * los tests. Devuelve true si encontró el archivo.
 *
 * @param {string} file
 * @param {Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function loadEnvFile(file, env = process.env) {
  if (!existsSync(file)) return false;
  const parsed = parseEnv(readFileSync(file, 'utf8'));
  for (const [key, value] of Object.entries(parsed)) {
    if (env[key] === undefined) env[key] = value;
  }
  return true;
}
