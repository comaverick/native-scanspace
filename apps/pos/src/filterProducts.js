/** Products whose name, SKU or brand holds every typed word. */
export function filterProducts(products, search) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return products.filter(p => {
    const text = `${p.name} ${p.sku} ${p.brand}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
}
