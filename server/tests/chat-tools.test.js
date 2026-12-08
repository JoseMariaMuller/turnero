import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { MAX_TOOL_ROUNDS } from '../src/ai/assistant.js';
import { createGeminiClient } from '../src/ai/gemini.js';
import { createApp } from '../src/app.js';
import { Booking } from '../src/models/Booking.js';
import { createBusiness, createUser, testConfig, TZ, useDb } from './helpers.js';
import { zonedToUtc } from '../src/lib/time.js';

useDb();

const silent = { info() {}, warn() {}, error() {} };
// Lunes 7 de diciembre de 2026, 10:00 en Buenos Aires.
const NOW = new Date('2026-12-07T13:00:00Z');
const TODAY = '2026-12-07';
const TOMORROW = '2026-12-08';

const step = (content) => ({ id: 'v1_test', status: 'completed', steps: content });
const text = (value) => step([{ type: 'model_output', content: [{ type: 'text', text: value }] }]);
const call = (name, args, id = 'llamada-1') =>
  step([
    { type: 'thought', signature: 'firma-opaca' },
    { type: 'function_call', id, name, arguments: args },
  ]);

/** fetch falso que responde, en orden, cada interacción del guion (la última se repite). */
function scripted(...script) {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    calls.push(JSON.parse(init.body));
    const body = script[Math.min(calls.length, script.length) - 1];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetchImpl, calls };
}

function appWith(fetchImpl) {
  const config = testConfig({ GEMINI_API_KEY: 'clave-de-prueba' });
  const aiClient = createGeminiClient({ ...config.ai, fetchImpl, logger: silent });
  return createApp({ config, aiClient, logger: silent, clock: () => NOW });
}

async function setup() {
  const owner = await createUser({ role: 'owner' });
  // Todos los días de 08:00 a 20:00, turnos de 30 minutos.
  const business = await createBusiness(owner);
  return { business };
}

const ask = (app, slug, textValue = 'Quiero un turno') =>
  request(app)
    .post('/api/chat')
    .send({ businessSlug: slug, messages: [{ role: 'user', text: textValue }] });

/** El function_result que el servidor le devolvió al modelo en el segundo pedido. */
function toolResult(calls) {
  const result = calls[1].input.find((s) => s.type === 'function_result');
  return { ...result, data: JSON.parse(result.result[0].text) };
}

describe('asistente: declaración de tools', () => {
  it('declara las tools de consulta y de propuesta en cada pedido', async () => {
    const { business } = await setup();
    const { fetchImpl, calls } = scripted(text('¡Hola!'));
    await ask(appWith(fetchImpl), business.slug);
    const names = calls[0].tools.map((tool) => tool.name);
    expect(names).toEqual(['verDisponibilidad', 'crearTurno', 'verMisTurnos', 'cancelarTurno', 'reprogramarTurno']);
    for (const tool of calls[0].tools) {
      expect(tool.type).toBe('function');
      expect(tool.parameters.type).toBe('object');
    }
  });

  it('las reglas explican que el turno lo confirma el cliente con el botón', async () => {
    const { business } = await setup();
    const { fetchImpl, calls } = scripted(text('¡Hola!'));
    await ask(appWith(fetchImpl), business.slug);
    const prompt = calls[0].system_instruction;
    expect(prompt).not.toContain('Todavía no podés');
    expect(prompt).toContain('verDisponibilidad');
    expect(prompt).toContain('Confirmar turno');
  });
});

describe('asistente: verDisponibilidad', () => {
  it('devuelve los horarios libres del día sin los ocupados', async () => {
    const { business } = await setup();
    const customer = await createUser();
    await Booking.create({
      business: business._id,
      user: customer.user._id,
      startsAt: zonedToUtc(TOMORROW, 9 * 60, TZ),
      day: TOMORROW,
      time: '09:00',
    });
    const { fetchImpl, calls } = scripted(
      call('verDisponibilidad', { fecha: TOMORROW }),
      text('Mañana hay lugar a las 08:00.'),
    );

    const res = await ask(appWith(fetchImpl), business.slug);

    expect(res.status).toBe(200);
    expect(res.body.reply.text).toBe('Mañana hay lugar a las 08:00.');
    const result = toolResult(calls);
    expect(result).toMatchObject({ name: 'verDisponibilidad', call_id: 'llamada-1' });
    expect(result.data.fecha).toBe(TOMORROW);
    expect(result.data.libres).toContain('08:00');
    expect(result.data.libres).not.toContain('09:00');
    expect(result.data.libres).toHaveLength(23);
  });

  it('devuelve al modelo los pasos que generó tal cual, incluida la firma del pensamiento', async () => {
    const { business } = await setup();
    const first = call('verDisponibilidad', { fecha: TOMORROW });
    const { fetchImpl, calls } = scripted(first, text('Listo.'));
    await ask(appWith(fetchImpl), business.slug);
    expect(calls[1].input.slice(1, 3)).toEqual(first.steps);
    expect(calls[1].input[0]).toMatchObject({ type: 'user_input' });
  });

  it('no ofrece horarios que ya pasaron hoy', async () => {
    const { business } = await setup();
    const { fetchImpl, calls } = scripted(call('verDisponibilidad', { fecha: TODAY }), text('Ok.'));
    await ask(appWith(fetchImpl), business.slug);
    const { libres } = toolResult(calls).data;
    expect(libres).not.toContain('09:30');
    expect(libres[0]).toBe('10:30');
  });

  it('una fecha fuera de la agenda vuelve como error para el modelo, no como falla del chat', async () => {
    const { business } = await setup();
    const { fetchImpl, calls } = scripted(call('verDisponibilidad', { fecha: '2027-06-01' }), text('No llego.'));
    const res = await ask(appWith(fetchImpl), business.slug);
    expect(res.status).toBe(200);
    expect(toolResult(calls).data.error).toMatch(/fuera de la agenda/);
  });

  it('argumentos inválidos vuelven como error para que el modelo se corrija', async () => {
    const { business } = await setup();
    const { fetchImpl, calls } = scripted(call('verDisponibilidad', { fecha: 'mañana' }), text('Perdón.'));
    await ask(appWith(fetchImpl), business.slug);
    expect(toolResult(calls).data.error).toMatch(/AAAA-MM-DD/);
  });
});

