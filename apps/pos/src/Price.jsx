import { formatPrice } from '../../../packages/shared/index.js';

/** A price as printed on a shelf label: large pesos, small sign and centavos. */
export function Price({ amount }) {
  const [pesos, centavos] = formatPrice(amount).slice(1).split('.');
  return <strong><sup>₱</sup>{pesos}<sup>.{centavos}</sup></strong>;
}
