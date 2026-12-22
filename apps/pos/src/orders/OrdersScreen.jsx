import { useState } from 'react';
import { formatDateTime, formatPrice } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { Icon } from '../Icon.jsx';
import { Pane, Segments } from '../Pane.jsx';
import { SaleComplete } from '../sales/Receipt.jsx';
import { ConfirmButton, SheetForm } from '../SheetForm.jsx';

const STATUS = { placed: 'New', ready: 'Ready', expired: 'Expired', collected: 'Picked up', cancelled: 'Cancelled' };

export function OrdersScreen({ orders, error, refresh, refreshProducts }) {
  const [tab, setTab] = useState('open');
  const [openId, setOpenId] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const order = orders && [...orders.open, ...orders.done].find(o => o.id === openId);
  const reload = () => Promise.all([refresh(), refreshProducts().catch(() => {})]);

  return <Pane title="Orders" error={error} loading={!orders}
    action={<Segments label="Show" options={{ open: 'Open', done: 'Finished' }} value={tab} onChange={setTab} />}>
      {orders && (orders[tab].length ? <ul className="group">
          {orders[tab].map(o => <li key={o.id}><button className="row" onClick={() => setOpenId(o.id)}>
              <span className="row-text"><span>{o.customerName}</span><small>{o.number} · pickup {formatDateTime(o.pickupAt)}</small></span>
              <span className="row-end"><span>{formatPrice(o.total)}</span><Status value={o.status} /></span>
              <Icon name="chevron" />
            </button></li>)}
        </ul> : <p className="empty">{tab === 'open' ? 'No orders waiting' : 'No finished orders yet'}</p>)}
      {order && <OrderSheet key={order.id} order={order} onClose={() => setOpenId(null)} reload={reload}
          onCollected={async done => {
          setOpenId(null);
          setReceipt(done);
          await reload();
        }} />}
      {receipt && <SaleComplete receipt={receipt} done="Done" onClose={() => setReceipt(null)} />}
    </Pane>;
}

const Status = ({ value }) => <small className={`status ${value}`}>{STATUS[value]}</small>;

function OrderSheet({ order, onClose, onCollected, reload }) {
  // One sale id per opened order, so pressing Collect again after a lost connection can't charge twice.
  const [saleId] = useState(() => crypto.randomUUID());
  const [typed, setTyped] = useState('');
  const open = ['placed', 'ready', 'expired'].includes(order.status);
  const cash = Math.round(Number(typed) * 100) / 100;
  const enough = typed !== '' && cash >= order.total;

  return <SheetForm title={order.number} dismiss="Close" action={open ? 'Collect' : undefined} valid={enough} onClose={onClose}
    onSubmit={async () => onCollected(await shop.recordSale({ saleId, orderId: order.id, cash, total: order.total }))}>
      <div className="group">
        <p className="field"><span>Status</span><Status value={order.status} /></p>
        <p className="field"><span>Customer</span><span>{order.customerName}</span></p>
        {order.customerPhone && <p className="field"><span>Phone</span><span>{order.customerPhone}</span></p>}
        <p className="field"><span>Pickup</span><span>{formatDateTime(order.pickupAt)}</span></p>
        {open && <p className="field"><span>Held until</span><span>{formatDateTime(order.expiresAt)}</span></p>}
      </div>
      <ul className="group">
        {order.items.map(i => <li key={i.productId} className="field"><span className="grow">{i.name}<br /><small>{i.quantity} {i.unit} × {formatPrice(i.unitPrice)}</small></span><span>{formatPrice(i.total)}</span></li>)}
        <li className="field"><strong>Total</strong><strong>{formatPrice(order.total)}</strong></li>
      </ul>
      {open && <>
          <div className="group">
            <label className="field"><span>Cash received</span><input type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={typed} onChange={e => setTyped(e.target.value)} /></label>
            <p className="field"><span>Change</span><span>{enough ? formatPrice(cash - order.total) : '–'}</span></p>
          </div>
          <div className="buttons">
            {order.status === 'placed' && <ReadyButton order={order} reload={reload} />}
            <ConfirmButton label="Cancel Order" confirm="Cancel this order?" onConfirm={async () => {
            await shop.updateOrder(order.id, 'cancelled');
            await reload();
            onClose();
          }} />
          </div>
        </>}
    </SheetForm>;
}

function ReadyButton({ order, reload }) {
  const [error, setError] = useState('');
  return <div className="confirm">
      <button type="button" className="tinted" onClick={() => shop.updateOrder(order.id, 'ready').then(reload).catch(err => setError(err.message))}>Mark Ready</button>
      {error && <p className="error" role="alert">{error}</p>}
    </div>;
}
