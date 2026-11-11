/**
 * Capturas de Ingresar y Crear cuenta en 320, 768 y 1440 px contra el build de
 * producción, para comparar el antes y el después de un cambio visual.
 *
 *   npm run build && node scripts/auth-shots.mjs before
 *
 * Guarda en docs/screenshots/auth/<etiqueta>/. Con "reducir movimiento" activo,
 * para que la captura sea siempre el mismo cuadro.
 */
import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';

const LABEL = process.argv[2] ?? 'after';
const PORT = Number(process.env.SHOTS_PORT ?? 4181);
const BASE = `http://localhost:${PORT}`;
const WIDTHS = [320, 768, 1440];
const PAGES = [
  ['ingresar', '/ingresar'],
  ['crear-cuenta', '/crear-cuenta'],
];

async function waitForServer() {
  for (let i = 0; i < 240; i += 1) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return;
    } catch {
      // todavía no escucha
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('El servidor no arrancó');
}

const server = spawn(process.execPath, ['server/scripts/memory-server.js'], {
  env: { ...process.env, PORT: String(PORT), LOG_LEVEL: 'warn' },
  stdio: ['ignore', 'ignore', 'inherit'],
});

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  for (const width of WIDTHS) {
    const context = await browser.newContext({
      viewport: { width, height: width >= 1024 ? 900 : 800 },
      deviceScaleFactor: 1,
      reducedMotion: 'reduce',
      locale: 'es-AR',
    });
    const page = await context.newPage();
    for (const [name, route] of PAGES) {
      await page.goto(BASE + route);
      await page.locator('h1').waitFor();
      await page.evaluate('document.fonts.ready');
      const file = `docs/screenshots/auth/${LABEL}/${name}-${width}.png`;
      await page.screenshot({ path: file, fullPage: true });
      console.log(file);
    }
    await context.close();
  }
} finally {
  if (browser) await browser.close();
  server.kill();
}
