import { useMemo, useState } from 'react';
import { shop } from '../backend.js';
import { filterProducts } from '../filterProducts.js';
import { AdjustStock } from './AdjustStock.jsx';

export function StockScreen({ products, refresh, canAdjust }) {
  const [search, setSearch] = useState('');
  const [adjusting, setAdjusting] = useState(null);
  const [message, setMessage] = useState('');
  const shown = useMemo(() => filterProducts(products, search), [products, search]);

  async function save(change) {
    const count = await shop.adjustStock({ ...change, productId: adjusting.id });
    setMessage(`${adjusting.name}: now ${count} in stock.`);
    setAdjusting(null);
    await refresh().catch(() => setMessage('Saved, but the list could not be refreshed.'));
  }

  return <section className="stock">
      <div className="stock-top">
        <input type="search" className="search" aria-label="Find a product" placeholder="Find by name or SKU" value={search} onChange={e => setSearch(e.target.value)} />
        <button onClick={() => refresh().then(() => setMessage(''), err => setMessage(err.message))}>Refresh</button>
      </div>
      <p className="muted" role="status">{message || (canAdjust ? '' : 'Only a manager can change these counts.')}</p>
      <table className="card">
        <thead><tr><th>Product</th><th>SKU</th><th>Category</th><th className="number">In stock</th>{canAdjust && <th><span className="sr-only">Actions</span></th>}</tr></thead>
        <tbody>
          {shown.map(p => <tr key={p.id}>
              <td>{p.name}</td>
              <td className="muted">{p.sku}</td>
              <td className="muted">{p.category}</td>
              <td className="number"><strong className={p.stock > 0 ? '' : 'error'}>{p.stock}</strong> {p.unit}</td>
              {canAdjust && <td className="number"><button aria-label={`Adjust ${p.name}`} onClick={() => setAdjusting(p)}>Adjust</button></td>}
            </tr>)}
        </tbody>
      </table>
      {!shown.length && <p className="center">No products match “{search}”.</p>}
      {adjusting && <AdjustStock product={adjusting} onSave={save} onClose={() => setAdjusting(null)} />}
    </section>;
}
