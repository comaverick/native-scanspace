import { useEffect, useId, useRef, useState } from 'react';
import { moveDay, moveMonth, nameDay, weeksOf } from './days.js';
import { Icon } from './Icon.jsx';

const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const KEYS = { ArrowLeft: d => moveDay(d, -1), ArrowRight: d => moveDay(d, 1), ArrowUp: d => moveDay(d, -7), ArrowDown: d => moveDay(d, 7), PageUp: d => moveMonth(d, -1), PageDown: d => moveMonth(d, 1) };

/** Chooses a day up to `today`, or '' for all days. Arrow keys move through the days. */
export function DayPicker({ value, today, disabled, onChange }) {
  const id = useId();
  const box = useRef(null);
  const byKey = useRef(false);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(value || today); // the day the keyboard is on, in the month that is shown
  const go = day => setAt(day > today ? today : day);

  useEffect(() => {
    if (open && byKey.current) box.current.querySelector('[tabindex="0"]').focus();
    byKey.current = false;
  }, [open, at]);

  function pick(day) {
    onChange(day);
    box.current.hidePopover();
  }

  return <>
      <button type="button" className="day" popoverTarget={id} disabled={disabled} aria-label={`Day: ${value ? nameDay(value) : 'all days'}`}>
        <Icon name="day" /><span>{!value ? 'All days' : value === today ? 'Today' : nameDay(value)}</span></button>
      <div id={id} ref={box} popover="auto" className="calendar" role="dialog" aria-label="Choose a day" onToggle={e => {
        const isOpen = e.newState === 'open';
        byKey.current = isOpen;
        if (isOpen) setAt(value || today);
        setOpen(isOpen);
      }}>
        <header>
          <button type="button" className="icon-button" aria-label="Month before" onClick={() => go(moveMonth(at, -1))}><Icon name="back" /></button>
          <strong aria-live="polite">{nameDay(at, { month: 'long', year: 'numeric' })}</strong>
          <button type="button" className="icon-button" aria-label="Month after" disabled={at.slice(0, 7) >= today.slice(0, 7)} onClick={() => go(moveMonth(at, 1))}><Icon name="forward" /></button>
        </header>
        <table onKeyDown={e => {
          if (!KEYS[e.key]) return;
          e.preventDefault();
          byKey.current = true;
          go(KEYS[e.key](at));
        }}>
          <thead><tr>{WEEK.map(d => <th key={d} scope="col" abbr={d}>{d.slice(0, 2)}</th>)}</tr></thead>
          <tbody>{weeksOf(at).map((week, i) => <tr key={i}>{week.map((d, j) => <td key={j}>{d &&
            <button type="button" tabIndex={d === at ? 0 : -1} disabled={d > today} aria-pressed={d === value} aria-current={d === today ? 'date' : undefined}
              aria-label={nameDay(d, { dateStyle: 'full' })} onClick={() => pick(d)}>{Number(d.slice(8))}</button>}</td>)}</tr>)}</tbody>
        </table>
        <footer>
          <button type="button" className="plain" onClick={() => pick('')}>All days</button>
          <button type="button" className="plain" onClick={() => pick(today)}>Today</button>
        </footer>
      </div>
    </>;
}
