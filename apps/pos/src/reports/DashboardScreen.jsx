import { useCallback, useState } from 'react';
import { formatPrice, manilaDay } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { quantityOf } from '../quantity.js';
import { Pane, Panel, Segments } from '../Pane.jsx';
import { PAYMENTS } from '../sales/Payment.jsx';
import { ProductName } from '../ProductName.jsx';
import { Table } from '../Table.jsx';
import { useLoad } from '../useLoad.js';

const PERIODS = { 1: 'Today', 7: '7 days', 30: '30 days' };

export function DashboardScreen({ me }) {
  const [days, setDays] = useState('7');
  const [branch, setBranch] = useState('');
  const { data, error } = useLoad(useCallback(() =>
    shop.report({ from: manilaDay(Number(days) - 1), to: manilaDay(), branch: branch || null }), [days, branch]));

  return <Pane title="Dashboard" error={error} loading={!data}
    action={<>
        <Segments label="Period" options={PERIODS} value={days} onChange={setDays} />
        {me.role === 'owner' ? <select aria-label="Branch" value={branch} onChange={e => setBranch(e.target.value)}>
            <option value="">All branches</option>
            {me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select> : <span className="note">{me.branch.name}</span>}
      </>}>
      {data && <>
          <dl className="panel tiles">
            <div><dt>Net sales</dt><dd>{formatPrice(data.gross - data.refunds)}</dd></div>
            <div><dt>Sales made</dt><dd>{data.sales}</dd></div>
            <div><dt>Average sale</dt><dd>{data.sales > 0 ? formatPrice(data.gross / data.sales) : '–'}</dd></div>
            <div><dt>Refunds</dt><dd>{formatPrice(data.refunds)}</dd></div>
          </dl>
          <div className="columns">
            <div className="stack">
              {data.days.length > 1 && <DailySales days={data.days} />}
              <Panel title="Best sellers">
                {data.top.length > 0 ? <Table label="Best sellers" rows={data.top} columns={[
                  { label: 'Product', cell: p => <ProductName name={p.name} />, sub: p => `${quantityOf(p.quantity, p.unit)} sold` },
                  { label: 'Sold', wide: true, end: true, cell: p => quantityOf(p.quantity, p.unit) },
                  { label: 'Sales', end: true, cell: p => formatPrice(p.total) }
                ]} /> : <p className="empty">No sales yet</p>}
              </Panel>
            </div>
            <div className="stack">
              <Panel title={data.branches.length > 1 ? 'Branches' : 'Branch'}><ul className="group">
                {data.branches.map(b => <li key={b.id} className="field">
                    <span className="row-text"><span>{b.name}</span><small>{[`${b.sales} ${b.sales === 1 ? 'sale' : 'sales'}`, b.openOrders > 0 && `${b.openOrders} open orders`, b.incoming > 0 && `${b.incoming} transfers arriving`].filter(Boolean).join(' · ')}</small></span>
                    <strong>{formatPrice(b.net)}</strong></li>)}
              </ul></Panel>
              <Panel title="Payments"><ul className="group">
                {data.payments.map(p => <li key={p.method} className="field"><span>{PAYMENTS[p.method]}</span><strong>{formatPrice(p.net)}</strong></li>)}
              </ul></Panel>
              {data.low.length > 0 && <Panel title="Low stock"><ul className="group scroll">
                  {data.low.map(p => <li key={p.id + p.branchId} className="field"><span className="row-text"><ProductName name={p.name} /><small>{p.branch}</small></span>
                      <span className={`status ${p.available > 0 ? 'part' : 'bad'}`}>{p.available > 0 ? `${p.available} left` : 'Out of stock'}</span></li>)}
                </ul></Panel>}
            </div>
          </div>
        </>}
    </Pane>;
}

const dayName = (day, style) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-PH', { timeZone: 'UTC', ...style });

// One bar a day. The tallest is named; the rest show on hover or focus, and in the table for screen readers.
function DailySales({ days }) {
  const [at, setAt] = useState(null);
  const most = Math.max(...days.map(d => d.net), 0);
  const best = most > 0 ? days.findIndex(d => d.net === most) : -1;
  const shown = days[at ?? best];
  const labels = new Set([0, Math.floor((days.length - 1) / 2), days.length - 1]);
  return <figure className="panel chart">
      <figcaption><h2>Net sales by day</h2>
        <span aria-live="polite">{shown ? <>{at === null && 'Best: '}{dayName(shown.day, { month: 'short', day: 'numeric' })} · <strong>{formatPrice(shown.net)}</strong></> : 'No sales yet'}</span></figcaption>
      <div className="bars" aria-hidden="true" onMouseLeave={() => setAt(null)}>
        {days.map((d, i) => <div key={d.day} className={at === null || at === i ? '' : 'dim'} onMouseEnter={() => setAt(i)} onClick={() => setAt(i)}>
            <i style={{ height: `${most > 0 ? Math.max(0, d.net) / most * 100 : 0}%` }} />
            <small>{(days.length <= 7 || labels.has(i)) && dayName(d.day, days.length <= 7 ? { weekday: 'short' } : { month: 'short', day: 'numeric' })}</small>
          </div>)}
      </div>
      <details><summary>Show as a table</summary>
        <table><thead><tr><th>Day</th><th>Net sales</th></tr></thead>
          <tbody>{days.map(d => <tr key={d.day}><td>{dayName(d.day, { dateStyle: 'medium' })}</td><td>{formatPrice(d.net)}</td></tr>)}</tbody></table></details>
    </figure>;
}
