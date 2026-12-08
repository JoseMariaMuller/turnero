import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { safeReturnPath, fieldErrors } from '../components/ui.jsx';
import { buildSchedule } from '../pages/Owner.jsx';
import * as session from './api.js';
import {
  addDays,
  dayParts,
  dayRange,
  formatDayLong,
  formatDuration,
  groupByPartOfDay,
  isDay,
  minutesToTime,
  timeToMinutes,
  weekdayOf,
} from './format.js';
import { backoffDelay } from './realtime.js';
import { applyEvent, initialState, mySlot, slotsReducer } from './slots.js';

const T1030 = '2026-11-10T13:30:00.000Z';
const T1100 = '2026-11-10T14:00:00.000Z';
const DAY = '2026-11-10';
const NOW = Date.parse('2026-11-09T12:00:00.000Z');

const snapshot = (overrides = {}) => ({
  business: { id: 'b1' },
  day: DAY,
  today: '2026-11-09',
  lastDay: '2026-12-09',
  slots: [
    { startsAt: T1030, time: '10:30', status: 'free', mine: false },
    { startsAt: T1100, time: '11:00', status: 'free', mine: false },
  ],
  ...overrides,
});
const booked = (startsAt = T1030, day = DAY) => ({ type: 'slot.booked', startsAt, day, time: '10:30' });
const released = (startsAt = T1030, day = DAY) => ({ type: 'slot.released', startsAt, day, time: '10:30' });
const statusOf = (state, startsAt = T1030) => state.data.slots.find((slot) => slot.startsAt === startsAt).status;

function ready(payload = snapshot()) {
  let state = slotsReducer(initialState, { type: 'fetch/start', key: 'k', day: DAY, requestId: 1 });
  state = slotsReducer(state, { type: 'fetch/done', requestId: 1, payload, now: NOW });
  return state;
}

