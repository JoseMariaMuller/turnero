import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ConfirmButton, RequireAuth, useTitle } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { formatDayLong } from '../lib/format.js';

function Bookings() {
  const [state, setState] = useState({ status: 'loading', bookings: [], error: null });
  const [notice, setNotice] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    try {
      const data = await api('/bookings/mine');
      setState({ status: 'ready', bookings: data.bookings, error: null });
    } catch (error) {
      setState({ status: 'error', bookings: [], error });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function cancel(booking) {
    setBusyId(booking.id);
    try {
      await api(`/bookings/${booking.id}`, { method: 'DELETE' });
      setNotice({ tone: 'ok', text: `Turno cancelado: ${formatDayLong(booking.day)} a las ${booking.time}.` });
    } catch (error) {
      setNotice({ tone: 'alert', text: `${error.message}.` });
    } finally {
      setBusyId(null);
      load();
    }
  }

  if (state.status === 'loading') return <div className="board__skeleton" aria-busy="true" />;
  if (state.status === 'error') {
    return (
      <p className="notice notice--alert" role="alert">
        No pudimos cargar tus turnos. {state.error.message}.
      </p>
    );
  }

  const upcoming = state.bookings.filter((booking) => booking.upcoming).reverse();
  const past = state.bookings.filter((booking) => !booking.upcoming);

  return (
    <>
      <div className="notice-slot">
        {notice && (
          <p className={`notice notice--${notice.tone}`} role={notice.tone === 'alert' ? 'alert' : 'status'}>
            {notice.text}
          </p>
        )}
      </div>

      <section aria-labelledby="proximos">
        <h2 id="proximos">Próximos</h2>
        {upcoming.length === 0 ? (
          <p className="board__empty">
            No tenés turnos reservados. <Link to="/">Elegí un negocio</Link> para reservar.
          </p>
        ) : (
          <ul className="rows">
            {upcoming.map((booking) => (
              <li key={booking.id}>
                <div className="row__main">
                  <span className="row__time">{booking.time}</span>
                  <div>
                    <p className="row__title">{formatDayLong(booking.day)}</p>
                    <p>
                      {booking.business ? (
                        <Link to={`/n/${booking.business.slug}?dia=${booking.day}`}>{booking.business.name}</Link>
                      ) : (
                        'Negocio dado de baja'
                      )}
                    </p>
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
      </section>

      {past.length > 0 && (
        <section className="block" aria-labelledby="anteriores">
          <h2 id="anteriores">Anteriores y cancelados</h2>
          <ul className="rows rows--past">
            {past.map((booking) => (
              <li key={booking.id}>
                <div className="row__main">
                  <span className="row__time">{booking.time}</span>
                  <div>
                    <p className="row__title">{formatDayLong(booking.day)}</p>
                    <p className="muted">
                      {booking.business?.name ?? 'Negocio dado de baja'}
                      {booking.status === 'cancelled' ? ', cancelado' : ''}
                    </p>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export default function MyBookings() {
  useTitle('Mis turnos');
  return (
    <RequireAuth>
      <div className="wrap page">
        <h1>Mis turnos</h1>
        <Bookings />
      </div>
    </RequireAuth>
  );
}
