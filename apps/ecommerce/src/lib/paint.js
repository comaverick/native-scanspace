const parts = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

/** From 0 for black to 1 for white. */
export function brightness(hex) {
  const [r, g, b] = parts(hex).map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** A paint so light that it needs an edge on a light page. */
export const isWhite = paint => brightness(paint) > 0.9;
