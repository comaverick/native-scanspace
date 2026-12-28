import { useState } from 'react';
import fasteners from '../../ecommerce/assets/store/product-fasteners.webp';
import tile from './pictures/tile.webp';
import drill from './pictures/tools-drill.webp';
import hammer from './pictures/tools-hammer.webp';
import paint from './pictures/tools-paint.webp';
import wood from './pictures/wood.webp';
import { signIn, signUp } from './backend.js';
import { Icon } from './Icon.jsx';

// What the shop sells, in the columns of the wall: tools, floors and its own paint colors. `size` is the share of the column.
const WALL = [
  [{ grain: tile, color: '#c5c7c2', size: 3 }, { tool: drill, color: '#d9b09a', size: 6 }, { paint: 'Mist Blue', color: '#b3c0c7', size: 3 }],
  [{ paint: 'Warm Sand', color: '#e5d3a4', size: 2 }, { grain: wood, color: '#765641', size: 4 }, { tool: hammer, color: '#a0afa4', size: 5 }, { tool: fasteners, color: '#e9e9ec', size: 4 }],
  [{ tool: paint, color: '#53665b', size: 5 }, { paint: 'Terracotta Clay', color: '#d9b09a', size: 3 }, { grain: wood, color: '#d1bb95', size: 4 }]
];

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
      <div className="wall" aria-hidden="true">
        {WALL.map((column, i) => <div key={i}>
            {column.map(({ tool, grain, paint: name, color, size }, j) => <span key={j} className={tool ? 'tool' : grain ? 'floor' : 'paint'}
                style={{ flexGrow: size, backgroundColor: color, backgroundImage: grain && `url(${grain})` }}>{tool ? <img src={tool} alt="" /> : name}</span>)}
          </div>)}
      </div>
      <section className="door">
        <p className="brand"><img src="/mark.png" alt="" width="40" height="40" />Multirays</p>
        <form onSubmit={e => {
        e.preventDefault();
        if (isNew) create();
        else enter();
      }}>
          <h1>{isNew ? 'New staff' : 'Staff sign-in'}</h1>
          <div className="entries">
            <label><span>Email</span><input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
            <div>
              <label><span>Password</span><input type={shown ? 'text' : 'password'} autoComplete={isNew ? 'new-password' : 'current-password'} minLength={isNew ? 8 : undefined} aria-describedby={isNew ? 'password-rule' : undefined} required value={password} onChange={e => setPassword(e.target.value)} /></label>
              <button type="button" className="icon-button" aria-label="Show password" aria-pressed={shown} onClick={() => setShown(!shown)}><Icon name={shown ? 'hide' : 'show'} /></button>
            </div>
          </div>
          {isNew && <small id="password-rule">Use at least 8 characters for the password</small>}
          {(error || problem) && <p className="error" role="alert">{error || problem}</p>}
          {done && <p className="note" role="status">{done}</p>}
          <button className="primary" disabled={busy}>{isNew ? 'Create sign-in' : 'Sign in'}</button>
        </form>
        <p className="swap">{isNew ? 'Already have a sign-in?' : 'New on the team?'}
          <button type="button" className="secondary" disabled={busy} onClick={() => {
          setIsNew(!isNew);
          setError('');
          setDone('');
        }}>{isNew ? 'Sign in' : 'Create a sign-in'}</button>
        </p>
      </section>
    </main>;
}
