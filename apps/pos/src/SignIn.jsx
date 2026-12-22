import { useState } from 'react';
import { isLocalShop, signIn } from './backend.js';

export function SignIn({ onSignedIn, problem }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function enter(credentials) {
    setBusy(true);
    setError('');
    try {
      await signIn(credentials);
      await onSignedIn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="sign-in">
      <form className="card" onSubmit={e => {
      e.preventDefault();
      enter({ email, password });
    }}>
        <img src="/mark.png" alt="" width="64" height="64" />
        <h1>Multirays POS</h1>
        <label>Email<input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
        <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>
        {(error || problem) && <p className="error" role="alert">{error || problem}</p>}
        <button className="primary" disabled={busy}>Sign in</button>
        {isLocalShop && <div className="demo">
            <p>Demo shop on this computer. Sales here are practice only.</p>
            <button type="button" disabled={busy} onClick={() => enter({ demo: 'cashier' })}>Demo cashier</button>
            <button type="button" disabled={busy} onClick={() => enter({ demo: 'manager' })}>Demo manager</button>
          </div>}
      </form>
    </div>;
}
