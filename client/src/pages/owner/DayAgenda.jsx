import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import DayPicker from '../../components/DayPicker.jsx';
import { ConfirmButton } from '../../components/ui.jsx';
import { api } from '../../lib/api.js';
import { formatDayLong } from '../../lib/format.js';
import { subscribeToBusiness } from '../../lib/realtime.js';

const SLOT_STATE = { free: 'Libre', blocked: 'Bloqueado', booked: 'Reservado', past: 'Pasó' };

/** Un horario del día: los libres y los bloqueados se tocan para cerrarlos o abrirlos. */
function OwnerSlot({ slot, busy, onToggle }) {
  const toggles = slot.status === 'free' || slot.status === 'blocked';
  const kind = slot.status === 'booked' ? 'taken' : slot.status;
  return (
    <li>
      <button
        type="button"
        className={`slot slot--${kind}`}
        aria-pressed={toggles ? slot.status === 'blocked' : undefined}
        aria-disabled={toggles && !busy ? undefined : true}
        onClick={() => toggles && !busy && onToggle(slot)}
      >
        <span className="slot__paper">
          <span className="slot__time">{slot.time}</span> <span className="slot__state">{SLOT_STATE[slot.status]}</span>
        </span>
      </button>
    </li>
  );
}

function useAgenda(businessId, day) {
  const [state, setState] = useState({ status: 'loading', data: null, error: null });
  const counter = useRef(0);

  const load = useCallback(async () => {
    counter.current += 1;
    const id = counter.current;
    try {
      const data = await api(`/businesses/${businessId}/bookings${day ? `?date=${day}` : ''}`);
      if (id === counter.current) setState({ status: 'ready', data, error: null });
    } catch (error) {
      if (id === counter.current) setState({ status: 'error', data: null, error });
    }
  }, [businessId, day]);

  useEffect(() => {
    load();
  }, [load]);

  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  // La agenda también se actualiza sola cuando alguien reserva o cancela.
  useEffect(
    () =>
      subscribeToBusiness(businessId, {
        onEvent: () => loadRef.current(),
        onStatus: (status) => {
          if (status === 'live') loadRef.current();
        },
      }),
    [businessId],
  );

  return { state, load };
}

/**
 * Agenda de un día para el dueño: los turnos reservados (con cancelar) y la
 * grilla de horarios, donde se bloquea o desbloquea un horario con un toque.
 *
 * @param {{ business: object, day: string | null, onDayChange: (day: string) => void }} props
 */
export default function DayAgenda({ business, day, onDayChange }) {
  const { state, load } = useAgenda(business.id, day);
  const [notice, setNotice] = useState(null);
  const [busyId, setBusyId] = useState(null);

  async function run(id, request, okText) {
    setBusyId(id);
    try {
      await request();
      setNotice({ tone: 'ok', text: okText });
    } catch (error) {
      setNotice({ tone: 'alert', text: `${error.message}.` });
    } finally {
      setBusyId(null);
      load();
    }
  }

  const cancel = (booking) =>
    run(
      booking.id,
      () => api(`/bookings/${booking.id}`, { method: 'DELETE' }),
      `Turno de las ${booking.time} cancelado. El horario quedó libre.`,
    );

  const toggle = (slot) =>
    slot.status === 'blocked'
      ? run(
          slot.startsAt,
          () => api(`/businesses/${business.id}/blocks/${slot.blockId}`, { method: 'DELETE' }),
          `Las ${slot.time} vuelven a estar disponibles.`,
        )
      : run(
          slot.startsAt,
          () => api(`/businesses/${business.id}/blocks`, { method: 'POST', body: { startsAt: slot.startsAt } }),
          `Bloqueaste las ${slot.time}: nadie puede reservar ese horario.`,
        );

  if (state.status === 'error') {
    return (
      <p className="notice notice--alert" role="alert">
        No pudimos cargar la agenda. {state.error.message}.
      </p>
    );
  }
  if (!state.data) return <div className="board__skeleton" aria-busy="true" />;

  const { data } = state;
  const link = `${window.location.origin}/n/${business.slug}`;
  const count = data.bookings.length === 1 ? '1 turno reservado' : `${data.bookings.length} turnos reservados`;

  return (
    <>
      <p className="share">
        Link para tus clientes: <Link to={`/n/${business.slug}`}>{link}</Link>
      </p>
      <DayPicker
        today={data.today}
        lastDay={data.lastDay}
        selected={data.day}
        schedule={business.schedule}
        onSelect={onDayChange}
        label="Día de la agenda"
      />
      <div className="notice-slot">
        {notice && (
          <p className={`notice notice--${notice.tone}`} role={notice.tone === 'alert' ? 'alert' : 'status'}>
            {notice.text}
          </p>
        )}
      </div>
      <h3 className="board__day" aria-live="polite">
        {formatDayLong(data.day)}: {count}
      </h3>
      {data.bookings.length === 0 ? (
        <p className="board__empty">Nadie reservó este día todavía.</p>
      ) : (
        <ul className="rows">
          {data.bookings.map((booking) => (
            <li key={booking.id}>
              <div className="row__main">
                <span className="row__time">{booking.time}</span>
                <div>
                  <p className="row__title">{booking.customer?.name ?? 'Cuenta eliminada'}</p>
                  {booking.customer && <p className="muted">{booking.customer.email}</p>}
                </div>
              </div>
              <ConfirmButton
                label="Cancelar turno"
                question={`¿Cancelar el turno de las ${booking.time}?`}
                confirmLabel="Sí, cancelar turno"
                cancelLabel="No, conservarlo"
                onConfirm={() => cancel(booking)}
                busy={busyId === booking.id}
              />
            </li>
          ))}
        </ul>
      )}
      {data.slots.length > 0 && (
        <section className="block" aria-labelledby="horarios-titulo">
          <h3 id="horarios-titulo">Horarios del día</h3>
          <p className="muted">Tocá un horario libre para bloquearlo, o uno bloqueado para abrirlo de nuevo.</p>
          <ul className="slots slots--owner">
            {data.slots.map((slot) => (
              <OwnerSlot key={slot.startsAt} slot={slot} busy={busyId === slot.startsAt} onToggle={toggle} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
