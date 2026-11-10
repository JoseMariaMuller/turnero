import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;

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
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // Servidor real (Express + WebSocket + MongoDB en memoria) sirviendo el build de producción.
    command: 'node server/scripts/memory-server.js',
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: {
      PORT: String(PORT),
      LOG_LEVEL: 'warn',
      SCRYPT_LOG_N: '10',
      RATE_LIMIT_GLOBAL_MAX: '100000',
      RATE_LIMIT_LOGIN_MAX: '1000',
      RATE_LIMIT_REGISTER_MAX: '1000',
      RATE_LIMIT_REFRESH_MAX: '1000',
      RATE_LIMIT_BOOKING_MAX: '1000',
    },
  },
});
