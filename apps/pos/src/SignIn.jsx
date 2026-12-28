import { useState } from 'react';
import drill from '../../ecommerce/assets/store/product-drill.webp';
import hammer from '../../ecommerce/assets/store/product-hammer.webp';
import { signIn, signUp } from './backend.js';
import { Halftone } from './Halftone.jsx';
import { Icon } from './Icon.jsx';

export function SignIn({ onSignedIn, problem }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [isNew, setIsNew] = useState(false);
  const [done, setDone] = useState('');

  async function enter() {
    setBusy(true);
    setError('');
    try {
      await signIn({ email, password });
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
      <Halftone src={isNew ? hammer : drill} />
      <p className="brand"><img src="/mark.png" alt="" width="40" height="40" />Multirays</p>
      <form onSubmit={e => {
      e.preventDefault();
      if (isNew) create();
      else enter();
    }}>
        <h1>{isNew ? 'New staff' : 'Staff sign-in'}</h1>
        <label className="entry"><input type="email" autoComplete="username" placeholder=" " required value={email} onChange={e => setEmail(e.target.value)} /><span>Email</span></label>
        <div className="entry">
          <label><input type={shown ? 'text' : 'password'} autoComplete={isNew ? 'new-password' : 'current-password'} placeholder=" " minLength={isNew ? 8 : undefined} aria-describedby={isNew ? 'password-rule' : undefined} required value={password} onChange={e => setPassword(e.target.value)} /><span>Password</span></label>
          <button type="button" className="icon-button" aria-label="Show password" aria-pressed={shown} onClick={() => setShown(!shown)}><Icon name={shown ? 'hide' : 'show'} /></button>
        </div>
        {isNew && <small id="password-rule">Use at least 8 characters for the password</small>}
        {(error || problem) && <p className="error" role="alert">{error || problem}</p>}
        {done && <p className="note" role="status">{done}</p>}
        <button className="primary" disabled={busy}>{isNew ? 'Create sign-in' : 'Sign in'}</button>
      </form>
      <p className="swap">{isNew ? 'Already have a sign-in?' : 'New on the team?'}
        <button type="button" disabled={busy} onClick={() => {
        setIsNew(!isNew);
        setError('');
        setDone('');
      }}>{isNew ? 'Sign in' : 'Create a sign-in'}</button>
      </p>
    </main>;
}
