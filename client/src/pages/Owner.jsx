import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import DayPicker from '../components/DayPicker.jsx';
import { ConfirmButton, Field, fieldErrors, RequireAuth, useTitle } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { formatDayLong, formatDuration, timeToMinutes } from '../lib/format.js';
import { subscribeToBusiness } from '../lib/realtime.js';

const CATEGORIES = ['Barbería', 'Peluquería', 'Consultorio', 'Estética', 'Cancha', 'Taller', 'Otro'];
const DURATIONS = [15, 20, 30, 40, 45, 60, 90, 120];
const WEEKDAYS = [
  [1, 'Lunes'],
  [2, 'Martes'],
  [3, 'Miércoles'],
  [4, 'Jueves'],
  [5, 'Viernes'],
  [6, 'Sábado'],
  [0, 'Domingo'],
];

/** Convierte el formulario en la agenda que espera la API. Devuelve { schedule } o { problem }. */
export function buildSchedule({ weekdays, open, close, split, open2, close2 }) {
  if (weekdays.length === 0) return { problem: 'Marcá al menos un día de atención' };
  const ranges = [[timeToMinutes(open), timeToMinutes(close)]];
  if (split) ranges.push([timeToMinutes(open2), timeToMinutes(close2)]);
  if (ranges.some(([from, to]) => Number.isNaN(from) || Number.isNaN(to))) return { problem: 'Completá los horarios' };
  if (ranges.some(([from, to]) => from >= to)) return { problem: 'Cada horario tiene que abrir antes de cerrar' };
  if (split && ranges[1][0] < ranges[0][1]) return { problem: 'Con horario cortado, la primera franja tiene que cerrar antes de que abra la segunda. Revisá la hora de "Cierra"' };
  return {
    schedule: weekdays.flatMap((weekday) => ranges.map(([from, to]) => ({ weekday, open: from, close: to }))),
  };
}

