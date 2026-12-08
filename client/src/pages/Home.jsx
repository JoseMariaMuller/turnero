import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ProductPreview from '../components/ProductPreview.jsx';
import { useTitle } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { formatDuration } from '../lib/format.js';
import './home.css';

const STEPS = [
  {
    title: 'Elegí el negocio',
    text: 'Entrá a la agenda de la barbería, el consultorio o la cancha. No hace falta cuenta para mirar.',
  },
  {
    title: 'Tocá un horario libre',
    text: 'La grilla se actualiza sola: si alguien reserva mientras mirás, lo ves en el momento.',
  },
  {
    title: 'Confirmá y listo',
    text: 'El turno queda a tu nombre en Mis turnos. Si no podés ir, lo cancelás desde ahí y se libera para otra persona.',
  },
];

/** Ícono de trazo según el rubro del negocio; uno genérico si el rubro no se reconoce. */
function CategoryIcon({ category }) {
  const name = category.toLowerCase();
  let shape = (
    <>
      <rect x="4" y="5" width="16" height="15" rx="3" />
      <path d="M4 10h16M9 3v4M15 3v4" />
    </>
  );
  if (name.includes('barber') || name.includes('peluq')) {
    shape = (
      <>
        <circle cx="6.5" cy="17.5" r="2.5" />
        <circle cx="17.5" cy="17.5" r="2.5" />
        <path d="M8.3 15.7 18 4M15.7 15.7 6 4" />
      </>
    );
  } else if (name.includes('consult') || name.includes('salud') || name.includes('kines')) {
    shape = <path d="M9.5 4h5v5.5H20v5h-5.5V20h-5v-5.5H4v-5h5.5z" />;
  } else if (name.includes('cancha') || name.includes('fútbol') || name.includes('futbol')) {
    shape = (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="m12 8 3.2 2.3-1.2 3.7h-4l-1.2-3.7zM12 4v4M19.6 9.5l-4.4.8M16.7 18.5 14 14M7.3 18.5 10 14M4.4 9.5l4.4.8" />
      </>
    );
  }
  return (
    <svg
      className="biz__icon"
      viewBox="0 0 24 24"
      width="28"
      height="28"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {shape}
    </svg>
  );
}

