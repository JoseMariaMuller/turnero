import { useEffect, useMemo, useRef } from 'react';
import { dayParts, dayRange, formatDayLong, weekdayOf } from '../lib/format.js';

const NBSP = String.fromCharCode(160);

/** 'martes 10 de noviembre' → ['martes', 'de noviembre'] */
function longParts(day) {
  const [weekday, , ...rest] = formatDayLong(day).split(' ');
  return [weekday, rest.join(' ')];
}

/** Tira horizontal con los días de la agenda abierta. Marca los días en que el negocio no atiende. */
export default function DayPicker({ today, lastDay, selected, schedule, onSelect, label = 'Elegí el día' }) {
  const listRef = useRef(null);
  const days = useMemo(() => dayRange(today, lastDay), [today, lastDay]);
  const openWeekdays = useMemo(() => new Set(schedule.map((range) => range.weekday)), [schedule]);

  // Centra el día elegido moviendo solo la tira, sin desplazar la página.
  useEffect(() => {
    const list = listRef.current;
    const current = list?.querySelector('[aria-current="date"]');
    if (!list || !current) return;
    list.scrollLeft = current.offsetLeft - list.offsetLeft - (list.clientWidth - current.offsetWidth) / 2;
  }, [selected]);

  return (
    <nav className="days" aria-label={label}>
      <ul className="days__list" ref={listRef}>
        {days.map((day) => {
          const { weekday, number } = dayParts(day);
          const closed = !openWeekdays.has(weekdayOf(day));
          const note = day === today ? 'hoy' : closed ? 'cerrado' : '';
          const [longWeekday, monthPart] = longParts(day);
          return (
            <li key={day}>
              <button
                type="button"
                className={`day${closed ? ' day--closed' : ''}`}
                aria-current={day === selected ? 'date' : undefined}
                onClick={() => onSelect(day)}
              >
                {/* El nombre accesible es la fecha completa y contiene lo que se ve ("mar 10"). */}
                <span className="day__weekday">
                  <span aria-hidden="true">{weekday}</span>
                  <span className="visually-hidden">{longWeekday}</span>
                </span>{' '}
                <span className="day__number">{number}</span>{' '}
                <span className="visually-hidden">{monthPart}</span>{' '}
                <span className="day__note">{note || NBSP}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
