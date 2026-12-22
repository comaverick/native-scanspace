import { useState } from 'react';
import { formatDateTime, formatPrice } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { Group, Pane } from '../Pane.jsx';
import { SheetForm } from '../SheetForm.jsx';
import { useLoad } from '../useLoad.js';

const Difference = ({ value }) => value === 0 ? <span>Exact</span>
  : <span className={value < 0 ? 'error' : ''}>{formatPrice(Math.abs(value))} {value < 0 ? 'short' : 'over'}</span>;

export function CashScreen() {
  const { data, error, refresh } = useLoad(shop.cash);
  const [counting, setCounting] = useState(false);
  return <Pane title="Cash Drawer" error={error} loading={!data} action={<button className="plain strong" disabled={!data} onClick={() => setCounting(true)}>Count Cash</button>}>
      {data && <>
          <Group title={data.counts.length ? `Since ${formatDateTime(data.counts[0].createdAt)}` : 'Not counted yet'}>
            <li className="field"><span>In the drawer at the start</span><span>{formatPrice(data.opening)}</span></li>
            <li className="field"><span>Cash sales</span><span>{formatPrice(data.sales)}</span></li>
            <li className="field"><span>Cash refunds</span><span>{data.refunds > 0 && '−'}{formatPrice(data.refunds)}</span></li>
            <li className="field"><strong>Should be in the drawer</strong><strong>{formatPrice(data.expected)}</strong></li>
          </Group>
          {data.counts.length > 0 && <Group title="Past counts">
              {data.counts.map(c => <li key={c.id} className="row">
                  <span className="row-text"><span>{formatDateTime(c.createdAt)}</span><small>{c.staff} · {formatPrice(c.leftIn)} left in{c.note && ` · ${c.note}`}</small></span>
                  <span className="row-end"><span>{formatPrice(c.counted)}</span><small><Difference value={c.difference} /></small></span></li>)}
            </Group>}
        </>}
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
  return <SheetForm title="Count Cash" action="Save" valid={typed && Number(counted) >= 0 && Number(leftIn) >= 0 && Number(leftIn) <= Number(counted)} onClose={onClose}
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
        <label className="field"><span>Note</span><input maxLength={200} placeholder="Optional" value={note} onChange={e => setNote(e.target.value)} /></label>
      </div>
    </SheetForm>;
}
