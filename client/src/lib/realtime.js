const MAX_DELAY_MS = 15_000;

/** Espera creciente con azar, para que los clientes no reconecten todos juntos tras una caída. */
export function backoffDelay(attempt, random = Math.random) {
  const base = Math.min(MAX_DELAY_MS, 500 * 2 ** attempt);
  return Math.round(base * (0.5 + random() / 2));
}

/**
 * Se suscribe a los cambios de horarios de un negocio y reconecta sola.
 *
 * `onStatus('live')` se llama cada vez que el servidor confirma la suscripción:
 * es la señal para volver a pedir la disponibilidad, porque lo que haya pasado
 * mientras no había conexión no se retransmite.
 *
 * @returns {() => void} función para cerrar la suscripción
 */
export function subscribeToBusiness(businessId, { onEvent, onStatus }) {
  let ws = null;
  let timer = null;
  let attempt = 0;
  let closed = false;

  function open() {
    onStatus(attempt === 0 ? 'connecting' : 'offline');
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocol}//${window.location.host}/ws`);

    ws.onopen = () => ws.send(JSON.stringify({ type: 'subscribe', businessId }));

    ws.onmessage = (message) => {
      let event;
      try {
        event = JSON.parse(message.data);
      } catch {
        return;
      }
      if (event?.type === 'subscribed') {
        attempt = 0;
        onStatus('live');
      } else if (event?.type === 'slot.booked' || event?.type === 'slot.released') {
        onEvent(event);
      }
    };

    ws.onclose = () => {
      if (closed) return;
      onStatus('offline');
      timer = setTimeout(open, backoffDelay(attempt));
      attempt += 1;
    };

    ws.onerror = () => ws.close();
  }

  open();

  return () => {
    closed = true;
    clearTimeout(timer);
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
  };
}
