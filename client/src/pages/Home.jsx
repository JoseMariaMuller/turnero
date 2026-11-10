import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import HeroScene from '../components/HeroScene.jsx';
import { useTitle } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { formatDuration } from '../lib/format.js';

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
      <ul className="stubs stubs--loading" aria-busy="true" aria-label="Cargando negocios">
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
      <p className="board__empty">
        Todavía no hay negocios con agenda abierta. <Link to="/crear-cuenta?tipo=negocio">Sumá el tuyo</Link>.
      </p>
    );
  }
  return (
    <ul className="stubs">
      {state.businesses.map((business) => (
        <li key={business.id}>
          <Link to={`/n/${business.slug}`} className="stub">
            <span className="stub__name">{business.name}</span>
            <span className="stub__meta">
              {business.category}, turnos de {formatDuration(business.slotMinutes)}
            </span>
            <span className="stub__go">Ver turnos</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function Home() {
  useTitle(null);

  return (
    <>
      <section className="hero">
        <div className="wrap hero__inner">
          <div className="hero__copy">
            <h1>
              <span>Dos personas,</span>
              <span>un horario.</span>
              <span>Gana una sola.</span>
            </h1>
            <p className="hero__lead">
              Turnos para barberías, consultorios y canchas. Si alguien reserva antes que vos, lo ves al instante,
              sin recargar la página.
            </p>
            <div className="hero__actions">
              <a className="btn btn--sun" href="#negocios">
                Ver negocios
              </a>
              <Link to="/crear-cuenta?tipo=negocio">Tengo un negocio</Link>
            </div>
          </div>
          <HeroScene />
        </div>
      </section>

      <section className="section" id="negocios" aria-labelledby="negocios-titulo">
        <div className="wrap">
          <h2 id="negocios-titulo">Negocios con agenda abierta</h2>
          <BusinessList />
        </div>
      </section>

      <section className="section owner-call" aria-labelledby="duenios-titulo">
        <div className="wrap">
          <h2 id="duenios-titulo">¿Atendés con turno?</h2>
          <p>
            Cargá tus días, horarios y cuánto dura cada turno. Compartís el link y tus clientes reservan solos, sin
            llamados ni mensajes cruzados.
          </p>
          <Link className="btn" to="/crear-cuenta?tipo=negocio">
            Crear cuenta de negocio
          </Link>
        </div>
      </section>
    </>
  );
}
