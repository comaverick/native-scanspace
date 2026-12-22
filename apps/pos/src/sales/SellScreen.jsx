import { useMemo, useState } from 'react';
import { formatPrice, lineCentavos } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { filterProducts } from '../filterProducts.js';
import { Receipt } from './Receipt.jsx';

const newSale = () => ({ id: crypto.randomUUID(), lines: {}, cash: '' });

export function SellScreen({ products, refresh }) {
  const [search, setSearch] = useState('');
  const [sale, setSale] = useState(newSale);
  const [receipt, setReceipt] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const shown = useMemo(() => filterProducts(products, search), [products, search]);
  // Quantities are kept as typed, so a box can be empty or half-typed for a moment.
  const lines = products.filter(p => p.id in sale.lines).map(p => {
    const typed = sale.lines[p.id];
    const quantity = Number(typed);
    const problem = !(quantity > 0) || (!p.allowFraction && !Number.isInteger(quantity)) ? 'Enter a quantity'
      : quantity > p.stock ? `Only ${p.stock} left` : '';
    return { ...p, typed, quantity, problem, centavos: problem === 'Enter a quantity' ? 0 : lineCentavos(p.price, quantity) };
  });
  const total = lines.reduce((sum, l) => sum + l.centavos, 0);
  const cash = Math.round(Number(sale.cash) * 100);
  const enough = sale.cash !== '' && cash >= total;
  const canFinish = lines.length > 0 && lines.every(l => !l.problem) && enough && !busy;

  const setLine = (id, typed) => setSale(s => ({ ...s, lines: { ...s.lines, [id]: typed } }));
  const removeLine = id => setSale(s => ({ ...s, lines: Object.fromEntries(Object.entries(s.lines).filter(([key]) => key !== id)) }));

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
        cash: cash / 100,
        total: total / 100
      }));
      setSale(newSale());
      setSearch('');
    } catch (err) {
      setError(err.message);
    }
    await refresh().catch(() => {});
    setBusy(false);
  }

  return <div className="sell">
      <section>
        <input type="search" className="search" aria-label="Find a product" placeholder="Find by name or SKU" value={search} onChange={e => setSearch(e.target.value)} />
        <div className="grid">
          {shown.map(p => <button key={p.id} className="product" disabled={busy || p.stock <= 0}
              onClick={() => setLine(p.id, String((Number(sale.lines[p.id]) || 0) + 1))}>
              <span className="product-name">{p.name}</span>
              <span className="muted">{p.sku}</span>
              <span className="product-foot"><strong>{formatPrice(p.price)}</strong>
                <span className={p.stock > 0 ? 'muted' : 'error'}>{p.stock > 0 ? `${p.stock} left` : 'Out of stock'}</span></span>
            </button>)}
        </div>
        {!shown.length && <p className="center">No products match “{search}”.</p>}
      </section>

      <form className="cart card" onSubmit={finish}>
        <h2>Current sale</h2>
        {!lines.length && <p className="muted">Choose a product to start.</p>}
        <ul className="lines">
          {lines.map(l => <li key={l.id}>
              <span className="line-name">{l.name}<span className="muted">{formatPrice(l.price)} / {l.unit}</span></span>
              <input type="number" min="0" step={l.allowFraction ? '0.001' : '1'} aria-label={`Quantity of ${l.name}`} value={l.typed} disabled={busy}
                onChange={e => setLine(l.id, e.target.value)} />
              <span className="money">{formatPrice(l.centavos / 100)}</span>
              <button type="button" className="remove" aria-label={`Remove ${l.name}`} disabled={busy} onClick={() => removeLine(l.id)}>×</button>
              {l.problem && <span className="error line-problem">{l.problem}</span>}
            </li>)}
        </ul>
        <p className="total"><span>Total</span><strong>{formatPrice(total / 100)}</strong></p>
        <label>Cash received<input type="number" min="0" step="0.01" inputMode="decimal" value={sale.cash} disabled={busy}
            onChange={e => setSale(s => ({ ...s, cash: e.target.value }))} /></label>
        <p className="change"><span>Change</span><strong>{lines.length && enough ? formatPrice((cash - total) / 100) : '—'}</strong></p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={!canFinish}>{busy ? 'Saving…' : 'Complete sale'}</button>
        {lines.length > 0 && <button type="button" disabled={busy} onClick={() => {
        setSale(newSale());
        setError('');
      }}>Clear</button>}
      </form>
      {receipt && <Receipt receipt={receipt} onClose={() => setReceipt(null)} />}
    </div>;
}
