import { useCallback, useState } from 'react';
import { formatPrice, manilaDay } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { quantityOf } from '../quantity.js';
import { Icon } from '../Icon.jsx';
import { Pane, Segments } from '../Pane.jsx';
import { Picture } from '../Picture.jsx';
import { PAYMENTS } from '../sales/Payment.jsx';
import { ProductName } from '../ProductName.jsx';
import { useLoad } from '../useLoad.js';
import { byProduct, changeFrom } from './compare.js';
import { SalesChart } from './SalesChart.jsx';

const PERIODS = { 1: 'Today', 7: '7 days', 30: '30 days' };
const BEFORE = { 1: 'yesterday', 7: 'the 7 days before', 30: 'the 30 days before' };
const LOW_SHOWN = 6;
const TOP_SHOWN = 5;

const dayName = (day, style) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-PH', { timeZone: 'UTC', ...style });
const shortDay = day => dayName(day, { month: 'short', day: 'numeric' });
const netOf = report => report.gross - report.refunds;
const averageOf = report => (report.sales > 0 ? report.gross / report.sales : 0);
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function DashboardScreen({ me, products }) {
  const [days, setDays] = useState('7');
  const [branch, setBranch] = useState('');
  const [at, setAt] = useState(null); // the day that is pointed at in the chart
  const { data, error } = useLoad(useCallback(async () => {
    const period = Number(days);
    const report = (first, last, id = branch) => shop.report({ from: manilaDay(first), to: manilaDay(last), branch: id || null });
    // One day is no chart, so today is shown at the end of its week.
    const charted = Math.max(period, 7) - 1;
    // Each branch's share of a day, which the report has only one branch at a time.
    const split = me.role === 'owner' && !branch ? me.branches : [];
    const [now, before, chart, ...each] = await Promise.all([report(period - 1, 0), report(period * 2 - 1, period),
      period === 1 ? report(charted, 0) : null, ...split.map(b => report(charted, 0, b.id))]);
    const daysOf = new Map(split.map((b, i) => [b.id, each[i].days]));
    const shown = (chart || now).days;
    setAt(null);
    return {
      ...now,
      period,
      before,
      chart: shown,
      branches: now.branches.map(b => ({ ...b, days: (daysOf.get(b.id) || shown).map(d => d.net) }))
    };
  }, [days, branch, me]));

  const lookOf = id => {
    const { category, photo } = products.find(p => p.id === id) || {};
    return { id, category, photo };
  };

  return <Pane title="Dashboard" error={error} loading={!data}
    action={<>
        <Segments label="Period" options={PERIODS} value={days} onChange={setDays} />
        {me.role === 'owner' ? <label className="from"><span>Sales from</span><select value={branch} onChange={e => setBranch(e.target.value)}>
            <option value="">All branches</option>
            {me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select></label> : <span className="note">{me.branch.name}</span>}
      </>}>
      {data && <div className="dashboard">
          <div className="main-side">
            <Sales data={data} at={at} setAt={setAt} />
            <section className="panel">
              <h2>Best sellers</h2>
              {data.top.length > 0 ? <ol className="best">{data.top.slice(0, TOP_SHOWN).map(p => <li key={p.id}>
                  <Picture {...lookOf(p.id)} />
                  <ProductName name={p.name} />
                  <strong>{formatPrice(p.total)}</strong>
                  <small>{quantityOf(p.quantity, p.unit)} sold</small>
                </li>)}</ol> : <p className="empty">No sales in this period</p>}
            </section>
          </div>
          <div className="other-side">
            <Branches data={data} at={at} />
            {/* All cash, unless the period has older GCash or card sales. */}
            {data.payments.some(p => p.method !== 'cash' && p.net !== 0) && <section className="panel">
              <h2>Payments</h2>
              <dl className="figures">
                {data.payments.map(p => <div key={p.method}><dt>{PAYMENTS[p.method]}</dt><dd>{formatPrice(p.net)}</dd></div>)}
              </dl>
            </section>}
            <LowStock key={branch} items={data.low} several={data.branches.length > 1} lookOf={lookOf} />
          </div>
        </div>}
    </Pane>;
}

/** What was sold in the period, beside the period before it, and day by day. */
function Sales({ data, at, setAt }) {
  const { period, before, chart } = data;
  const first = chart.at(-period).day;
  const earlier = period === 1 ? 'yesterday' : 'before';
  const change = changeFrom(netOf(before), netOf(data));
  return <section className="panel takings">
      <header>
        <div>
          <h2>Net sales, {period === 1 ? `today, ${shortDay(first)}` : `${shortDay(first)} to ${shortDay(chart.at(-1).day)}`}</h2>
          <strong>{formatPrice(netOf(data))}</strong>
          {/* Today is not over, so it gets no percentage beside a whole day. */}
          <p>{netOf(before) === 0 && before.sales === 0 ? `No sales ${BEFORE[period]}`
            : period === 1 || change === null ? `${formatPrice(netOf(before))} ${BEFORE[period]}`
              : <><span className={change < 0 ? 'change down' : 'change'}><Icon name={change < 0 ? 'down' : 'up'} />{Math.abs(change)}%</span> {change < 0 ? 'less' : 'more'} than {BEFORE[period]}</>}</p>
        </div>
        <dl>
          <div><dt>Sales made</dt><dd>{data.sales}</dd><small>{before.sales} {earlier}</small></div>
          <div><dt>Average sale</dt><dd>{formatPrice(averageOf(data))}</dd><small>{formatPrice(averageOf(before))} {earlier}</small></div>
          <div><dt>Refunds</dt><dd>{formatPrice(data.refunds)}</dd><small>{formatPrice(before.refunds)} {earlier}</small></div>
        </dl>
      </header>
      <SalesChart key={period} days={chart} before={period === 7 && before.sales > 0 ? before.days : null} onlyLast={period === 1} branches={data.branches} at={at} setAt={setAt} dayName={dayName} />
    </section>;
}

/** Each branch's part of the sales, and what waits there. Follows the day that is pointed at in the chart. */
function Branches({ data, at }) {
  const amountOf = b => (at === null ? b.net : b.days[at]);
  const most = Math.max(...data.branches.map(amountOf), 0);
  return <section className="panel">
      <h2>{data.branches.length > 1 ? 'Branches' : 'Branch'}<small>{at !== null && dayName(data.chart[at].day, { weekday: 'long', month: 'short', day: 'numeric' })}</small></h2>
      <ul className="branches">
        {data.branches.map(b => <li key={b.id}>
            <span>{b.name}</span><strong className={amountOf(b) === 0 ? 'none' : undefined}>{formatPrice(amountOf(b))}</strong>
            {data.branches.length > 1 && <span className="share" aria-hidden="true"><i style={{ transform: `scaleX(${most > 0 ? Math.max(0, amountOf(b)) / most : 0})` }} /></span>}
            <small className={at === null ? undefined : 'away'}>{[count(b.sales, 'sale'), b.openOrders > 0 && count(b.openOrders, 'open order'),
              b.incoming > 0 && `${count(b.incoming, 'transfer')} arriving`].filter(Boolean).join(' · ')}</small>
          </li>)}
      </ul>
    </section>;
}

/** What to reorder, emptiest first. A product is there once, with each branch that runs low on it. */
function LowStock({ items, several, lookOf }) {
  const [all, setAll] = useState(false);
  const goods = byProduct(items);
  const left = p => <b className={p.available > 0 ? undefined : 'error'}>{p.available > 0 ? `${p.available} left` : 'None left'}</b>;
  return <section className="panel low-stock">
      <h2>Running low{goods.length > 0 && <small>{count(goods.length, 'product')}</small>}</h2>
      {goods.length > 0 ? <ul className="goods">{(all ? goods : goods.slice(0, LOW_SHOWN)).map(places => <li key={places[0].id}>
          <Picture {...lookOf(places[0].id)} />
          <div><ProductName name={places[0].name} />
            {several && places.map(p => <small key={p.branchId}><span>{p.branch}</span>{left(p)}</small>)}</div>
          {!several && left(places[0])}
        </li>)}</ul> : <p className="empty">Nothing is running low</p>}
      {goods.length > LOW_SHOWN && <button className="plain" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${goods.length}`}</button>}
    </section>;
}
