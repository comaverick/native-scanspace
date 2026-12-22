import { useMemo, useState } from 'react';
import { filterProducts, findByCode } from './filterProducts.js';
import { Icon } from './Icon.jsx';

/** Search field over the products, grouped by category. `row` draws one product. A scanner types the code and Enter: `onPick`. */
export function ProductList({ products, row, action, note, onPick, searchRef }) {
  const [search, setSearch] = useState('');
  const groups = useMemo(() => {
    const byCategory = new Map();
    for (const p of filterProducts(products, search)) {
      const category = p.category || 'Other';
      byCategory.set(category, [...(byCategory.get(category) || []), p]);
    }
    return [...byCategory];
  }, [products, search]);

  return <>
      <div className="find">
        <label className="search"><Icon name="search" />
          <input type="search" aria-label="Find a product" placeholder={onPick ? 'Search or scan' : 'Name or SKU'} value={search} ref={searchRef} onChange={e => setSearch(e.target.value)}
            onKeyDown={e => {
            if (e.key !== 'Enter' || !onPick) return;
            const product = findByCode(products, e.currentTarget.value);
            if (product) {
              onPick(product);
              setSearch('');
            }
          }} />
        </label>
        {action}
      </div>
      {note}
      {groups.map(([category, items]) => <section key={category} aria-label={category}>
          <h2 className="group-title">{category}</h2>
          <ul className="group">{items.map(p => <li key={p.id}>{row(p)}</li>)}</ul>
        </section>)}
      {!groups.length && <p className="empty">No products match “{search}”.</p>}
    </>;
}
