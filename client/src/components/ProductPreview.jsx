/*
 * Vista previa de la agenda de un negocio, contada en doce segundos con los
 * mismos textos que muestra la app: Leo elige las 10:30, alguien la reserva
 * primero, Leo lo ve al instante y se queda con las 11:00.
 *
 * Es HTML y CSS (home.css). Cada estado intermedio es una capa que aparece y
 * desaparece; los estilos de base son el estado final, así que sin animación
 * (o con "reducir movimiento") la escena queda quieta en ese estado.
 *
 * La pausa la maneja la portada: el mismo botón quieta también el revelado de las secciones.
 */

const DAYS = [
  { name: 'lun', number: 7 },
  { name: 'mar', number: 8, current: true },
  { name: 'mié', number: 9 },
  { name: 'jue', number: 10 },
];

function Slot({ time, children, className = '' }) {
  return (
    <li className={`pv-slot ${className}`}>
      <span className="pv-slot__time">{time}</span>
      <span className="pv-slot__state">{children}</span>
    </li>
  );
}

/** @param {{ paused: boolean, onTogglePause: () => void }} props */
export default function ProductPreview({ paused, onTogglePause }) {
  return (
    <figure className={`preview${paused ? ' preview--paused' : ''}`}>
      <div className="preview__frame" aria-hidden="true">
        <div className="preview__bar">
          <div>
            <p className="preview__business">La Redonda Fútbol 5</p>
            <p className="preview__meta">Cancha. Turnos de 1 hora.</p>
          </div>
          <p className="preview__live">
            <span className="preview__dot" />
            Tiempo real
          </p>
        </div>

        <ul className="preview__days">
          {DAYS.map((day) => (
            <li key={day.number} className={day.current ? 'is-current' : undefined}>
              <span>{day.name}</span>
              <strong>{day.number}</strong>
            </li>
          ))}
        </ul>

        <ul className="preview__slots">
          <Slot time="10:00" className="pv-slot--taken">
            Ocupado
          </Slot>
          <Slot time="10:30" className="pv-slot--lost">
            <span className="pv-layer pv-lost__free">Libre</span>
            <span className="pv-layer pv-lost__picked">Elegido</span>
            <span className="pv-lost__taken">Ocupado</span>
          </Slot>
          <Slot time="11:00" className="pv-slot--won">
            <span className="pv-layer pv-won__free">Libre</span>
            <span className="pv-layer pv-won__picked">Elegido</span>
            <span className="pv-won__mine">Tu turno</span>
          </Slot>
          <Slot time="11:30">Libre</Slot>
          <Slot time="12:00">Libre</Slot>
          <Slot time="12:30" className="pv-slot--taken">
            Ocupado
          </Slot>
        </ul>

        <div className="preview__notices">
          <p className="preview__notice preview__notice--alert">
            Las 10:30 que habías elegido se acaba de ocupar. Elegí otro horario.
          </p>
          <p className="preview__notice preview__notice--ok">Turno reservado: martes 8 de diciembre a las 11:00.</p>
        </div>
      </div>

      <figcaption className="preview__caption">
        <p>Leo eligió las 10:30, pero otra persona la reservó primero. Lo ve al instante y se queda con las 11:00.</p>
        <button type="button" className="preview__toggle" aria-pressed={paused} onClick={onTogglePause}>
          Pausar animación
        </button>
      </figcaption>
    </figure>
  );
}
