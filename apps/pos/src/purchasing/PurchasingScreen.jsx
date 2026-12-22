import { useState } from 'react';
import { formatDateTime, formatPrice, lineCentavos } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { Icon } from '../Icon.jsx';
import { CountItems, countsReady, countsToItems, ItemsEditor, linesReady, toItems } from '../ItemsEditor.jsx';
import { Group, Pane } from '../Pane.jsx';
import { ConfirmButton, SheetForm } from '../SheetForm.jsx';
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
    action={isOwner && data && <button className="plain strong" disabled={!data.suppliers.some(s => s.active)} onClick={() => setSheet('new')}>New Purchase</button>}>
      {data && <>
          {data.purchases.length ? <Group title={`Deliveries to ${me.branch.name}`}>
              {data.purchases.map(p => <li key={p.id}><button className="row" onClick={() => setSheet({ purchase: p.id })}>
                  <span className="row-text"><span>{p.supplier}</span><small>{p.number} · {formatDateTime(p.createdAt)}</small></span>
                  <span className="row-end"><span>{cost(p.items.map(i => ({ ...i, quantity: i.ordered })))}</span><small className={`status ${p.status}`}>{p.status === 'ordered' && p.items.some(i => i.received > 0) ? 'Partly received' : STATUS[p.status]}</small></span>
                  <Icon name="chevron" />
                </button></li>)}
            </Group> : <p className="empty">No purchases yet</p>}
          <Group title="Suppliers">
            {data.suppliers.map(s => <li key={s.id}>{isOwner
              ? <button className="row" onClick={() => setSheet({ supplier: s })}><SupplierText supplier={s} /><Icon name="chevron" /></button>
              : <div className="row"><SupplierText supplier={s} /></div>}</li>)}
            {isOwner ? <li><button className="row add" onClick={() => setSheet({ supplier: { id: crypto.randomUUID(), name: '', contact: '', phone: '', active: true } })}><Icon name="plus" />Add Supplier</button></li>
              : !data.suppliers.length && <li className="field">None yet</li>}
          </Group>
        </>}
      {sheet === 'new' && <NewPurchase me={me} products={products} suppliers={data.suppliers.filter(s => s.active)} onClose={close} onDone={done} />}
      {sheet?.supplier && <SupplierSheet supplier={sheet.supplier} onClose={close} onDone={done} />}
      {purchase && <PurchaseSheet purchase={purchase} isOwner={isOwner} onClose={close} onDone={done} />}
    </Pane>;
}

const SupplierText = ({ supplier: s }) => <span className="row-text"><span>{s.name}</span><small>{[s.contact, s.phone, !s.active && 'No longer used'].filter(Boolean).join(' · ')}</small></span>;

function NewPurchase({ me, products, suppliers, onClose, onDone }) {
  const [id] = useState(() => crypto.randomUUID());
  const [supplierId, setSupplierId] = useState(suppliers[0].id);
  const [lines, setLines] = useState({});
  const [note, setNote] = useState('');
  return <SheetForm title="New Purchase" action="Order" valid={linesReady(lines, true)} onClose={onClose} onSubmit={async () => {
    await shop.createPurchase({ id, supplierId, items: toItems(lines, true), note });
    await onDone();
  }}>
      <div className="group">
        <label className="field"><span>Supplier</span><select value={supplierId} onChange={e => setSupplierId(e.target.value)}>{suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <p className="field"><span>Deliver to</span><span>{me.branch.name}</span></p>
      </div>
      <ItemsEditor products={products} lines={lines} onChange={setLines} withCost detail={p => `${p.stock} ${p.unit} in stock`} />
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
  }}>
      <div className="group">
        <p className="field"><span>Supplier</span><span>{p.supplier}</span></p>
        <p className="field"><span>Ordered by</span><span>{p.orderedBy}, {formatDateTime(p.createdAt)}</span></p>
        {p.note && <p className="field"><span>Note</span><span>{p.note}</span></p>}
      </div>
      <ul className="group">{p.items.map(i => <li key={i.productId} className="field"><span className="grow">{i.name}<br /><small>{i.received} of {i.ordered} {i.unit} received</small></span><span>{formatPrice(i.unitCost)}</span></li>)}</ul>
      {open && <>
          <h2 className="group-title">Arrived now</h2>
          <CountItems items={waiting} counts={counts} onChange={setCounts} label="Arrived" limit={left} />
          {isOwner && <ConfirmButton label={p.items.some(i => i.received > 0) ? 'Close Without the Rest' : 'Cancel Purchase'} confirm="Stop waiting for these items?" onConfirm={async () => {
          await shop.closePurchase(p.id);
          await onDone();
        }} />}
        </>}
    </SheetForm>;
}

function SupplierSheet({ supplier, onClose, onDone }) {
  const [s, setS] = useState(supplier);
  const set = key => e => setS({ ...s, [key]: e.target.value });
  return <SheetForm title={supplier.name ? 'Supplier' : 'New Supplier'} action="Save" valid={s.name.trim() !== ''} onClose={onClose} onSubmit={async () => {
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
