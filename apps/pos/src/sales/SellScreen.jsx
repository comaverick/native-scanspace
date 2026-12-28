import { useEffect, useRef, useState } from 'react';
import { formatPrice, lineCentavos } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { Icon } from '../Icon.jsx';
import { Picture } from '../Picture.jsx';
import { ProductName } from '../ProductName.jsx';
import { ProductFinder } from '../ProductFinder.jsx';
import { CashFields, isPaid, toCash } from './Payment.jsx';
import { SaleComplete } from './Receipt.jsx';

const newSale = () => ({ id: crypto.randomUUID(), lines: {}, cash: '' });

export function SellScreen({ products, branch, refresh, shown }) {
  const searchRef = useRef(null);
  const [sale, setSale] = useState(newSale);
  const [receipt, setReceipt] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // A new key empties the search field for the next customer.
  const [listKey, setListKey] = useState(0);

  // Quantities are kept as typed, so a box can be empty or half-typed for a moment.
  const lines = products.filter(p => p.id in sale.lines).map(p => {
    const typed = sale.lines[p.id];
    const quantity = Number(typed);
    const problem = !(quantity > 0) || (!p.allowFraction && !Number.isInteger(quantity)) ? 'Enter a quantity'
      : quantity > p.available ? `Only ${p.available} left` : '';
    return { ...p, typed, quantity, problem, centavos: problem === 'Enter a quantity' ? 0 : lineCentavos(p.price, quantity) };
  });
  const total = lines.reduce((sum, l) => sum + l.centavos, 0);
  const canFinish = lines.length > 0 && lines.every(l => !l.problem) && isPaid(sale.cash, total) && !busy;

  const setLine = (id, typed) => setSale(s => ({ ...s, lines: { ...s.lines, [id]: typed } }));
  const step = (id, by) => setSale(s => {
    const quantity = Math.round(((Number(s.lines[id]) || 0) + by) * 1000) / 1000;
    return { ...s, lines: { ...s.lines, [id]: String(quantity) } };
  });
  const removeLine = id => setSale(s => ({ ...s, lines: Object.fromEntries(Object.entries(s.lines).filter(([key]) => key !== id)) }));

  // A scanner types like a keyboard. Whatever button was pressed last, its code goes to the search field.
  useEffect(() => {
    if (!shown) return undefined;
    const toSearch = e => {
      const typing = document.activeElement?.closest('input, textarea, select') || document.querySelector('dialog[open]');
      if (typing || e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) return;
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener('keydown', toSearch);
    return () => window.removeEventListener('keydown', toSearch);
  }, [shown]);

  function pick(product) {
    if (busy) return;
    setError(product.available > 0 ? '' : `${product.name} is out of stock.`);
    if (product.available > 0) step(product.id, 1);
  }

  async function finish(e) {
    e.preventDefault();
    if (!canFinish) return;
    setBusy(true);
    setError('');
    try {
      // The sale keeps its id until it succeeds, so trying again after a lost connection can't sell it twice.
      setReceipt(await shop.recordSale({
        saleId: sale.id,
        items: lines.map(l => ({ productId: l.id, quantity: l.quantity })),
        cash: toCash(sale.cash),
        total: total / 100
      }));
      setSale(newSale());
      setListKey(n => n + 1);
    } catch (err) {
      setError(err.message);
    }
    await refresh().catch(() => {});
    setBusy(false);
  }

  return <>
      <div className="pane">
        <ProductFinder key={listKey} products={products} searchRef={searchRef} onPick={pick}>
          {shownProducts => <ul className="products">{shownProducts.map(p => {
            const chosen = p.id in sale.lines;
            return <li key={p.id}><button className={`product${chosen ? ' chosen' : ''}`} disabled={busy || p.available <= 0} onClick={() => step(p.id, 1)}>
                <Picture id={p.id} category={p.category} />
                <span className="label-name"><ProductName name={p.name} /><small className="label-code">{p.sku}</small></span>
                <span className="label-price"><span><strong>{formatPrice(p.price)}</strong><small>per {p.unit}</small></span>
                  <small className={`label-stock${p.available <= p.lowStockAt ? ' low' : ''}`}>{p.available > 0 ? `${p.available} left` : 'Out of stock'}</small></span>
                {chosen && <span className="count" aria-label={`${sale.lines[p.id] || 0} in this sale`}>{sale.lines[p.id] || 0}</span>}
              </button></li>;
          })}</ul>}
        </ProductFinder>
      </div>

      <form className="ticket" aria-label="Current sale" onSubmit={finish}>
        <header>
          <h1>Current sale</h1>
          <small>{lines.length ? `${lines.length} ${lines.length === 1 ? 'product' : 'products'}` : branch}</small>
          {lines.length > 0 && <button type="button" className="plain danger" disabled={busy} onClick={() => {
          setSale(newSale());
          setError('');
        }}>Clear</button>}
        </header>
        <ul className="lines">
          {lines.map(l => <li key={l.id}>
              <Picture id={l.id} category={l.category} />
              <p className="line-name"><ProductName name={l.name} /><small>{formatPrice(l.price)} per {l.unit}</small></p>
              <span className="money">{formatPrice(l.centavos / 100)}</span>
              <span className="stepper">
                <button type="button" aria-label={l.quantity > 1 ? `One less ${l.name}` : `Remove ${l.name}`} disabled={busy}
                  onClick={() => l.quantity > 1 ? step(l.id, -1) : removeLine(l.id)}><Icon name={l.quantity > 1 ? 'minus' : 'trash'} /></button>
                <input type="number" min="0" step={l.allowFraction ? '0.001' : '1'} aria-label={`Quantity of ${l.name}`} value={l.typed} disabled={busy}
                  onChange={e => setLine(l.id, e.target.value)} />
                <button type="button" aria-label={`One more ${l.name}`} disabled={busy || l.quantity + 1 > l.available} onClick={() => step(l.id, 1)}><Icon name="plus" /></button>
              </span>
              {l.problem && <small className="error">{l.problem}</small>}
            </li>)}
          {!lines.length && <li className="at-rest"><Icon name="sell" /><p>No items yet</p></li>}
        </ul>
        <footer>
          <p className="total"><span>Total</span><strong>{formatPrice(total / 100)}</strong></p>
          <CashFields total={total} cash={sale.cash} disabled={busy} onChange={cash => setSale(s => ({ ...s, cash }))} />
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={!canFinish}>{busy ? 'Saving…' : 'Complete sale'}</button>
        </footer>
      </form>
      {receipt && <SaleComplete receipt={receipt} done="New sale" onClose={() => setReceipt(null)} />}
    </>;
}
