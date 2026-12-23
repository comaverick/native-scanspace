import { formatPrice } from '../../../../packages/shared/index.js';
import { Segments } from '../Pane.jsx';

export const PAYMENTS = { cash: 'Cash', gcash: 'GCash', card: 'Card' };
export const newPayment = () => ({ method: 'cash', cash: '', reference: '' });

const MOST_CASH = 999999999; // a barcode scanned into the cash box is not an amount
const centavos = payment => Math.round(Number(payment.cash) * 100);

/** Whether `payment` covers `total` (in centavos). */
export const isPaid = (payment, total) => payment.method === 'cash'
  ? payment.cash !== '' && centavos(payment) >= total && centavos(payment) <= MOST_CASH
  : payment.reference.replace(/\s/g, '').length >= 4;

export const toPayment = payment => payment.method === 'cash'
  ? { payment: 'cash', cash: centavos(payment) / 100 }
  : { payment: payment.method, reference: payment.reference };

/** How the customer pays. GCash and card are paid on their own device; the reference number shows the money came in. */
export function PaymentFields({ total, payment, onChange, disabled = false }) {
  const set = change => onChange({ ...payment, ...change });
  return <>
      <Segments label="Payment" options={PAYMENTS} value={payment.method} onChange={method => disabled || set({ method, reference: '' })} />
      <div className="group">
        {payment.method === 'cash' ? <>
            <label className="field"><span>Cash received</span><input type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={payment.cash} disabled={disabled}
                onChange={e => set({ cash: e.target.value })} /></label>
            <p className="field"><span>Change</span><span>{total > 0 && isPaid(payment, total) ? formatPrice((centavos(payment) - total) / 100) : '–'}</span></p>
          </> : <label className="field"><span>{PAYMENTS[payment.method]} reference no.</span><input maxLength={40} autoComplete="off" placeholder="Required" value={payment.reference} disabled={disabled}
              onChange={e => set({ reference: e.target.value })}
              // A scanner ends with Enter: a barcode that lands here must not finish the sale.
              onKeyDown={e => e.key === 'Enter' && e.preventDefault()} /></label>}
      </div>
    </>;
}
