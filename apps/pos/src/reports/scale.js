/** Round amounts for the side of a chart, from 0 to at least `most`: 0, 2,000, 4,000. */
export function scaleFor(most) {
  if (!(most > 0)) return [0, 1000];
  const rough = most / 3;
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map(n => n * size).find(n => n >= rough * (1 - 1e-9));
  return Array.from({ length: Math.ceil(most / step - 1e-9) + 1 }, (_, i) => Math.round(i * step * 1000) / 1000);
}
