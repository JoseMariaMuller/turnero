import { AppError, notFound } from '../lib/errors.js';

export function apiNotFound(_req, _res, next) {
  next(notFound('Esa ruta no existe'));
}

/** Traduce cualquier error a { error: { code, message, details? } } sin filtrar internos. */
export function errorHandler(logger) {
  // Express reconoce el manejador de errores por sus cuatro parámetros.
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    let status = 500;
    let body = { code: 'INTERNAL_ERROR', message: 'Algo falló de nuestro lado. Probá de nuevo en un momento' };

    if (err instanceof AppError) {
      status = err.status;
      body = { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) };
    } else if (err?.type === 'entity.too.large') {
      status = 413;
      body = { code: 'PAYLOAD_TOO_LARGE', message: 'El pedido es demasiado grande' };
    } else if (err?.type === 'entity.parse.failed' || err?.type === 'charset.unsupported') {
      status = 400;
      body = { code: 'INVALID_JSON', message: 'El cuerpo del pedido no es JSON válido' };
    } else if (err?.name === 'CastError' || err?.name === 'ValidationError') {
      status = 400;
      body = { code: 'VALIDATION_ERROR', message: 'Revisá los datos enviados' };
    }

    if (status >= 500) {
      logger.error('unhandled_error', { method: req.method, path: req.path, error: err?.stack ?? String(err) });
    }
    if (res.headersSent) return;
    res.status(status).json({ error: body });
  };
}
