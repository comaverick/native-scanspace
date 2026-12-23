import counter from '../../ecommerce/assets/store/multirays-hero.webp';

/** One module's page: a title, its buttons, and what it shows. */
export function Pane({ title, action, error, loading, children }) {
  return <div className="pane">
      <header className="pane-bar"><h1>{title}</h1>{action && <div className="actions">{action}</div>}</header>
      {error && <p className="error" role="alert">{error}</p>}
      {loading && !error ? <p className="empty">Loading…</p> : children}
    </div>;
}

/** A box on a page, its title above it. */
export function Panel({ title, action, children }) {
  return <section className="section" aria-label={title}>{title && <header><h2>{title}</h2>{action}</header>}<div className="panel">{children}</div></section>;
}

/** Says that a page has nothing to show. */
export const AtRest = ({ children }) => <div className="at-rest"><p>{children}</p><img src={counter} alt="" /></div>;

export function Segments({ label, options, value, onChange }) {
  return <div className="segments" role="group" aria-label={label}>
      {Object.entries(options).map(([key, name]) => <button key={key} type="button" aria-pressed={value === key}
          onClick={() => onChange(key)}>{name}</button>)}
    </div>;
}
