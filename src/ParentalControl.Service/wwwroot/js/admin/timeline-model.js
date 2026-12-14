// The Aktivitas timeline as a pure model: no DOM and no imports, so a node test covers it
// (tests/web/timeline-model.test.mjs).
//
//   stackHours   the per-hour breakdown of the API -> stacked bars (top 5 parts + "Lainnya")
//   axisFor      the Y axis in minutes (one day: 0-60 with lines at 15/30/45/60; several days: scaled to the maximum)
//   shadeRange   the hours the schedule allows, as 0-24 numbers, for the shading behind the bars
//   sessionLane  sign-in / sign-out events -> spans on the 0-24 h axis (a session over midnight, one still open, lock gaps)
//   describeHour / describeSpan   the text of the tooltip and the aria-label of a bar or a span

export const TOP_PARTS = 5;
export const OTHER_KEY = '__other';
export const OTHER_COLOR = 6; // the palette slot of "Lainnya" (--viz-6)
const DAY_SECONDS = 24 * 3600;

// breakdown: [{ hour, parts: [{ key, label, minutes }] }] (hours without use may be missing).
// Returns { series, hours, max }:
//   series  the legend, biggest first: { key, label, color (1-6), minutes }
//   hours   24 entries { hour, total, parts: [{ key, label, color, minutes }] } in stacking order (bottom first = biggest)
//   max     the biggest hour total
export function stackHours(breakdown, { top = TOP_PARTS, otherLabel = 'Lainnya' } = {}) {
  const totals = new Map();
  for (const h of breakdown || []) {
    for (const p of h.parts || []) {
      const minutes = Number(p.minutes) || 0;
      if (minutes <= 0) continue;
      const prev = totals.get(p.key) || { key: p.key, label: p.label, minutes: 0 };
      prev.minutes += minutes;
      totals.set(p.key, prev);
    }
  }
  const ranked = [...totals.values()].sort((a, b) => b.minutes - a.minutes || String(a.label).localeCompare(String(b.label)));
  const kept = ranked.slice(0, top);
  const rest = ranked.slice(top);
  const color = new Map(kept.map((s, i) => [s.key, i + 1]));
  const series = kept.map((s, i) => ({ ...s, color: i + 1 }));
  if (rest.length) series.push({ key: OTHER_KEY, label: otherLabel, color: OTHER_COLOR, minutes: rest.reduce((n, s) => n + s.minutes, 0) });

  const byHour = new Map((breakdown || []).map(h => [h.hour, h]));
  let max = 0;
  const hours = Array.from({ length: 24 }, (_, hour) => {
    const parts = [];
    let other = 0;
    const slice = (byHour.get(hour)?.parts || []).filter(p => Number(p.minutes) > 0);
    for (const s of kept) {
      const found = slice.filter(p => p.key === s.key).reduce((n, p) => n + Number(p.minutes), 0);
      if (found > 0) parts.push({ key: s.key, label: s.label, color: color.get(s.key), minutes: found });
    }
    for (const p of slice) if (!color.has(p.key)) other += Number(p.minutes);
    if (other > 0) parts.push({ key: OTHER_KEY, label: otherLabel, color: OTHER_COLOR, minutes: other });
    const total = parts.reduce((n, p) => n + p.minutes, 0);
    max = Math.max(max, total);
    return { hour, total, parts };
  });
  return { series, hours, max };
}

// The scale of the Y axis. One day: 0-60 with lines at 15, 30, 45 and 60 (more only when two children used the PC in
// the same hour). Several days: the hours are summed, so the axis grows to the maximum in steps that read well.
export function axisFor({ days = 1, max = 0 }) {
  if (days <= 1) {
    const top = Math.max(60, Math.ceil(max / 15) * 15);
    return { top, ticks: Array.from({ length: top / 15 }, (_, i) => (i + 1) * 15) };
  }
  const steps = [15, 30, 60, 120, 180, 300, 600, 1200, 3000];
  const step = steps.find(s => Math.ceil(Math.max(max, 1) / s) <= 4) ?? steps[steps.length - 1];
  const top = Math.max(1, Math.ceil(max / step)) * step;
  return { top, ticks: Array.from({ length: top / step }, (_, i) => (i + 1) * step) };
}

const clock = time => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(time ?? ''));
  return m ? Number(m[1]) + Number(m[2]) / 60 : null;
};

