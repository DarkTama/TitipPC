// The one place dates and times are written for people (chat app, family screens, VPS pages).
// Dates:  weekday + day + month, e.g. "Sen, 14 Des"; the year only when it is not the current year.
// Times:  24-hour, in the language's own style (id "15.00", en "15:00").
// Never a raw ISO string. Pure: no DOM, so node tests load it.
// This file exists three times (chat, family, web assets); web_test.go fails when the copies differ.

function locale(lang) {
  return lang === 'en' ? 'en-GB' : 'id-ID';
}

function toDate(v) {
  if (v instanceof Date) return v;
  if (typeof v === 'number') return new Date(v * 1000); // unix seconds
  return new Date(NaN);
}

// formatDay: v = Date | unix seconds | "YYYY-MM-DD" (a calendar day, with no time zone).
export function formatDay(v, lang, { now = new Date(), tz } = {}) {
  let d;
  let zone = tz;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    d = new Date(v + 'T12:00:00Z');
    zone = 'UTC';
  } else {
    d = toDate(v);
  }
  if (Number.isNaN(d.getTime())) return '';
  const opts = { weekday: 'short', day: 'numeric', month: 'short', ...(zone ? { timeZone: zone } : {}) };
  const nowYear = new Intl.DateTimeFormat('en', { year: 'numeric', ...(tz ? { timeZone: tz } : {}) }).format(now);
  const year = new Intl.DateTimeFormat('en', { year: 'numeric', ...(zone ? { timeZone: zone } : {}) }).format(d);
  if (year !== nowYear) opts.year = 'numeric';
  return new Intl.DateTimeFormat(locale(lang), opts).format(d).replace(/\./g, '').replace(/\s+/g, ' ');
}

// formatTime: v = Date | unix seconds.
export function formatTime(v, lang, { tz } = {}) {
  const d = toDate(v);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(locale(lang), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(tz ? { timeZone: tz } : {}) }).format(d);
}

// formatHM: "15:00" (a clock time stored as text) in the language's style.
export function formatHM(hm, lang) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || ''));
  if (!m) return String(hm || '');
  return formatTime(new Date(2000, 0, 1, Number(m[1]), Number(m[2])), lang);
}

// formatDateTime: day and time together, "Sen, 14 Des 15.00".
export function formatDateTime(v, lang, opts = {}) {
  const day = formatDay(v, lang, opts);
  const time = formatTime(v, lang, opts);
  return day && time ? day + ' ' + time : day || time;
}