function NewBusinessForm({ onCreated }) {
  const [split, setSplit] = useState(false);
  const [error, setError] = useState(null);
  const [problem, setProblem] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setError(null);
    const built = buildSchedule({
      weekdays: form.getAll('weekday').map(Number),
      open: form.get('open'),
      close: form.get('close'),
      split,
      open2: form.get('open2') ?? '',
      close2: form.get('close2') ?? '',
    });
    setProblem(built.problem ?? null);
    if (built.problem) return;

    setBusy(true);
    try {
      const { business } = await api('/businesses', {
        method: 'POST',
        body: {
          name: form.get('name'),
          category: form.get('category'),
          description: form.get('description'),
          slotMinutes: Number(form.get('slotMinutes')),
          schedule: built.schedule,
        },
      });
      formElement.reset();
      setSplit(false);
      onCreated(business);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const errors = fieldErrors(error);
  const general = problem ?? errors.schedule ?? (error && Object.keys(errors).length === 0 ? error.message : null);

  return (
    <form className="form form--wide" onSubmit={submit} noValidate>
      <Field id="b-name" name="name" label="Nombre del negocio" required maxLength={60} error={errors.name} />
      <div className="pair">
        <Field id="b-category" name="category" label="Rubro" as="select" defaultValue="Barbería" error={errors.category}>
          {CATEGORIES.map((category) => (
            <option key={category}>{category}</option>
          ))}
        </Field>
        <Field
          id="b-slot"
          name="slotMinutes"
          label="Cada turno dura"
          as="select"
          defaultValue="30"
          error={errors.slotMinutes}
        >
          {DURATIONS.map((minutes) => (
            <option key={minutes} value={minutes}>
              {formatDuration(minutes)}
            </option>
          ))}
        </Field>
      </div>
      <Field
        id="b-description"
        name="description"
        label="Descripción"
        hint="Opcional. Qué hacés y dónde estás."
        as="textarea"
        maxLength={280}
        error={errors.description}
      />
      <fieldset>
        <legend className="legend">Días de atención</legend>
        <div className="choices choices--row">
          {WEEKDAYS.map(([value, label]) => (
            <label className="choice" key={value}>
              <input type="checkbox" name="weekday" value={value} defaultChecked={value >= 1 && value <= 5} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="pair">
        <Field id="b-open" name="open" type="time" label="Abre" defaultValue="09:00" step={300} required />
        <Field id="b-close" name="close" type="time" label="Cierra" defaultValue="18:00" step={300} required />
      </div>
      <label className="choice">
        <input type="checkbox" checked={split} onChange={(event) => setSplit(event.target.checked)} />
        Horario cortado: cierro al mediodía y vuelvo a abrir
      </label>
      {split && (
        <div className="pair">
          <Field id="b-open2" name="open2" type="time" label="Vuelve a abrir" defaultValue="16:00" step={300} required />
          <Field id="b-close2" name="close2" type="time" label="Vuelve a cerrar" defaultValue="20:00" step={300} required />
        </div>
      )}
      {general && (
        <p className="form__error" role="alert">
          {general}.
        </p>
      )}
      <button type="submit" className="btn" disabled={busy}>
        {busy ? 'Guardando' : 'Abrir agenda'}
      </button>
    </form>
  );
}

function Agenda({ business }) {
  const [day, setDay] = useState(null);
  const [state, setState] = useState({ status: 'loading', data: null, error: null });
  const [notice, setNotice] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const counter = useRef(0);

  const load = useCallback(async () => {
    counter.current += 1;
    const id = counter.current;
    try {
      const data = await api(`/businesses/${business.id}/bookings${day ? `?date=${day}` : ''}`);
      if (id === counter.current) setState({ status: 'ready', data, error: null });
    } catch (error) {
      if (id === counter.current) setState({ status: 'error', data: null, error });
    }
  }, [business.id, day]);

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
      subscribeToBusiness(business.id, {
        onEvent: () => loadRef.current(),
        onStatus: (status) => {
          if (status === 'live') loadRef.current();
        },
      }),
    [business.id],
  );

  async function cancel(booking) {
    setBusyId(booking.id);
    try {
      await api(`/bookings/${booking.id}`, { method: 'DELETE' });
      setNotice({ tone: 'ok', text: `Turno de las ${booking.time} cancelado. El horario quedó libre.` });
    } catch (error) {
      setNotice({ tone: 'alert', text: `${error.message}.` });
    } finally {
      setBusyId(null);
      load();
    }
  }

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
        onSelect={setDay}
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
        {formatDayLong(data.day)}:{' '}
        {data.bookings.length === 1 ? '1 turno reservado' : `${data.bookings.length} turnos reservados`}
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
    </>
  );
}

function Panel() {
  const [state, setState] = useState({ status: 'loading', businesses: [], error: null });
  const [currentId, setCurrentId] = useState(null);

  useEffect(() => {
    let active = true;
    api('/businesses/mine')
      .then((data) => active && setState({ status: 'ready', businesses: data.businesses, error: null }))
      .catch((error) => active && setState({ status: 'error', businesses: [], error }));
    return () => {
      active = false;
    };
  }, []);

  function created(business) {
    setState((prev) => ({ ...prev, businesses: [...prev.businesses, business] }));
    setCurrentId(business.id);
  }

  if (state.status === 'loading') return <div className="board__skeleton" aria-busy="true" />;
  if (state.status === 'error') {
    return (
      <p className="notice notice--alert" role="alert">
        No pudimos cargar tus negocios. {state.error.message}.
      </p>
    );
  }

  const { businesses } = state;
  if (businesses.length === 0) {
    return (
      <>
        <p className="muted">Cargá los datos de tu negocio para empezar a dar turnos.</p>
        <NewBusinessForm onCreated={created} />
      </>
    );
  }

  const current = businesses.find((business) => business.id === currentId) ?? businesses[0];

  return (
    <>
      {businesses.length > 1 && (
        <div className="tabs" role="group" aria-label="Tus negocios">
          {businesses.map((business) => (
            <button
              key={business.id}
              type="button"
              className="btn btn--quiet btn--small"
              aria-pressed={business.id === current.id}
              onClick={() => setCurrentId(business.id)}
            >
              {business.name}
            </button>
          ))}
        </div>
      )}
      <section className="block" aria-labelledby="agenda-titulo">
        <h2 id="agenda-titulo">Agenda de {current.name}</h2>
        <Agenda key={current.id} business={current} />
      </section>
      <details className="disclosure">
        <summary>Agregar otro negocio</summary>
        <NewBusinessForm onCreated={created} />
      </details>
    </>
  );
}

export default function Owner() {
  useTitle('Mi negocio');
  return (
    <RequireAuth roles={['owner', 'admin']}>
      <div className="wrap page">
        <h1>Mi negocio</h1>
        <Panel />
      </div>
    </RequireAuth>
  );
}
