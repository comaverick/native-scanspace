import { useMemo, useState } from 'react';
import { filterProducts, findByCode } from './filterProducts.js';
import { Icon } from './Icon.jsx';
import { Picture } from './Picture.jsx';

/** Search and categories over the products; `children` draws the ones that match. A scanner types the code and Enter: `onPick`. */
export function ProductFinder({ products, action, note, onPick, searchRef, children }) {
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState('');
  const categories = useMemo(() => [...new Set(products.map(p => p.category || 'Other'))].sort(), [products]);
  // A category that is gone from the list no longer hides anything.
  const category = categories.includes(chosen) ? chosen : '';
  const shown = useMemo(() => filterProducts(products, search).filter(p => !category || (p.category || 'Other') === category),
    [products, search, category]);

  const choices = categories.length > 1 && <div className={onPick ? 'chips tiles' : 'chips'} role="group" aria-label="Category">
      {['', ...categories].map(c => <button key={c} type="button" aria-pressed={c === category} onClick={() => setChosen(c)}>{onPick && (c ? <Picture category={c} /> : <span className="picture" aria-hidden="true"><Icon name="all" /></span>)}<span>{c || 'All'}</span></button>)}
    </div>;

  return <>
      <div className="tools">
        <div>
          <label className="search"><Icon name="search" />
            <input type="search" aria-label="Find a product" placeholder={onPick ? 'Search or scan' : 'Name, SKU or barcode'} value={search} ref={searchRef} onChange={e => setSearch(e.target.value)}
              onKeyDown={e => {
              if (e.key !== 'Enter' || !onPick) return;
              const product = findByCode(products, e.currentTarget.value);
              if (product) {
                onPick(product);
                setSearch('');
              }
            }} />
            {onPick && <Icon name="scan" />}
          </label>
          {action}
        </div>
        {choices}
        {note}
      </div>
      {shown.length ? children(shown) : <p className="empty">No products match</p>}
    </>;
}
