/** Lower case, without accents, and with numbers written one way: "60 × 60 cm" is "60x60cm" and "4 L" is "4l". */
function plain(text) {
  return String(text ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/×/g, 'x')
    .replace(/(\d)\s*x\s*(?=\d)/g, '$1x')
    .replace(/(\d)[\s-]+(?=(?:l|ml|v|w|a|ah|nm|mm|cm|m|m2|kg|g|oz|pcs|pc)\b)/g, '$1')
    .replace(/[^a-z0-9.]+/g, ' ')
    .trim();
}

/** "drills" also finds a drill, "brushes" a brush. */
function forms(word) {
  if (word.length > 4 && /(?:s|x|z|ch|sh)es$/.test(word)) return [word, word.slice(0, -2)];
  return word.length > 3 && /[^s]s$/.test(word) ? [word, word.slice(0, -1)] : [word];
}

// One or two letters have to start a word: "l" is in nearly every text.
const holds = (text, word) => forms(word).some(form => form.length > 2 ? text.includes(form) : ` ${text}`.includes(` ${form}`));

/** The products in which every word of the search stands somewhere, in any order; those with all of them in the name come first. */
export function searchProducts(products, query) {
  const words = plain(query).split(' ').filter(Boolean);
  if (!words.length) return products;
  const inName = [];
  const elsewhere = [];
  for (const product of products) {
    const name = plain(product.name);
    if (words.every(word => holds(name, word))) inName.push(product);
    else if (words.every(word => holds(`${name} ${plain(`${product.category} ${product.brand} ${product.sku} ${product.description}`)}`, word))) elsewhere.push(product);
  }
  return [...inName, ...elsewhere];
}
