import { formatPrice } from '../../../../packages/shared/index.js';
import { Icon } from '../Icon.jsx';
import { centavos, isAmount, isPaid, likelyCash } from './cash.js';

/** The shop takes cash. The others are only on receipts from before 23 December 2026. */
export const PAYMENTS = { cash: 'Cash', gcash: 'GCash', card: 'Card' };

/** An amount to read from a distance: the centavos are smaller than the pesos. */
export function Amount({ value }) {
  const [pesos, rest] = formatPrice(value).split('.');
  return <>{pesos}<small>.{rest}</small></>;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'erase'];

/** The cash the customer gives, as typed, and their change. `keypad` adds keys to tap. `form` is the id of the form these
 *  belong to, when they are not inside it. */
export function CashFields({ total, cash, onChange, disabled = false, keypad = false, form }) {
  const type = text => isAmount(text) && onChange(text);
  const given = centavos(cash) || 0;
  const isShort = given > 0 && given < total;
  return <div className="cash">
      <label className="received"><span>Cash received</span><input type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" value={cash} disabled={disabled} form={form}
          onChange={e => type(e.target.value)} /></label>
      {total > 0 && <div className="quick" role="group" aria-label="Quick amounts">
          {likelyCash(total).map((amount, i) => <button key={amount} type="button" className="secondary" disabled={disabled} aria-pressed={cash !== '' && centavos(cash) === amount}
              onClick={() => onChange(String(amount / 100))}>{i ? formatPrice(amount / 100).replace('.00', '') : 'Exact'}</button>)}
        </div>}
      <p className={isShort ? 'cash-back short' : 'cash-back'}><span>{isShort ? 'Still to pay' : 'Change'}</span><strong>{isShort ? formatPrice((total - given) / 100) : total > 0 && isPaid(cash, total) ? formatPrice((given - total) / 100) : '–'}</strong></p>
      {keypad && <div className="keypad" role="group" aria-label="Number pad">
          {KEYS.map(key => <button key={key} type="button" disabled={disabled} aria-label={key === 'erase' ? 'Erase' : undefined}
              onClick={() => type(key === 'erase' ? cash.slice(0, -1) : cash + key)}>{key === 'erase' ? <Icon name="erase" /> : key}</button>)}
        </div>}
    </div>;
}
