import { useEffect, useRef } from 'react';
import { formatDateTime, formatPrice } from '../../../../packages/shared/index.js';

export function Receipt({ receipt, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    el.querySelector('[data-focus]').focus();
    return () => el.close();
  }, []);

  return <dialog ref={dialog} onCancel={onClose} aria-label="Receipt">
      <article className="receipt">
        <h2>Multirays</h2>
        <p>{receipt.branch.name}<br />{receipt.branch.address}<br />{receipt.branch.phone}</p>
        <p className="receipt-meta"><span>{receipt.receiptNo}</span><span>{formatDateTime(receipt.createdAt)}</span></p>
        <p>Cashier: {receipt.cashier}</p>
        <table>
          <tbody>
            {receipt.items.map(item => <tr key={item.productId}>
                <td>{item.name}<br />{item.quantity} {item.unit} × {formatPrice(item.unitPrice)}</td>
                <td>{formatPrice(item.total)}</td>
              </tr>)}
          </tbody>
          <tfoot>
            <tr><th>Total</th><th>{formatPrice(receipt.total)}</th></tr>
            <tr><td>Cash</td><td>{formatPrice(receipt.cash)}</td></tr>
            <tr><td>Change</td><td>{formatPrice(receipt.change)}</td></tr>
          </tfoot>
        </table>
        <p className="not-official">DEMO ONLY. This is not an official invoice.</p>
      </article>
      <div className="dialog-actions">
        <button onClick={() => window.print()}>Print</button>
        <button className="primary" data-focus onClick={onClose}>New sale</button>
      </div>
    </dialog>;
}
