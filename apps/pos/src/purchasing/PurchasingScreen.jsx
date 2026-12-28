import { useState } from 'react';
import { formatDateTime, formatPrice, lineCentavos } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { quantityOf } from '../quantity.js';
import { CountItems, countsReady, countsToItems, ItemsEditor, linesReady, toItems } from '../ItemsEditor.jsx';
import { AtRest, Pane, Panel } from '../Pane.jsx';
import { ConfirmButton, SheetForm } from '../SheetForm.jsx';
import { Table } from '../Table.jsx';
import { useLoad } from '../useLoad.js';

const STATUS = { ordered: 'Expected', closed: 'Closed', cancelled: 'Cancelled' };
const left = i => Math.round((i.ordered - i.received) * 1000) / 1000;
const cost = items => formatPrice(items.reduce((sum, i) => sum + lineCentavos(i.unitCost, i.quantity), 0) / 100);

export function PurchasingScreen({ me, products, refreshProducts }) {
  const { data, error, refresh } = useLoad(shop.purchases);
  const [sheet, setSheet] = useState(null); // 'new', { supplier } or { purchase: id }
  const isOwner = me.role === 'owner';
  const purchase = data?.purchases.find(p => p.id === sheet?.purchase);
  const close = () => setSheet(null);
  const done = async () => {
    close();
    await Promise.all([refresh(), refreshProducts().catch(() => {})]);
  };

  return <Pane title="Purchasing" error={error} loading={!data}
    action={isOwner && data && <button className="primary" disabled={!data.suppliers.some(s => s.active)} onClick={() => setSheet('new')}>New purchase</button>}>
      {data && <div className="columns">
          <Panel title={`Deliveries to ${me.branch.name}`}>
            {data.purchases.length ? <Table label="Purchases" rows={data.purchases} onOpen={p => setSheet({ purchase: p.id })} columns={[
              { label: 'Supplier', cell: p => p.supplier, sub: p => `${p.number} · ${formatDateTime(p.createdAt)}` },
              { label: 'Number', wide: true, cell: p => p.number },
              { label: 'Ordered', wide: true, cell: p => formatDateTime(p.createdAt) },
              { label: 'Cost', wide: true, end: true, cell: p => cost(p.items.map(i => ({ ...i, quantity: i.ordered }))) },
              { label: 'Status', cell: p => p.status === 'ordered' && p.items.some(i => i.received > 0)
                ? <span className="status part">Partly received</span> : <span className={`status ${p.status}`}>{STATUS[p.status]}</span> }
            ]} /> : <AtRest icon="purchasing">No purchases yet</AtRest>}
          </Panel>
          <Panel title="Suppliers" action={isOwner && <button className="plain" onClick={() => setSheet({ supplier: { id: crypto.randomUUID(), name: '', contact: '', phone: '', active: true } })}>Add supplier</button>}>
            {data.suppliers.length ? <Table label="Suppliers" rows={data.suppliers} onOpen={isOwner ? s => setSheet({ supplier: s }) : undefined} columns={[
              { label: 'Name', cell: s => s.name, sub: s => s.contact },
              { label: 'Phone', end: true, cell: s => s.active ? s.phone || '–' : 'No longer used' }
            ]} /> : <p className="empty">None yet</p>}
          </Panel>
        </div>}
      {sheet === 'new' && <NewPurchase me={me} products={products} suppliers={data.suppliers.filter(s => s.active)} onClose={close} onDone={done} />}
      {sheet?.supplier && <SupplierSheet supplier={sheet.supplier} onClose={close} onDone={done} />}
      {purchase && <PurchaseSheet purchase={purchase} isOwner={isOwner} onClose={close} onDone={done} />}
    </Pane>;
}

function NewPurchase({ me, products, suppliers, onClose, onDone }) {
  const [id] = useState(() => crypto.randomUUID());
  const [supplierId, setSupplierId] = useState(suppliers[0].id);
  const [lines, setLines] = useState({});
  const [note, setNote] = useState('');
  return <SheetForm title="New purchase" action="Order" valid={linesReady(lines, true)} onClose={onClose} onSubmit={async () => {
    await shop.createPurchase({ id, supplierId, items: toItems(lines, true), note });
    await onDone();
  }}>
      <div className="group">
        <label className="field"><span>Supplier</span><select value={supplierId} onChange={e => setSupplierId(e.target.value)}>{suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <p className="field"><span>Deliver to</span><span>{me.branch.name}</span></p>
      </div>
      <ItemsEditor products={products} lines={lines} onChange={setLines} withCost detail={p => `${quantityOf(p.stock, p.unit)} in stock`} />
      <div className="group">
        {linesReady(lines, true) && <p className="field"><span>Total cost</span><strong>{cost(toItems(lines, true))}</strong></p>}
        <label className="field"><span>Note</span><input maxLength={200} placeholder="Optional" value={note} onChange={e => setNote(e.target.value)} /></label>
      </div>
    </SheetForm>;
}

function PurchaseSheet({ purchase: p, isOwner, onClose, onDone }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const waiting = p.items.filter(i => left(i) > 0);
  const [counts, setCounts] = useState(() => Object.fromEntries(waiting.map(i => [i.productId, String(left(i))])));
  const open = p.status === 'ordered';
  return <SheetForm title={p.number} dismiss="Close" action={open ? 'Receive' : undefined} valid={countsReady(waiting, counts, left)} onClose={onClose} onSubmit={async () => {
    await shop.receivePurchase({ requestId, id: p.id, items: countsToItems(counts) });
    await onDone();
  }} extra={open && isOwner && <ConfirmButton label={p.items.some(i => i.received > 0) ? 'Close without the rest' : 'Cancel purchase'} confirm="Stop waiting for these items?" onConfirm={async () => {
      await shop.closePurchase(p.id);
      await onDone();
    }} />}>
      <div className="group">
        <p className="field"><span>Supplier</span><span>{p.supplier}</span></p>
        <p className="field"><span>Ordered by</span><span>{p.orderedBy}, {formatDateTime(p.createdAt)}</span></p>
        {p.note && <p className="field"><span>Note</span><span>{p.note}</span></p>}
      </div>
      <ul className="group">{p.items.map(i => <li key={i.productId} className="field"><span className="grow">{i.name}<br /><small>{i.received} of {quantityOf(i.ordered, i.unit)} received</small></span><span>{formatPrice(i.unitCost)}</span></li>)}</ul>
      {open && <section><h2>Arrived now</h2>
          <CountItems items={waiting} counts={counts} onChange={setCounts} label="Arrived" limit={left} /></section>}
    </SheetForm>;
}

function SupplierSheet({ supplier, onClose, onDone }) {
  const [s, setS] = useState(supplier);
  const set = key => e => setS({ ...s, [key]: e.target.value });
  return <SheetForm title={supplier.name ? 'Supplier' : 'New supplier'} action="Save" valid={s.name.trim() !== ''} onClose={onClose} onSubmit={async () => {
    await shop.saveSupplier(s);
    await onDone();
  }}>
      <div className="group">
        <label className="field"><span>Name</span><input maxLength={100} required value={s.name} onChange={set('name')} /></label>
        <label className="field"><span>Contact</span><input maxLength={100} placeholder="Optional" value={s.contact} onChange={set('contact')} /></label>
        <label className="field"><span>Phone</span><input maxLength={30} placeholder="Optional" value={s.phone} onChange={set('phone')} /></label>
        <label className="field"><span>In use</span><input type="checkbox" checked={s.active} onChange={e => setS({ ...s, active: e.target.checked })} /></label>
      </div>
    </SheetForm>;
}
