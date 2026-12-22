import { useCallback, useState } from 'react';
import { formatDateTime } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { Icon } from '../Icon.jsx';
import { ProductList } from '../ProductList.jsx';
import { Sheet } from '../Sheet.jsx';
import { useLoad } from '../useLoad.js';
import { AdjustStock } from './AdjustStock.jsx';

const isLow = p => p.available <= p.lowStockAt;

export function StockScreen({ products, branches, refresh, canAdjust }) {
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

  return <div className="pane">
      <ProductList products={lowOnly ? low : products}
        action={<button className="plain" aria-pressed={lowOnly} onClick={() => setLowOnly(!lowOnly)}>{lowOnly ? 'Show All' : `Low (${low.length})`}</button>}
        note={message && <p className="note" role="status">{message}</p>}
        row={p => <button className="row" onClick={() => setOpenId(p.id)}>
            <span className="row-text"><span>{p.name}</span><small>{p.sku}{p.available < p.stock && ` · ${Math.round((p.stock - p.available) * 1000) / 1000} reserved`}</small></span>
            <span className="row-end"><span className={isLow(p) ? 'error' : ''}>{p.stock}</span><small>{p.unit}</small></span>
            <Icon name="chevron" />
          </button>} />
      {product && !adjusting && <ProductStock product={product} branches={branches} onClose={() => setOpenId(null)} onAdjust={canAdjust && (() => setAdjusting(true))} />}
      {product && adjusting && <AdjustStock product={product} onSave={save} onClose={() => setAdjusting(false)} />}
    </div>;
}

function ProductStock({ product, branches, onClose, onAdjust }) {
  const { data, error } = useLoad(useCallback(() => shop.movements(product.id), [product.id]));
  return <Sheet label={product.name} onClose={onClose}>
      <header className="sheet-bar">
        <button className="plain" data-focus onClick={onClose}>Close</button>
        <h1>Stock</h1>
        {onAdjust ? <button className="plain strong" onClick={onAdjust}>Adjust</button> : <span />}
      </header>
      <p className="subject">{product.name}</p>
      <h2 className="group-title">Available at each branch</h2>
      <ul className="group">{branches.map(b => <li key={b.id} className="field"><span>{b.name}</span><span>{product.branches[b.id] ?? 0} {product.unit}</span></li>)}</ul>
      <h2 className="group-title">Changes at this branch</h2>
      {error && <p className="error" role="alert">{error}</p>}
      {data && (data.length ? <ul className="group">{data.map(m => <li key={m.id} className="row">
          <span className="row-text"><span className="first-capital">{m.reason}{m.reference && ` · ${m.reference}`}</span><small>{formatDateTime(m.createdAt)} · {m.staff}{m.note && ` · ${m.note}`}</small></span>
          <span className="row-end"><span>{m.change > 0 ? '+' : ''}{m.change}</span><small>{m.balance} left</small></span>
        </li>)}</ul> : <p className="empty">No changes yet</p>)}
    </Sheet>;
}
