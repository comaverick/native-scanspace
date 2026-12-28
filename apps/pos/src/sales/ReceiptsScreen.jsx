import { useCallback, useState } from 'react';
import { formatPrice, manilaDay } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { DayPicker } from '../DayPicker.jsx';
import { when } from '../days.js';
import { Icon } from '../Icon.jsx';
import { CountItems, countsReady, countsToItems } from '../ItemsEditor.jsx';
import { AtRest, Pane, Panel, Segments } from '../Pane.jsx';
import { Sheet } from '../Sheet.jsx';
import { SheetForm } from '../SheetForm.jsx';
import { Table } from '../Table.jsx';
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

  const openReceipt = ({ id }) => shop.sale(id).then(r => {
    setProblem('');
    setReceipt(r);
  }, err => setProblem(err.message));

  return <Pane title="Receipts" error={error || problem} loading={!data} action={<>
      <label className="search"><Icon name="search" /><input type="search" aria-label="Find a receipt" placeholder="Receipt number, any day" value={search} onChange={e => setSearch(e.target.value)} /></label>
      <DayPicker today={manilaDay()} value={day} disabled={Boolean(search)} onChange={setDay} />
    </>}>
      <Panel>
        {data?.length > 0 ? <Table label="Receipts" rows={data} onOpen={openReceipt} columns={[
          { label: 'Receipt', cell: s => s.receiptNo, sub: s => `${when(s.createdAt)} · ${s.cashier}` },
          { label: 'Time', wide: true, cell: s => when(s.createdAt) },
          { label: 'Cashier', wide: true, cell: s => s.cashier },
          { label: 'Refunded', wide: true, end: true, cell: s => s.refunded > 0 ? <span className="error">{formatPrice(s.refunded)}</span> : '–' },
          { label: 'Total', end: true, cell: s => formatPrice(s.total) }
        ]} /> : <AtRest icon="receipts">{search ? 'No receipt with that number' : day === manilaDay() ? 'No sales yet today' : day ? 'No sales on this day' : 'No sales yet'}</AtRest>}
      </Panel>
      {receipt && !refunding && <Sheet title="Receipt" slim onClose={() => setReceipt(null)} footer={<>
          {canRefund && receipt.items.some(i => i.returned < i.quantity) && <div className="extra"><button className="secondary" onClick={() => setRefunding(true)}>Refund…</button></div>}
          <button className="secondary" onClick={() => window.print()}>Print</button>
          <button className="primary" data-focus onClick={() => setReceipt(null)}>Close</button>
        </>}>
          <Receipt receipt={receipt} />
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
      <button type="button" className="secondary" onClick={() => setCounts(Object.fromEntries(items.map(i => [i.productId, String(left(i))])))}>Return everything</button>
      {receipt.payment !== 'cash' && <Segments label="Give the money back by" options={{ [receipt.payment]: `Back to ${PAYMENTS[receipt.payment]}`, cash: 'Cash' }} value={method} onChange={setMethod} />}
      <div className="group">
        <label className="field"><span>Reason</span><input required maxLength={200} value={reason} onChange={e => setReason(e.target.value)} /></label>
        <label className="field"><span>Put back in stock</span><input type="checkbox" checked={restock} onChange={e => setRestock(e.target.checked)} /></label>
      </div>
    </SheetForm>;
}