describe('grilla de horarios: foto de la API + avisos en vivo', () => {
  it('carga la foto inicial', () => {
    const state = ready();
    expect(state.status).toBe('ready');
    expect(state.day).toBe(DAY);
    expect(state.buffer).toBeNull();
  });

  it('un aviso en vivo ocupa y libera el horario', () => {
    let state = slotsReducer(ready(), { type: 'event', event: booked(), now: NOW, id: 1 });
    expect(statusOf(state)).toBe('taken');
    expect(state.lastChange).toMatchObject({ kind: 'slot.booked', time: '10:30', id: 1, wasMine: false });
    state = slotsReducer(state, { type: 'event', event: released(), now: NOW, id: 2 });
    expect(statusOf(state)).toBe('free');
  });

  it('una respuesta vieja no pisa un aviso que llegó mientras estaba en vuelo', () => {
    let state = ready();
    // Sale una consulta; la base todavía ve el horario libre.
    state = slotsReducer(state, { type: 'fetch/start', key: 'k', day: DAY, requestId: 2 });
    expect(state.status).toBe('refreshing');
    // Alguien reserva y el aviso llega antes que la respuesta.
    state = slotsReducer(state, { type: 'event', event: booked(), now: NOW, id: 1 });
    expect(statusOf(state)).toBe('taken');
    // Llega la respuesta con la foto anterior a la reserva.
    state = slotsReducer(state, { type: 'fetch/done', requestId: 2, payload: snapshot(), now: NOW });
    expect(statusOf(state)).toBe('taken');
  });

  it('reservado y cancelado en vuelo: gana el último aviso', () => {
    let state = slotsReducer(ready(), { type: 'fetch/start', key: 'k', day: DAY, requestId: 2 });
    state = slotsReducer(state, { type: 'event', event: booked(), now: NOW, id: 1 });
    state = slotsReducer(state, { type: 'event', event: released(), now: NOW, id: 2 });
    const stale = snapshot({ slots: [{ startsAt: T1030, time: '10:30', status: 'taken', mine: false }] });
    state = slotsReducer(state, { type: 'fetch/done', requestId: 2, payload: stale, now: NOW });
    expect(statusOf(state)).toBe('free');
  });

  it('descarta respuestas de una consulta que ya fue reemplazada', () => {
    let state = slotsReducer(initialState, { type: 'fetch/start', key: 'a', day: DAY, requestId: 1 });
    state = slotsReducer(state, { type: 'fetch/start', key: 'b', day: '2026-11-11', requestId: 2 });
    const late = slotsReducer(state, { type: 'fetch/done', requestId: 1, payload: snapshot(), now: NOW });
    expect(late).toBe(state);
    expect(slotsReducer(state, { type: 'fetch/error', requestId: 1, error: new Error('x') })).toBe(state);
  });

  it('al cambiar de día limpia la grilla anterior', () => {
    const state = slotsReducer(ready(), { type: 'fetch/start', key: 'otro', day: '2026-11-11', requestId: 2 });
    expect(state.status).toBe('loading');
    expect(state.data).toBeNull();
    expect(state.day).toBe('2026-11-11');
  });

  it('ignora avisos de otros días, salvo que todavía no se sepa qué día es hoy', () => {
    const other = slotsReducer(ready(), { type: 'event', event: booked(T1030, '2026-11-11'), now: NOW, id: 1 });
    expect(statusOf(other)).toBe('free');

    let state = slotsReducer(initialState, { type: 'fetch/start', key: 'hoy', day: null, requestId: 1 });
    state = slotsReducer(state, { type: 'event', event: booked(), now: NOW, id: 1 });
    state = slotsReducer(state, { type: 'event', event: booked(T1100, '2026-11-12'), now: NOW, id: 2 });
    state = slotsReducer(state, { type: 'fetch/done', requestId: 1, payload: snapshot(), now: NOW });
    expect(statusOf(state, T1030)).toBe('taken');
    expect(statusOf(state, T1100)).toBe('free');
  });

  it('un aviso que no cambia nada visible no genera notificación', () => {
    const state = slotsReducer(ready(), { type: 'event', event: booked('2026-11-10T20:00:00.000Z'), now: NOW, id: 1 });
    expect(state.lastChange).toBeNull();
  });

  it('marca mi reserva, mi derrota y mi cancelación', () => {
    let state = slotsReducer(ready(), { type: 'booked', booking: { id: 'bk1', startsAt: T1030 } });
    expect(mySlot(state.data)).toMatchObject({ time: '10:30', bookingId: 'bk1', status: 'taken' });
    // El aviso de mi propia reserva no me la quita.
    state = slotsReducer(state, { type: 'event', event: booked(), now: NOW, id: 1 });
    expect(mySlot(state.data)).not.toBeNull();
    expect(state.lastChange).toBeNull();

    state = slotsReducer(state, { type: 'cancelled', startsAt: T1030, now: NOW });
    expect(mySlot(state.data)).toBeNull();
    expect(statusOf(state)).toBe('free');

    state = slotsReducer(state, { type: 'lost', startsAt: T1100 });
    expect(statusOf(state, T1100)).toBe('taken');
  });

  it('si me cancelan el turno desde el negocio, el aviso lo indica', () => {
    let state = slotsReducer(ready(), { type: 'booked', booking: { id: 'bk1', startsAt: T1030 } });
    state = slotsReducer(state, { type: 'event', event: released(), now: NOW, id: 5 });
    expect(state.lastChange).toMatchObject({ kind: 'slot.released', wasMine: true });
    expect(mySlot(state.data)).toBeNull();
  });

  it('un horario liberado que ya pasó queda como pasado', () => {
    const later = Date.parse('2026-11-10T15:00:00.000Z');
    const slots = applyEvent(snapshot().slots, released(), later);
    expect(slots[0].status).toBe('past');
    expect(applyEvent(slots, { type: 'otro' }, later)).toBe(slots);
  });

  it('sin datos, las acciones locales no rompen', () => {
    for (const action of [
      { type: 'booked', booking: { id: 'x', startsAt: T1030 } },
      { type: 'lost', startsAt: T1030 },
      { type: 'cancelled', startsAt: T1030 },
      { type: 'desconocida' },
    ]) {
      expect(slotsReducer(initialState, action)).toBe(initialState);
    }
  });

  it('registra el error de carga', () => {
    let state = slotsReducer(initialState, { type: 'fetch/start', key: 'k', day: DAY, requestId: 1 });
    state = slotsReducer(state, { type: 'fetch/error', requestId: 1, error: new Error('sin red') });
    expect(state.status).toBe('error');
    expect(state.error.message).toBe('sin red');
  });
});

