// household time math with Intl only, no libraries.

const formatters = new Map();

function formatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }));
  }
  return formatters.get(timeZone);
}

// the wall clock parts of an instant in a zone
export function localParts(ms, timeZone) {
  const out = {};
  for (const p of formatter(timeZone).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out.year,
    month: out.month,
    day: out.day,
    hour: out.hour,
    minute: out.minute,
    second: out.second,
  };
}

// how far the zone is ahead of utc at that instant, in ms
function offsetAt(ms, timeZone) {
  const p = localParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

// the utc instant of a wall clock time in a zone
export function zonedToUtc(year, month, day, hour, minute, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let ms = guess - offsetAt(guess, timeZone);
  const second = guess - offsetAt(ms, timeZone);
  if (second !== ms) ms = second;
  return ms;
}

// "YYYY-MM-DD" plus n days, calendar math only
export function addDays(year, month, day, n) {
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function parseTime(text) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (!m) return null;
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

// the next upcoming feed across enabled schedules, strictly after now
export function nextFeed(schedules, timeZone, now = Date.now()) {
  const today = localParts(now, timeZone);
  let best = null;
  for (let n = 0; n <= 2; n++) {
    const day = addDays(today.year, today.month, today.day, n);
    for (const s of schedules) {
      if (!s.enabled) continue;
      for (const t of s.times) {
        const hm = parseTime(t);
        if (!hm) continue;
        const at = zonedToUtc(day.year, day.month, day.day, hm.hour, hm.minute, timeZone);
        if (at <= now) continue;
        if (!best || at < best.at) best = { at, schedule_id: s.id, grams: s.grams };
      }
    }
  }
  if (!best) return { at: null };
  return { at: new Date(best.at).toISOString(), schedule_id: best.schedule_id, grams: best.grams };
}
