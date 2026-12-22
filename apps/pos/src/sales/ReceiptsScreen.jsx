import { useCallback, useState } from 'react';
import { formatDateTime, formatPrice, manilaDay } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { Icon } from '../Icon.jsx';
import { CountItems, countsReady, countsToItems } from '../ItemsEditor.jsx';
import { Pane, Segments } from '../Pane.jsx';
import { Sheet } from '../Sheet.jsx';
import { SheetForm } from '../SheetForm.jsx';
import { useLoad } from '../useLoad.js';
import { PAYMENTS } from './Payment.jsx';
import { Receipt } from './Receipt.jsx';

export function ReceiptsScreen({ canRefund, refreshProducts }) {
  const [day, setDay] = useState(() => manilaDay());
  const [search, setSearch] = useState('');
  const { data, error, refresh } = useLoad(useCallback(() => shop.sales({ day: day || null, search }), [day, search]));
  const [receipt, setReceipt] = useState(null);
  const [refunding, setRefunding] = useState(false);
  const [problem, setProblem] = useState('');

  return <Pane title="Receipts" error={error || problem} loading={!data}
    action={<input className="date" type="date" aria-label="Day" max={manilaDay()} value={day} disabled={Boolean(search)} onChange={e => setDay(e.target.value)} />}>
      <label className="search"><Icon name="search" /><input type="search" aria-label="Find a receipt" placeholder="Receipt number, any day" value={search} onChange={e => setSearch(e.target.value)} /></label>
      {data?.length > 0 ? <ul className="group spaced">
          {data.map(s => <li key={s.id}><button className="row" onClick={() => shop.sale(s.id).then(r => {
              setProblem('');
              setReceipt(r);
            }, err => setProblem(err.message))}>
              <span className="row-text"><span>{s.receiptNo}</span><small>{formatDateTime(s.createdAt)} · {s.cashier}{s.payment !== 'cash' && ` · ${PAYMENTS[s.payment]}`}</small></span>
              <span className="row-end"><span>{formatPrice(s.total)}</span>{s.refunded > 0 && <small className="error">{formatPrice(s.refunded)} refunded</small>}</span>
              <Icon name="chevron" />
            </button></li>)}
        </ul> : <p className="empty">No receipts</p>}
      {receipt && !refunding && <Sheet label="Receipt" onClose={() => setReceipt(null)}>
          <header className="sheet-bar">
            <button className="plain" data-focus onClick={() => setReceipt(null)}>Close</button>
            <h1>Receipt</h1>
            <button className="plain" onClick={() => window.print()}>Print</button>
          </header>
          <Receipt receipt={receipt} />
          {canRefund && receipt.items.some(i => i.returned < i.quantity) && <button className="tinted wide" onClick={() => setRefunding(true)}>Refund…</button>}
        </Sheet>}
      {refunding && <RefundSheet receipt={receipt} onClose={() => setRefunding(false)} onDone={async updated => {
        setReceipt(updated);
        setRefunding(false);
        await Promise.all([refresh(), refreshProducts().catch(() => {})]);
      }} />}
    </Pane>;
}

const left = i => Math.round((i.quantity - i.returned) * 1000) / 1000;

function RefundSheet({ receipt, onClose, onDone }) {
  const [refundId] = useState(() => crypto.randomUUID());
  const items = receipt.items.filter(i => left(i) > 0);
  const [counts, setCounts] = useState(() => Object.fromEntries(items.map(i => [i.productId, '0'])));
  const [reason, setReason] = useState('');
  const [restock, setRestock] = useState(true);
  const [method, setMethod] = useState(receipt.payment);

  return <SheetForm title="Refund" action="Refund" valid={countsReady(items, counts, left) && reason.trim() !== ''} onClose={onClose}
    onSubmit={async () => onDone(await shop.refund({ refundId, saleId: receipt.id, reason, restock, method,
      items: countsToItems(counts).filter(i => i.quantity > 0) }))}>
      <p className="subject">{receipt.receiptNo}</p>
      <CountItems items={items} counts={counts} onChange={setCounts} label="Returned" limit={left} />
      <button type="button" className="plain" onClick={() => setCounts(Object.fromEntries(items.map(i => [i.productId, String(left(i))])))}>Return Everything</button>
      {receipt.payment !== 'cash' && <Segments label="Give the money back by" options={{ [receipt.payment]: `Back to ${PAYMENTS[receipt.payment]}`, cash: 'Cash' }} value={method} onChange={setMethod} />}
      <div className="group">
        <label className="field"><span>Reason</span><input required maxLength={200} value={reason} onChange={e => setReason(e.target.value)} /></label>
        <label className="field"><span>Put back in stock</span><input type="checkbox" checked={restock} onChange={e => setRestock(e.target.checked)} /></label>
      </div>
    </SheetForm>;
}
