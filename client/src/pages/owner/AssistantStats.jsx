import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';

const conversations = (count) => (count === 1 ? '1 conversación' : `${count} conversaciones`);

/** Cuántas conversaciones tuvo el asistente del negocio. Solo cuenta: no guarda lo que se habló. */
export default function AssistantStats({ business }) {
  const [stats, setStats] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    api(`/businesses/${business.id}/stats`)
      .then((data) => active && setStats(data.assistant))
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, [business.id]);

  if (failed) return <p className="muted">No pudimos cargar el uso del asistente.</p>;
  if (!stats) return null;

  const rows = [
    ['Hoy', stats.today],
    ['Últimos 7 días', stats.week],
    ['Desde el principio', stats.total],
  ];
  return (
    <dl className="stats">
      {rows.map(([label, value]) => (
        <div key={label} className="stats__row">
          <dt>{label}</dt>
          <dd>
            <span className="stats__number">{conversations(value.conversations)}</span>{' '}
            <span className="muted">({value.messages === 1 ? '1 mensaje' : `${value.messages} mensajes`})</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