function BusinessList() {
  const [state, setState] = useState({ status: 'loading', businesses: [], error: null });

  useEffect(() => {
    let active = true;
    api('/businesses', { auth: false })
      .then((data) => active && setState({ status: 'ready', businesses: data.businesses, error: null }))
      .catch((error) => active && setState({ status: 'error', businesses: [], error }));
    return () => {
      active = false;
    };
  }, []);

  if (state.status === 'loading') {
    return (
      <ul className="bizs bizs--loading" aria-busy="true" aria-label="Cargando negocios">
        <li />
        <li />
        <li />
      </ul>
    );
  }
  if (state.status === 'error') {
    return (
      <p className="notice notice--alert" role="alert">
        No pudimos cargar los negocios. {state.error.message}.
      </p>
    );
  }
  if (state.businesses.length === 0) {
    return (
      <p className="home__empty">
        Todavía no hay negocios con agenda abierta. <Link to="/crear-cuenta?tipo=negocio">Sumá el tuyo</Link>.
      </p>
    );
  }
  return (
    <ul className="bizs">
      {state.businesses.map((business) => (
        <li key={business.id}>
          <Link to={`/n/${business.slug}`} className="biz">
            <span className="biz__name">{business.name}</span>
            <span className="biz__meta">
              {business.category}, turnos de {formatDuration(business.slotMinutes)}
            </span>
            <CategoryIcon category={business.category} />
            <span className="biz__go">Ver turnos</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Ejemplo estático de una charla con el asistente, con los mismos componentes visuales del chat real. */
function AssistantSample() {
  return (
    <figure className="sample">
      <figcaption className="visually-hidden">Ejemplo de una charla con el asistente</figcaption>
      <ol className="sample__log">
        <li className="sample__msg sample__msg--user">¿Tienen lugar mañana a la tarde?</li>
        <li className="sample__msg">Mañana quedan libres las 17:00 y las 18:00. ¿Te dejo alguno listo para confirmar?</li>
        <li className="sample__msg sample__msg--user">Las 18, porfa.</li>
        <li className="sample__msg">
          Listo, tocá Confirmar turno para reservarlo.
          <span className="sample__card">
            <span className="sample__card-label">Turno para confirmar</span>
            <span className="sample__card-when">Martes 8 de diciembre, 18:00</span>
            <span className="sample__card-btn">Confirmar turno</span>
          </span>
        </li>
      </ol>
    </figure>
  );
}

/**
 * Aparición suave de las secciones al llegar a ellas. Lo que ya está a la vista
 * al cargar no se anima. Solo se desplaza, sin cambiar la opacidad: el texto
 * nunca pierde contraste. Con "reducir movimiento" o la animación pausada, no se mueve.
 */
function useReveal() {
  const rootRef = useRef(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return undefined;
    const targets = [...root.querySelectorAll('[data-reveal]')];
    const pending = targets.filter((el) => el.getBoundingClientRect().top > window.innerHeight);
    if (pending.length === 0) return undefined;

    for (const el of pending) el.classList.add('is-hidden');
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.remove('is-hidden');
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: '0px 0px -10% 0px' },
    );
    for (const el of pending) observer.observe(el);
    return () => {
      observer.disconnect();
      for (const el of pending) el.classList.remove('is-hidden');
    };
  }, []);
  return rootRef;
}

export default function Home() {
  useTitle(null);
  const rootRef = useReveal();
  const [paused, setPaused] = useState(false);

  return (
    <div className={`home${paused ? ' home--quieta' : ''}`} ref={rootRef}>
      <section className="home-hero" aria-labelledby="hero-titulo">
        <div className="wrap">
          <h1 id="hero-titulo">Reservá tu turno en segundos.</h1>
          <p className="home-hero__lead">
            Barberías, consultorios y canchas con la agenda abierta. Ves qué horarios quedan libres en el momento
            y reservás con un toque.
          </p>
          <div className="home-hero__actions">
            <a className="hbtn hbtn--primary" href="#negocios">
              Ver negocios
            </a>
            <Link className="hbtn hbtn--ghost" to="/crear-cuenta?tipo=negocio">
              Tengo un negocio
            </Link>
          </div>
          <ProductPreview paused={paused} onTogglePause={() => setPaused((value) => !value)} />
        </div>
      </section>

      <section className="home-section" aria-labelledby="pasos-titulo">
        <div className="wrap">
          <h2 id="pasos-titulo" data-reveal>
            Cómo funciona
          </h2>
          <ol className="steps" data-reveal>
            {STEPS.map((step) => (
              <li key={step.title} className="step">
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="home-section home-section--tinted" id="negocios" aria-labelledby="negocios-titulo">
        <div className="wrap">
          <h2 id="negocios-titulo" data-reveal>
            Negocios con agenda abierta
          </h2>
          <BusinessList />
        </div>
      </section>

      <section className="home-section" aria-labelledby="asistente-titulo">
        <div className="wrap ai">
          <div className="ai__copy" data-reveal>
            <h2 id="asistente-titulo">Un asistente que conoce cada negocio</h2>
            <p>
              Preguntale cuánto sale, dónde queda o qué horarios quedan mañana. Responde con los datos del negocio y te
              deja el turno listo para que lo confirmes.
            </p>
            <ul className="ai__points">
              <li>Precios, ubicación y formas de pago de cada negocio.</li>
              <li>Horarios libres consultados en el momento, nunca inventados.</li>
              <li>No reserva por su cuenta: el turno lo confirmás vos.</li>
            </ul>
            <p className="ai__hint">Lo encontrás en la página de cada negocio, en el botón Preguntale al asistente.</p>
          </div>
          <div data-reveal>
            <AssistantSample />
          </div>
        </div>
      </section>

      <section className="home-owner" aria-labelledby="duenios-titulo">
        <div className="wrap home-owner__inner">
          <h2 id="duenios-titulo">¿Atendés con turno?</h2>
          <p>
            Cargá tus días, horarios y cuánto dura cada turno. Compartís el link y tus clientes reservan solos, sin
            llamados ni mensajes cruzados.
          </p>
          <Link className="hbtn hbtn--light" to="/crear-cuenta?tipo=negocio">
            Crear cuenta de negocio
          </Link>
        </div>
      </section>
    </div>
  );
}
