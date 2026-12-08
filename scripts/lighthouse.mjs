/**
 * Mide Lighthouse contra el build de producción servido por el servidor real
 * (con compresión, caché y cabeceras), sobre un MongoDB en memoria.
 *
 *   npm run build && npm run lighthouse
 *
 * Falla si performance o accesibilidad bajan de 95 en alguna página.
 * Guarda el resumen en docs/lighthouse/summary.json.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { launch } from 'chrome-launcher';
import lighthouse from 'lighthouse';
import desktopConfig from 'lighthouse/core/config/desktop-config.js';

const PORT = Number(process.env.LH_PORT ?? 4180);
const BASE = `http://localhost:${PORT}`;
const MINIMUM = Number(process.env.LH_MIN ?? 95);
const RUNS = Number(process.env.LH_RUNS ?? 3);
const OUT = path.resolve('docs/lighthouse');
const PAGES = [
  ['portada', '/'],
  ['negocio', '/n/la-redonda-futbol-5'],
  ['ingresar', '/ingresar'],
  ['crear-cuenta', '/crear-cuenta'],
];
const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];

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

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const server = spawn(process.execPath, ['server/scripts/memory-server.js'], {
  env: {
    ...process.env,
    PORT: String(PORT),
    LOG_LEVEL: 'warn',
    RATE_LIMIT_GLOBAL_MAX: '100000',
    // Asistente prendido, como en producción: se mide la página con el botón del chat.
    // La página no llama a Gemini hasta que alguien escribe, así que alcanza con una clave ficticia.
    GEMINI_API_KEY: 'clave-ficticia-lighthouse',
    GEMINI_API_URL: 'http://127.0.0.1:9/v1/interactions',
  },
  stdio: ['ignore', 'ignore', 'inherit'],
});

let chrome;
let failed = false;
try {
  await waitForServer();
  chrome = await launch({
    chromePath: process.env.CHROME_PATH ?? chromium.executablePath(),
    chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu'],
  });
  fs.mkdirSync(OUT, { recursive: true });

  const summary = { date: new Date().toISOString(), runsPerPage: RUNS, minimum: MINIMUM, results: [] };
  for (const [formFactor, config] of [
    ['mobile', undefined],
    ['desktop', desktopConfig],
  ]) {
    for (const [name, route] of PAGES) {
      const runs = [];
      for (let i = 0; i < RUNS; i += 1) {
        const { lhr } = await lighthouse(
          BASE + route,
          { port: chrome.port, output: 'json', logLevel: 'error', onlyCategories: CATEGORIES },
          config,
        );
        runs.push(lhr);
      }
      // Se informa la mediana de varias corridas: una sola medición de performance es ruidosa.
      const scores = Object.fromEntries(
        CATEGORIES.map((id) => [id, Math.round(median(runs.map((lhr) => lhr.categories[id].score)) * 100)]),
      );
      const metric = (id) => Math.round(median(runs.map((lhr) => lhr.audits[id].numericValue)));
      const result = {
        page: name,
        route,
        formFactor,
        scores,
        metrics: {
          fcpMs: metric('first-contentful-paint'),
          lcpMs: metric('largest-contentful-paint'),
          tbtMs: metric('total-blocking-time'),
          cls: Number(median(runs.map((lhr) => lhr.audits['cumulative-layout-shift'].numericValue)).toFixed(3)),
        },
        failedAudits: Object.values(runs[0].audits)
          .filter((audit) => audit.score !== null && audit.score < 0.9 && audit.scoreDisplayMode === 'binary')
          .map((audit) => audit.id),
      };
      summary.results.push(result);
      const ok = scores.performance >= MINIMUM && scores.accessibility >= MINIMUM;
      if (!ok) failed = true;
      console.log(
        `${ok ? 'OK  ' : 'BAJO'} ${formFactor.padEnd(7)} ${name.padEnd(12)}` +
          `perf ${scores.performance}  a11y ${scores.accessibility}  bp ${scores['best-practices']}  seo ${scores.seo}  ` +
          `LCP ${result.metrics.lcpMs}ms  TBT ${result.metrics.tbtMs}ms  CLS ${result.metrics.cls}` +
          (result.failedAudits.length ? `  fallan: ${result.failedAudits.join(', ')}` : ''),
      );
    }
  }
  fs.writeFileSync(path.join(OUT, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
} finally {
  if (chrome) await chrome.kill();
  server.kill();
}

if (failed) {
  console.error(`Alguna página quedó por debajo de ${MINIMUM} en performance o accesibilidad`);
  process.exit(1);
}
