/**
 * Lógica del chat con el asistente, sin React: armado del historial para la
 * API, cambios inmutables en la lista de mensajes y la conversación guardada
 * en la pestaña (sessionStorage), que sobrevive a ir a ingresar y volver.
 */

// Los mismos topes que valida el servidor en POST /api/chat.
export const MAX_MESSAGES = 20;
export const MAX_TEXT = 1000;

const STORAGE_PREFIX = 'tl_chat_';
const ROLES = new Set(['user', 'model']);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

let lastId = 0;
const nextId = () => {
  lastId += 1;
  return `${Date.now()}-${lastId}`;
};

/** Lo que el servidor espera: rol y texto de los últimos mensajes, nada más. */
export function historyForApi(messages) {
  return messages.slice(-MAX_MESSAGES).map(({ role, text }) => ({ role, text: text.slice(0, MAX_TEXT) }));
}

/** Devuelve una lista nueva con el mensaje agregado al final. */
export function addMessage(messages, message) {
  return [...messages, { id: nextId(), ...message }];
}

/** Devuelve una lista nueva con los cambios aplicados al mensaje `id`. */
export function patchMessage(messages, id, changes) {
  return messages.map((message) => (message.id === id ? { ...message, ...changes } : message));
}

const isText = (value, pattern) => typeof value === 'string' && pattern.test(value);
const ID = /^[a-f0-9]{24}$/i;

/** Qué propone el asistente: reservar (las propuestas viejas no traen `kind`), cancelar o cambiar un turno. */
export const proposalKind = (proposal) => proposal?.kind ?? 'book';

/** True si la propuesta tiene la forma que manda el servidor para su tipo. */
export function validProposal(proposal) {
  if (!proposal || typeof proposal !== 'object') return false;
  const slot =
    typeof proposal.businessId === 'string' &&
    proposal.businessId.length > 0 &&
    isText(proposal.day, DAY) &&
    isText(proposal.time, TIME) &&
    typeof proposal.startsAt === 'string' &&
    !Number.isNaN(Date.parse(proposal.startsAt));
  if (!slot) return false;

  const kind = proposalKind(proposal);
  if (kind === 'book') return true;
  if (!isText(proposal.bookingId, ID)) return false;
  if (kind === 'cancel') return true;
  const from = proposal.from;
  return (
    kind === 'reschedule' &&
    isText(from?.day, DAY) &&
    isText(from?.time, TIME) &&
    typeof from.startsAt === 'string' &&
    !Number.isNaN(Date.parse(from.startsAt))
  );
}

/** Mensaje recuperado del almacenamiento, o null si no tiene una forma válida. */
function restore(message) {
  if (!message || !ROLES.has(message.role) || typeof message.text !== 'string' || message.text === '') return null;
  const restored = { id: message.id ?? nextId(), role: message.role, text: message.text };
  if (!validProposal(message.proposal)) return restored;
  // Un "reservando" que quedó a medias no se sabe cómo terminó: la tarjeta vuelve a ofrecer confirmar.
  const booking = message.booking?.status === 'done' ? message.booking : undefined;
  return { ...restored, proposal: message.proposal, ...(booking ? { booking } : {}) };
}

export function loadChat(slug) {
  try {
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_PREFIX + slug) ?? '[]');
    if (!Array.isArray(stored)) return [];
    const messages = stored.map(restore);
    // Si algo vino roto, se descarta todo: un historial con huecos confunde al modelo.
    return messages.every(Boolean) ? messages : [];
  } catch {
    return [];
  }
}

export function saveChat(slug, messages) {
  try {
    sessionStorage.setItem(STORAGE_PREFIX + slug, JSON.stringify(messages));
  } catch {
    // Sin almacenamiento (modo privado estricto): la conversación dura lo que la página.
  }
}
