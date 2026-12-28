import { StrictMode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { hasSession, setShownBranch, shop, shopAt, shownBranch, signOut, whenSignedOut } from './backend.js';
import { ProductsScreen } from './admin/ProductsScreen.jsx';
import { StaffScreen } from './admin/StaffScreen.jsx';
import { Icon } from './Icon.jsx';
import { StockScreen } from './inventory/StockScreen.jsx';
import { OrdersScreen } from './orders/OrdersScreen.jsx';
import { PurchasingScreen } from './purchasing/PurchasingScreen.jsx';
import { DashboardScreen } from './reports/DashboardScreen.jsx';
import { CashScreen } from './sales/CashScreen.jsx';
import { ReceiptsScreen } from './sales/ReceiptsScreen.jsx';
import { SellScreen } from './sales/SellScreen.jsx';
import { SettingsScreen } from './SettingsScreen.jsx';
import { SignIn } from './SignIn.jsx';
import { TransfersScreen } from './transfers/TransfersScreen.jsx';
import { useLoad } from './useLoad.js';
import '@fontsource-variable/inter';
import './styles.css';

const ROLES = ['cashier', 'manager', 'owner'];
const ROLE_NAMES = { cashier: 'Cashier', manager: 'Branch manager', owner: 'Owner' };
// The modules, the lowest role that uses each, and the part of the sidebar it is in. The database checks the role again on
// every call.
const SCREENS = {
  dashboard: ['Dashboard', 'manager', ''],
  sell: ['Sell', 'cashier', 'Counter'],
  orders: ['Orders', 'cashier', 'Counter'],
  receipts: ['Receipts', 'cashier', 'Counter'],
  cash: ['Cash drawer', 'cashier', 'Counter'],
  stock: ['Stock', 'cashier', 'Inventory'],
  transfers: ['Transfers', 'manager', 'Inventory'],
  purchasing: ['Purchasing', 'manager', 'Inventory'],
  products: ['Products', 'owner', 'Shop'],
  staff: ['Staff', 'owner', 'Shop'],
  settings: ['Settings', 'cashier', 'Shop']
};
const PARTS = [...new Set(Object.values(SCREENS).map(([, , part]) => part))];
const allowed = (role, needed) => ROLES.indexOf(role) >= ROLES.indexOf(needed);
const ORDERS_EVERY_MS = 30000;

/** Who is signed in and what the shop sells at `branch`, or null when nobody is signed in. */
async function loadShop(branch) {
  if (!(await hasSession())) return null;
  // The database says which branch it is: only an owner can choose one.
  const me = await shopAt(branch).me();
  return { me, products: await shopAt(me.branch.id).products() };
}

function App() {
  const [status, setStatus] = useState('loading');
  const [me, setMe] = useState(null);
  const [products, setProducts] = useState([]);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => setProducts(await shop.products()), []);

  const open = useCallback((branch = shownBranch()) => loadShop(branch).then(loaded => {
    setError('');
    if (!loaded) return setStatus('signed-out');
    // Together with the screen, so a sale is never sent to a branch the screen does not show.
    setShownBranch(loaded.me.branch.id);
    setMe(loaded.me);
    setProducts(loaded.products);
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
        <button className="secondary" onClick={() => open()}>Try again</button>
        <button className="plain" onClick={leave}>Sign out</button>
      </main>;
  }
  if (status === 'signed-out') return <SignIn onSignedIn={open} problem={error} />;
  return <Shop key={me.id} me={me} products={products} refresh={refresh} reload={open} leave={leave} />;
}

function Shop({ me, products, refresh, reload, leave }) {
  const [screen, setScreen] = useState(me.role === 'cashier' ? 'sell' : 'dashboard');
  const [problem, setProblem] = useState('');
  const here = me.branch.id;
  // Loaded again when the branch changes.
  const orders = useLoad(useCallback(() => shop.orders(), [here]));
  const refreshOrders = orders.refresh;

  useEffect(() => {
    const timer = setInterval(() => document.hidden || refreshOrders(), ORDERS_EVERY_MS);
    // Back on this page after a while: this person may have been moved to another branch, and others may have changed the stock.
    const onFocus = () => reload();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshOrders, reload]);

  async function switchBranch(id) {
    try {
      await shop.switchBranch(id); // where they start next time
      await reload(id);
      setProblem('');
    } catch (err) {
      setProblem(err.message);
    }
  }

  const waiting = orders.data?.open.filter(o => o.status === 'placed').length;
  const isManager = allowed(me.role, 'manager');
  const shown = allowed(me.role, SCREENS[screen][1]) ? screen : 'sell';

  const [nav, spot] = useSpot(shown);

  return <div className="app">
      <header className="sidebar" data-role={me.role}>
        <img className="mark" src="/mark.png" alt="Multirays" width="40" height="40" />
        <div className="where" title={me.branch.name}>
          <Icon name="branch" /><span>{me.branch.name}</span>
          {me.role === 'owner' && <select aria-label="Branch you are working in" value={here} onChange={e => switchBranch(e.target.value)}>{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}
        </div>
        {problem && <p className="error" role="alert">{problem}</p>}
        <nav aria-label="Modules" ref={nav}>
          {spot && <span className="spot" aria-hidden="true" style={spot} />}
          {PARTS.map(part => [part, Object.entries(SCREENS).filter(([, [, needed, of]]) => of === part && allowed(me.role, needed))]).filter(([, screens]) => screens.length).map(([part, screens]) => <div key={part}>
              {part && <h2>{part}</h2>}
              {screens.map(([key, [label]]) => <button key={key} title={label} aria-current={shown === key ? 'page' : undefined} onClick={() => setScreen(key)}>
                  <Icon name={key} /><span>{label}</span>
                  {key === 'orders' && waiting > 0 && <span key={waiting} className="count" aria-label={`${waiting} new`}>{waiting}</span>}
                </button>)}
            </div>)}
        </nav>
        <div className="who" title={`${me.name}, ${ROLE_NAMES[me.role]}`}><span className="initials" aria-hidden="true">{me.name.split(/\s+/).map(w => w[0]).slice(0, 2).join('')}</span><span className="sr-only">{me.name}, {ROLE_NAMES[me.role]}</span><button className="icon-button" aria-label="Sign out" title="Sign out" onClick={leave}><Icon name="leave" /></button></div>
      </header>
      {/* Stays open, so looking something up never loses a half-finished sale. A new branch starts a new sale. */}
      <main className="sell" hidden={shown !== 'sell'}><SellScreen key={here} shown={shown === 'sell'} products={products} branch={me.branch.name} refresh={refresh} /></main>
      {shown !== 'sell' && <main className="module" key={`${shown}${here}`}>
          {shown === 'dashboard' && <DashboardScreen me={me} products={products} />}
          {shown === 'orders' && <OrdersScreen orders={orders.data} error={orders.error} refresh={orders.refresh} refreshProducts={refresh} />}
          {shown === 'receipts' && <ReceiptsScreen canRefund={isManager} refreshProducts={refresh} />}
          {shown === 'cash' && <CashScreen />}
          {shown === 'stock' && <StockScreen products={products} branches={me.branches} here={here} refresh={refresh} canAdjust={isManager} />}
          {shown === 'transfers' && <TransfersScreen me={me} products={products} refreshProducts={refresh} />}
          {shown === 'purchasing' && <PurchasingScreen me={me} products={products} refreshProducts={refresh} />}
          {shown === 'products' && <ProductsScreen refreshProducts={refresh} />}
          {shown === 'staff' && <StaffScreen me={me} refreshMe={reload} />}
          {shown === 'settings' && <SettingsScreen me={me} refreshMe={reload} leave={leave} />}
        </main>}
    </div>;
}

/** Where the highlight behind the open module goes. It is one element that slides, so the eye can follow it. */
function useSpot(shown) {
  const nav = useRef(null);
  const [spot, setSpot] = useState(null);
  useLayoutEffect(() => {
    const el = nav.current;
    const place = () => {
      const { offsetLeft: x, offsetTop: y, offsetWidth: width, offsetHeight: height } = el.querySelector('[aria-current]');
      setSpot({ width, height, transform: `translate(${x}px, ${y}px)` });
      // On a phone the modules are a bar that slides sideways: bring the open one to the middle.
      el.scrollLeft = x - (el.clientWidth - width) / 2;
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(el);
    return () => watch.disconnect();
  }, [shown]);
  return [nav, spot];
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
