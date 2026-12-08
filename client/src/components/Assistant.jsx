import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import {
  addMessage,
  historyForApi,
  loadChat,
  MAX_TEXT,
  patchMessage,
  proposalKind,
  saveChat,
  validProposal,
} from '../lib/chat.js';
import { formatDayLong } from '../lib/format.js';

const GREETING =
  'Preguntame por precios, horarios libres o cómo llegar. También te puedo dejar un turno listo para confirmar, o cancelar o cambiar uno tuyo.';

/** Textos de la tarjeta según lo que propone el asistente. */
const CARD_TEXT = {
  book: { label: 'Turno para confirmar', action: 'Confirmar turno', busy: 'Reservando', done: 'Turno reservado.' },
  cancel: { label: 'Turno para cancelar', action: 'Cancelar turno', busy: 'Cancelando', done: 'Turno cancelado.' },
  reschedule: { label: 'Cambio de turno', action: 'Confirmar cambio', busy: 'Cambiando', done: 'Turno cambiado.' },
};

/**
 * Página a la que vuelve quien ingresa desde la tarjeta. Al reservar, el
 * horario propuesto queda elegido en la agenda; al cancelar o cambiar, vuelve
 * al negocio y se lo pide de nuevo al asistente, ya con la sesión iniciada.
 */
function loginPathFor(slug, proposal) {
  const back = proposalKind(proposal) === 'book' ? `/n/${slug}?dia=${proposal.day}&hora=${proposal.time}` : `/n/${slug}`;
  return `/ingresar?volver=${encodeURIComponent(back)}`;
}

/** Texto de error para la tarjeta, según lo que respondió la API de turnos. */
function bookingErrorText(error, proposal) {
  if (error.code === 'SLOT_TAKEN') return `Alguien reservó las ${proposal.time} recién. Pedime otro horario.`;
  if (error.code === 'ALREADY_BOOKED_THAT_DAY') return 'Ya tenés un turno ese día en este negocio.';
  return `${error.message}.`;
}

/** Pedido a la API de turnos que confirma la propuesta. */
function confirmRequest(proposal) {
  const kind = proposalKind(proposal);
  if (kind === 'cancel') return api(`/bookings/${proposal.bookingId}`, { method: 'DELETE' });
  if (kind === 'reschedule') {
    return api(`/bookings/${proposal.bookingId}/reschedule`, { method: 'POST', body: { startsAt: proposal.startsAt } });
  }
  return api('/bookings', { method: 'POST', body: { businessId: proposal.businessId, startsAt: proposal.startsAt } });
}

function ProposalCard({ slug, message, user, onConfirm }) {
  const { proposal, booking } = message;
  const kind = proposalKind(proposal);
  const copy = CARD_TEXT[kind];
  const when = `${formatDayLong(proposal.day)}, ${proposal.time}`;
  const before = kind === 'reschedule' ? `Antes: ${formatDayLong(proposal.from.day)}, ${proposal.from.time}` : null;

  if (booking?.status === 'done') {
    return (
      <div className="proposal proposal--done">
        <p className="proposal__when">{when}</p>
        <p>{copy.done}</p>
      </div>
    );
  }

  return (
    <div className="proposal">
      <p className="proposal__label">{copy.label}</p>
      {before && <p className="proposal__before">{before}</p>}
      <p className="proposal__when">{when}</p>
      {booking?.status === 'error' && (
        <p className="proposal__error" role="alert">
          {booking.text}
        </p>
      )}
      {user ? (
        <button
          type="button"
          className="btn"
          onClick={() => onConfirm(message)}
          disabled={booking?.status === 'busy'}
        >
          {booking?.status === 'busy' ? copy.busy : copy.action}
        </button>
      ) : (
        <Link className="btn" to={loginPathFor(slug, proposal)}>
          Ingresar para confirmar
        </Link>
      )}
    </div>
  );
}

/**
 * Chat con el asistente del negocio. Si el servidor no tiene el asistente
 * configurado, no muestra nada. El modelo solo propone: reservar, cancelar o
 * cambiar lo confirma el cliente con el botón de la tarjeta, por la misma API
 * que la agenda. Con sesión iniciada, el chat manda el token para que el
 * asistente pueda ver los turnos de esa persona.
 *
 * @param {{
 *   slug: string,
 *   user: object | null,
 *   lifted?: boolean,
 *   onBooked: (booking: object) => void,
 *   onCancelled: (booking: object) => void,
 *   onRescheduled: (change: { booking: object, previous: object }) => void,
 *   onConfirmStart?: (proposal: object) => ((ok: boolean) => void),
 * }} props onConfirmStart: avisa qué se está por confirmar (la agenda ignora sus propios
 *   avisos en vivo); devuelve la función que lo da por terminado, bien o mal.
 */
