import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ConfirmButton, RequireAuth, useTitle } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { formatDayLong, formatInstantDay } from '../lib/format.js';

const SECTIONS = [
  ['negocios', 'Negocios'],
  ['usuarios', 'Usuarios'],
  ['turnos', 'Turnos'],
];
const ROLE_LABELS = { customer: 'Cliente', owner: 'Negocio', admin: 'Administración' };
const BOOKING_FILTERS = [
  ['', 'Todos'],
  ['confirmed', 'Reservados'],
  ['cancelled', 'Cancelados'],
];

/** ¿Alguno de los textos contiene lo buscado? Sin distinguir mayúsculas ni acentos. */
const fold = (text) =>
  String(text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

export function matches(query, ...texts) {
  const needle = fold(query).trim();
  return needle === '' || texts.some((text) => fold(text).includes(needle));
}

export const countLabel = (count, one, many) => (count === 1 ? `1 ${one}` : `${count} ${many}`);

/** Carga una lista de la API de administración. Descarta respuestas viejas si se pidió otra cosa después. */
function useList(path) {
  const [state, setState] = useState({ status: 'loading', data: null, error: null });
  const counter = useRef(0);

  const load = useCallback(async () => {
    counter.current += 1;
    const id = counter.current;
    try {
      const data = await api(path);
      if (id === counter.current) setState({ status: 'ready', data, error: null });
    } catch (error) {
      if (id === counter.current) setState({ status: 'error', data: null, error });
    }
  }, [path]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, reload: load };
}

function Loading({ state, what, children }) {
  if (state.status === 'error') {
    return (
      <p className="notice notice--alert" role="alert">
        No pudimos cargar {what}. {state.error.message}.
      </p>
    );
  }
  if (!state.data) return <div className="board__skeleton" aria-busy="true" />;
  return children(state.data);
}

function Search({ label, value, onChange, summary }) {
  const id = useId();
  return (
    <div className="admin__tools">
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <input id={id} type="search" value={value} onChange={(event) => onChange(event.target.value)} />
      </div>
      <p className="admin__count muted" role="status">
        {summary}
      </p>
    </div>
  );
}

function Notice({ notice }) {
  return (
    <div className="notice-slot">
      {notice && (
        <p className={`notice notice--${notice.tone}`} role={notice.tone === 'alert' ? 'alert' : 'status'}>
          {notice.text}
        </p>
      )}
    </div>
  );
}

function Businesses() {
  const list = useList('/admin/businesses');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState(null);
  const [busyId, setBusyId] = useState(null);

  async function setActive(business, active) {
    setBusyId(business.id);
    try {
      await api(`/admin/businesses/${business.id}`, { method: 'PATCH', body: { active } });
      setNotice({
        tone: 'ok',
        text: active
          ? `${business.name} volvió a estar a la vista y acepta reservas.`
          : `${business.name} quedó dado de baja: ya no se lista ni acepta reservas.`,
      });
    } catch (error) {
      setNotice({ tone: 'alert', text: `${error.message}.` });
    } finally {
      setBusyId(null);
      list.reload();
    }
  }

  return (
    <Loading state={list} what="los negocios">
      {({ businesses }) => {
        const shown = businesses.filter((b) => matches(query, b.name, b.slug, b.category, b.owner?.name, b.owner?.email));
        return (
          <>
            <Search
              label="Buscar por nombre, rubro o cuenta"
              value={query}
              onChange={setQuery}
              summary={countLabel(shown.length, 'negocio', 'negocios')}
            />
            <Notice notice={notice} />
            {shown.length === 0 ? (
              <p className="board__empty">No hay negocios que coincidan.</p>
            ) : (
              <ul className="rows">
                {shown.map((business) => (
                  <li key={business.id}>
                    <div>
                      <p className="row__title">
                        {business.name}{' '}
                        {!business.active && <span className="tag tag--off">Dado de baja</span>}
                      </p>
                      <p className="muted">
                        {business.category}.{' '}
                        {business.owner ? `${business.owner.name}, ${business.owner.email}` : 'Cuenta eliminada'}
                      </p>
                      {business.active && (
                        <p>
                          <Link to={`/n/${business.slug}`}>Ver la página de {business.name}</Link>
                        </p>
                      )}
                    </div>
                    {business.active ? (
                      <ConfirmButton
                        label="Dar de baja"
                        ariaLabel={`Dar de baja ${business.name}`}
                        question={`¿Dar de baja ${business.name}?`}
                        confirmLabel="Sí, dar de baja"
                        cancelLabel="No, dejarlo"
                        onConfirm={() => setActive(business, false)}
                        busy={busyId === business.id}
                      />
                    ) : (
                      <button
                        type="button"
                        className="btn btn--quiet btn--small"
                        aria-label={`Reactivar ${business.name}`}
                        disabled={busyId === business.id}
                        onClick={() => setActive(business, true)}
                      >
                        Reactivar
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        );
      }}
    </Loading>
  );
}

function Users() {
  const list = useList('/admin/users');
  const [query, setQuery] = useState('');

  return (
    <Loading state={list} what="las cuentas">
      {({ users }) => {
        const shown = users.filter((u) => matches(query, u.name, u.email, ROLE_LABELS[u.role]));
        return (
          <>
            <Search
              label="Buscar por nombre, email o tipo de cuenta"
              value={query}
              onChange={setQuery}
              summary={countLabel(shown.length, 'cuenta', 'cuentas')}
            />
            {shown.length === 0 ? (
              <p className="board__empty">No hay cuentas que coincidan.</p>
            ) : (
              <ul className="rows">
                {shown.map((user) => (
                  <li key={user.id}>
                    <div>
                      <p className="row__title">{user.name}</p>
                      <p className="muted admin__break">{user.email}</p>
                    </div>
                    <p className="admin__side">
                      <span className="tag">{ROLE_LABELS[user.role]}</span>
                      {!user.emailVerified && <span className="tag tag--off">Email sin confirmar</span>}
                      <span className="muted">Alta: {formatInstantDay(user.createdAt)}</span>
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </>
        );
      }}
    </Loading>
  );
}

function Bookings() {
  const [status, setStatus] = useState('');
  const list = useList(`/admin/bookings${status ? `?status=${status}` : ''}`);

  return (
    <>
      <div className="tabs" role="group" aria-label="Qué turnos mostrar">
        {BOOKING_FILTERS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            className="btn btn--quiet btn--small"
            aria-pressed={status === value}
            onClick={() => setStatus(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <Loading state={list} what="los turnos">
        {({ bookings }) => (
          <>
            <p className="admin__count muted" role="status">
              {countLabel(bookings.length, 'turno', 'turnos')}, del más nuevo al más viejo.
            </p>
            {bookings.length === 0 ? (
              <p className="board__empty">No hay turnos para mostrar.</p>
            ) : (
              <ul className="rows">
                {bookings.map((booking) => (
                  <li key={booking.id}>
                    <div className="row__main">
                      <span className="row__time">{booking.time}</span>
                      <div>
                        <p className="row__title">{formatDayLong(booking.day)}</p>
                        <p>{booking.business?.name ?? 'Negocio eliminado'}</p>
                        <p className="muted admin__break">
                          {booking.customer ? `${booking.customer.name}, ${booking.customer.email}` : 'Cuenta eliminada'}
                        </p>
                      </div>
                    </div>
                    <span className={booking.status === 'cancelled' ? 'tag tag--off' : 'tag'}>
                      {booking.status === 'cancelled' ? 'Cancelado' : 'Reservado'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Loading>
    </>
  );
}

const PANELS = { negocios: Businesses, usuarios: Users, turnos: Bookings };

function Panel() {
  const [params, setParams] = useSearchParams();
  const current = PANELS[params.get('ver')] ? params.get('ver') : 'negocios';
  const Section = PANELS[current];
  const title = SECTIONS.find(([key]) => key === current)[1];

  return (
    <>
      <div className="tabs" role="group" aria-label="Secciones de administración">
        {SECTIONS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className="btn btn--quiet btn--small"
            aria-pressed={key === current}
            onClick={() => setParams(key === 'negocios' ? {} : { ver: key }, { replace: true })}
          >
            {label}
          </button>
        ))}
      </div>
      <section className="block" aria-labelledby="admin-seccion">
        <h2 id="admin-seccion">{title}</h2>
        <Section />
      </section>
    </>
  );
}

export default function Admin() {
  useTitle('Administración');
  return (
    <RequireAuth
      roles={['admin']}
      denied={{
        title: 'Esta sección es para administración',
        text: 'Tu cuenta no tiene permiso para moderar negocios.',
      }}
    >
      <div className="wrap page">
        <h1>Administración</h1>
        <p className="muted">Negocios, cuentas y turnos de todo el sitio. Se muestran los 200 más recientes de cada uno.</p>
        <Panel />
      </div>
    </RequireAuth>
  );
}
