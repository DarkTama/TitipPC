// Weekly schedule draft. Pure: imports nothing and never mutates its input.
//
// draft = { base: { dailyMinutes, scheduleStart, scheduleEnd },
//           days: [{ dayOfWeek, isCustom, dailyMinutes, scheduleStart, scheduleEnd }] }
// days keep the server's Monday-first order. A day that is not custom always mirrors base.
// dailyMinutes is NaN while its field is blank; times are "HH:mm" or "".

const MAX_MINUTES = 1440;
const PRESETS = {
  school: { days: [1, 2, 3, 4, 5], values: { dailyMinutes: 90, scheduleStart: '15:00', scheduleEnd: '20:00' } },
  weekend: { days: [6, 0], values: { dailyMinutes: 240, scheduleStart: '08:00', scheduleEnd: '22:00' } }
};

const values = ({ dailyMinutes, scheduleStart, scheduleEnd }) => ({ dailyMinutes, scheduleStart, scheduleEnd });

function mapDays(draft, fn) {
  return { base: draft.base, days: draft.days.map(fn) };
}

export function fromResponse(data) {
  return {
    base: {
      dailyMinutes: data.baseDailyMinutes,
      scheduleStart: data.baseScheduleStart,
      scheduleEnd: data.baseScheduleEnd
    },
    days: data.days.map(d => ({ dayOfWeek: d.dayOfWeek, isCustom: !!d.isCustom, ...values(d) }))
  };
}

export function setBase(draft, patch) {
  const base = { ...draft.base, ...patch };
  return { base, days: draft.days.map(d => d.isCustom ? d : { ...d, ...base }) };
}

export function setDay(draft, dayOfWeek, patch) {
  return mapDays(draft, d => d.dayOfWeek === dayOfWeek ? { ...d, ...patch } : d);
}

export function setCustom(draft, dayOfWeek, on) {
  return setDay(draft, dayOfWeek, on ? { isCustom: true } : { isCustom: false, ...draft.base });
}

export function stepMinutes(draft, dayOfWeek, delta) {
  return mapDays(draft, d => {
    if (d.dayOfWeek !== dayOfWeek) return d;
    const from = Number.isFinite(d.dailyMinutes) ? d.dailyMinutes : 0;
    return { ...d, dailyMinutes: Math.min(MAX_MINUTES, Math.max(1, Math.round(from + delta))) };
  });
}

export function applyPreset(draft, name) {
  if (name === 'reset') return mapDays(draft, d => ({ ...d, isCustom: false, ...draft.base }));
  const preset = PRESETS[name];
  if (!preset) return draft;
  return mapDays(draft, d => preset.days.includes(d.dayOfWeek) ? { ...d, isCustom: true, ...preset.values } : d);
}

function problem({ dailyMinutes, scheduleStart, scheduleEnd }) {
  if (!Number.isInteger(dailyMinutes) || dailyMinutes < 1 || dailyMinutes > MAX_MINUTES) return 'minutes';
  if (!scheduleStart || !scheduleEnd || scheduleStart >= scheduleEnd) return 'window';
  return null;
}

// The server silently skips an invalid custom day, so this must catch every one.
export function validate(draft) {
  const baseKind = problem(draft.base);
  if (baseKind) return { kind: baseKind, dayOfWeek: null };
  for (const day of draft.days) {
    const kind = day.isCustom && problem(day);
    if (kind) return { kind, dayOfWeek: day.dayOfWeek };
  }
  return null;
}

export function isDirty(a, b) {
  const key = d => JSON.stringify([values(d.base), d.days.map(x => [x.dayOfWeek, x.isCustom, values(x)])]);
  return key(a) !== key(b);
}

// ── Dated schedule: exceptions, presets and overlaps ──
// Dates are "yyyy-MM-dd", times "HH:mm". A schedule is the GET /api/admin/schedule answer.

const utc = iso => new Date(`${iso}T00:00:00Z`);