export default function Assistant({
  slug,
  user,
  lifted = false,
  onBooked,
  onCancelled,
  onRescheduled,
  onConfirmStart = () => () => {},
}) {
  const navigate = useNavigate();
  const panelId = useId();
  const titleId = useId();

  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState(() => loadChat(slug));
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);

  const launcherRef = useRef(null);
  const inputRef = useRef(null);
  const logRef = useRef(null);

  useEffect(() => {
    let active = true;
    api('/chat', { auth: false })
      .then((data) => active && setEnabled(Boolean(data?.enabled)))
      .catch(() => active && setEnabled(false));
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    saveChat(slug, messages);
  }, [slug, messages]);

  useEffect(() => {
    // Siempre a la vista el último mensaje (o la tarjeta del turno), sin mover la página.
    if (open && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [open, messages, sending]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (!enabled) return null;

  function close() {
    setOpen(false);
    launcherRef.current?.focus();
  }

  async function request(history) {
    setSending(true);
    setError(null);
    try {
      const data = await api('/chat', {
        method: 'POST',
        body: { businessSlug: slug, messages: historyForApi(history) },
      });
      const proposal = validProposal(data.proposal) ? data.proposal : undefined;
      setMessages((current) =>
        addMessage(current, { role: 'model', text: data.reply.text, ...(proposal ? { proposal } : {}) }),
      );
    } catch (err) {
      // Reintentar solo sirve ante fallas pasajeras (sin red, Gemini caída o lenta), no ante un límite.
      setError({ text: err.message, retryable: err.status === 0 || err.status >= 500 });
    } finally {
      setSending(false);
    }
  }

  function send(event) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    const next = addMessage(messages, { role: 'user', text });
    setMessages(next);
    setDraft('');
    request(next);
  }

  function onKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) send(event);
  }

  async function confirm(message) {
    const { id, proposal } = message;
    setMessages((current) => patchMessage(current, id, { booking: { status: 'busy' } }));
    const done = onConfirmStart(proposal);
    let ok = false;
    try {
      const result = await confirmRequest(proposal);
      ok = true;
      setMessages((current) => patchMessage(current, id, { booking: { status: 'done' } }));
      const kind = proposalKind(proposal);
      if (kind === 'cancel') onCancelled(result.booking);
      else if (kind === 'reschedule') onRescheduled(result);
      else onBooked(result.booking);
    } catch (err) {
      if (err.status === 401) {
        navigate(loginPathFor(slug, proposal));
        return;
      }
      setMessages((current) =>
        patchMessage(current, id, { booking: { status: 'error', text: bookingErrorText(err, proposal) } }),
      );
    } finally {
      done(ok);
    }
  }

  const canRetry = Boolean(error?.retryable) && messages.at(-1)?.role === 'user';

  return (
    <div className={`assistant${lifted ? ' assistant--lifted' : ''}`}>
      {open && (
        <section
          id={panelId}
          className="assistant__panel"
          aria-labelledby={titleId}
          onKeyDown={(event) => event.key === 'Escape' && close()}
        >
          <header className="assistant__head">
            <h2 id={titleId}>Asistente</h2>
            <button type="button" className="assistant__close" onClick={close} aria-label="Cerrar el asistente">
              ×
            </button>
          </header>

          <ol ref={logRef} className="assistant__log" role="log" aria-live="polite" aria-relevant="additions">
            <li className="bubble bubble--model">{GREETING}</li>
            {messages.map((message) => (
              <li key={message.id} className={`bubble bubble--${message.role}`}>
                <span className="visually-hidden">{message.role === 'user' ? 'Vos: ' : 'Asistente: '}</span>
                {message.text}
                {message.proposal && <ProposalCard slug={slug} message={message} user={user} onConfirm={confirm} />}
              </li>
            ))}
          </ol>
          {sending && (
            <p className="assistant__typing" role="status">
              Escribiendo…
            </p>
          )}
          {error && (
            <div className="assistant__error" role="alert">
              <p>{error.text}.</p>
              {canRetry && (
                <button type="button" className="btn btn--quiet" onClick={() => request(messages)} disabled={sending}>
                  Reintentar
                </button>
              )}
            </div>
          )}

          <form className="assistant__form" onSubmit={send}>
            <label htmlFor={`${panelId}-input`} className="visually-hidden">
              Tu mensaje
            </label>
            <textarea
              id={`${panelId}-input`}
              ref={inputRef}
              rows={2}
              maxLength={MAX_TEXT}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Escribí tu pregunta"
            />
            <button type="submit" className="btn" disabled={sending || draft.trim() === ''}>
              Enviar
            </button>
          </form>
        </section>
      )}

      <button
        ref={launcherRef}
        type="button"
        className="assistant__launcher btn btn--sun"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {open ? 'Cerrar asistente' : 'Preguntale al asistente'}
      </button>
    </div>
  );
}
