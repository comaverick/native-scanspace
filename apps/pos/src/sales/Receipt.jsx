import { formatDateTime, formatPrice } from '../../../../packages/shared/index.js';
import { Sheet } from '../Sheet.jsx';

export function Receipt({ receipt, onClose }) {
  return <Sheet label="Sale complete" onClose={onClose}>
      <header className="sheet-bar">
        <button className="plain" onClick={() => window.print()}>Print</button>
        <h1>Sale Complete</h1>
        <button className="plain strong" data-focus onClick={onClose}>New Sale</button>
      </header>
      <p className="change-due"><span>Change</span><strong>{formatPrice(receipt.change)}</strong></p>
      <article className="receipt">
        <h2>Multirays</h2>
        <p>{receipt.branch.name}<br />{receipt.branch.address}<br />{receipt.branch.phone}</p>
        <p className="receipt-meta"><span>{receipt.receiptNo}</span><span>{formatDateTime(receipt.createdAt)}</span></p>
        <table>
          <tbody>
            {receipt.items.map(item => <tr key={item.productId}>
                <td>{item.name}<br /><small>{item.quantity} {item.unit} × {formatPrice(item.unitPrice)}</small></td>
                <td>{formatPrice(item.total)}</td>
              </tr>)}
          </tbody>
          <tfoot>
            <tr><th>Total</th><th>{formatPrice(receipt.total)}</th></tr>
            <tr><td>Cash</td><td>{formatPrice(receipt.cash)}</td></tr>
            <tr><td>Change</td><td>{formatPrice(receipt.change)}</td></tr>
          </tfoot>
        </table>
        <p>Cashier: {receipt.cashier}</p>
        <p className="not-official">Demo only. This is not an official invoice.</p>
      </article>
    </Sheet>;
}
