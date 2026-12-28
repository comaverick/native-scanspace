import { useCallback, useState } from 'react';
import { formatDateTime } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { quantityOf } from '../quantity.js';
import { Pane, Panel } from '../Pane.jsx';
import { ProductFinder } from '../ProductFinder.jsx';
import { Sheet } from '../Sheet.jsx';
import { PicturedName } from '../Picture.jsx';
import { Level } from '../Level.jsx';
import { Table } from '../Table.jsx';
import { useLoad } from '../useLoad.js';
import { AdjustStock } from './AdjustStock.jsx';

const reserved = p => Math.round((p.stock - p.available) * 1000) / 1000;
const isLow = p => p.available <= p.lowStockAt;

export function StockScreen({ products, branches, here, refresh, canAdjust }) {
  const [openId, setOpenId] = useState(null);
  const [adjusting, setAdjusting] = useState(false);
  const [lowOnly, setLowOnly] = useState(false);
  const [message, setMessage] = useState('');
  const product = products.find(p => p.id === openId);
  const low = products.filter(isLow);

  async function save(change) {
    const count = await shop.adjustStock({ ...change, productId: product.id });
    setMessage(`${product.name}: now ${count} in stock.`);
    setAdjusting(false);
    setOpenId(null);
    await refresh().catch(() => setMessage('Saved, but the list could not be refreshed.'));
  }

  return <Pane title="Stock">
      <ProductFinder products={lowOnly ? low : products} note={message && <p className="note" role="status">{message}</p>}
        action={<button className="secondary" aria-pressed={lowOnly} onClick={() => setLowOnly(!lowOnly)}>{lowOnly ? 'Show all' : `Low stock (${low.length})`}</button>}>
        {shown => <Panel><Table label="Stock" rows={shown} onOpen={p => setOpenId(p.id)} columns={[
          { label: 'Product', cell: p => <PicturedName product={p} />, sub: p => `${p.sku}${reserved(p) > 0 ? ` · ${reserved(p)} reserved` : ''}` },
          { label: 'SKU', wide: true, cell: p => p.sku },
          { label: 'Category', wide: true, extraWide: true, cell: p => p.category || '–' },
          ...branches.filter(b => b.id !== here).map(b => ({ label: b.code, wide: true, extraWide: true, end: true, cell: p => p.branches[b.id] ?? 0 })),
          { label: 'Reserved', wide: true, end: true, cell: p => reserved(p) || '–' },
          { label: 'Available', wide: true, cell: p => <span className="stocked"><Level {...p} />{p.available}</span> },
          { label: 'In stock', end: true, cell: p => <span className={isLow(p) ? 'error' : ''}>{quantityOf(p.stock, p.unit)}</span> }
        ]} /></Panel>}
      </ProductFinder>
      {product && !adjusting && <ProductStock product={product} branches={branches} onClose={() => setOpenId(null)} onAdjust={canAdjust && (() => setAdjusting(true))} />}
      {product && adjusting && <AdjustStock product={product} onSave={save} onClose={() => setAdjusting(false)} />}
    </Pane>;
}

function ProductStock({ product, branches, onClose, onAdjust }) {
  const { data, error } = useLoad(useCallback(() => shop.movements(product.id), [product.id]));
  return <Sheet title={product.name} onClose={onClose} footer={<>
      <button className="secondary" onClick={onClose}>Close</button>
      {onAdjust && <button className="primary" data-focus onClick={onAdjust}>Adjust stock</button>}
    </>}>
      <section><h2>Available at each branch</h2>
        <ul className="group">{branches.map(b => <li key={b.id} className="field"><span>{b.name}</span><span>{quantityOf(product.branches[b.id] ?? 0, product.unit)}</span></li>)}</ul></section>
      <section><h2>Changes at this branch</h2>
        {error && <p className="error" role="alert">{error}</p>}
        {data && (data.length ? <ul className="group">{data.map(m => <li key={m.id} className="row">
            <span className="row-text"><span className="first-capital">{m.reason}{m.reference && ` · ${m.reference}`}</span><small>{formatDateTime(m.createdAt)} · {m.staff}{m.note && ` · ${m.note}`}</small></span>
            <span className="row-end"><strong>{m.change > 0 ? '+' : ''}{m.change}</strong><small>{m.balance} left</small></span>
          </li>)}</ul> : <p className="note">No changes yet</p>)}</section>
    </Sheet>;
}
