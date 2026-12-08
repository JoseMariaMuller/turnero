import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import Assistant from '../components/Assistant.jsx';
import DayPicker from '../components/DayPicker.jsx';
import { ConfirmButton, useTitle } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { formatDayLong, formatDuration, groupByPartOfDay, isDay } from '../lib/format.js';
import { subscribeToBusiness } from '../lib/realtime.js';
import { initialState, mySlot, slotsReducer } from '../lib/slots.js';

const LIVE_TEXT = {
  connecting: 'Conectando',
  live: 'En vivo',
  offline: 'Sin conexión, reintentando',
};

const STATE_TEXT = { free: 'Libre', taken: 'Ocupado', past: 'Ya pasó' };

let eventSequence = 0;

// Cuánto se espera, como mucho, el aviso en vivo de un cambio hecho desde el asistente.
const OWN_EVENT_WAIT_MS = 10_000;

function LiveBadge({ status }) {
  return (
    <p className={`live live--${status}`} role="status">
      <span className="live__dot" aria-hidden="true" />
      {LIVE_TEXT[status]}
    </p>
  );
}

function Slot({ slot, selected, changed, onPick }) {
  const kind = slot.mine ? 'mine' : slot.status;
  const available = slot.status === 'free';
  return (
    <li>
      <button
        type="button"
        className={`slot slot--${kind}${changed ? ' slot--changed' : ''}`}
        aria-pressed={available ? selected : undefined}
        aria-disabled={available ? undefined : true}
        onClick={() => onPick(slot)}
      >
        <span className="slot__paper">
          <span className="slot__time">{slot.time}</span>{' '}
          <span className="slot__state">{slot.mine ? 'Tu turno' : selected ? 'Elegido' : STATE_TEXT[slot.status]}</span>
        </span>
      </button>
    </li>
  );
}

