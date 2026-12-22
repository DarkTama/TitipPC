// The date and time formatter without any import (so node can test it); datetime.js binds it to the active
// language. Everything goes through Intl.DateTimeFormat (id-ID or en-US):
//   date: weekday + day + month ("Sen, 14 Des"), with the year only when it is not the current year
//   time: 24 hour, in the language's own style ("15.00" in id, "15:00" in en)
// Raw ISO strings never reach the screen; input that cannot be read is returned unchanged.

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HH_MM = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;

const localeOf = lang => (lang === 'en' ? 'en-US' : 'id-ID');

// Formatters are cached per language and shape.
const cache = new Map();
function fmt(lang, options) {
  const key = localeOf(lang) + JSON.stringify(options);
  let f = cache.get(key);
  if (!f) { f = new Intl.DateTimeFormat(localeOf(lang), options); cache.set(key, f); }
  return f;
}

const sameYear = date => date.getFullYear() === new Date().getFullYear();

// A Date, or a "yyyy-MM-dd" string read as a local date; null when it is neither.
function toDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const m = ISO_DATE.exec(String(value ?? ''));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

export function formatDate(value, lang) {
  const date = toDate(value);
  if (!date) return String(value ?? '');
  const options = { weekday: 'short', day: 'numeric', month: 'short' };
  if (!sameYear(date)) options.year = 'numeric';
  return fmt(lang, options).format(date);
}

// "Desember 2026" / "December 2026": the title of a month calendar. Input: { year, month 1-12 } or a date.
export function formatMonth(value, lang) {
  const date = value && typeof value.month === 'number' ? new Date(value.year, value.month - 1, 1) : toDate(value);
  if (!date) return String(value ?? '');
  return fmt(lang, { month: 'long', year: 'numeric' }).format(date);
}

// Weekday name of a date ('short': "Sen" / "Mon"; 'long': "Senin" / "Monday").
export function formatWeekday(value, lang, style = 'short') {
  const date = toDate(value);
  if (!date) return String(value ?? '');
  return fmt(lang, { weekday: style }).format(date);
}

// A Date, "HH:mm" (the service's own clock strings) or a number of milliseconds.
export function formatTime(value, lang) {
  let date = value;
  if (typeof value === 'string') {
    const m = HH_MM.exec(value);
    if (!m) return value;
    date = new Date(2000, 0, 1, Number(m[1]), Number(m[2]));
  } else if (typeof value === 'number') {
    date = new Date(value);
  }
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return String(value ?? '');
  return fmt(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}

// Date and time: today and earlier days alike show the date, so a time is never ambiguous.
export function formatDateTime(date, lang) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return String(date ?? '');
  return `${formatDate(date, lang)}, ${formatTime(date, lang)}`;
}
