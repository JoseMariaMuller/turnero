import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { AppError, duplicateKeyOn, isDuplicateKey } from '../src/lib/errors.js';
import { createLogger, requestLogger } from '../src/lib/logger.js';
import {
  addDays,
  isValidDay,
  isValidTimeZone,
  localParts,
  minutesToTime,
  tzOffsetMs,
  weekdayOf,
  zonedToUtc,
} from '../src/lib/time.js';
import { errorHandler } from '../src/middleware/errors.js';
import { isAllowedOrigin } from '../src/middleware/security.js';
import { slugify } from '../src/routes/businesses.js';
import { generateSlots, gridProblem, resolveSlot } from '../src/services/slots.js';

const BA = 'America/Argentina/Buenos_Aires';
const NY = 'America/New_York';

describe('time', () => {
  it('valida fechas reales', () => {
    expect(isValidDay('2026-02-28')).toBe(true);
    expect(isValidDay('2028-02-29')).toBe(true);
    expect(isValidDay('2026-02-30')).toBe(false);
    expect(isValidDay('2026-13-01')).toBe(false);
    expect(isValidDay('26-01-01')).toBe(false);
    expect(isValidDay(20260101)).toBe(false);
  });

  it('valida zonas horarias', () => {
    expect(isValidTimeZone(BA)).toBe(true);
    expect(isValidTimeZone('Marte/Olimpo')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(null)).toBe(false);
  });

  it('calcula día de la semana, suma de días y formato de hora', () => {
    expect(weekdayOf('2026-11-09')).toBe(1);
    expect(weekdayOf('2026-11-15')).toBe(0);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(minutesToTime(0)).toBe('00:00');
    expect(minutesToTime(9 * 60 + 5)).toBe('09:05');
  });

  it('convierte hora local a UTC y vuelve', () => {
    const instant = zonedToUtc('2026-11-10', 10 * 60 + 30, BA);
    expect(instant.toISOString()).toBe('2026-11-10T13:30:00.000Z');
    expect(localParts(instant, BA)).toEqual({ day: '2026-11-10', minutes: 630 });
    expect(tzOffsetMs(instant.getTime(), BA)).toBe(-3 * 60 * 60 * 1000);
  });

  it('respeta el horario de verano de otras zonas', () => {
    expect(zonedToUtc('2026-01-15', 9 * 60, NY).toISOString()).toBe('2026-01-15T14:00:00.000Z');
    expect(zonedToUtc('2026-07-15', 9 * 60, NY).toISOString()).toBe('2026-07-15T13:00:00.000Z');
  });

  it('devuelve null para una hora que no existe por el cambio de horario', () => {
    // El 8 de marzo de 2026 en Nueva York el reloj salta de 02:00 a 03:00.
    expect(zonedToUtc('2026-03-08', 2 * 60 + 30, NY)).toBeNull();
    expect(zonedToUtc('2026-03-08', 3 * 60, NY)).not.toBeNull();
  });
});

describe('slots', () => {
  const business = {
    timezone: BA,
    slotMinutes: 30,
    schedule: [
      { weekday: 2, open: 16 * 60, close: 17 * 60 },
      { weekday: 2, open: 10 * 60, close: 11 * 60 + 15 },
      { weekday: 3, open: 10 * 60, close: 11 * 60 },
    ],
  };

  it('genera los horarios del día en orden y descarta el resto que no entra', () => {
    const slots = generateSlots(business, '2026-11-10');
    expect(slots.map((s) => s.time)).toEqual(['10:00', '10:30', '16:00', '16:30']);
    expect(slots[0].startsAt.toISOString()).toBe('2026-11-10T13:00:00.000Z');
  });

  it('no genera nada un día cerrado', () => {
    expect(generateSlots(business, '2026-11-09')).toEqual([]);
  });

  it('saltea las horas inexistentes por cambio de horario', () => {
    const ny = { timezone: NY, slotMinutes: 30, schedule: [{ weekday: 0, open: 60, close: 4 * 60 }] };
    expect(generateSlots(ny, '2026-03-08').map((s) => s.time)).toEqual(['01:00', '01:30', '03:00', '03:30']);
  });

  it('resuelve solo instantes que caen exactamente en la grilla', () => {
    expect(resolveSlot(business, new Date('2026-11-10T13:30:00.000Z'))).toEqual({ day: '2026-11-10', time: '10:30' });
    expect(resolveSlot(business, new Date('2026-11-10T13:31:00.000Z'))).toBeNull();
    expect(resolveSlot(business, new Date('2026-11-10T13:30:00.001Z'))).toBeNull();
    expect(resolveSlot(business, new Date('2026-11-10T14:00:00.000Z'))).toBeNull();
    expect(resolveSlot(business, new Date('2026-11-09T13:30:00.000Z'))).toBeNull();
  });

  it('detecta agendas imposibles', () => {
    const ok = [{ weekday: 1, open: 600, close: 720 }];
    expect(gridProblem({ slotMinutes: 30, schedule: ok })).toBeNull();
    expect(gridProblem({ slotMinutes: 30, schedule: [{ weekday: 1, open: 720, close: 600 }] })).toMatch(/abrir antes/);
    expect(gridProblem({ slotMinutes: 60, schedule: [{ weekday: 1, open: 600, close: 630 }] })).toMatch(/alcanzar/);
    expect(
      gridProblem({
        slotMinutes: 30,
        schedule: [
          { weekday: 1, open: 600, close: 720 },
          { weekday: 1, open: 690, close: 780 },
        ],
      }),
    ).toMatch(/superponerse/);
    expect(
      gridProblem({
        slotMinutes: 30,
        schedule: [
          { weekday: 1, open: 600, close: 720 },
          { weekday: 1, open: 720, close: 780 },
          { weekday: 2, open: 600, close: 720 },
        ],
      }),
    ).toBeNull();
  });
});

