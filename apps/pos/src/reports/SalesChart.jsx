import { useState } from 'react';
import { formatPrice } from '../../../../packages/shared/index.js';
import { scaleFor } from './scale.js';

const short = amount => `₱${amount.toLocaleString('en-PH', { notation: 'compact' })}`;

/** Net sales by day, one column a day, made of its branches. The list below names the colors and gives the amounts:
 *  of the whole period, or of the day that is pointed at. A single day is only the list, with a bar for each branch. */
export function SalesChart({ days, branches, dayName, Money }) {
  const [at, setAt] = useState(null);
  const several = days.length > 1;
  const ticks = scaleFor(Math.max(...days.map((_, i) => branches.reduce((sum, b) => sum + Math.max(0, b.days[i]), 0))));
  const top = ticks.at(-1);
  const best = Math.max(...branches.map(b => b.net), 0);
  const labels = new Set([0, Math.floor((days.length - 1) / 2), days.length - 1]);
  // A mouse points at a day; a finger taps it, and again to let go.
  const byMouse = act => e => e.pointerType === 'mouse' && act();
  const point = i => ({ onPointerEnter: byMouse(() => setAt(i)), onPointerUp: e => e.pointerType !== 'mouse' && setAt(at === i ? null : i) });

  return <figure className="panel chart">
      <figcaption>
        <h2>{several ? 'Net sales by day' : 'Net sales by branch'}</h2>
        {several && <span aria-live="polite">{at !== null && <>{dayName(days[at].day, { weekday: 'short', month: 'short', day: 'numeric' })} · <strong>{formatPrice(days[at].net)}</strong></>}</span>}
      </figcaption>
      {several && <div className="plot" aria-hidden="true" onPointerLeave={byMouse(() => setAt(null))}>
          {ticks.map(t => <span key={t} className="tick" style={{ bottom: `calc(28px + (100% - 28px) * ${t / top})` }}>{short(t)}</span>)}
          <div className="bars">
            {days.map((d, i) => <div key={d.day} className={at === null || at === i ? '' : 'dim'} {...point(i)}>
                <div>{branches.map(b => b.days[i] > 0 && <i key={b.id} style={{ height: `${b.days[i] / top * 100}%`, background: b.color }} />)}</div>
                <small>{(days.length <= 7 || labels.has(i)) && dayName(d.day, days.length <= 7 ? { weekday: 'short' } : { month: 'short', day: 'numeric' })}</small>
              </div>)}
          </div>
        </div>}
      <ul className="branches">
        {branches.map(b => <li key={b.id} style={{ '--color': b.color }}>
            <span className="branch-name">{b.name}</span>
            <Money amount={several && at !== null ? b.days[at] : b.net} />
            {!several && <span className="share" aria-hidden="true"><i style={{ width: `${best > 0 ? Math.max(0, b.net) / best * 100 : 0}%` }} /></span>}
            <small className={at === null ? undefined : 'away'}>{[`${b.sales} ${b.sales === 1 ? 'sale' : 'sales'}`, b.openOrders > 0 && `${b.openOrders} open ${b.openOrders === 1 ? 'order' : 'orders'}`,
              b.incoming > 0 && `${b.incoming} ${b.incoming === 1 ? 'transfer' : 'transfers'} arriving`].filter(Boolean).join(' · ')}</small>
          </li>)}
      </ul>
      {several && <details><summary>Show as a table</summary>
          <table><thead><tr><th>Day</th>{branches.length > 1 && branches.map(b => <th key={b.id}>{b.name}</th>)}<th>Net sales</th></tr></thead>
            <tbody>{days.map((d, i) => <tr key={d.day}><td>{dayName(d.day, { dateStyle: 'medium' })}</td>
                {branches.length > 1 && branches.map(b => <td key={b.id}>{formatPrice(b.days[i])}</td>)}<td>{formatPrice(d.net)}</td></tr>)}</tbody></table></details>}
    </figure>;
}
