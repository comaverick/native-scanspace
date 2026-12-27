const PHILIPPINE_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_PICKUP_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;

export function philippineFields(timestamp) {
  const local = new Date(timestamp + PHILIPPINE_OFFSET_MS).toISOString();
  return {
    date: local.slice(0, 10),
    time: local.slice(11, 16)
  };
}

export function pickupToIso(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const timestamp = new Date(`${date}T${time}:00.000+08:00`).getTime();
  if (!Number.isFinite(timestamp)) return null;
  const normalized = philippineFields(timestamp);
  return normalized.date === date && normalized.time === time ? new Date(timestamp).toISOString() : null;
}

export function pickupError(date, time, now = Date.now()) {
  if (!date || !time) return 'Choose a pickup date and time.';
  const pickupAt = pickupToIso(date, time);
  if (!pickupAt) return 'Choose a valid pickup date and time.';
  const ahead = new Date(pickupAt).getTime() - now;
  if (ahead <= 0) return 'Choose a pickup time in the future (Philippine time).';
  if (ahead > MAX_PICKUP_AHEAD_MS) return 'Choose a pickup time within the next seven days.';
  return '';
}

export function pickupBounds(now = Date.now()) {
  const firstMinute = Math.floor(now / 60000) * 60000 + 60000;
  return {
    min: philippineFields(firstMinute),
    max: philippineFields(now + MAX_PICKUP_AHEAD_MS)
  };
}

export function formatPhilippineDateLabel(dateStr, now = Date.now()) {
  const today = philippineFields(now).date;
  const tomorrow = philippineFields(now + 24 * 60 * 60 * 1000).date;
  const parsed = new Date(`${dateStr}T12:00:00.000+08:00`);
  if (!Number.isFinite(parsed.getTime())) return dateStr;
  const short = parsed.toLocaleDateString('en-PH', {
    timeZone: 'Asia/Manila',
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  });
  if (dateStr === today) return `Today · ${short}`;
  if (dateStr === tomorrow) return `Tomorrow · ${short}`;
  return short;
}

export function formatTime12h(timeStr) {
  const match = /^(\d{2}):(\d{2})$/.exec(timeStr);
  if (!match) return timeStr;
  const hour24 = Number(match[1]);
  const minute = match[2];
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 || 12;
  return `${hour12}:${minute} ${period}`;
}

export function getUpcomingPhilippineDates(now = Date.now()) {
  const dates = [];
  const seen = new Set();
  for (let day = 0; day <= 7; day++) {
    const field = philippineFields(now + day * 24 * 60 * 60 * 1000).date;
    if (!seen.has(field)) {
      seen.add(field);
      dates.push(field);
    }
  }
  return dates;
}

/** When a pickup is, in a few words: "today, 2:00 PM", "tomorrow, 9:00 AM" or "Sat, Jan 3, 2:00 PM". */
export function formatPickupTime(iso, now = Date.now()) {
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return iso;
  const { date, time } = philippineFields(at);
  const [day, short] = formatPhilippineDateLabel(date, now).split(' · ');
  return `${short ? day.toLowerCase() : day}, ${formatTime12h(time)}`;
}
