/** One module's screen: a title, its buttons, and whatever it lists. */
export function Pane({ title, action, error, loading, children }) {
  return <div className="pane narrow">
      <header className="pane-bar"><h1>{title}</h1>{action}</header>
      {error && <p className="error" role="alert">{error}</p>}
      {loading && !error ? <p className="empty">Loading…</p> : children}
    </div>;
}

export function Group({ title, children }) {
  return <section aria-label={title}><h2 className="group-title">{title}</h2><ul className="group">{children}</ul></section>;
}

export function Segments({ label, options, value, onChange }) {
  return <div className="segments" role="group" aria-label={label}>
      {Object.entries(options).map(([key, name]) => <button key={key} type="button" aria-pressed={value === key}
          onClick={() => onChange(key)}>{name}</button>)}
    </div>;
}
