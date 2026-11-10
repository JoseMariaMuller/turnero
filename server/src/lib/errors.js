/** Error de dominio con status HTTP y código estable que el cliente puede interpretar. */
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const unauthorized = (code = 'UNAUTHORIZED', message = 'Necesitás iniciar sesión') =>
  new AppError(401, code, message);

export const forbidden = (message = 'No tenés permiso para hacer esto') =>
  new AppError(403, 'FORBIDDEN', message);

export const notFound = (message = 'No encontramos lo que buscás') =>
  new AppError(404, 'NOT_FOUND', message);

/** True si el error es una violación de índice único de MongoDB. */
export const isDuplicateKey = (err) => err?.code === 11000;

/** True si la violación de índice único involucra el campo dado. */
export function duplicateKeyOn(err, field) {
  if (!isDuplicateKey(err)) return false;
  if (err.keyPattern) return field in err.keyPattern;
  return String(err.message).includes(field);
}
