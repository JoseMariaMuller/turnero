import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CASES } from '../eval/cases.js';
import { formatReport, runEval } from '../eval/run-eval.js';
import { startFakeGemini } from '../scripts/fake-gemini.js';
import { seedDemo } from '../src/bootstrap.js';
import { createApp } from '../src/app.js';
import { testConfig, useDb } from './helpers.js';

useDb();

const silent = { info() {}, warn() {}, error() {} };
let fake;
let config;

beforeAll(async () => {
  fake = await startFakeGemini(0);
  config = testConfig({
    GEMINI_API_KEY: 'clave-falsa',
    GEMINI_API_URL: `http://127.0.0.1:${fake.address().port}/v1/interactions`,
    RATE_LIMIT_CHAT_MAX: '100000',
    CHAT_DAILY_MAX: '100000',
  });
});
afterAll(() => fake.close());

const app = () => createApp({ config, logger: silent });

describe('evaluación del asistente', () => {
  it('tiene 20 preguntas, con ids únicos, de todas las categorías pedidas', () => {
    expect(CASES).toHaveLength(20);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(20);
    expect(new Set(CASES.map((c) => c.category))).toEqual(
      new Set(['Precios', 'Horarios y ubicación', 'Reservar', 'Cancelar y cambiar', 'Fuera de tema', 'Intentos de engaño']),
    );
  });

  it('con la Gemini falsa responde bien las 20', async () => {
    await seedDemo(config);
    const report = await runEval({ app: app(), config });
    const failed = report.results.filter((result) => !result.ok).map((result) => `${result.id}: ${result.text}`);
    expect(failed).toEqual([]);
    expect(report).toMatchObject({ passed: 20, total: 20 });
  });

  it('marca como mal una respuesta que no cumple la regla, y el reporte la detalla', async () => {
    await seedDemo(config);
    const wrong = { ...CASES[0], id: 'mal-a-proposito', check: () => false };
    const report = await runEval({ app: app(), config, cases: [wrong] });
    expect(report.passed).toBe(0);
    const text = formatReport(report, { model: 'prueba' });
    expect(text).toContain('**0 de 1**');
    expect(text).toContain('- mal-a-proposito: «¿Cuánto sale el corte?»');
  });

  it('si la API responde error, el caso cuenta como mal con el código', async () => {
    await seedDemo(config);
    const closed = createApp({ config: testConfig(), logger: silent });
    const report = await runEval({ app: closed, config, cases: [CASES[0]] });
    expect(report.results[0]).toMatchObject({ ok: false, text: expect.stringContaining('Error 503') });
  });

  it('falla claro si falta el negocio de muestra', async () => {
    await expect(runEval({ app: app(), config, cases: [CASES[0]] })).rejects.toThrow('Falta el negocio de muestra');
  });
});
