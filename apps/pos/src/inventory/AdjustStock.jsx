import { useState } from 'react';
import { Sheet } from '../Sheet.jsx';

const REASONS = {
  delivery: { label: 'Delivery', quantity: 'Quantity received', after: (stock, n) => stock + n },
  damage: { label: 'Damage or loss', quantity: 'Quantity to remove', after: (stock, n) => stock - n },
  recount: { label: 'Recount', quantity: 'Quantity counted', after: (_, n) => n }
};

export function AdjustStock({ product, onSave, onClose }) {
  // One id per opened form, so pressing Save again after a lost connection can't add a delivery twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState('delivery');
  const [typed, setTyped] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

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

  return <Sheet label="Adjust stock" locked={busy} onClose={onClose}>
      <form onSubmit={submit}>
        <header className="sheet-bar">
          <button type="button" className="plain" disabled={busy} onClick={onClose}>Cancel</button>
          <h1>Adjust Stock</h1>
          <button className="plain strong" disabled={!valid || busy}>{busy ? 'Saving…' : 'Save'}</button>
        </header>
        <p className="subject">{product.name}</p>
        <fieldset className="segments">
          <legend className="sr-only">Reason</legend>
          {Object.entries(REASONS).map(([key, { label }]) => <label key={key}>
              <input type="radio" name="reason" checked={reason === key} onChange={() => setReason(key)} /><span>{label}</span></label>)}
        </fieldset>
        <div className="group">
          <p className="field"><span>In stock now</span><span>{product.stock} {product.unit}</span></p>
          <label className="field"><span>{REASONS[reason].quantity}</span><input type="number" min="0" step={product.allowFraction ? '0.001' : '1'} placeholder="0" data-focus required value={typed} onChange={e => setTyped(e.target.value)} /></label>
          <p className="field"><span>New count</span>{typed !== '' && after < 0
            ? <span className="error">Only {product.stock} in stock</span>
            : <strong>{typed === '' ? '–' : `${after} ${product.unit}`}</strong>}</p>
        </div>
        <div className="group">
          <label className="field"><span>Note</span><input maxLength={200} placeholder="Optional" value={note} onChange={e => setNote(e.target.value)} /></label>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </Sheet>;
}
