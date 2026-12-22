/** The one product a scanned barcode or typed SKU stands for, if any. */
export function findByCode(products, code) {
  const wanted = code.replace(/\s/g, '').toLowerCase();
  return wanted ? products.find(p => p.barcode?.toLowerCase() === wanted) || products.find(p => p.sku.toLowerCase() === wanted) : undefined;
}

/** Products whose name, SKU, brand or barcode holds every typed word. */
export function filterProducts(products, search) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return products.filter(p => {
    const text = `${p.name} ${p.sku} ${p.brand} ${p.barcode}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
}
