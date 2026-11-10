import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/**
 * Hash de contraseñas con scrypt (incluido en Node, resistente a GPU por uso de memoria).
 *
 * Se eligió sobre bcryptjs por un motivo operativo: bcryptjs es JavaScript puro
 * y cada login ocuparía el único hilo del servidor durante cientos de
 * milisegundos, frenando también los WebSockets. crypto.scrypt corre en el pool
 * de hilos de libuv y no bloquea.
 *
 * Formato guardado: scrypt$<log2 N>$<sal>$<clave>. El costo viaja en el hash,
 * así se puede subir sin invalidar las contraseñas existentes.
 */

const KEY_LENGTH = 64;
const BLOCK_SIZE = 8;
const PARALLELIZATION = 3;
const MIN_LOG_N = 10;
const MAX_LOG_N = 20;

function derive(password, salt, logN) {
  const N = 2 ** logN;
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize('NFKC'),
      salt,
      KEY_LENGTH,
      { N, r: BLOCK_SIZE, p: PARALLELIZATION, maxmem: 256 * N * BLOCK_SIZE },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

export async function hashPassword(password, logN) {
  const salt = randomBytes(16);
  const key = await derive(password, salt, logN);
  return `scrypt$${logN}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/** Compara en tiempo constante. Un hash con formato desconocido nunca valida. */
export async function verifyPassword(password, stored) {
  const [scheme, cost, salt, key] = String(stored).split('$');
  const logN = Number(cost);
  if (scheme !== 'scrypt' || !Number.isInteger(logN) || logN < MIN_LOG_N || logN > MAX_LOG_N || !salt || !key) {
    return false;
  }
  const expected = Buffer.from(key, 'base64url');
  const actual = await derive(password, Buffer.from(salt, 'base64url'), logN);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