describe('asistente: crearTurno', () => {
  it('propone el turno y no reserva nada: el cliente confirma después', async () => {
    const { business } = await setup();
    const { fetchImpl, calls } = scripted(
      call('crearTurno', { fecha: TOMORROW, hora: '10:00' }),
      text('Te dejé listo el turno, tocá Confirmar turno.'),
    );

    const res = await ask(appWith(fetchImpl), business.slug);

    expect(res.status).toBe(200);
    expect(res.body.proposal).toEqual({
      kind: 'book',
      businessId: business._id.toString(),
      startsAt: zonedToUtc(TOMORROW, 10 * 60, TZ).toISOString(),
      day: TOMORROW,
      time: '10:00',
    });
    expect(toolResult(calls).data.estado).toBe('esperando_confirmacion_del_cliente');
    expect(await Booking.countDocuments()).toBe(0);
  });

  it('la propuesta se confirma con POST /api/bookings, que vuelve a validar todo', async () => {
    const { business } = await setup();
    const customer = await createUser();
    const { fetchImpl } = scripted(call('crearTurno', { fecha: TOMORROW, hora: '10:00' }), text('Confirmalo.'));
    const app = appWith(fetchImpl);

    const { body } = await ask(app, business.slug);
    const { businessId, startsAt } = body.proposal;
    const booked = await request(app).post('/api/bookings').set(customer.auth).send({ businessId, startsAt });

    expect(booked.status).toBe(201);
    expect(booked.body.booking).toMatchObject({ day: TOMORROW, time: '10:00' });
  });

  it('un horario ocupado vuelve como error y no hay propuesta', async () => {
    const { business } = await setup();
    const customer = await createUser();
    await Booking.create({
      business: business._id,
      user: customer.user._id,
      startsAt: zonedToUtc(TOMORROW, 10 * 60, TZ),
      day: TOMORROW,
      time: '10:00',
    });
    const { fetchImpl, calls } = scripted(call('crearTurno', { fecha: TOMORROW, hora: '10:00' }), text('Está ocupado.'));
    const res = await ask(appWith(fetchImpl), business.slug);
    expect(res.body.proposal).toBeUndefined();
    expect(toolResult(calls).data.error).toMatch(/ocupado/);
  });

  it('un horario que no está en la grilla vuelve como error', async () => {
    const { business } = await setup();
    const { fetchImpl, calls } = scripted(call('crearTurno', { fecha: TOMORROW, hora: '10:15' }), text('No existe.'));
    const res = await ask(appWith(fetchImpl), business.slug);
    expect(res.body.proposal).toBeUndefined();
    expect(toolResult(calls).data.error).toMatch(/no existe/);
  });

  it('un horario que ya pasó vuelve como error', async () => {
    const { business } = await setup();
    const { fetchImpl, calls } = scripted(call('crearTurno', { fecha: TODAY, hora: '09:00' }), text('Ya pasó.'));
    const res = await ask(appWith(fetchImpl), business.slug);
    expect(res.body.proposal).toBeUndefined();
    expect(toolResult(calls).data.error).toMatch(/ya pasó/);
  });
});

describe('asistente: límites del ciclo de tools', () => {
  it('una función desconocida vuelve como error', async () => {
    const { business } = await setup();
    const { fetchImpl, calls } = scripted(call('borrarTodo', {}), text('No puedo.'));
    await ask(appWith(fetchImpl), business.slug);
    expect(toolResult(calls).data.error).toMatch(/no existe/);
  });

  it(`corta después de ${MAX_TOOL_ROUNDS} rondas aunque el modelo siga pidiendo tools`, async () => {
    const { business } = await setup();
    const { fetchImpl, calls } = scripted(call('verDisponibilidad', { fecha: TOMORROW }));
    const res = await ask(appWith(fetchImpl), business.slug);
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(MAX_TOOL_ROUNDS);
    expect(res.body.reply.text).toMatch(/Perdón/);
  });
});