// The allowed hours of one day as { from, to } on the 0-24 axis, from a rule { kind, off, scheduleStart, scheduleEnd }
// (schedule-model.dayRule). null: no shading (no limit set). A day with 0 minutes allows nothing: { from: 0, to: 0 }.
export function shadeRange(rule) {
  if (!rule || rule.kind === 'none') return null;
  if (rule.off) return { from: 0, to: 0 };
  const from = clock(rule.scheduleStart);
  const to = clock(rule.scheduleEnd);
  if (from === null || to === null || to <= from) return null;
  return { from: Math.max(0, from), to: Math.min(24, to) };
}

// "yyyy-MM-ddTHH:mm:ss" (or "HH:mm:ss") -> seconds since midnight of its own day.
const seconds = text => {
  const m = /(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(text ?? ''));
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0) : 0;
};

// One child's day of sign-in / sign-out events as spans on the 0-24 h axis (seconds from midnight).
//   carry     'login' when a session started before this day and is still open at 00:00 (it starts at 00:00)
//   carryLock 'session_locked' when the PC was locked at 00:00
//   events    [{ time: 'HH:mm:ss', kind: 'login' | 'logout' | 'session_locked' | 'session_unlocked' }] oldest first
//   now       the PC's clock "yyyy-MM-ddTHH:mm:ss"; isToday: a session still open ends at "now", else at 24:00
// Returns { spans: [{ start, end, open, fromPrevDay }], gaps: [{ start, end }] } (a gap is a lock inside a session).
export function sessionLane({ carry = null, carryLock = null, events = [], now = '', isToday = false }) {
  const end = isToday && now ? Math.min(DAY_SECONDS, seconds(now)) : DAY_SECONDS;
  const spans = [];
  const gaps = [];
  let openAt = carry === 'login' ? 0 : null;
  let fromPrev = carry === 'login';
  let lockedAt = carryLock === 'session_locked' && openAt !== null ? 0 : null;
  const closeLock = at => {
    if (lockedAt !== null && at > lockedAt) gaps.push({ start: lockedAt, end: at });
    lockedAt = null;
  };
  for (const e of [...events].sort((a, b) => seconds(a.time) - seconds(b.time))) {
    const at = seconds(e.time);
    if (e.kind === 'login') {
      if (openAt === null) { openAt = at; fromPrev = false; }
    } else if (e.kind === 'logout') {
      if (openAt !== null) {
        closeLock(at);
        spans.push({ start: openAt, end: at, open: false, fromPrevDay: fromPrev });
        openAt = null;
        fromPrev = false;
      }
    } else if (e.kind === 'session_locked') {
      if (openAt !== null && lockedAt === null) lockedAt = at;
    } else if (e.kind === 'session_unlocked') {
      closeLock(at);
    }
  }
  if (openAt !== null) {
    closeLock(end);
    spans.push({ start: openAt, end: Math.max(openAt, end), open: true, fromPrevDay: fromPrev });
  }
  return { spans, gaps };
}

// The place of the "now" line: 0-1 of the day, or null when the shown day is not today.
export function nowFraction(now, { isToday }) {
  if (!isToday || !now) return null;
  return Math.min(1, seconds(now) / DAY_SECONDS);
}

const pad = n => String(n).padStart(2, '0');
export const clockText = secondsOfDay => `${pad(Math.floor(secondsOfDay / 3600) % 24)}:${pad(Math.floor(secondsOfDay / 60) % 60)}`;

// Text of one hour: "09.00–10.00 · 26 mnt · Brave 19, Discord 6".
// text: { time: 'HH:mm' -> string, minutes: n -> '26 mnt', none: string for an empty hour }.
export function describeHour(hour, text) {
  const range = `${text.time(`${pad(hour.hour)}:00`)}–${text.time(`${pad((hour.hour + 1) % 24)}:00`)}`;
  if (!hour.total) return `${range} · ${text.none}`;
  const parts = hour.parts.map(p => `${p.label} ${Math.round(p.minutes)}`).join(', ');
  return `${range} · ${text.minutes(Math.round(hour.total))} · ${parts}`;
}

// Text of one span: "masuk 09.46 · keluar 09.53 · 7 mnt". An open span says it is still going; one that began the day
// before says so. text: { time, minutes, in: t => 'masuk …', out: t => 'keluar …', open: 'masih masuk', prev: 'masuk sebelum 00.00' }.
export function describeSpan(span, text) {
  const minutes = Math.max(1, Math.round((span.end - span.start) / 60));
  const start = span.fromPrevDay ? text.prev : text.in(text.time(clockText(span.start)));
  const stop = span.open ? text.open(text.time(clockText(span.end))) : text.out(text.time(clockText(span.end)));
  return `${start} · ${stop} · ${text.minutes(minutes)}`;
}
