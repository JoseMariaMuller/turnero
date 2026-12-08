import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;
const FAKE_GEMINI_PORT = 4199;

// Firefox y WebKit corren con `npm run e2e:all` y en un job aparte del CI que no bloquea el merge:
// todavía están pendientes de estabilizar (pestañas que se cuelgan al correr la suite completa).
// Tampoco son el valor por defecto porque en Windows necesitan el Visual C++ Redistributable.
const ALL_BROWSERS = process.env.E2E_BROWSERS === 'all';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 8_000 },
  // Los tests comparten un servidor y una base: corren de a uno para que las carreras sean las que el test provoca.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    locale: 'es-AR',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // Los flujos también corren en los motores de Firefox y Safari. Las capturas, solo en Chromium.
    ...(ALL_BROWSERS
      ? [
          { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testIgnore: /screenshots/ },
          { name: 'webkit', use: { ...devices['Desktop Safari'] }, testIgnore: /screenshots/ },
        ]
      : []),
  ],
  webServer: [
    {
      // Gemini falsa y determinista: el asistente se prueba sin clave ni cuota (server/scripts/fake-gemini.js).
      command: `node server/scripts/fake-gemini.js ${FAKE_GEMINI_PORT}`,
      port: FAKE_GEMINI_PORT,
      reuseExistingServer: !process.env.CI,
    },
    {
      // Servidor real (Express + WebSocket + MongoDB en memoria) sirviendo el build de producción.
      command: 'node server/scripts/memory-server.js',
      url: `http://localhost:${PORT}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      env: {
        PORT: String(PORT),
        LOG_LEVEL: 'warn',
        SCRYPT_LOG_N: '10',
        // Cuenta de administración solo para los tests, contra la base en memoria.
        ADMIN_EMAIL: 'admin@e2e.test',
        ADMIN_PASSWORD: 'clave-admin-e2e-123',
        RATE_LIMIT_GLOBAL_MAX: '100000',
        RATE_LIMIT_LOGIN_MAX: '1000',
        RATE_LIMIT_LOGIN_ACCOUNT_MAX: '1000',
        RATE_LIMIT_REGISTER_MAX: '1000',
        RATE_LIMIT_REFRESH_MAX: '1000',
        RATE_LIMIT_BOOKING_MAX: '1000',
        RATE_LIMIT_RECOVERY_MAX: '1000',
        RATE_LIMIT_RECOVERY_ACCOUNT_MAX: '1000',
        // Los mails quedan en una bandeja en memoria que los tests leen por /api/dev/mailbox.
        MAIL_TRANSPORT: 'memory',
        // El asistente habla con la Gemini falsa de arriba.
        GEMINI_API_KEY: 'clave-falsa-e2e',
        GEMINI_API_URL: `http://127.0.0.1:${FAKE_GEMINI_PORT}/v1/interactions`,
        RATE_LIMIT_CHAT_MAX: '1000',
        CHAT_DAILY_MAX: '100000',
      },
    },
  ],
});
