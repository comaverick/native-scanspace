import { useEffect, useRef } from 'react';
import { formatDateTime, formatPrice } from '../../../../packages/shared/index.js';
import { quantityOf } from '../quantity.js';
import { PAYMENTS } from './Payment.jsx';
import { getSettings } from '../settings.js';
import { Icon } from '../Icon.jsx';
import { Sheet } from '../Sheet.jsx';

export function Receipt({ receipt }) {
  return <article className="receipt paper">
      <h2>Multirays</h2>
      <p>{receipt.branch.name}<br />{receipt.branch.address}<br />{receipt.branch.phone}</p>
      <p className="receipt-meta"><span>{receipt.receiptNo}</span><span>{formatDateTime(receipt.createdAt)}</span></p>
      <table>
        <tbody>
          {receipt.items.map(item => <tr key={item.productId}>
              <td>{item.name}<br /><small>{quantityOf(item.quantity, item.unit)} × {formatPrice(item.unitPrice)}{item.returned > 0 && `, ${item.returned} returned`}</small></td>
              <td>{formatPrice(item.total)}</td>
            </tr>)}
        </tbody>
        <tfoot>
          <tr><th>Total</th><th>{formatPrice(receipt.total)}</th></tr>
          {receipt.payment === 'cash' ? <>
              <tr><td>Cash</td><td>{formatPrice(receipt.cash)}</td></tr>
              <tr><td>Change</td><td>{formatPrice(receipt.change)}</td></tr>
            </> : <tr><td>{PAYMENTS[receipt.payment]}</td><td>Ref. {receipt.reference}</td></tr>}
          {receipt.refunded > 0 && <tr><th>Refunded</th><th>{formatPrice(receipt.refunded)}</th></tr>}
        </tfoot>
      </table>
      <p>Cashier: {receipt.cashier}{receipt.order && <><br />Reservation: {receipt.order}</>}</p>
      <p className="not-official">Demo only. This is not an official invoice.</p>
    </article>;
}

export function SaleComplete({ receipt, done, onClose }) {
  const printed = useRef(false);
  useEffect(() => {
    if (printed.current || !getSettings().autoPrint) return;
    printed.current = true;
    window.print();
  }, []);
  return <Sheet title="Sale complete" slim onClose={onClose} footer={<>
      <button className="secondary" onClick={() => window.print()}>Print</button>
      <button className="primary" data-focus onClick={onClose}>{done}</button>
    </>}>
      <p className="change-due"><span className="done"><Icon name="check" /></span><span>{receipt.payment === 'cash' ? 'Change' : `Paid with ${PAYMENTS[receipt.payment]}`}</span><strong>{formatPrice(receipt.payment === 'cash' ? receipt.change : receipt.total)}</strong></p>
      <Receipt receipt={receipt} />
    </Sheet>;
}
