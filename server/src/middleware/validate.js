import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { isValidDay } from '../lib/time.js';

/**
 * Valida params, query y body contra esquemas zod estrictos y deja el resultado
 * en req.valid. Los handlers leen solo de ahí, nunca del request crudo: así
 * ningún objeto tipo { "$gt": "" } llega a una consulta de MongoDB.
 */
export function validate(schemas) {
  return (req, _res, next) => {
    const valid = {};
    for (const part of ['params', 'query', 'body']) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part] ?? {});
      if (!result.success) {
        const details = result.error.issues.map((issue) => ({
          field: [part, ...issue.path].join('.'),
          message: issue.message,
        }));
        return next(new AppError(400, 'VALIDATION_ERROR', 'Revisá los datos enviados', details));
      }
      valid[part] = result.data;
    }
    req.valid = valid;
    return next();
  };
}

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Identificador inválido');
export const dayString = z.string().refine(isValidDay, 'Fecha inválida, usá AAAA-MM-DD');
export const slugString = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Dirección inválida').max(60);
export const idParams = z.strictObject({ id: objectId });
