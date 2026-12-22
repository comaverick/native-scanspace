import { useEffect, useRef, useState } from 'react';

const REASONS = {
  delivery: { label: 'Delivery', quantity: 'How many arrived', after: (stock, n) => stock + n },
  damage: { label: 'Damaged or lost', quantity: 'How many to remove', after: (stock, n) => stock - n },
  recount: { label: 'Recount', quantity: 'How many you counted', after: (_, n) => n }
};

export function AdjustStock({ product, onSave, onClose }) {
  const dialog = useRef(null);
  // One id per opened form, so pressing Save again after a lost connection can't add a delivery twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState('delivery');
  const [typed, setTyped] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    el.querySelector('[data-focus]').focus();
    return () => el.close();
  }, []);

  const quantity = Number(typed);
  const after = Math.round(REASONS[reason].after(product.stock, quantity) * 1000) / 1000;
  const valid = typed !== '' && (quantity > 0 || (reason === 'recount' && quantity === 0)) && after >= 0;

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSave({ requestId, reason, quantity, note });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return <dialog ref={dialog} onCancel={e => busy ? e.preventDefault() : onClose()} aria-label="Adjust stock">
      <form onSubmit={submit}>
        <h2>Adjust stock</h2>
        <p>{product.name}<br /><span className="muted">{product.stock} {product.unit} in stock now</span></p>
        <fieldset>
          <legend>Reason</legend>
          {Object.entries(REASONS).map(([key, { label }]) => <label key={key} className="choice">
              <input type="radio" name="reason" checked={reason === key} onChange={() => setReason(key)} />{label}</label>)}
        </fieldset>
        <label>{REASONS[reason].quantity}<input type="number" min="0" step={product.allowFraction ? '0.001' : '1'} data-focus required value={typed} onChange={e => setTyped(e.target.value)} /></label>
        <label>Note (optional)<input maxLength={200} value={note} onChange={e => setNote(e.target.value)} /></label>
        <p className={typed !== '' && after < 0 ? 'error' : ''}>{typed === '' ? ' ' : after < 0 ? `Only ${product.stock} in stock.` : `New count: ${after}`}</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!valid || busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </dialog>;
}
