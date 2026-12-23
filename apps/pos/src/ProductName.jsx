import { splitName } from '../../../packages/shared/index.js';

/** A product's name with its size on a line of its own, so "240 pcs" never breaks in two. */
export function ProductName({ name }) {
  const { title, detail } = splitName(name);
  return <span className="product-name">{title}{detail && <small>{detail}</small>}</span>;
}
