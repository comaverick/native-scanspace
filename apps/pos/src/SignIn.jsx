import { useEffect, useState } from 'react';
import drill from '../../ecommerce/assets/store/product-drill.webp';
import hammer from '../../ecommerce/assets/store/product-hammer.webp';
import { listBranches, signIn, signUp } from './backend.js';
import { Halftone } from './Halftone.jsx';
import { Icon } from './Icon.jsx';
import { Segments } from './Pane.jsx';

const inManila = options => new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', ...options });
const TIME = inManila({ hour: 'numeric', minute: '2-digit' });
const DAY = inManila({ weekday: 'long', month: 'long', day: 'numeric' });

/** This computer's clock, in Philippine time. */
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <p className="clock"><strong>{TIME.format(now)}</strong><small>{DAY.format(now)}</small></p>;
}

/** Each branch and its phone number. Without a connection there is nothing here. */
function Branches() {
  const [branches, setBranches] = useState([]);
  useEffect(() => { listBranches().then(setBranches, () => {}); }, []);
  return <ul className="call" aria-label="Branches">
      {branches.map(b => <li key={b.id}><strong>{b.name}</strong><small>{b.phone}</small></li>)}
    </ul>;
}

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

  const type = change => e => {
    change(e.target.value);
    setError('');
  };
  const turn = next => {
    setIsNew(next);
    setError('');
    setDone('');
  };
  const isWrong = error ? true : undefined;

  return <main className="sign-in">
      <header><p className="brand"><img src="/mark.png" alt="" width="40" height="40" />Multirays</p><Clock /></header>
      <form onSubmit={e => {
      e.preventDefault();
      if (isNew) create();
      else enter();
      }}>
        <h1>{isNew ? 'New sign-in' : 'Staff sign-in'}</h1>
        <p className="about">{isNew ? 'The owner adds you to a branch after this' : 'Selling, orders and stock for every branch'}</p>
        <Segments label="What to do" options={{ in: 'Sign in', new: 'New staff' }} value={isNew ? 'new' : 'in'} onChange={next => !busy && turn(next === 'new')} />
        <label className="entry"><input type="email" autoComplete="username" placeholder=" " required aria-invalid={isWrong} value={email} onChange={type(setEmail)} /><span>Email</span><Icon name="email" /></label>
        <div className="entry">
          <label><input type={shown ? 'text' : 'password'} autoComplete={isNew ? 'new-password' : 'current-password'} placeholder=" " minLength={isNew ? 8 : undefined} aria-invalid={isWrong} aria-describedby={isNew ? 'password-rule' : undefined} required value={password} onChange={type(setPassword)} /><span>Password</span><Icon name="password" /></label>
          <button type="button" className="icon-button" aria-label="Show password" aria-pressed={shown} onClick={() => setShown(!shown)}><Icon name={shown ? 'hide' : 'show'} /></button>
        </div>
        {isNew && <small id="password-rule">At least 8 characters</small>}
        {(error || problem) && <p className="error" role="alert">{error || problem}</p>}
        {done && <p className="note" role="status">{done}</p>}
        <button className="primary" disabled={busy}>{busy ? 'One moment' : isNew ? 'Create sign-in' : 'Sign in'}<Icon name="forward" /></button>
      </form>
      <Halftone src={isNew ? hammer : drill} />
      <Branches />
    </main>;
}
