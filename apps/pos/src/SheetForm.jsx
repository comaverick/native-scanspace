import { useState } from 'react';
import { Sheet } from './Sheet.jsx';

/** A dialog with one main button, and `extra` buttons across from it. Stays open, with the message, when `onSubmit` fails. */
export function SheetForm({ title, action, dismiss = 'Cancel', extra, valid = true, onSubmit, onClose, children }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (busy || !valid || !action) return;
    setBusy(true);
    setError('');
    try {
      await onSubmit();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return <Sheet title={title} locked={busy} onClose={onClose} onSubmit={submit} footer={<>
      {extra && <div className="extra">{extra}</div>}
      <button type="button" className="secondary" disabled={busy} onClick={onClose}>{action ? dismiss : 'Close'}</button>
      {action && <button className="primary" disabled={!valid || busy}>{busy ? 'Saving…' : action}</button>}
    </>}>
      {children}
      {error && <p className="error" role="alert">{error}</p>}
    </Sheet>;
}

/** Asks once more before doing something that can't be undone. */
export function ConfirmButton({ label, confirm, onConfirm }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <div className="confirm">
      <button type="button" className={`secondary${asking ? ' danger' : ''}`} disabled={busy} onBlur={() => setAsking(false)} onClick={async () => {
      if (!asking) return setAsking(true);
      setBusy(true);
      setError('');
      try {
        await onConfirm();
      } catch (err) {
        setError(err.message);
        setAsking(false);
        setBusy(false);
      }
    }}>{asking ? confirm : label}</button>
      {error && <p className="error" role="alert">{error}</p>}
    </div>;
}