export function addDays(iso, count) {
  const date = utc(iso);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

export const weekdayOf = iso => utc(iso).getUTCDay();

// The exceptions a schedule answer carries: the ones of a requested date range (from/to) and the upcoming ones.
const exceptionsOf = schedule => [...(schedule.exceptions || []), ...(schedule.upcomingExceptions || [])];

// What applies on a date: its exception, else that weekday (which already falls back to the standard).
export function effectiveFor(schedule, iso) {
  const exception = exceptionsOf(schedule).find(e => e.date === iso);
  const source = exception || schedule.days.find(d => d.dayOfWeek === weekdayOf(iso));
  return { ...values(source), exceptionId: exception ? exception.id : null };
}

const toClock = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

// "Today until end": the allowance is raised so the child can really use the PC until then.
// totalAllowed is today's server total; its difference from the limit is the extra (or taken) time.
export function untilPreset(day, { usedMinutes, totalAllowed }, now, end) {
  if (!end || end <= now || end <= day.scheduleStart) return null;
  const bonus = totalAllowed - day.dailyMinutes;
  const from = Math.max(toClock(now), toClock(day.scheduleStart));
  const needed = usedMinutes + (toClock(end) - from) - bonus;
  return {
    dailyMinutes: Math.min(MAX_MINUTES, Math.max(1, day.dailyMinutes, needed)),
    scheduleStart: day.scheduleStart,
    scheduleEnd: end
  };
}

// A day off gets the Saturday schedule.
export function holidayValues(schedule) {
  const saturday = schedule.days.find(d => d.dayOfWeek === 6);
  return values(saturday && (schedule.hasLimit || saturday.isCustom) ? saturday : PRESETS.weekend.values);
}

// Where a day's window meets another child's window on the same weekday.
export function overlaps(day, siblings) {
  if (!day.scheduleStart || !day.scheduleEnd) return [];
  return siblings.flatMap(({ username, days }) => {
    const other = days.find(d => d.dayOfWeek === day.dayOfWeek);
    if (!other) return [];
    const start = day.scheduleStart > other.scheduleStart ? day.scheduleStart : other.scheduleStart;
    const end = day.scheduleEnd < other.scheduleEnd ? day.scheduleEnd : other.scheduleEnd;
    return start < end ? [{ username, start, end }] : [];
  });
}

// Consecutive dates with the same values become one range. The list is sorted by date.
export function groupExceptions(list) {
  const groups = [];
  for (const exception of list) {
    const last = groups[groups.length - 1];
    if (last && addDays(last.to, 1) === exception.date
      && JSON.stringify(values(last)) === JSON.stringify(values(exception))) {
      last.to = exception.date;
      last.ids.push(exception.id);
    } else {
      groups.push({ from: exception.date, to: exception.date, ...values(exception), ids: [exception.id] });
    }
  }
  return groups;
}

export function toPayload(userId, draft) {
  return {
    userId,
    baseDailyMinutes: draft.base.dailyMinutes,
    baseScheduleStart: draft.base.scheduleStart,
    baseScheduleEnd: draft.base.scheduleEnd,
    days: draft.days.map(d => ({ ...d }))
  };
}

// ── Month calendar ──
// monthGrid(year, month, today): the weeks of a month, Monday first, with the days of the neighbouring months
// that fill the first and last week. month is 1-12. At most 6 weeks (42 days), the range the schedule endpoint serves.
export function monthGrid(year, month, today = '') {
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  const lead = (weekdayOf(first) + 6) % 7; // Monday = 0
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const weeks = Math.ceil((lead + length) / 7);
  const start = addDays(first, -lead);
  const monthKey = first.slice(0, 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => {
    const date = addDays(start, i);
    return {
      date, day: Number(date.slice(8)), weekday: weekdayOf(date),
      inMonth: date.slice(0, 7) === monthKey, isToday: date === today, isPast: !!today && date < today
    };
  });
  return {
    year, month, from: days[0].date, to: days[days.length - 1].date,
    weeks: Array.from({ length: weeks }, (_, w) => days.slice(w * 7, w * 7 + 7))
  };
}

// The month that is `delta` months from { year, month }.
export function shiftMonth({ year, month }, delta) {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

// The rule on a date, from the same source as the week list (effectiveFor): its exception, else the weekday.
//   kind: 'exception' | 'custom' (a weekday of its own) | 'standard' | 'none' (no limit is set at all)
//   off: the day has 0 minutes (no PC at all)
export function dayRule(schedule, iso) {
  const day = effectiveFor(schedule, iso);
  const custom = schedule.days.find(d => d.dayOfWeek === weekdayOf(iso))?.isCustom;
  const limited = schedule.hasLimit || schedule.days.some(d => d.isCustom);
  let kind = 'standard';
  if (day.exceptionId !== null) kind = 'exception';
  else if (custom) kind = 'custom';
  else if (!limited) kind = 'none';
  return { date: iso, ...day, kind, off: kind !== 'none' && Number(day.dailyMinutes) === 0 };
}

// "08" for 08:00, "08:30" otherwise (the cell has little room); `format` writes the odd ones in the language's style.
export function shortClock(time, format = x => x) {
  return /:00$/.test(time) ? time.slice(0, 2) : format(time);
}

// The cells of a month with their rule, and the bands of holiday ranges (two or more days in a row with the same
// values, like groupExceptions). A band is cut at the end of a week; `bandStart` / `bandEnd` mark where it begins
// and ends inside a row, so the CSS can draw one continuous strip.
export function monthCells(grid, schedule) {
  const inGrid = schedule && schedule.days ? exceptionsOf(schedule).filter(e => e.date >= grid.from && e.date <= grid.to) : [];
  const unique = [...new Map(inGrid.map(e => [e.date, e])).values()].sort((a, b) => a.date.localeCompare(b.date));
  const band = new Map(); // date -> index of its range
  groupExceptions(unique).filter(g => g.ids.length > 1).forEach((g, index) => {
    for (let i = 0; i < g.ids.length; i++) band.set(addDays(g.from, i), index);
  });
  return grid.weeks.map(week => week.map((cell, i) => {
    const mine = band.get(cell.date);
    const same = other => other !== undefined && band.get(other.date) === mine;
    return {
      ...cell, rule: schedule && schedule.days ? dayRule(schedule, cell.date) : null,
      band: mine !== undefined, bandStart: mine !== undefined && !(i > 0 && same(week[i - 1])),
      bandEnd: mine !== undefined && !(i < 6 && same(week[i + 1]))
    };
  }));
}
