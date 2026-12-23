import { Icon } from './Icon.jsx';

/** Rows with columns. `columns` is [{ label, cell, sub, end, wide, extraWide }]: `end` lines numbers up on the right, `wide`
 *  leaves the column out on a phone (extraWide: on a tablet too), and `sub` on the first is what a phone shows instead.
 *  With `onOpen`, a row opens, and an arrow at its end says so. */
export function Table({ label, columns, rows, onOpen }) {
  const look = (c, i) => [i === columns.length - 1 && 'last', c.end && 'end', c.wide && 'wide', c.extraWide && 'extra-wide'].filter(Boolean).join(' ') || undefined;
  return <table className="table" aria-label={label}>
      <thead><tr>{columns.map((c, i) => <th key={c.label} scope="col" className={look(c, i)}>{c.label}</th>)}{onOpen && <td className="go" />}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.id}>
          {columns.map((c, i) => <td key={c.label} className={look(c, i)}>
              {i === 0 && onOpen ? <button type="button" onClick={() => onOpen(row)}>{c.cell(row)}</button> : c.cell(row)}
              {c.sub && <small>{c.sub(row)}</small>}
            </td>)}
          {onOpen && <td className="go"><Icon name="chevron" /></td>}
        </tr>)}</tbody>
    </table>;
}
