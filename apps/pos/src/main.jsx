import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { hasSession, shop, signOut, whenSignedOut } from './backend.js';
import { StockScreen } from './inventory/StockScreen.jsx';
import { SellScreen } from './sales/SellScreen.jsx';
import { SignIn } from './SignIn.jsx';
import './styles.css';

const SCREENS = { sell: 'Sell', stock: 'Stock' };

/** Who is signed in and what the shop sells, or null when nobody is signed in. */
async function loadShop() {
  if (!(await hasSession())) return null;
  const [me, products] = await Promise.all([shop.me(), shop.products()]);
  return { me, products };
}

function App() {
  const [status, setStatus] = useState('loading');
  const [me, setMe] = useState(null);
  const [products, setProducts] = useState([]);
  const [screen, setScreen] = useState('sell');
  const [error, setError] = useState('');

  const refresh = useCallback(async () => setProducts(await shop.products()), []);

  const open = useCallback(() => loadShop().then(loaded => {
    setError('');
    if (!loaded) return setStatus('signed-out');
    setMe(loaded.me);
    setProducts(loaded.products);
    setScreen('sell');
    setStatus('ready');
  }, err => {
    setError(err.message);
    setStatus(current => (current === 'loading' ? 'failed' : current));
  }), []);

  useEffect(() => {
    whenSignedOut(() => setStatus('signed-out'));
    open();
  }, [open]);

  async function leave() {
    await signOut();
    setError('');
    setStatus('signed-out');
  }

  if (status === 'loading') return <p className="empty">Loading…</p>;
  if (status === 'failed') {
    return <main className="empty">
        <p role="alert">{error}</p>
        <button className="tinted" onClick={open}>Try Again</button>
        <button className="plain" onClick={leave}>Sign Out</button>
      </main>;
  }
  if (status === 'signed-out') return <SignIn onSignedIn={open} problem={error} />;

  return <div className="app">
      <header className="toolbar">
        <p className="where"><strong>{me.branch.name}</strong><span>{me.name}</span></p>
        <nav className="segments" aria-label="Screens">
          {Object.entries(SCREENS).map(([key, label]) => <button key={key} aria-current={screen === key ? 'page' : undefined}
              onClick={() => setScreen(key)}>{label}</button>)}
        </nav>
        <button className="plain" onClick={leave}>Sign Out</button>
      </header>
      {/* Both stay open, so looking up stock never loses a half-finished sale. */}
      <main className="sell" hidden={screen !== 'sell'}><SellScreen products={products} refresh={refresh} /></main>
      <main className="stock" hidden={screen !== 'stock'}><StockScreen products={products} refresh={refresh} canAdjust={me.role === 'manager'} /></main>
    </div>;
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