describe('slugify', () => {
  it('quita acentos, símbolos y espacios', () => {
    expect(slugify('Barbería El Gallo')).toBe('barberia-el-gallo');
    expect(slugify('  Ñandú & Cía.  ')).toBe('nandu-cia');
  });

  it('nunca devuelve un slug vacío ni reservado', () => {
    expect(slugify('!!!')).toBe('negocio');
    expect(slugify('Mine')).toBe('negocio-mine');
    expect(slugify('a'.repeat(80)).length).toBeLessThanOrEqual(48);
  });
});

describe('config', () => {
  const secret = 's'.repeat(40);

  it('usa valores por defecto seguros en desarrollo', () => {
    const config = loadConfig({});
    expect(config.env).toBe('development');
    expect(config.accessSecret.length).toBeGreaterThanOrEqual(64);
    expect(config.cookieSecure).toBe(false);
    expect(config.serveClient).toBe(false);
    expect(config.admin).toBeNull();
    expect(config.passwordCost).toBe(15);
    expect(config.wsOrigins).toEqual([]);
    expect(loadConfig({}).accessSecret).not.toBe(config.accessSecret);
  });

  it('en producción exige secreto y base, y endurece cookies', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', MONGODB_URI: 'mongodb://x' })).toThrow(/JWT_ACCESS_SECRET/);
    expect(() => loadConfig({ NODE_ENV: 'production', JWT_ACCESS_SECRET: secret })).toThrow(/MONGODB_URI/);
    const prod = { NODE_ENV: 'production', JWT_ACCESS_SECRET: secret, MONGODB_URI: 'mongodb://x' };
    // Sin origen público el servidor no arranca: el mensaje dice qué variable falta y para qué sirve.
    expect(() => loadConfig(prod)).toThrow(/Falta PUBLIC_ORIGIN.*URL pública exacta/);
    expect(() => loadConfig({ ...prod, PUBLIC_ORIGIN: 'http://turnero.example.com' })).toThrow(/empezar con https/);
    expect(() => loadConfig({ ...prod, PUBLIC_ORIGIN: 'no-es-una-url' })).toThrow(/Configuración inválida/);
    // En Render alcanza con la URL que publica la plataforma; PUBLIC_ORIGIN manda si están las dos.
    const onRender = loadConfig({ ...prod, RENDER_EXTERNAL_URL: 'https://turnero-live.onrender.com' });
    expect(onRender.publicOrigin).toBe('https://turnero-live.onrender.com');
    const custom = loadConfig({
      ...prod,
      RENDER_EXTERNAL_URL: 'https://turnero-live.onrender.com',
      PUBLIC_ORIGIN: 'https://turnos.ejemplo.com',
    });
    expect(custom.publicOrigin).toBe('https://turnos.ejemplo.com');
    // Fuera de producción sigue siendo opcional.
    expect(loadConfig({}).publicOrigin).toBeNull();
    const config = loadConfig({
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: secret,
      MONGODB_URI: 'mongodb://x',
      PUBLIC_ORIGIN: 'https://turnero.example.com/',
    });
    expect(config.cookieSecure).toBe(true);
    expect(config.trustProxy).toBe(1);
    expect(config.serveClient).toBe(true);
    expect(config.publicOrigin).toBe('https://turnero.example.com');
    expect(config.wsOrigins).toEqual(['wss://turnero.example.com']);
  });

  it('rechaza valores inválidos con un mensaje legible', () => {
    expect(() => loadConfig({ JWT_ACCESS_SECRET: 'corto' })).toThrow(/32 caracteres/);
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/Configuración inválida/);
    expect(() => loadConfig({ ADMIN_EMAIL: 'a@b.co' })).toThrow(/van juntos/);
  });

  it('lee flags y la cuenta admin', () => {
    const config = loadConfig({
      SEED_DEMO: '1',
      SERVE_CLIENT: 'false',
      ADMIN_EMAIL: 'Jefa@Turnero.dev',
      ADMIN_PASSWORD: 'una-clave-larga-1',
      TRUST_PROXY: '2',
    });
    expect(config.seedDemo).toBe(true);
    expect(config.serveClient).toBe(false);
    expect(config.admin).toEqual({ email: 'jefa@turnero.dev', password: 'una-clave-larga-1' });
    expect(config.trustProxy).toBe(2);
  });
});

