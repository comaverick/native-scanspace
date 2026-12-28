import { useState } from 'react';
import drill from './pictures/tools-drill.webp';
import hammer from './pictures/tools-hammer.webp';
import paint from './pictures/tools-paint.webp';
import { isLocalShop, signIn, signUp } from './backend.js';
import { Icon } from './Icon.jsx';

export function SignIn({ onSignedIn, problem }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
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
      <p className="brand"><img src="/mark.png" alt="" width="36" height="36" />Multirays</p>
      <form onSubmit={e => {
      e.preventDefault();
      if (isNew) create();
      else enter({ email, password });
    }}>
        <h1>{isNew ? 'New staff' : 'Staff sign-in'}</h1>
        <label className="entry"><span>Email</span><input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
        <div className="entry">
          <label htmlFor="password">Password</label>
          <input id="password" type={shown ? 'text' : 'password'} autoComplete={isNew ? 'new-password' : 'current-password'} minLength={isNew ? 8 : undefined} aria-describedby={isNew ? 'password-rule' : undefined} required value={password} onChange={e => setPassword(e.target.value)} />
          <button type="button" className="icon-button" aria-label="Show password" aria-pressed={shown} onClick={() => setShown(!shown)}><Icon name={shown ? 'hide' : 'show'} /></button>
          {isNew && <small id="password-rule">At least 8 characters</small>}
        </div>
        {(error || problem) && <p className="error" role="alert">{error || problem}</p>}
        {done && <p className="note" role="status">{done}</p>}
        <button className="primary" disabled={busy}>{isNew ? 'Create sign-in' : 'Sign in'}</button>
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
      <div className="scene">
        <img className="paint" src={paint} alt="" />
        <img className="drill" src={drill} alt="" />
        <img className="hammer" src={hammer} alt="" />
      </div>
    </main>;
}
