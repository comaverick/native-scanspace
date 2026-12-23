/** Rows with columns. `columns` is [{ label, cell, sub, end, wide, extraWide }]: `end` lines numbers up on the right, `wide`
 *  leaves the column out on a phone (extraWide: on a tablet too), and `sub` on the first is what a phone shows instead.
 *  With `onOpen`, a row opens. */
export function Table({ label, columns, rows, onOpen }) {
  const look = c => [c.end && 'end', c.wide && 'wide', c.extraWide && 'extra-wide'].filter(Boolean).join(' ') || undefined;
  return <table className="table" aria-label={label}>
      <thead><tr>{columns.map(c => <th key={c.label} scope="col" className={look(c)}>{c.label}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.id}>
          {columns.map((c, i) => <td key={c.label} className={look(c)}>
              {i === 0 && onOpen ? <button type="button" onClick={() => onOpen(row)}>{c.cell(row)}</button> : c.cell(row)}
              {c.sub && <small>{c.sub(row)}</small>}
            </td>)}
        </tr>)}</tbody>
    </table>;
}
