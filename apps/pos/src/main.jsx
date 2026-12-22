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

  if (status === 'loading') return <p className="center">Loading…</p>;
  if (status === 'failed') {
    return <div className="center">
        <p role="alert">{error}</p>
        <button className="primary" onClick={open}>Try again</button>
        <button onClick={leave}>Sign out</button>
      </div>;
  }
  if (status === 'signed-out') return <SignIn onSignedIn={open} problem={error} />;

  return <>
      <header className="bar">
        <img src="/mark.png" alt="" width="36" height="36" />
        <strong className="bar-name">Multirays POS</strong>
        <nav>
          {Object.entries(SCREENS).map(([key, label]) => <button key={key} aria-current={screen === key ? 'page' : undefined}
              onClick={() => setScreen(key)}>{label}</button>)}
        </nav>
        <span className="bar-who">{me.name} · {me.role} · {me.branch.name}</span>
        <button onClick={leave}>Sign out</button>
      </header>
      {/* Both stay open, so looking up stock never loses a half-finished sale. */}
      <main hidden={screen !== 'sell'}><SellScreen products={products} refresh={refresh} /></main>
      <main hidden={screen !== 'stock'}><StockScreen products={products} refresh={refresh} canAdjust={me.role === 'manager'} /></main>
    </>;
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
