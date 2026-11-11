const TICKET_W = 105;
const RAIL = 6;
const TOP = 28;
const BOTTOM = 160;
const NOTCH_Y = 106;
const COLUMNS = [20, 145, 270, 395];
const COLORS = { sun: '#FFD84A', rose: '#FFB3C7' };

/*
 * La agenda de una mañana. `taken` es un turno que ya estaba dado; `order` es
 * el momento en que alguien se lo lleva (1 a 5); sin nada, queda libre.
 * La primera fila es la que se ve sola en celular: tiene de los tres estados.
 */
const ROWS = [
  [
    { time: '09:00', taken: true },
    { time: '09:30', order: 1, color: 'sun' },
    { time: '10:00', order: 3, color: 'rose' },
    { time: '10:30' },
  ],
  [
    { time: '11:00', order: 2, color: 'rose' },
    { time: '11:30', order: 5, color: 'sun' },
    { time: '12:00' },
    { time: '12:30', order: 4, color: 'sun' },
  ],
];

/** El mismo numerito de papel de la portada: esquinas redondeadas y una muesca a cada lado. */
function ticketPath(x) {
  const r = x + TICKET_W;
  return [
    `M${x + 8} ${TOP}`,
    `H${r - 8}`,
    `a8 8 0 0 1 8 8`,
    `V${NOTCH_Y - 9}`,
    `a9 9 0 0 0 0 18`,
    `V${BOTTOM - 8}`,
    `a8 8 0 0 1 -8 8`,
    `H${x + 8}`,
    `a8 8 0 0 1 -8 -8`,
    `V${NOTCH_Y + 9}`,
    `a9 9 0 0 0 0 -18`,
    `V${TOP + 8}`,
    `a8 8 0 0 1 8 -8Z`,
  ].join('');
}

function Face({ x, time, label, light = false }) {
  const cx = x + TICKET_W / 2;
  const tone = light ? ' agenda__text--light' : '';
  return (
    <>
      <text x={cx} y={TOP + 58} className={`agenda__time${tone}`}>
        {time}
      </text>
      <line
        x1={x + 14}
        y1={NOTCH_Y}
        x2={x + TICKET_W - 14}
        y2={NOTCH_Y}
        stroke={light ? '#fff' : '#12142B'}
        strokeOpacity={light ? 0.5 : 0.35}
        strokeWidth="2"
        strokeDasharray="2 6"
        strokeLinecap="round"
      />
      <text x={cx} y={TOP + 110} className={`agenda__label${tone}`}>
        {label}
      </text>
    </>
  );
}

function Ticket({ x, time, taken, order, color }) {
  const path = ticketPath(x);
  return (
    <g>
      <g stroke="#fff" strokeOpacity="0.55" strokeWidth="2.5" strokeLinecap="round">
        <line x1={x + 26} y1={RAIL} x2={x + 26} y2={TOP} />
        <line x1={x + 79} y1={RAIL} x2={x + 79} y2={TOP} />
      </g>
      {taken ? (
        <>
          <path d={path} fill="none" stroke="#fff" strokeOpacity="0.7" strokeWidth="2" strokeDasharray="5 6" />
          <Face x={x} time={time} label="ocupado" light />
        </>
      ) : (
        <>
          <path d={path} fill="#fff" />
          <Face x={x} time={time} label="libre" />
        </>
      )}
      {order && (
        // El numerito ya tomado se dibuja encima del libre: al aparecer, lo tapa entero.
        <g className={`agenda__taken agenda__taken--${order}`}>
          <path d={path} fill={COLORS[color]} />
          <Face x={x} time={time} label="ocupado" />
        </g>
      )}
    </g>
  );
}

function Row({ tickets, extra = false }) {
  return (
    <svg viewBox="0 0 520 166" focusable="false" className={extra ? 'agenda__row agenda__row--extra' : 'agenda__row'}>
      <line x1="8" y1={RAIL} x2="512" y2={RAIL} stroke="#fff" strokeOpacity="0.55" strokeWidth="3" strokeLinecap="round" />
      {tickets.map((ticket, index) => (
        <Ticket key={ticket.time} x={COLUMNS[index]} {...ticket} />
      ))}
    </svg>
  );
}

/**
 * Panel decorativo de Ingresar y Crear cuenta: una agenda donde los turnos se
 * van ocupando solos. SVG y CSS puros, oculto para lectores de pantalla.
 * En escritorio ocupa la mitad derecha; en celular queda la primera fila, quieta.
 * La secuencia corre una sola vez y dura menos de cinco segundos, así no hace
 * falta un control de pausa al lado de un formulario (WCAG 2.2.2).
 */
export default function AuthPanel() {
  return (
    <div className="auth-panel" aria-hidden="true">
      <div className="auth-panel__inner">
        <p className="auth-panel__title">Los turnos se ocupan en vivo.</p>
        <div className="agenda">
          <Row tickets={ROWS[0]} />
          <Row tickets={ROWS[1]} extra />
        </div>
        <p className="auth-panel__note">Lo que ves libre, está libre.</p>
      </div>
    </div>
  );
}
