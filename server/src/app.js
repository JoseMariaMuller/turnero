import path from 'node:path';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { createAssistant } from './ai/assistant.js';
import { createDailyBudget } from './ai/budget.js';
import { createFaqStore } from './ai/faq.js';
import { createGeminiClient } from './ai/gemini.js';
import { createTools } from './ai/tools.js';
import { dbIsReady } from './db.js';
import { createBackground } from './lib/background.js';
import { createLogger, requestLogger } from './lib/logger.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { apiNotFound, errorHandler } from './middleware/errors.js';
import { createLimiters, originGuard } from './middleware/security.js';
import { createMailer } from './mail/mailer.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { bookingRoutes } from './routes/bookings.js';
import { businessRoutes } from './routes/businesses.js';
import { CHAT_BODY_LIMIT, chatRoutes } from './routes/chat.js';
import { devRoutes } from './routes/dev.js';
import { internalRoutes } from './routes/internal.js';
import { ownerRoutes } from './routes/owner.js';
import { createAccountService } from './services/account.js';
import { createAuthService } from './services/auth.js';
import { createBookingService } from './services/bookings.js';
import { createNotifier } from './services/notifications.js';
import { createOwnerService } from './services/owner.js';
import { createRecoveryService } from './services/recovery.js';
import { createTokenService } from './services/tokens.js';

/**
 * Arma la aplicación Express. No abre puertos ni conexiones: recibe todo por
 * parámetro para poder levantarla igual en producción y en los tests.
 */
export function createApp({
  config,
  hub = null,
  logger = createLogger(config.logLevel),
  clock,
  mailer = createMailer({ config, logger }),
  // Sin GEMINI_API_KEY no hay cliente y /api/chat responde 503. Los tests inyectan uno con fetch falso.
  aiClient = config.ai.apiKey ? createGeminiClient({ ...config.ai, logger }) : null,
  // Preguntas frecuentes de server/src/ai/faq. Los tests inyectan una carpeta temporal.
  faq = createFaqStore({ logger }),
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  const tokens = createTokenService(config);
  const authService = createAuthService({ config, tokens });
  const bookingService = createBookingService({ hub, clock });
  const accountService = createAccountService({ config, tokens, hub, clock });
  const recoveryService = createRecoveryService({ config, tokens, mailer, clock });
  const background = createBackground(logger);
  const notifier = createNotifier({ config, mailer, logger, clock });
  const ownerService = createOwnerService({ hub, clock });
  const assistant = aiClient
    ? createAssistant({ client: aiClient, tools: createTools({ bookingService }), faq, clock })
    : null;
  // Los tests esperan acá a que terminen los envíos que siguen después de responder.
  app.locals.background = background;
  app.locals.mailer = mailer;
  // El servidor arranca con esto el chequeo periódico de recordatorios.
  app.locals.notifier = notifier;
  const { authenticate, optionalAuth, requireRole } = createAuthMiddleware(tokens);
  const limiters = createLimiters(config);

  const connectSrc = ["'self'", ...new Set(config.wsOrigins)];

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'"],
          fontSrc: ["'self'"],
          connectSrc,
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          // Solo en producción, que siempre va por HTTPS: en local (HTTP) rompería la carga de la app.
          ...(config.isProd ? { upgradeInsecureRequests: [] } : {}),
        },
      },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
  );
  // La app no usa ninguna de estas capacidades: se le niegan también a cualquier script inyectado.
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    next();
  });
  app.use(compression());
  app.use(requestLogger(logger));

  // Antes del rate limit: lo consulta el health check de la plataforma.
  app.get('/api/health', (_req, res) => {
    const ready = dbIsReady();
    res.status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'degraded' });
  });

  const api = express.Router();
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(limiters.global);
  api.use(originGuard(config));
  // El chat reenvía el historial completo: el peor caso válido (20 mensajes de 1000 caracteres
  // de hasta 3 bytes) ronda los 60 kB. Va antes del parser general, que corta en 10 kB.
  const chatBudget = createDailyBudget({ limit: config.ai.dailyMax, clock });
  api.use(
    '/chat',
    express.json({ limit: CHAT_BODY_LIMIT }),
    chatRoutes({ assistant, limiter: limiters.chat, budget: chatBudget, optionalAuth, ownerService, background }),
  );
  api.use(express.json({ limit: '10kb' }));
  api.use(cookieParser());
  api.use(
    '/auth',
    authRoutes({ config, limiters, authService, accountService, recoveryService, background, authenticate }),
  );
  api.use('/businesses', businessRoutes({ authenticate, optionalAuth, requireRole, bookingService }));
  api.use('/businesses', ownerRoutes({ authenticate, requireRole, limiters, ownerService }));
  // Links de los mails: la URL pública si está; si no (desarrollo), la del pedido.
  const linkOrigin = (req) => config.publicOrigin ?? `${req.protocol}://${req.get('host')}`;
  api.use(
    '/bookings',
    bookingRoutes({ authenticate, limiters, bookingService, notifier, background, linkOrigin }),
  );
  if (config.notifications.cronSecret) {
    api.use('/internal', internalRoutes({ secret: config.notifications.cronSecret, notifier, limiter: limiters.login }));
  }
  api.use('/admin', adminRoutes({ authenticate, requireRole, tokens, hub }));
  // Bandeja de desarrollo: solo existe con el transporte en memoria, que la configuración prohíbe en producción.
  if (mailer.transport === 'memory') api.use('/dev', devRoutes({ mailer }));
  api.use(apiNotFound);
  app.use('/api', api);

  if (config.serveClient) {
    const indexHtml = path.join(config.clientDist, 'index.html');
    app.use(
      express.static(config.clientDist, {
        index: false,
        setHeaders(res, filePath) {
          // Los archivos de /assets llevan hash en el nombre: se pueden cachear para siempre.
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }),
    );
    // Cualquier otra ruta sin extensión es una pantalla de la SPA.
    app.use((req, res, next) => {
      const isPage = (req.method === 'GET' || req.method === 'HEAD') && path.extname(req.path) === '';
      if (!isPage) return next();
      res.setHeader('Cache-Control', 'no-cache');
      return res.sendFile(indexHtml, (err) => (err ? next(err) : undefined));
    });
  }

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Esa ruta no existe' } });
  });
  app.use(errorHandler(logger));

  return app;
}
