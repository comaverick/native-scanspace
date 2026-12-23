import { useState } from 'react';
import bench from '../../ecommerce/assets/store/multirays-hero.webp';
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
      <img className="bench" src={bench} alt="" />
      <form onSubmit={e => {
      e.preventDefault();
      if (isNew) create();
      else enter({ email, password });
    }}>
        <p className="brand"><img src="/mark.png" alt="" width="44" height="44" />Multirays</p>
        <h1>{isNew ? 'New staff' : 'Staff sign-in'}</h1>
        <div className="group">
          <label className="field"><span>Email</span><input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
          <label className="field"><span>Password</span><input type="password" autoComplete={isNew ? 'new-password' : 'current-password'} minLength={isNew ? 8 : undefined} required value={password} onChange={e => setPassword(e.target.value)} /></label>
        </div>
        {(error || problem) && <p className="error" role="alert">{error || problem}</p>}
        {done && <p className="note" role="status">{done}</p>}
        <button className="primary" disabled={busy}>{isNew ? 'Create Sign-In' : 'Sign In'}</button>
        <button type="button" className="plain" disabled={busy} onClick={() => {
        setIsNew(!isNew);
        setError('');
        setDone('');
      }}>{isNew ? 'I have a sign-in' : 'New staff'}</button>
        {isLocalShop && <section className="demo" aria-label="Practice shop">
            <p>Practice shop, saved on this computer only</p>
            {['Cashier', 'Manager', 'Owner'].map(role => <button key={role} type="button" className="secondary" disabled={busy} onClick={() => enter({ demo: role.toLowerCase() })}>{role}</button>)}
          </section>}
      </form>
    </main>;
}