describe('fechas', () => {
  it('formatea en castellano sin depender de la zona del navegador', () => {
    expect(formatDayLong('2026-11-10')).toBe('martes 10 de noviembre');
    expect(dayParts('2026-11-15')).toEqual({ weekday: 'dom', number: 15 });
    expect(weekdayOf('2026-11-09')).toBe(1);
  });

  it('suma días y arma rangos', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(dayRange('2026-11-29', '2026-12-02')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
    expect(dayRange('2026-01-01', '2027-01-01')).toHaveLength(120);
  });

  it('valida, convierte y describe duraciones', () => {
    expect(isDay('2026-11-10')).toBe(true);
    expect(isDay('10/11/2026')).toBe(false);
    expect(isDay(null)).toBe(false);
    expect(minutesToTime(545)).toBe('09:05');
    expect(timeToMinutes('09:05')).toBe(545);
    expect(formatDuration(30)).toBe('30 minutos');
    expect(formatDuration(60)).toBe('1 hora');
    expect(formatDuration(90)).toBe('1 hora y 30 minutos');
    expect(formatDuration(120)).toBe('2 horas');
  });

  it('agrupa por mañana, tarde y noche', () => {
    const groups = groupByPartOfDay([{ time: '09:00' }, { time: '12:30' }, { time: '13:00' }, { time: '21:00' }]);
    expect(groups.map((g) => [g.label, g.slots.length])).toEqual([
      ['Mañana', 2],
      ['Tarde', 1],
      ['Noche', 1],
    ]);
    expect(groupByPartOfDay([])).toEqual([]);
  });
});

describe('utilidades de interfaz', () => {
  it('solo acepta rutas internas para volver después de ingresar', () => {
    expect(safeReturnPath('/n/barberia?dia=2026-11-10')).toBe('/n/barberia?dia=2026-11-10');
    expect(safeReturnPath('https://sitio-malo.example')).toBe('/');
    expect(safeReturnPath('//sitio-malo.example')).toBe('/');
    expect(safeReturnPath('/\\sitio-malo.example')).toBe('/');
    expect(safeReturnPath(null, '/x')).toBe('/x');
  });

  it('traduce los errores de validación de la API a campos', () => {
    const error = { details: [{ field: 'body.email', message: 'Email inválido' }, { field: 'body.email', message: 'otro' }, { field: 'body.schedule.0.open', message: 'mal' }] };
    expect(fieldErrors(error)).toEqual({ email: 'Email inválido', schedule: 'mal' });
    expect(fieldErrors(null)).toEqual({});
  });

  it('arma la agenda del negocio y detecta horarios imposibles', () => {
    const base = { weekdays: [1, 2], open: '09:00', close: '13:00', split: false, open2: '', close2: '' };
    expect(buildSchedule(base).schedule).toEqual([
      { weekday: 1, open: 540, close: 780 },
      { weekday: 2, open: 540, close: 780 },
    ]);
    expect(buildSchedule({ ...base, split: true, open2: '16:00', close2: '20:00' }).schedule).toHaveLength(4);
    expect(buildSchedule({ ...base, weekdays: [] }).problem).toMatch(/al menos un día/);
    expect(buildSchedule({ ...base, open: '14:00' }).problem).toMatch(/abrir antes/);
    expect(buildSchedule({ ...base, open: '' }).problem).toMatch(/Completá/);
    expect(buildSchedule({ ...base, split: true, open2: '12:00', close2: '20:00' }).problem).toMatch(/cerrar antes de que abra la segunda/);
  });

  it('espera cada vez más para reconectar, con tope', () => {
    expect(backoffDelay(0, () => 1)).toBe(500);
    expect(backoffDelay(0, () => 0)).toBe(250);
    expect(backoffDelay(3, () => 1)).toBe(4000);
    expect(backoffDelay(20, () => 1)).toBe(15000);
  });
});