describe('errores', () => {
  it('reconoce violaciones de índice único', () => {
    expect(isDuplicateKey({ code: 11000 })).toBe(true);
    expect(isDuplicateKey(new Error('otro'))).toBe(false);
    expect(duplicateKeyOn({ code: 11000, keyPattern: { business: 1, startsAt: 1 } }, 'startsAt')).toBe(true);
    expect(duplicateKeyOn({ code: 11000, keyPattern: { email: 1 } }, 'startsAt')).toBe(false);
    expect(duplicateKeyOn({ code: 11000, message: 'E11000 dup key: slug_1' }, 'slug')).toBe(true);
    expect(duplicateKeyOn({ code: 1 }, 'slug')).toBe(false);
  });

  function run(err, { headersSent = false } = {}) {
    const logger = { error: vi.fn() };
    const res = { headersSent, status: vi.fn().mockReturnThis(), json: vi.fn() };
    errorHandler(logger)(err, { method: 'GET', path: '/x' }, res, () => {});
    return { res, logger };
  }

  it('traduce cada tipo de error a su status', () => {
    expect(run(new AppError(409, 'X', 'm', [{ a: 1 }])).res.json).toHaveBeenCalledWith({
      error: { code: 'X', message: 'm', details: [{ a: 1 }] },
    });
    expect(run({ type: 'entity.too.large' }).res.status).toHaveBeenCalledWith(413);
    expect(run({ type: 'entity.parse.failed' }).res.status).toHaveBeenCalledWith(400);
    expect(run({ name: 'CastError' }).res.status).toHaveBeenCalledWith(400);
  });

  it('oculta los errores inesperados y los registra', () => {
    const { res, logger } = run(new Error('detalle interno con credenciales'));
    expect(res.status).toHaveBeenCalledWith(500);
    expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain('credenciales');
    expect(logger.error).toHaveBeenCalledOnce();
    expect(run('texto suelto').res.status).toHaveBeenCalledWith(500);
  });

  it('no responde dos veces', () => {
    expect(run(new Error('x'), { headersSent: true }).res.status).not.toHaveBeenCalled();
  });
});

describe('logger', () => {
  it('respeta el nivel configurado', () => {
    const sink = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const logger = createLogger('warn', sink);
    logger.info('no sale');
    logger.warn('sale', { a: 1 });
    logger.error('sale');
    expect(sink.log).not.toHaveBeenCalled();
    expect(JSON.parse(sink.warn.mock.calls[0][0])).toMatchObject({ level: 'warn', msg: 'sale', a: 1 });
    expect(sink.error).toHaveBeenCalledOnce();
  });

  it('usa info si el nivel es desconocido y calla en silent', () => {
    const sink = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    createLogger('raro', sink).info('hola');
    expect(sink.log).toHaveBeenCalledOnce();
    createLogger('silent', sink).error('nada');
    expect(sink.error).not.toHaveBeenCalled();
  });

  it('registra cada request sin query string', () => {
    const logger = { info: vi.fn() };
    const handlers = {};
    const res = { statusCode: 201, on: (event, fn) => (handlers[event] = fn) };
    const next = vi.fn();
    requestLogger(logger)({ method: 'POST', path: '/api/bookings' }, res, next);
    handlers.finish();
    expect(next).toHaveBeenCalledOnce();
    expect(logger.info).toHaveBeenCalledWith(
      'request',
      expect.objectContaining({ method: 'POST', path: '/api/bookings', status: 201 }),
    );
  });
});

describe('origen permitido', () => {
  it('compara contra el host del pedido o contra PUBLIC_ORIGIN', () => {
    expect(isAllowedOrigin('http://localhost:3000', 'localhost:3000', {})).toBe(true);
    expect(isAllowedOrigin('https://malo.example', 'localhost:3000', {})).toBe(false);
    expect(isAllowedOrigin('no es una url', 'localhost:3000', {})).toBe(false);
    const config = { publicOrigin: 'https://turnero.example.com' };
    expect(isAllowedOrigin('https://turnero.example.com', 'interno:10000', config)).toBe(true);
    expect(isAllowedOrigin('http://turnero.example.com', 'interno:10000', config)).toBe(false);
  });
});
