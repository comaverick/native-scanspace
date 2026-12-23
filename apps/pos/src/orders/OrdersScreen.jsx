import { useState } from 'react';
import { formatDateTime, formatPrice } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { quantityOf } from '../quantity.js';
import { Pane, Panel, Segments } from '../Pane.jsx';
import { isPaid, newPayment, PaymentFields, toPayment } from '../sales/Payment.jsx';
import { SaleComplete } from '../sales/Receipt.jsx';
import { ConfirmButton, SheetForm } from '../SheetForm.jsx';
import { Table } from '../Table.jsx';

const STATUS = { placed: 'New', ready: 'Ready', expired: 'Expired', collected: 'Picked up', cancelled: 'Cancelled' };

export function OrdersScreen({ orders, error, refresh, refreshProducts }) {
  const [tab, setTab] = useState('open');
  const [openId, setOpenId] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const order = orders && [...orders.open, ...orders.done].find(o => o.id === openId);
  const reload = () => Promise.all([refresh(), refreshProducts().catch(() => {})]);

  return <Pane title="Orders" error={error} loading={!orders}
    action={<Segments label="Show" options={{ open: 'Open', done: 'Finished' }} value={tab} onChange={setTab} />}>
      {orders && <Panel>
          {orders[tab].length ? <Table label="Orders" rows={orders[tab]} onOpen={o => setOpenId(o.id)} columns={[
            { label: 'Customer', cell: o => o.customerName, sub: o => `${o.number} · pickup ${formatDateTime(o.pickupAt)}` },
            { label: 'Number', wide: true, cell: o => o.number },
            { label: 'Phone', extraWide: true, wide: true, cell: o => o.customerPhone || '–' },
            { label: 'Pickup', wide: true, cell: o => formatDateTime(o.pickupAt) },
            { label: 'Items', wide: true, extraWide: true, end: true, cell: o => o.items.length },
            { label: 'Total', wide: true, end: true, cell: o => formatPrice(o.total) },
            { label: 'Status', cell: o => <Status value={o.status} /> }
          ]} /> : <p className="empty">{tab === 'open' ? 'No orders waiting' : 'No finished orders yet'}</p>}
        </Panel>}
      {order && <OrderSheet key={order.id} order={order} onClose={() => setOpenId(null)} reload={reload}
          onCollected={async done => {
          setOpenId(null);
          setReceipt(done);
          await reload();
        }} />}
      {receipt && <SaleComplete receipt={receipt} done="Done" onClose={() => setReceipt(null)} />}
    </Pane>;
}

const Status = ({ value }) => <span className={`status ${value}`}>{STATUS[value]}</span>;

function OrderSheet({ order, onClose, onCollected, reload }) {
  // One sale id per opened order, so pressing Collect again after a lost connection can't charge twice.
  const [saleId] = useState(() => crypto.randomUUID());
  const [payment, setPayment] = useState(newPayment);
  const open = ['placed', 'ready', 'expired'].includes(order.status);
  const total = Math.round(order.total * 100);

  return <SheetForm title={order.number} dismiss="Close" action={open ? 'Collect' : undefined} valid={isPaid(payment, total)} onClose={onClose}
    extra={open && <>
        <ConfirmButton label="Cancel Order" confirm="Cancel this order?" onConfirm={async () => {
        await shop.updateOrder(order.id, 'cancelled');
        await reload();
        onClose();
      }} />
        {order.status === 'placed' && <ReadyButton order={order} reload={reload} />}
      </>}
    onSubmit={async () => onCollected(await shop.recordSale({ saleId, orderId: order.id, ...toPayment(payment), total: order.total }))}>
      <div className="group">
        <p className="field"><span>Status</span><Status value={order.status} /></p>
        <p className="field"><span>Customer</span><span>{order.customerName}</span></p>
        {order.customerPhone && <p className="field"><span>Phone</span><span>{order.customerPhone}</span></p>}
        <p className="field"><span>Pickup</span><span>{formatDateTime(order.pickupAt)}</span></p>
        {open && <p className="field"><span>Held until</span><span>{formatDateTime(order.expiresAt)}</span></p>}
      </div>
      <ul className="group">
        {order.items.map(i => <li key={i.productId} className="field"><span className="grow">{i.name}<br /><small>{quantityOf(i.quantity, i.unit)} × {formatPrice(i.unitPrice)}</small></span><span>{formatPrice(i.total)}</span></li>)}
        <li className="field"><strong>Total</strong><strong>{formatPrice(order.total)}</strong></li>
      </ul>
      {open && <PaymentFields total={total} payment={payment} onChange={setPayment} />}
    </SheetForm>;
}

function ReadyButton({ order, reload }) {
  const [error, setError] = useState('');
  return <div className="confirm">
      <button type="button" className="secondary" onClick={() => shop.updateOrder(order.id, 'ready').then(reload).catch(err => setError(err.message))}>Mark Ready</button>
      {error && <p className="error" role="alert">{error}</p>}
    </div>;
}