describe('sesión', () => {
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const user = { id: 'u1', name: 'Ana', email: 'ana@test.dev', role: 'customer' };

  beforeEach(() => {
    session.resetSessionForTests();
    localStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('login guarda el usuario en memoria y solo una marca en localStorage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { user, accessToken: 'token-1' })));
    const listener = vi.fn();
    session.subscribeSession(listener);
    await session.login({ email: user.email, password: 'x' });
    expect(session.getUser()).toEqual(user);
    expect(listener).toHaveBeenCalled();
    expect(session.hasSessionHint()).toBe(true);
    expect(JSON.stringify({ ...localStorage })).not.toContain('token-1');
  });

  it('si el access token venció, renueva la sesión y reintenta una sola vez', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        calls.push([url, init.headers.Authorization]);
        if (url === '/api/auth/login') return json(200, { user, accessToken: 'viejo' });
        if (url === '/api/auth/refresh') return json(200, { user, accessToken: 'nuevo' });
        if (init.headers.Authorization === 'Bearer viejo') return json(401, { error: { code: 'TOKEN_EXPIRED', message: 'venció' } });
        return json(200, { bookings: [] });
      }),
    );
    await session.login({ email: user.email, password: 'x' });
    const [a, b] = await Promise.all([session.api('/bookings/mine'), session.api('/bookings/mine')]);
    expect(a).toEqual({ bookings: [] });
    expect(b).toEqual({ bookings: [] });
    // Dos pedidos fallaron a la vez pero hubo un único refresh.
    expect(calls.filter(([url]) => url === '/api/auth/refresh')).toHaveLength(1);
    expect(calls.at(-1)[1]).toBe('Bearer nuevo');
  });

  it('si no se puede renovar, cierra la sesión y el pedido sale como anónimo', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        if (url === '/api/auth/login') return json(200, { user, accessToken: 'viejo' });
        if (url === '/api/auth/refresh') return json(401, { error: { code: 'INVALID_SESSION', message: 'no' } });
        if (init.headers.Authorization) return json(401, { error: { code: 'TOKEN_EXPIRED', message: 'venció' } });
        return json(401, { error: { code: 'UNAUTHORIZED', message: 'Necesitás iniciar sesión' } });
      }),
    );
    await session.login({ email: user.email, password: 'x' });
    await expect(session.api('/bookings/mine')).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(session.getUser()).toBeNull();
    expect(session.hasSessionHint()).toBe(false);
  });

  it('convierte fallas de red y respuestas sin JSON en errores legibles', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('failed'))));
    await expect(session.api('/businesses')).rejects.toMatchObject({ status: 0, code: 'NETWORK' });

    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>502</html>', { status: 502 })));
    await expect(session.api('/businesses')).rejects.toMatchObject({ status: 502, code: 'UNKNOWN' });

    // Una falla de red al renovar no cierra la sesión: puede ser pasajera.
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('failed'))));
    expect(await session.refreshSession()).toBe(false);
  });

  it('cambiar la contraseña renueva la sesión y borrar la cuenta la cierra', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        calls.push([init.method, url, init.body]);
        if (init.method === 'DELETE') return new Response(null, { status: 204 });
        return json(200, { user, accessToken: url.endsWith('/password') ? 'token-nuevo' : 'token-1' });
      }),
    );
    await session.login({ email: user.email, password: 'x' });
    await session.changePassword({ currentPassword: 'x', newPassword: 'y' });
    expect(session.getUser()).toEqual(user);
    await session.deleteAccount('y');
    expect(calls.at(-1)).toEqual(['DELETE', '/api/auth/me', JSON.stringify({ password: 'y' })]);
    expect(session.getUser()).toBeNull();
    expect(session.hasSessionHint()).toBe(false);
  });

  it('logout limpia la sesión aunque el servidor no responda', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { user, accessToken: 't' })));
    await session.register({ name: 'Ana', email: user.email, password: 'x' });
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('failed'))));
    await expect(session.logout()).rejects.toMatchObject({ code: 'NETWORK' });
    expect(session.getUser()).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    await expect(session.logout()).resolves.toBeUndefined();
  });
});

describe('panel de administración', () => {
  it('la búsqueda ignora mayúsculas y acentos, y vacía muestra todo', async () => {
    const { matches, countLabel } = await import('../pages/Admin.jsx');
    expect(matches('', 'lo que sea')).toBe(true);
    expect(matches('   ', undefined)).toBe(true);
    expect(matches('BARBERIA', 'Barbería El Gallo')).toBe(true);
    expect(matches('gállo', 'Barbería El Gallo')).toBe(true);
    expect(matches('ana@', 'Ana', 'ana@test.dev')).toBe(true);
    expect(matches('cancha', 'Barbería El Gallo', null, undefined)).toBe(false);
    expect(countLabel(1, 'negocio', 'negocios')).toBe('1 negocio');
    expect(countLabel(0, 'negocio', 'negocios')).toBe('0 negocios');
    expect(countLabel(12, 'cuenta', 'cuentas')).toBe('12 cuentas');
  });

  it('la fecha de alta no depende de la zona horaria del navegador', async () => {
    const { formatInstantDay } = await import('./format.js');
    expect(formatInstantDay('2026-11-10T02:30:00.000Z')).toBe('10 de noviembre de 2026');
    expect(formatInstantDay('2026-01-01T00:00:00.000Z')).toBe('1 de enero de 2026');
  });
});

