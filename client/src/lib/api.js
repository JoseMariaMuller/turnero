/**
 * Cliente de la API y sesión.
 *
 * El access token vive solo en memoria (un XSS no lo encuentra en localStorage)
 * y el refresh token en una cookie httpOnly que JavaScript no puede leer.
 * En localStorage queda apenas una marca sin valor secreto, para saber si vale
 * la pena intentar recuperar la sesión al abrir la página.
 */

const SESSION_HINT = 'tl_session';

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let session = { user: null, accessToken: null };
const listeners = new Set();

const hint = {
  get: () => {
    try {
      return localStorage.getItem(SESSION_HINT) === '1';
    } catch {
      return false;
    }
  },
  set: (on) => {
    try {
      if (on) localStorage.setItem(SESSION_HINT, '1');
      else localStorage.removeItem(SESSION_HINT);
    } catch {
      // Sin acceso a localStorage (modo privado estricto): la sesión dura lo que dure la pestaña.
    }
  },
};

function setSession(next) {
  session = next;
  hint.set(Boolean(next.user));
  for (const listener of listeners) listener();
}

export const getUser = () => session.user;
export const hasSessionHint = () => hint.get();

export function subscribeSession(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function send(path, { method = 'GET', body, auth = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth && session.accessToken) headers.Authorization = `Bearer ${session.accessToken}`;

  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'No hay conexión. Revisá tu internet y probá de nuevo');
  }
  if (res.status === 204) return null;

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.error?.code ?? 'UNKNOWN',
      data?.error?.message ?? 'Algo falló. Probá de nuevo en un momento',
      data?.error?.details,
    );
  }
  return data;
}

/** Respuestas 401 que se arreglan renovando la sesión con la cookie. */
const RENEWABLE = new Set(['TOKEN_EXPIRED', 'INVALID_TOKEN', 'SESSION_REVOKED']);

let refreshing = null;

/**
 * Renueva la sesión con la cookie. Un solo pedido a la vez dentro de la pestaña,
 * y uno a la vez entre pestañas (Web Locks): el refresh token es de un solo uso
 * y dos pestañas canjeando el mismo dispararían la alarma de reuso.
 */
export function refreshSession() {
  refreshing ??= (async () => {
    const run = async () => {
      try {
        const data = await send('/auth/refresh', { method: 'POST', body: {}, auth: false });
        setSession({ user: data.user, accessToken: data.accessToken });
        return true;
      } catch (err) {
        if (err.status === 401) setSession({ user: null, accessToken: null });
        return false;
      }
    };
    try {
      return globalThis.navigator?.locks ? await navigator.locks.request('turnero-refresh', run) : await run();
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/**
 * Pedido a la API. Si el access token venció, renueva la sesión y reintenta una
 * vez. Si la sesión ya no se puede renovar, el reintento sale como anónimo.
 */
export async function api(path, options = {}) {
  try {
    return await send(path, options);
  } catch (err) {
    const expired = err.status === 401 && RENEWABLE.has(err.code);
    if (!expired || options.auth === false) throw err;
    await refreshSession();
    return send(path, options);
  }
}

export async function login(credentials) {
  const data = await send('/auth/login', { method: 'POST', body: credentials, auth: false });
  setSession({ user: data.user, accessToken: data.accessToken });
  return data.user;
}

export async function register(fields) {
  const data = await send('/auth/register', { method: 'POST', body: fields, auth: false });
  setSession({ user: data.user, accessToken: data.accessToken });
  return data.user;
}

export async function logout() {
  try {
    await send('/auth/logout', { method: 'POST', body: {}, auth: false });
  } finally {
    setSession({ user: null, accessToken: null });
  }
}

/** Cambia la contraseña. El servidor cierra las demás sesiones y devuelve una nueva para esta pestaña. */
export async function changePassword(fields) {
  const data = await api('/auth/password', { method: 'POST', body: fields });
  setSession({ user: data.user, accessToken: data.accessToken });
}

/** Borra la cuenta y cierra la sesión local. */
export async function deleteAccount(password) {
  await api('/auth/me', { method: 'DELETE', body: { password } });
  setSession({ user: null, accessToken: null });
}

/** Pide el link de recuperación. La respuesta es la misma exista o no la cuenta. */
export function requestPasswordReset(email) {
  return send('/auth/password/forgot', { method: 'POST', body: { email }, auth: false });
}

/** Cambia la contraseña con el link del email. El servidor cierra todas las sesiones, también la de esta pestaña. */
export async function resetPassword({ token, password }) {
  await send('/auth/password/reset', { method: 'POST', body: { token, password }, auth: false });
  setSession({ user: null, accessToken: null });
}

/** Confirma el email con el link recibido. Si hay sesión, la cuenta en pantalla queda al día. */
export async function verifyEmail(token) {
  await send('/auth/email/verify', { method: 'POST', body: { token }, auth: false });
  if (session.user) setSession({ ...session, user: { ...session.user, emailVerified: true } });
}

/** Reenvía el link de verificación a la cuenta con sesión. */
export function resendVerification() {
  return api('/auth/email/verification', { method: 'POST', body: {} });
}

/** Solo para tests. */
export function resetSessionForTests() {
  session = { user: null, accessToken: null };
  refreshing = null;
  listeners.clear();
}
