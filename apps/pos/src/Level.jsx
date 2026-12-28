/** How full a product's shelf is. The notch is where it counts as low, so a short bar left of it says: order more. */
export function Level({ available, lowStockAt }) {
  const full = Math.max(lowStockAt * 4, 1);
  const low = available <= lowStockAt;
  return <span className={`level${low ? ' low' : ''}`} aria-hidden="true"><i style={{ width: `${Math.min(100, Math.max(0, available) / full * 100)}%` }} /></span>;
}
