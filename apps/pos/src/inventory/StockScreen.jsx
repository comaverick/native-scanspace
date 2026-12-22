import { useState } from 'react';
import { shop } from '../backend.js';
import { Icon } from '../Icon.jsx';
import { ProductList } from '../ProductList.jsx';
import { AdjustStock } from './AdjustStock.jsx';

export function StockScreen({ products, refresh, canAdjust }) {
  const [adjusting, setAdjusting] = useState(null);
  const [message, setMessage] = useState('');

  async function save(change) {
    const count = await shop.adjustStock({ ...change, productId: adjusting.id });
    setMessage(`${adjusting.name}: now ${count} in stock.`);
    setAdjusting(null);
    await refresh().catch(() => setMessage('Saved, but the list could not be refreshed.'));
  }

  const details = p => <>
      <span className="row-text"><span>{p.name}</span><small>{p.sku}</small></span>
      <span className="row-end"><span className={p.stock > 0 ? '' : 'error'}>{p.stock}</span><small>{p.unit}</small></span>
    </>;

  return <div className="pane">
      <ProductList products={products}
        action={<button className="plain" onClick={() => refresh().then(() => setMessage(''), err => setMessage(err.message))}>Refresh</button>}
        note={<p className="note" role="status">{message || (canAdjust ? 'Select a product to adjust its count.' : 'Only a manager can change these counts.')}</p>}
        row={p => canAdjust
          ? <button className="row" aria-label={`Adjust ${p.name}, ${p.stock} ${p.unit}`} onClick={() => setAdjusting(p)}>{details(p)}<Icon name="chevron" /></button>
          : <div className="row">{details(p)}</div>} />
      {adjusting && <AdjustStock product={adjusting} onSave={save} onClose={() => setAdjusting(null)} />}
    </div>;
}
