// GIF del flujo completo para el README: portada, agenda, preguntas al asistente,
// reservar, cambiar el turno y "Mis turnos". Levanta la demo con la Gemini falsa
// en un puerto propio, recorre el flujo con Chromium y une las capturas con ffmpeg.
//
//   npm run build && node scripts/flow-gif.mjs
//
// Necesita ffmpeg en el PATH. Deja docs/flujo.gif.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { startFakeGemini } from '../server/scripts/fake-gemini.js';

const PORT = 3299;
const BASE = `http://localhost:${PORT}`;
const OUT = path.resolve(import.meta.dirname, '../docs/flujo.gif');
const WIDTH = 960;

const fake = await startFakeGemini(0);
Object.assign(process.env, {
  PORT: String(PORT),
  GEMINI_API_KEY: 'clave-falsa-gif',
  GEMINI_API_URL: `http://127.0.0.1:${fake.address().port}/v1/interactions`,
  LOG_LEVEL: 'error',
  MAIL_TRANSPORT: 'memory',
});
await import('../server/scripts/memory-server.js');

const frames = [];
const dir = mkdtempSync(path.join(tmpdir(), 'turnero-gif-'));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, reducedMotion: 'reduce' });

/** Guarda una captura que se muestra `seconds` segundos en el GIF. */
async function frame(seconds) {
  // Corre en el navegador: espera a que carguen las fuentes antes de capturar.
  await page.evaluate(() => globalThis.document.fonts.ready);
  const file = path.join(dir, `${String(frames.length).padStart(2, '0')}.png`);
  await page.screenshot({ path: file });
  frames.push({ file, seconds });
}

async function ask(text) {
  const panel = page.getByRole('region', { name: 'Asistente' });
  await panel.getByLabel('Tu mensaje').fill(text);
  await panel.getByLabel('Tu mensaje').press('Enter');
  return panel;
}

try {
  await page.goto(BASE);
  await frame(2.5);

  await page.goto(`${BASE}/crear-cuenta`);
  await page.getByLabel('Nombre').fill('Sofía');
  await page.getByLabel('Email').fill(`sofia-${Date.now()}@demo.test`);
  await page.getByLabel('Contraseña').fill('clave-de-la-demo-1');
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await page.getByRole('button', { name: 'Salir' }).waitFor();

  await page.goto(`${BASE}/n/barberia-el-gallo`);
  await page.getByText('En vivo').waitFor();
  // Mañana, el día que va a proponer el asistente: así se ve el horario ocuparse detrás del chat.
  await page.getByRole('navigation', { name: 'Elegí el día' }).getByRole('button').nth(1).click();
  await page.getByRole('button', { name: /^10:00/ }).waitFor();
  await frame(2);

  await page.getByRole('button', { name: 'Preguntale al asistente' }).click();
  let panel = await ask('¿Cuánto sale el corte?');
  await panel.getByRole('log').getByText('$15.000').waitFor();
  await frame(2.5);

  panel = await ask('Quiero un turno para mañana');
  await panel.getByRole('button', { name: 'Confirmar turno' }).waitFor();
  await frame(2.5);
  await panel.getByRole('button', { name: 'Confirmar turno' }).click();
  await panel.getByText('Turno reservado.').waitFor();
  await frame(2.5);

  panel = await ask('Quiero cambiar mi turno');
  await panel.getByRole('button', { name: 'Confirmar cambio' }).waitFor();
  await frame(2.5);
  await panel.getByRole('button', { name: 'Confirmar cambio' }).click();
  await panel.getByText('Turno cambiado.').waitFor();
  await frame(2.5);

  await page.goto(`${BASE}/mis-turnos`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await frame(3);

  // Lista para el demuxer concat de ffmpeg: cada captura con su duración (la última se repite, como pide el formato).
  const list = frames.flatMap(({ file, seconds }) => [`file '${file.replaceAll('\\', '/')}'`, `duration ${seconds}`]);
  list.push(`file '${frames.at(-1).file.replaceAll('\\', '/')}'`);
  const listFile = path.join(dir, 'frames.txt');
  writeFileSync(listFile, list.join('\n'));
  execFileSync('ffmpeg', [
    '-y',
    '-loglevel', 'error',
    '-f', 'concat',
    '-safe', '0',
    '-i', listFile,
    '-vf', `fps=4,scale=${WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`,
    '-loop', '0',
    OUT,
  ]);
  process.stdout.write(`GIF en ${OUT} (${frames.length} capturas)\n`);
} finally {
  await browser.close();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
}
