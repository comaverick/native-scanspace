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

  return <main className="sign-in">
      <form onSubmit={e => {
      e.preventDefault();
      enter({ email, password });
    }}>
        <img src="/mark.png" alt="" width="60" height="60" />
        <h1>Multirays POS</h1>
        <div className="group">
          <label className="field"><span>Email</span><input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
          <label className="field"><span>Password</span><input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>
        </div>
        {(error || problem) && <p className="error" role="alert">{error || problem}</p>}
        <button className="filled" disabled={busy}>Sign In</button>
        {isLocalShop && <section className="demo" aria-label="Practice shop">
            <button type="button" className="tinted" disabled={busy} onClick={() => enter({ demo: 'cashier' })}>Demo cashier</button>
            <button type="button" className="tinted" disabled={busy} onClick={() => enter({ demo: 'manager' })}>Demo manager</button>
            <p>Practice shop, saved on this computer only.</p>
          </section>}
      </form>
    </main>;
}
