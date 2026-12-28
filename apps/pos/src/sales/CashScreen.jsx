import { useState } from 'react';
import { formatPrice } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { when } from '../days.js';
import { Pane, Panel } from '../Pane.jsx';
import { SheetForm } from '../SheetForm.jsx';
import { Table } from '../Table.jsx';
import { useLoad } from '../useLoad.js';

const Difference = ({ value }) => value === 0 ? <span className="good">Exact</span>
  : <span className={value < 0 ? 'error' : ''}>{formatPrice(Math.abs(value))} {value < 0 ? 'short' : 'over'}</span>;

export function CashScreen() {
  const { data, error, refresh } = useLoad(shop.cash);
  const [counting, setCounting] = useState(false);
  return <Pane title="Cash drawer" error={error} loading={!data} action={<button className="primary" disabled={!data} onClick={() => setCounting(true)}>Count cash</button>}>
      {data && <div className="columns even">
          <section className="slip" aria-label="Cash since the last count">
            <h2>{data.counts.length ? 'Since the last count' : 'Not counted yet'}</h2>
            {data.counts.length > 0 && <small>{when(data.counts[0].createdAt)}</small>}
            <ul>
              <li className="field"><span>In the drawer at the start</span><span>{formatPrice(data.opening)}</span></li>
              <li className="field"><span>Cash sales</span><span>{formatPrice(data.sales)}</span></li>
              <li className="field"><span>Cash refunds</span><span>{data.refunds > 0 && '−'}{formatPrice(data.refunds)}</span></li>
            </ul>
            <p className="total"><span>Should be in the drawer</span><strong>{formatPrice(data.expected)}</strong></p>
          </section>
          <Panel title="Past counts">
            {data.counts.length > 0 ? <Table label="Past counts" rows={data.counts} columns={[
              { label: 'Counted at', cell: c => when(c.createdAt), sub: c => [c.staff, c.note].filter(Boolean).join(' · ') },
              { label: 'By', wide: true, cell: c => c.staff },
              { label: 'Note', extraWide: true, wide: true, cell: c => c.note || '–' },
              { label: 'Left in', wide: true, end: true, cell: c => formatPrice(c.leftIn) },
              { label: 'Counted', end: true, cell: c => formatPrice(c.counted) },
              { label: 'Difference', end: true, cell: c => <Difference value={c.difference} /> }
            ]} /> : <p className="empty">None yet</p>}
          </Panel>
        </div>}
      {counting && <CountSheet expected={data.expected} onClose={() => setCounting(false)} onDone={async () => {
        setCounting(false);
        await refresh();
      }} />}
    </Pane>;
}

function CountSheet({ expected, onClose, onDone }) {
  const [id] = useState(() => crypto.randomUUID());
  const [counted, setCounted] = useState('');
  const [leftIn, setLeftIn] = useState('');
  const [note, setNote] = useState('');
  const typed = counted !== '' && leftIn !== '';
  const difference = Math.round((Number(counted) - expected) * 100) / 100;
  return <SheetForm slim title="Count cash" action="Save" valid={typed && Number(counted) >= 0 && Number(leftIn) >= 0 && Number(leftIn) <= Number(counted)} onClose={onClose}
    onSubmit={async () => {
      await shop.countCash({ id, counted: Number(counted), leftIn: Number(leftIn), note });
      await onDone();
    }}>
      <div className="group">
        <label className="field"><span>Cash counted</span><input type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={counted} onChange={e => setCounted(e.target.value)} /></label>
        <p className="field"><span>Should be</span><span>{formatPrice(expected)}</span></p>
        <p className="field"><span>Difference</span>{counted === '' ? <span>–</span> : <Difference value={difference} />}</p>
      </div>
      <div className="group">
        <label className="field"><span>Leave in the drawer</span><input type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={leftIn} onChange={e => setLeftIn(e.target.value)} /></label>
        <p className="field"><span>Take out</span><span>{typed && Number(leftIn) <= Number(counted) ? formatPrice(Number(counted) - Number(leftIn)) : '–'}</span></p>
      </div>
      <div className="group">
        <label className="field"><span>Note</span><input maxLength={200} placeholder="Optional" value={note} onChange={e => setNote(e.target.value)} /></label>
      </div>
    </SheetForm>;
}