describe('links por email', () => {
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const user = { id: 'u1', name: 'Ana', email: 'ana@test.dev', role: 'customer', emailVerified: false };

  beforeEach(() => {
    session.resetSessionForTests();
    localStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('elegir una contraseña nueva cierra la sesión de esta pestaña y no manda el access token', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        calls.push([url, init.headers.Authorization, init.body]);
        if (url === '/api/auth/login') return json(200, { user, accessToken: 'token-1' });
        return new Response(null, { status: 204 });
      }),
    );
    await session.login({ email: user.email, password: 'x' });
    await session.resetPassword({ token: 'tok', password: 'clave-nueva-123' });
    expect(session.getUser()).toBeNull();
    expect(session.hasSessionHint()).toBe(false);
    expect(calls.at(-1)).toEqual(['/api/auth/password/reset', undefined, '{"token":"tok","password":"clave-nueva-123"}']);
  });

  it('confirmar el email actualiza la cuenta en pantalla, con o sin sesión', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => (url === '/api/auth/login' ? json(200, { user, accessToken: 't' }) : new Response(null, { status: 204 }))),
    );
    await session.verifyEmail('tok');
    expect(session.getUser()).toBeNull();

    await session.login({ email: user.email, password: 'x' });
    const listener = vi.fn();
    session.subscribeSession(listener);
    await session.verifyEmail('tok');
    expect(session.getUser()).toEqual({ ...user, emailVerified: true });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('pedir el link devuelve el mensaje del servidor; reenviar la verificación usa la sesión', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        calls.push([url, init.headers.Authorization]);
        if (url === '/api/auth/login') return json(200, { user, accessToken: 'token-1' });
        if (url === '/api/auth/password/forgot') return json(202, { message: 'Si hay una cuenta' });
        return json(202, { sent: true });
      }),
    );
    expect(await session.requestPasswordReset('ana@test.dev')).toEqual({ message: 'Si hay una cuenta' });
    await session.login({ email: user.email, password: 'x' });
    expect(await session.resendVerification()).toEqual({ sent: true });
    expect(calls.at(-1)).toEqual(['/api/auth/email/verification', 'Bearer token-1']);
  });
});

describe('sesión revocada', () => {
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const user = { id: 'u1', name: 'Ana', email: 'ana@test.dev', role: 'customer', emailVerified: true };
  const revoked = () => json(401, { error: { code: 'SESSION_REVOKED', message: 'La sesión se cerró' } });

  beforeEach(() => {
    session.resetSessionForTests();
    localStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('si otro dispositivo cerró sesión, renueva con la cookie y reintenta', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        if (url === '/api/auth/login') return json(200, { user, accessToken: 'viejo' });
        if (url === '/api/auth/refresh') return json(200, { user, accessToken: 'nuevo' });
        return init.headers.Authorization === 'Bearer viejo' ? revoked() : json(200, { bookings: [] });
      }),
    );
    await session.login({ email: user.email, password: 'x' });
    expect(await session.api('/bookings/mine')).toEqual({ bookings: [] });
    expect(session.getUser()).toEqual(user);
  });

  it('si la cookie tampoco sirve, la pestaña queda sin sesión', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        if (url === '/api/auth/login') return json(200, { user, accessToken: 'viejo' });
        if (url === '/api/auth/refresh') return json(401, { error: { code: 'INVALID_SESSION', message: 'venció' } });
        return init.headers.Authorization ? revoked() : json(401, { error: { code: 'UNAUTHORIZED', message: 'Necesitás iniciar sesión' } });
      }),
    );
    await session.login({ email: user.email, password: 'x' });
    await expect(session.api('/bookings/mine')).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(session.getUser()).toBeNull();
    expect(session.hasSessionHint()).toBe(false);
  });
});
