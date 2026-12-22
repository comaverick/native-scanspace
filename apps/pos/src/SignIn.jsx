import { useState } from 'react';
import { isLocalShop, signIn, signUp } from './backend.js';

export function SignIn({ onSignedIn, problem }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [isNew, setIsNew] = useState(false);
  const [done, setDone] = useState('');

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

  async function create() {
    setBusy(true);
    setError('');
    try {
      setDone(await signUp({ email, password }));
      setIsNew(false);
      setPassword('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return <main className="sign-in">
      <form onSubmit={e => {
      e.preventDefault();
      if (isNew) create();
      else enter({ email, password });
    }}>
        <img src="/mark.png" alt="" width="60" height="60" />
        <h1>Multirays</h1>
        <div className="group">
          <label className="field"><span>Email</span><input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
          <label className="field"><span>Password</span><input type="password" autoComplete={isNew ? 'new-password' : 'current-password'} minLength={isNew ? 8 : undefined} required value={password} onChange={e => setPassword(e.target.value)} /></label>
        </div>
        {(error || problem) && <p className="error" role="alert">{error || problem}</p>}
        {done && <p className="note center" role="status">{done}</p>}
        <button className="filled" disabled={busy}>{isNew ? 'Create Sign-In' : 'Sign In'}</button>
        <button type="button" className="plain" disabled={busy} onClick={() => {
        setIsNew(!isNew);
        setError('');
        setDone('');
      }}>{isNew ? 'I have a sign-in' : 'New staff'}</button>
        {isLocalShop && <section className="demo" aria-label="Practice shop">
            <button type="button" className="tinted" disabled={busy} onClick={() => enter({ demo: 'cashier' })}>Demo cashier</button>
            <button type="button" className="tinted" disabled={busy} onClick={() => enter({ demo: 'manager' })}>Demo manager</button>
            <button type="button" className="tinted" disabled={busy} onClick={() => enter({ demo: 'owner' })}>Demo owner</button>
            <p>Practice shop, saved on this computer only.</p>
          </section>}
      </form>
    </main>;
}
