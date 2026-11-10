/**
 * Estado de la grilla de horarios. Combina dos fuentes que llegan desordenadas:
 * la foto que devuelve la API y los avisos del WebSocket.
 *
 * El problema que resuelve: si un aviso llega mientras hay una consulta en
 * vuelo, la respuesta (más vieja) lo pisaría y la pantalla mostraría libre un
 * horario ocupado. Por eso, mientras se consulta, los avisos se guardan y se
 * vuelven a aplicar encima de la foto cuando llega.
 */

export const initialState = {
  status: 'loading',
  // key identifica lo pedido ('hoy' o una fecha); day es el día real, que para 'hoy' recién se conoce al responder.
  key: null,
  day: null,
  requestId: 0,
  data: null,
  error: null,
  buffer: null,
  lastChange: null,
};

function patchSlot(slots, startsAt, patch) {
  let changed = false;
  const next = slots.map((slot) => {
    if (slot.startsAt !== startsAt) return slot;
    changed = true;
    return { ...slot, ...patch(slot) };
  });
  return changed ? next : slots;
}

export function applyEvent(slots, event, now = Date.now()) {
  if (event.type === 'slot.booked') {
    return patchSlot(slots, event.startsAt, () => ({ status: 'taken' }));
  }
  if (event.type === 'slot.released') {
    return patchSlot(slots, event.startsAt, (slot) => ({
      status: new Date(slot.startsAt).getTime() <= now ? 'past' : 'free',
      mine: false,
      bookingId: undefined,
    }));
  }
  return slots;
}

export function slotsReducer(state, action) {
  switch (action.type) {
    case 'fetch/start': {
      const sameDay = action.key === state.key;
      return {
        ...state,
        status: sameDay && state.data ? 'refreshing' : 'loading',
        key: action.key,
        day: sameDay ? state.day : action.day,
        requestId: action.requestId,
        data: sameDay ? state.data : null,
        error: null,
        buffer: [],
        lastChange: sameDay ? state.lastChange : null,
      };
    }

    case 'fetch/done': {
      if (action.requestId !== state.requestId) return state;
      let slots = action.payload.slots;
      for (const event of state.buffer ?? []) {
        if (event.day === action.payload.day) slots = applyEvent(slots, event, action.now);
      }
      return {
        ...state,
        status: 'ready',
        day: action.payload.day,
        data: { ...action.payload, slots },
        error: null,
        buffer: null,
      };
    }

    case 'fetch/error': {
      if (action.requestId !== state.requestId) return state;
      return { ...state, status: 'error', error: action.error, buffer: null };
    }

    case 'event': {
      const { event } = action;
      // Con el día todavía desconocido se guarda todo: se filtra al llegar la respuesta.
      if (state.day && event.day !== state.day) return state;
      const buffer = state.buffer ? [...state.buffer, event] : null;
      if (!state.data) return { ...state, buffer };
      const before = state.data.slots.find((slot) => slot.startsAt === event.startsAt);
      const slots = applyEvent(state.data.slots, event, action.now);
      const after = slots.find((slot) => slot.startsAt === event.startsAt);
      const visible = before && after && before.status !== after.status;
      return {
        ...state,
        buffer,
        data: { ...state.data, slots },
        lastChange: visible
          ? { startsAt: event.startsAt, time: after.time, kind: event.type, wasMine: before.mine, id: action.id }
          : state.lastChange,
      };
    }

    case 'booked': {
      if (!state.data) return state;
      const { booking } = action;
      return {
        ...state,
        data: {
          ...state.data,
          slots: patchSlot(state.data.slots, booking.startsAt, () => ({
            status: 'taken',
            mine: true,
            bookingId: booking.id,
          })),
        },
      };
    }

    case 'lost': {
      if (!state.data) return state;
      return {
        ...state,
        data: { ...state.data, slots: patchSlot(state.data.slots, action.startsAt, () => ({ status: 'taken' })) },
      };
    }

    case 'cancelled': {
      if (!state.data) return state;
      return {
        ...state,
        data: {
          ...state.data,
          slots: applyEvent(state.data.slots, { type: 'slot.released', startsAt: action.startsAt }, action.now),
        },
      };
    }

    default:
      return state;
  }
}

export const mySlot = (data) => data?.slots.find((slot) => slot.mine) ?? null;
