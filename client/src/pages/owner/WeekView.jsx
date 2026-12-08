import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { formatDayLong } from '../../lib/format.js';

const plural = (count, one, many) => (count === 1 ? `1 ${one}` : `${count} ${many}`);

/** Resumen de un día de la semana: cuántos turnos, cuántos bloqueos y quién viene a qué hora. */
function WeekDay({ day, isToday, onOpen }) {
  const closed = day.slots === 0;
  const blocked = day.blocked > 0 ? `, ${plural(day.blocked, 'bloqueado', 'bloqueados')}` : '';
  const summary = closed ? 'Cerrado' : `${plural(day.bookings.length, 'turno', 'turnos')} de ${day.slots}${blocked}`;
  return (
    <li>
      <div className="week__head">
        <h3 className="week__day">
          {formatDayLong(day.day)}
          {isToday && <span className="week__today"> (hoy)</span>}
        </h3>
        <p className="muted">{summary}</p>
        {!closed && (
          <button type="button" className="btn btn--quiet btn--small" onClick={() => onOpen(day.day)}>
            Ver el día
          </button>
        )}
      </div>
      {day.bookings.length > 0 && (
        <ul className="week__bookings">
          {day.bookings.map((booking) => (
            <li key={booking.id}>
              <span className="week__time">{booking.time}</span> {booking.customer ?? 'Cuenta eliminada'}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Los próximos siete días del negocio. "Ver el día" abre ese día en la agenda.
 *
 * @param {{ business: object, onOpenDay: (day: string) => void }} props
 */
export default function WeekView({ business, onOpenDay }) {
  const [state, setState] = useState({ status: 'loading', data: null, error: null });

  useEffect(() => {
    let active = true;
    api(`/businesses/${business.id}/week`)
      .then((data) => active && setState({ status: 'ready', data, error: null }))
      .catch((error) => active && setState({ status: 'error', data: null, error }));
    return () => {
      active = false;
    };
  }, [business.id]);

  if (state.status === 'error') {
    return (
      <p className="notice notice--alert" role="alert">
        No pudimos cargar la semana. {state.error.message}.
      </p>
    );
  }
  if (!state.data) return <div className="board__skeleton" aria-busy="true" />;

  const { days, today } = state.data;
  const total = days.reduce((sum, day) => sum + day.bookings.length, 0);
  return (
    <>
      <p className="board__day">Próximos 7 días: {plural(total, 'turno reservado', 'turnos reservados')}</p>
      <ul className="week">
        {days.map((day) => (
          <WeekDay key={day.day} day={day} isToday={day.day === today} onOpen={onOpenDay} />
        ))}
      </ul>
    </>
  );
}
