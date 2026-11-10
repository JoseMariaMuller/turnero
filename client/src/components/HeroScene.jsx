import { useState } from 'react';

const TICKET_W = 105;
const TOP = 62;
const BOTTOM = 194;
const NOTCH_Y = 140;

/** Contorno de un numerito de papel: esquinas redondeadas y una muesca a cada lado. */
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

function Hangers({ x }) {
  return (
    <g stroke="#fff" strokeOpacity="0.55" strokeWidth="2.5" strokeLinecap="round">
      <line x1={x + 26} y1="40" x2={x + 26} y2={TOP} />
      <line x1={x + 79} y1="40" x2={x + 79} y2={TOP} />
    </g>
  );
}

function Perforation({ x, color = '#12142B' }) {
  return (
    <line
      x1={x + 14}
      y1={NOTCH_Y}
      x2={x + TICKET_W - 14}
      y2={NOTCH_Y}
      stroke={color}
      strokeOpacity="0.35"
      strokeWidth="2"
      strokeDasharray="2 6"
      strokeLinecap="round"
    />
  );
}

/** Numerito que empieza libre y termina a nombre de alguien. */
function ContestedTicket({ x, time, color, owner, suffix }) {
  const cx = x + TICKET_W / 2;
  return (
    <g>
      <Hangers x={x} />
      <path d={ticketPath(x)} fill="#fff" />
      <path d={ticketPath(x)} fill={color} className={`scene__won scene__won-${suffix}`} />
      <text x={cx} y="120" className="scene__time">
        {time}
      </text>
      <Perforation x={x} />
      <text x={cx} y="172" className={`scene__label scene__free scene__free-${suffix}`}>
        libre
      </text>
      <text x={cx} y="172" className={`scene__label scene__won scene__won-${suffix}`}>
        de {owner}
      </text>
    </g>
  );
}

function Person({ x, y, color, name, className }) {
  return (
    <g className={className}>
      <circle cx={x} cy={y} r="25" fill={color} stroke="#12142B" strokeWidth="3" />
      <text x={x} y={y + 8} className="scene__initial">
        {name[0]}
      </text>
      <text x={x} y={y + 48} className="scene__name">
        {name}
      </text>
    </g>
  );
}

/**
 * La promesa del producto contada en diez segundos: Ana y Leo van por las 10:30,
 * Ana llega primero, Leo lo ve y se queda con las 11:00. SVG y CSS puros.
 */
export default function HeroScene() {
  const [paused, setPaused] = useState(false);

  return (
    <figure className={`scene scene--playing${paused ? ' scene--paused' : ''}`}>
      <svg viewBox="0 0 520 296" aria-hidden="true" focusable="false">
        <line x1="8" y1="40" x2="512" y2="40" stroke="#fff" strokeOpacity="0.55" strokeWidth="3" strokeLinecap="round" />

        <g>
          <Hangers x={20} />
          <path d={ticketPath(20)} fill="none" stroke="#fff" strokeOpacity="0.7" strokeWidth="2" strokeDasharray="5 6" />
          <text x={72.5} y="120" className="scene__time" style={{ fill: '#fff', opacity: 0.8 }}>
            10:00
          </text>
          <text x={72.5} y="172" className="scene__label" style={{ fill: '#fff', opacity: 0.9 }}>
            ocupado
          </text>
        </g>

        <ContestedTicket x={145} time="10:30" color="#FFD84A" owner="Ana" suffix="a" />
        <ContestedTicket x={270} time="11:00" color="#FFB3C7" owner="Leo" suffix="l" />

        <g>
          <Hangers x={395} />
          <path d={ticketPath(395)} fill="#fff" />
          <text x={447.5} y="120" className="scene__time">
            11:30
          </text>
          <Perforation x={395} />
          <text x={447.5} y="172" className="scene__label">
            libre
          </text>
        </g>

        <Person x={40} y={236} color="#FFD84A" name="Ana" className="scene__ana" />
        <Person x={480} y={236} color="#FFB3C7" name="Leo" className="scene__leo" />
      </svg>

      <figcaption className="scene__foot">
        <p>Ana y Leo quieren las 10:30. Ana llega primero. Leo lo ve al instante y se queda con las 11:00.</p>
        <button type="button" className="scene__toggle" aria-pressed={paused} onClick={() => setPaused((p) => !p)}>
          Pausar animación
        </button>
      </figcaption>
    </figure>
  );
}
