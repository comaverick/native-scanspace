import { formatPrice } from '../../../../packages/shared/index.js';
import { scaleFor } from './scale.js';

const short = amount => `₱${amount.toLocaleString('en-PH', { notation: 'compact' })}`;
const ROWS = 24; // Pegs from bottom to top. Two or three steps of the scale fit in it evenly.

/** Net sales by day on a pegboard: the more was sold, the more pegs are filled. `before` has the same days a period earlier,
 *  shown as a line across each. With `onlyLast` the days before the last are there to compare with, so they are lighter.
 *  The table below it says the same in figures. */
export function SalesChart({ days, before, onlyLast, branches, at, setAt, dayName }) {
  const ticks = scaleFor(Math.max(...[...days, ...(before || [])].map(d => d.net)));
  const top = ticks.at(-1);
  const rows = net => (net > 0 ? Math.max(1, Math.round(net / top * ROWS)) : 0);
  const few = days.length <= 7;
  const labels = new Set([0, Math.floor((days.length - 1) / 2), days.length - 1]);
  const last = days.length - 1;
  // A mouse points at a day; a finger taps it, and again to let go.
  const byMouse = act => e => e.pointerType === 'mouse' && act();
  const point = i => ({ onPointerEnter: byMouse(() => setAt(i)), onPointerUp: e => e.pointerType !== 'mouse' && setAt(at === i ? null : i) });

  return <figure className="chart">
      <div className="plot" aria-hidden="true" onPointerLeave={byMouse(() => setAt(null))}>
        {ticks.map(t => <span key={t} className="tick" style={{ '--up': t / top }}>{short(t)}</span>)}
        <div className={`days${few ? ' few' : ''}${onlyLast ? ' only-last' : ''}`}>
          {days.map((d, i) => <div key={d.day} className={at === i ? 'at' : undefined} {...point(i)}>
              <div className="pegs">
                <i style={{ '--rows': rows(d.net) }} />
                {before && <s style={{ '--rows': rows(before[i].net) }} />}
              </div>
              <small>{(few || labels.has(i)) && (few && i === last ? 'Today' : dayName(d.day, few ? { weekday: 'short' } : { month: 'short', day: 'numeric' }))}</small>
            </div>)}
          {at !== null && <p className="tip" style={{ left: `${(at + 0.5) / days.length * 100}%`, translate: `${-(at + 0.5) / days.length * 100}% 0`, '--rows': Math.max(rows(days[at].net), before ? rows(before[at].net) : 0) }}>
              <span>{dayName(days[at].day, { weekday: 'short', month: 'short', day: 'numeric' })}</span><strong>{formatPrice(days[at].net)}</strong>
              {before && <small>{formatPrice(before[at].net)} the week before</small>}
            </p>}
        </div>
      </div>
      <figcaption>
        <details><summary>Show as a table</summary>
          <table><thead><tr><th>Day</th>{branches.length > 1 && branches.map(b => <th key={b.id}>{b.name}</th>)}<th>Net sales</th>{before && <th>The week before</th>}</tr></thead>
            <tbody>{days.map((d, i) => <tr key={d.day}><td>{dayName(d.day, { dateStyle: 'medium' })}</td>
                {branches.length > 1 && branches.map(b => <td key={b.id}>{formatPrice(b.days[i])}</td>)}<td>{formatPrice(d.net)}</td>{before && <td>{formatPrice(before[i].net)}</td>}</tr>)}</tbody></table></details>
        {before && <span className="key"><s />The week before</span>}
      </figcaption>
    </figure>;
}
