/** "1 box", "63 boxes", "2.5 kg": units are typed by the owner, so short ones like kg, m and pcs stay as they are. */
export function quantityOf(count, unit) {
  const one = Number(count) === 1 || !/[aeiou]/i.test(unit) || !/[a-z]{3}$/i.test(unit) || /[^s]s$/i.test(unit) || /^feet$/i.test(unit);
  if (one) return `${count} ${unit}`;
  if (/^foot$/i.test(unit)) return `${count} feet`;
  return `${count} ${unit}${/(ss|x|ch|sh)$/i.test(unit) ? 'es' : 's'}`;
}
