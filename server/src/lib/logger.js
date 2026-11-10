const LEVELS = { silent: 0, error: 1, warn: 2, info: 3 };

/** Logger JSON mínimo a stdout/stderr. Nunca recibe cuerpos de request ni tokens. */
export function createLogger(level = 'info', sink = console) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  const write = (name, method) => (msg, fields = {}) => {
    if (LEVELS[name] > threshold) return;
    sink[method](JSON.stringify({ level: name, time: new Date().toISOString(), msg, ...fields }));
  };
  return { info: write('info', 'log'), warn: write('warn', 'warn'), error: write('error', 'error') };
}

/** Registra método, ruta sin query string, status y duración. */
export function requestLogger(logger) {
  return (req, res, next) => {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      logger.info('request', {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms: Math.round(ms),
      });
    });
    next();
  };
}
