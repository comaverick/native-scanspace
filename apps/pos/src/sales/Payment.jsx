import { formatPrice } from '../../../../packages/shared/index.js';

/** The shop takes cash. The others are only on receipts from before 23 December 2026. */
export const PAYMENTS = { cash: 'Cash', gcash: 'GCash', card: 'Card' };

const MOST_CASH = 999999999; // a barcode scanned into the cash box is not an amount
const centavos = cash => Math.round(Number(cash) * 100);

/** Whether the `cash` typed covers `total` (in centavos). */
export const isPaid = (cash, total) => cash !== '' && centavos(cash) >= total && centavos(cash) <= MOST_CASH;

export const toCash = cash => centavos(cash) / 100;

/** The cash the customer gives, as typed, and their change. */
export function CashFields({ total, cash, onChange, disabled = false }) {
  return <div className="group">
      <label className="field"><span>Cash received</span><input type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={cash} disabled={disabled}
          onChange={e => onChange(e.target.value)} /></label>
      <p className="field"><span>Change</span><span>{total > 0 && isPaid(cash, total) ? formatPrice((centavos(cash) - total) / 100) : '–'}</span></p>
    </div>;
}
