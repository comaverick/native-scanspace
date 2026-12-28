/** How much `now` is above or below `before`, in whole percent, or null when there is nothing to measure against. */
export const changeFrom = (before, now) => (before > 0 ? Math.round((now - before) / before * 100) : null);

/** The low-stock list with a product's branches together, in the order the products first come. */
export function byProduct(items) {
  const goods = new Map();
  for (const item of items) goods.set(item.id, [...(goods.get(item.id) || []), item]);
  return [...goods.values()];
}
