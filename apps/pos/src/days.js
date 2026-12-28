// Days in the Philippines, as 2026-12-31.
const HOUR = 3600e3;
const dayOf = time => new Date(time + 8 * HOUR).toISOString().slice(0, 10);

export const moveDay = (day, by) => new Date(Date.parse(day) + by * 24 * HOUR).toISOString().slice(0, 10);

/** The same day `by` months on, or the last one of a shorter month. */
export function moveMonth(day, by) {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + by, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + by, Math.min(d, last))).toISOString().slice(0, 10);
}

/** The month of `day` in weeks from Sunday; null before its first day. */
export function weeksOf(day) {
  const first = `${day.slice(0, 8)}01`;
  const cells = Array(new Date(first).getUTCDay()).fill(null);
  for (let d = first; d.slice(0, 7) === day.slice(0, 7); d = moveDay(d, 1)) cells.push(d);
  return Array.from({ length: Math.ceil(cells.length / 7) }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

export const nameDay = (day, options = { month: 'short', day: 'numeric', year: 'numeric' }) => new Date(day).toLocaleDateString('en-PH', { timeZone: 'UTC', ...options });

/** A moment as short as it can be said: "Today, 5:14 PM", "Dec 26, 5:14 PM", with the year only when it is another one. */
export function when(iso, now = Date.now()) {
  const time = Date.parse(iso);
  const day = dayOf(time), today = dayOf(now);
  const said = day === today ? 'Today' : day === moveDay(today, -1) ? 'Yesterday' : day === moveDay(today, 1) ? 'Tomorrow'
    : nameDay(day, { month: 'short', day: 'numeric', ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
  // no line break inside it
  return `${said}, ${new Date(time).toLocaleTimeString('en-US', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' })}`.replace(/\s/g, '\u00a0');
}