export default function Business() {
  const { slug } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, ready } = useAuth();

  const requestedDay = isDay(params.get('dia')) ? params.get('dia') : null;
  const [state, dispatch] = useReducer(slotsReducer, initialState);
  const [live, setLive] = useState('connecting');
  const [selected, setSelected] = useState(() => params.get('hora'));
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);

  const requestCounter = useRef(0);
  const pendingSlot = useRef(null);
  // Horarios que tocó el asistente: el próximo aviso en vivo de cada uno es propio y no se anuncia.
  const assistantSlots = useRef(new Set());
  const noticeRef = useRef(null);
  const focusNotice = useRef(false);

  const { data } = state;
  const business = data?.business;
  const day = data?.day;
  useTitle(business?.name ?? 'Turnos');

  const load = useCallback(async () => {
    requestCounter.current += 1;
    const requestId = requestCounter.current;
    dispatch({ type: 'fetch/start', key: `${slug}|${requestedDay ?? 'hoy'}`, day: requestedDay, requestId });
    try {
      const query = requestedDay ? `?date=${requestedDay}` : '';
      const payload = await api(`/businesses/${slug}/availability${query}`);
      dispatch({ type: 'fetch/done', requestId, payload, now: Date.now() });
    } catch (error) {
      dispatch({ type: 'fetch/error', requestId, error });
    }
  }, [slug, requestedDay]);

  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  // Se vuelve a pedir al cambiar de día o de cuenta (cambia cuál es "tu turno").
  useEffect(() => {
    if (ready) load();
  }, [load, ready, user?.id]);

  // Canal en vivo. Cada vez que se confirma la suscripción se pide una foto
  // nueva: cubre lo que pasó entre la primera carga y la conexión, y cualquier corte.
  const businessId = business?.id;
  useEffect(() => {
    if (!businessId) return undefined;
    return subscribeToBusiness(businessId, {
      onEvent: (event) => {
        eventSequence += 1;
        dispatch({ type: 'event', event, now: Date.now(), id: eventSequence });
      },
      onStatus: (status) => {
        setLive(status);
        if (status === 'live') loadRef.current();
      },
    });
  }, [businessId]);

  // Una pestaña en segundo plano puede haber perdido avisos: al volver, se actualiza.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') loadRef.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // Traduce cada cambio que llega en vivo a un aviso legible (y anunciado por lectores de pantalla).
  const change = state.lastChange;
  useEffect(() => {
    if (!change || change.startsAt === pendingSlot.current) return;
    // delete devuelve true si estaba: ese aviso es del asistente y se consume acá.
    if (assistantSlots.current.delete(change.startsAt)) return;
    if (change.kind === 'slot.booked') {
      if (change.time === selected) {
        setSelected(null);
        setNotice({ tone: 'alert', text: `Las ${change.time} que habías elegido se acaba de ocupar. Elegí otro horario.` });
      } else {
        setNotice({ tone: 'info', text: `Se acaba de ocupar el horario de las ${change.time}.` });
      }
    } else if (change.wasMine) {
      setNotice({ tone: 'alert', text: `Tu turno de las ${change.time} fue cancelado.` });
    } else {
      setNotice({ tone: 'info', text: `Se liberó el horario de las ${change.time}.` });
    }
    // Solo reacciona a un cambio nuevo; `selected` se lee en ese momento.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [change?.id]);

  // Después de reservar o cancelar, el foco va al resultado: el botón usado ya no existe.
  useEffect(() => {
    if (focusNotice.current && notice) {
      focusNotice.current = false;
      noticeRef.current?.focus();
    }
  }, [notice]);

  const mine = mySlot(data);
  const selectedSlot = data?.slots.find((slot) => slot.time === selected && slot.status === 'free') ?? null;

  function pickDay(nextDay) {
    setSelected(null);
    setNotice(null);
    setParams({ dia: nextDay }, { replace: true });
  }

  function pickSlot(slot) {
    if (slot.status !== 'free') return;
    if (mine) {
      setNotice({ tone: 'info', text: 'Ya tenés un turno este día. Cancelalo si querés elegir otro horario.' });
      return;
    }
    setNotice(null);
    setSelected((current) => (current === slot.time ? null : slot.time));
  }

  const loginPath = () =>
    `/ingresar?volver=${encodeURIComponent(`/n/${slug}?dia=${day}${selectedSlot ? `&hora=${selectedSlot.time}` : ''}`)}`;

  async function book() {
    if (!selectedSlot || busy) return;
    const slot = selectedSlot;
    setBusy(true);
    pendingSlot.current = slot.startsAt;
    focusNotice.current = true;
    try {
      const { booking } = await api('/bookings', {
        method: 'POST',
        body: { businessId: business.id, startsAt: slot.startsAt },
      });
      dispatch({ type: 'booked', booking });
      setSelected(null);
      setNotice({ tone: 'ok', text: `Turno reservado: ${formatDayLong(day)} a las ${slot.time}.` });
    } catch (error) {
      if (error.code === 'SLOT_TAKEN') {
        dispatch({ type: 'lost', startsAt: slot.startsAt });
        setSelected(null);
        setNotice({
          tone: 'alert',
          text: `Alguien reservó las ${slot.time} un instante antes que vos. Elegí otro horario.`,
        });
      } else if (error.status === 401) {
        navigate(loginPath());
      } else {
        setNotice({ tone: 'alert', text: `${error.message}.` });
      }
    } finally {
      pendingSlot.current = null;
      setBusy(false);
    }
  }

  // El asistente reservó por la misma API: la agenda muestra el turno como propio sin recargar.
  function onAssistantBooked(booking) {
    if (booking.day === day) dispatch({ type: 'booked', booking });
    else setParams({ dia: booking.day }, { replace: true });
    setSelected(null);
    setNotice({ tone: 'ok', text: `Turno reservado: ${formatDayLong(booking.day)} a las ${booking.time}.` });
  }

  /**
   * El asistente está por reservar, cancelar o cambiar. Sus avisos en vivo pueden
   * llegar antes o después de la respuesta de la API: cada horario se ignora hasta
   * que llega su aviso. Si falló, no llega ninguno y se sueltan enseguida.
   */
  function onAssistantConfirmStart(proposal) {
    const starts = [proposal.startsAt, proposal.from?.startsAt].filter(Boolean);
    for (const startsAt of starts) assistantSlots.current.add(startsAt);
    const release = () => {
      for (const startsAt of starts) assistantSlots.current.delete(startsAt);
    };
    return (ok) => {
      if (ok) setTimeout(release, OWN_EVENT_WAIT_MS);
      else release();
    };
  }

  function onAssistantCancelled(booking) {
    if (booking.day === day) dispatch({ type: 'cancelled', startsAt: booking.startsAt, now: Date.now() });
    setNotice({
      tone: 'ok',
      text: `Turno cancelado: ${formatDayLong(booking.day)} a las ${booking.time} volvió a quedar libre.`,
    });
  }

  function onAssistantRescheduled({ booking }) {
    // Se muestra el día del turno nuevo; si es el que está a la vista, se recarga para ver los dos cambios.
    if (booking.day === day) loadRef.current();
    else setParams({ dia: booking.day }, { replace: true });
    setSelected(null);
    setNotice({ tone: 'ok', text: `Turno cambiado: ${formatDayLong(booking.day)} a las ${booking.time}.` });
  }

  async function cancel() {
    if (!mine || busy) return;
    const slot = mine;
    setBusy(true);
    pendingSlot.current = slot.startsAt;
    focusNotice.current = true;
    try {
      await api(`/bookings/${slot.bookingId}`, { method: 'DELETE' });
      dispatch({ type: 'cancelled', startsAt: slot.startsAt, now: Date.now() });
      setNotice({ tone: 'ok', text: `Turno cancelado. Las ${slot.time} volvieron a quedar libres.` });
    } catch (error) {
      setNotice({ tone: 'alert', text: `${error.message}.` });
      loadRef.current();
    } finally {
      pendingSlot.current = null;
      setBusy(false);
    }
  }

  if (state.status === 'error' && !data) {
    const missing = state.error.status === 404;
    return (
      <div className="wrap page">
        <h1>{missing ? 'Ese negocio no existe' : 'No pudimos cargar los turnos'}</h1>
        <p className="muted">{missing ? 'Puede que el link esté mal escrito.' : `${state.error.message}.`}</p>
        <p className="form__foot">
          {missing ? (
            <Link to="/">Ver todos los negocios</Link>
          ) : (
            <button type="button" className="btn" onClick={load}>
              Reintentar
            </button>
          )}
        </p>
      </div>
    );
  }

  // Va siempre en la misma posición, también mientras carga otro día: si se desmontara,
  // el panel se cerraría justo después de reservar un turno de otra fecha desde el chat.
  const assistant = (
    <Assistant
      key={slug}
      slug={slug}
      user={user}
      lifted={Boolean(selectedSlot)}
      onBooked={onAssistantBooked}
      onCancelled={onAssistantCancelled}
      onRescheduled={onAssistantRescheduled}
      onConfirmStart={onAssistantConfirmStart}
    />
  );

  if (!data) {
    return (
      <>
        {/* La clave evita que React recicle estos nodos para el contenido real: el navegador lo contaría como un salto. */}
        <div key="cargando" className="wrap page" aria-busy="true">
          <p className="visually-hidden" role="status">
            Cargando turnos
          </p>
          <div className="board__skeleton" />
        </div>
        {null}
        {assistant}
      </>
    );
  }

  const groups = groupByPartOfDay(data.slots);
  const freeCount = data.slots.filter((slot) => slot.status === 'free').length;

  return (
    <>
      <div key="listo" className="wrap page">
        <Link to="/" className="back">
          Todos los negocios
        </Link>
        <div className="page__head">
          <div>
            <h1>{business.name}</h1>
            <p className="muted">
              {business.category}. Turnos de {formatDuration(business.slotMinutes)}.{' '}
              {business.description}
            </p>
          </div>
          <LiveBadge status={live} />
        </div>

        <DayPicker
          today={data.today}
          lastDay={data.lastDay}
          selected={day}
          schedule={business.schedule}
          onSelect={pickDay}
        />

        {mine && (
          <section className="ticket" aria-label="Tu turno">
            <div>
              <p>Tu turno</p>
              <p className="ticket__when">
                {formatDayLong(day)}, {mine.time}
              </p>
            </div>
            <ConfirmButton
              label="Cancelar turno"
              question={`¿Cancelar el turno de las ${mine.time}?`}
              confirmLabel="Sí, cancelar turno"
              cancelLabel="No, conservarlo"
              onConfirm={cancel}
              busy={busy}
            />
          </section>
        )}

        <div className="notice-slot">
          {notice && (
            <p
              key={notice.text}
              ref={noticeRef}
              tabIndex={-1}
              className={`notice notice--${notice.tone}`}
              role={notice.tone === 'alert' ? 'alert' : 'status'}
            >
              {notice.text}
            </p>
          )}
        </div>

        <section className="board" aria-labelledby="dia-titulo" aria-busy={state.status !== 'ready'}>
          <h2 id="dia-titulo" className="board__day">
            {formatDayLong(day)}
          </h2>
          {groups.length === 0 ? (
            <p className="board__empty">Este día el negocio no atiende. Elegí otro día arriba.</p>
          ) : (
            <>
              <p className="muted">
                {freeCount === 0
                  ? 'No quedan horarios libres este día.'
                  : freeCount === 1
                    ? 'Queda 1 horario libre.'
                    : `Quedan ${freeCount} horarios libres.`}
              </p>
              {groups.map((group) => (
                <div className="board__group" key={group.label}>
                  <h3 id={`grupo-${group.label}`}>{group.label}</h3>
                  <ul className="slots" aria-labelledby={`grupo-${group.label}`}>
                    {group.slots.map((slot) => (
                      <Slot
                        key={slot.startsAt}
                        slot={slot}
                        selected={slot.time === selected}
                        changed={change?.startsAt === slot.startsAt}
                        onPick={pickSlot}
                      />
                    ))}
                  </ul>
                </div>
              ))}
            </>
          )}
        </section>
      </div>

      {selectedSlot ? (
        <div className="bookbar">
          <div className="wrap bookbar__inner">
            <p className="bookbar__when">
              {formatDayLong(day)}, {selectedSlot.time}
            </p>
            {user ? (
              <button type="button" className="btn btn--sun" onClick={book} disabled={busy}>
                {busy ? 'Reservando' : 'Reservar turno'}
              </button>
            ) : (
              <Link className="btn btn--sun" to={loginPath()}>
                Ingresar para reservar
              </Link>
            )}
          </div>
        </div>
      ) : null}
      {assistant}
    </>
  );
}
