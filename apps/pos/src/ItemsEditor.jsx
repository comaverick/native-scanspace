import { useState } from 'react';
import { quantityOf } from './quantity.js';
import { filterProducts, findByCode } from './filterProducts.js';
import { Icon } from './Icon.jsx';
import { Picture } from './Picture.jsx';

/** Picks products and a quantity for each. `lines` is { productId: { quantity, unitCost } }, as typed. */
export function ItemsEditor({ products, lines, onChange, detail, withCost = false }) {
  const [search, setSearch] = useState('');
  const found = search.trim() ? filterProducts(products, search).filter(p => !(p.id in lines)).slice(0, 6) : [];
  const set = (id, change) => onChange({ ...lines, [id]: { ...lines[id], ...change } });

  return <>
      {Object.keys(lines).length > 0 && <ul className="group">
          {products.filter(p => p.id in lines).map(p => <li key={p.id} className="item-line">
              <Picture id={p.id} category={p.category} photo={p.photo} />
              <span className="row-text"><span>{p.name}</span><small>{detail(p)}</small></span>
              <label><small>Quantity</small><input type="number" min="0" step={p.allowFraction ? '0.001' : '1'} aria-label={`Quantity of ${p.name}`}
                  value={lines[p.id].quantity} onChange={e => set(p.id, { quantity: e.target.value })} /></label>
              {withCost && <label><small>Unit cost</small><input type="number" min="0" step="0.01" placeholder="0.00" aria-label={`Unit cost of ${p.name}`}
                  value={lines[p.id].unitCost} onChange={e => set(p.id, { unitCost: e.target.value })} /></label>}
              <button type="button" className="icon-button" aria-label={`Remove ${p.name}`}
                onClick={() => onChange(Object.fromEntries(Object.entries(lines).filter(([id]) => id !== p.id)))}><Icon name="trash" /></button>
            </li>)}
        </ul>}
      <div className="pick">
        <label className="search"><Icon name="search" />
          <input type="search" aria-label="Add a product" placeholder="Add a product" value={search} onChange={e => setSearch(e.target.value)}
            onKeyDown={e => {
            // Enter adds the first match instead of sending the whole form.
            if (e.key !== 'Enter') return;
            e.preventDefault();
            const product = findByCode(products.filter(p => !(p.id in lines)), search) || found[0];
            if (product) {
              set(product.id, { quantity: '1', unitCost: '' });
              setSearch('');
            }
          }} /></label>
        {search.trim() && <ul className="group found">
            {found.map(p => <li key={p.id}><button type="button" className="row" onClick={() => {
              set(p.id, { quantity: '1', unitCost: '' });
              setSearch('');
            }}><Picture id={p.id} category={p.category} photo={p.photo} /><span className="row-text"><span>{p.name}</span><small>{detail(p)}</small></span><Icon name="plus" /></button></li>)}
            {!found.length && <li className="field">No products match</li>}
          </ul>}
      </div>
    </>;
}

export const toItems = (lines, withCost = false) => Object.entries(lines).map(([productId, l]) => ({
  productId, quantity: Number(l.quantity), ...(withCost ? { unitCost: Number(l.unitCost) } : {})
}));

export const linesReady = (lines, withCost = false) => Object.keys(lines).length > 0
  && Object.values(lines).every(l => Number(l.quantity) > 0 && (!withCost || (l.unitCost !== '' && Number(l.unitCost) >= 0)));

/** One quantity box per item of a transfer, purchase or refund. `counts` is { productId: typed }. */
export function CountItems({ items, counts, onChange, label, limit }) {
  return <ul className="group">
      {items.map(i => <li key={i.productId} className="item-line">
          <span className="row-text"><span>{i.name}</span><small className={Number(counts[i.productId]) > limit(i) ? 'error' : ''}>{quantityOf(limit(i), i.unit)} at most</small></span>
          <label><small>{label}</small><input type="number" min="0" max={limit(i)} step={i.allowFraction ? '0.001' : '1'} aria-label={`${label} of ${i.name}`} value={counts[i.productId]}
              onChange={e => onChange({ ...counts, [i.productId]: e.target.value })} /></label>
        </li>)}
    </ul>;
}

export const countsReady = (items, counts, limit) =>
  items.every(i => counts[i.productId] !== '' && Number(counts[i.productId]) >= 0 && Number(counts[i.productId]) <= limit(i))
  && items.some(i => Number(counts[i.productId]) > 0);

export const countsToItems = counts => Object.entries(counts).map(([productId, typed]) => ({ productId, quantity: Number(typed) }));
