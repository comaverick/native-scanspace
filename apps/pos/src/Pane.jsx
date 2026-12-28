import { Icon } from './Icon.jsx';

/** One module's page: a title, its buttons, and what it shows. */
export function Pane({ title, action, error, loading, children }) {
  return <div className="pane">
      <header className="pane-bar"><h1>{title}</h1>{action && <div className="actions">{action}</div>}</header>
      {error && <p className="error" role="alert">{error}</p>}
      {loading && !error ? <Loading /> : children}
    </div>;
}

/** The shape of a page whose answer is on its way. It shows only when that takes a moment. */
const Loading = () => <div className="panel loading" role="status" aria-label="Loading">{Array.from({ length: 6 }, (_, i) => <span key={i}><i /><i /><i /></span>)}</div>;

/** A box on a page, its title above it. */
export function Panel({ title, action, children }) {
  return <section className="section" aria-label={title}>{title && <header><h2>{title}</h2>{action}</header>}<div className="panel">{children}</div></section>;
}

/** Says that a page has nothing to show. */
export const AtRest = ({ icon, children }) => <div className="at-rest"><Icon name={icon} /><p>{children}</p></div>;

export function Segments({ label, options, value, onChange }) {
  const all = Object.entries(options);
  return <div className="segments" role="group" aria-label={label} style={{ '--of': all.length, '--at': all.findIndex(([key]) => key === String(value)) }}>
      {all.map(([key, name]) => <button key={key} type="button" aria-pressed={String(value) === key}
          onClick={() => onChange(key)}>{name}</button>)}
    </div>;
}
