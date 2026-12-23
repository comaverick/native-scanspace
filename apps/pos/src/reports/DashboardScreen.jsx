import { useCallback, useState } from 'react';
import { formatPrice, manilaDay } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { quantityOf } from '../quantity.js';
import { Pane, Panel, Segments } from '../Pane.jsx';
import { Price } from '../Price.jsx';
import { PAYMENTS } from '../sales/Payment.jsx';
import { ProductName } from '../ProductName.jsx';
import { Table } from '../Table.jsx';
import { useLoad } from '../useLoad.js';
import { SalesChart } from './SalesChart.jsx';

const PERIODS = { 1: 'Today', 7: '7 days', 30: '30 days' };
const LOW_SHOWN = 8;

const dayName = (day, style) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-PH', { timeZone: 'UTC', ...style });
const shortDay = day => dayName(day, { month: 'short', day: 'numeric' });

/** An amount. Nothing sold is quiet, so the eye goes to what did. */
const Money = ({ amount }) => <span className={amount === 0 ? 'none' : 'amount'}>{formatPrice(amount)}</span>;

export function DashboardScreen({ me }) {
  const [days, setDays] = useState('7');
  const [branch, setBranch] = useState('');
  const { data, error } = useLoad(useCallback(async () => {
    const period = { from: manilaDay(Number(days) - 1), to: manilaDay() };
    // The chart shows each branch's share of a day, which the report has only one branch at a time.
    const split = me.role === 'owner' && !branch && days !== '1' ? me.branches : [];
    const [report, ...each] = await Promise.all([null, ...split.map(b => b.id)].map(id => shop.report({ ...period, branch: id || branch || null })));
    const daysOf = new Map(split.map((b, i) => [b.id, each[i].days]));
    return {
      ...report,
      branches: report.branches.map(b => ({
        ...b,
        // A branch keeps its color, whichever ones are shown.
        color: `var(--branch-${me.branches.findIndex(x => x.id === b.id) % 3 + 1})`,
        days: (daysOf.get(b.id) || report.days).map(d => d.net)
      }))
    };
  }, [days, branch, me]));

  return <Pane title="Dashboard" error={error} loading={!data}
    action={<>
        <Segments label="Period" options={PERIODS} value={days} onChange={setDays} />
        {me.role === 'owner' ? <label className="from"><span>Sales from</span><select value={branch} onChange={e => setBranch(e.target.value)}>
            <option value="">All branches</option>
            {me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select></label> : <span className="note">{me.branch.name}</span>}
      </>}>
      {data && <div className="dashboard">
          <div className="takings">
            <section className="shelf-label" aria-label="Net sales">
              <h2>Net sales</h2>
              <Price amount={data.gross - data.refunds} />
              <p><span>{data.branches.length > 1 ? 'All branches' : data.branches[0].name}</span>
                <span>{data.days.length > 1 ? `${shortDay(data.days[0].day)} to ${shortDay(data.days.at(-1).day)}` : shortDay(data.days[0].day)}</span></p>
            </section>
            <div className="panel">
              <dl className="figures">
                <div><dt>Sales made</dt><dd>{data.sales}</dd></div>
                <div><dt>Average sale</dt><dd><Money amount={data.sales > 0 ? data.gross / data.sales : 0} /></dd></div>
                <div><dt>Refunds</dt><dd><Money amount={data.refunds} /></dd></div>
              </dl>
            </div>
            {/* All cash, unless the period has older GCash or card sales. */}
            {data.payments.some(p => p.method !== 'cash' && p.net !== 0) && <div className="panel">
              <h2>Payments</h2>
              <dl className="figures">
                {data.payments.map(p => <div key={p.method}><dt>{PAYMENTS[p.method]}</dt><dd><Money amount={p.net} /></dd></div>)}
              </dl>
            </div>}
          </div>
          <SalesChart key={data.days.length} days={data.days} branches={data.branches} dayName={dayName} Money={Money} />
          <div className="panel">
            <h2>Best sellers</h2>
            {data.top.length > 0 ? <Table label="Best sellers" rows={data.top} columns={[
              { label: 'Product', cell: p => <ProductName name={p.name} />, sub: p => `${quantityOf(p.quantity, p.unit)} sold` },
              { label: 'Sold', wide: true, end: true, cell: p => quantityOf(p.quantity, p.unit) },
              { label: 'Sales', end: true, cell: p => formatPrice(p.total) }
            ]} /> : <p className="empty">No sales in this period</p>}
          </div>
          <LowStock key={branch} items={data.low} />
        </div>}
    </Pane>;
}

/** What to reorder, emptiest first. */
function LowStock({ items }) {
  const [all, setAll] = useState(false);
  return <Panel>
      <h2>Low stock{items.length > 0 && <small>{items.length}</small>}</h2>
      {items.length > 0 ? <ul className="shortages">{(all ? items : items.slice(0, LOW_SHOWN)).map(p => <li key={p.id + p.branchId}>
          <span><ProductName name={p.name} /><small>{p.branch}</small></span>
          <span className={p.available > 0 ? '' : 'error'}>{p.available > 0 ? `${p.available} left` : 'None left'}</span>
        </li>)}</ul> : <p className="empty">Nothing is running low</p>}
      {items.length > LOW_SHOWN && <button className="plain" onClick={() => setAll(!all)}>{all ? 'Show Fewer' : `Show All ${items.length}`}</button>}
    </Panel>;
}
