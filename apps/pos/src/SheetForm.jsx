import { useState } from 'react';
import { Sheet } from './Sheet.jsx';

/** A sheet with Cancel, a title and one main button. Stays open, with the message, when `onSubmit` fails. */
export function SheetForm({ title, action, dismiss = 'Cancel', valid = true, onSubmit, onClose, children }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (busy || !valid) return;
    setBusy(true);
    setError('');
    try {
      await onSubmit();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return <Sheet label={title} locked={busy} onClose={onClose}>
      <form onSubmit={submit}>
        <header className="sheet-bar">
          <button type="button" className="plain" data-focus disabled={busy} onClick={onClose}>{action ? dismiss : 'Close'}</button>
          <h1>{title}</h1>
          {action ? <button className="plain strong" disabled={!valid || busy}>{busy ? 'Saving…' : action}</button> : <span />}
        </header>
        {children}
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </Sheet>;
}

/** Asks once more before doing something that can't be undone. */
export function ConfirmButton({ label, confirm, onConfirm }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <div className="confirm">
      <button type="button" className={`tinted${asking ? ' destructive' : ''}`} disabled={busy} onBlur={() => setAsking(false)} onClick={async () => {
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
