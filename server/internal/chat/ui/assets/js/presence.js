// Presence text for people, pure. "online", "terakhir dilihat 10 menit lalu", "kemarin 21.03", "14 Des 09.12".
// Dates and times come from datefmt.js (the one place they are written); the strings from i18n keys.
import { formatDateTime, formatTime } from './datefmt.js';

// dayKey: the calendar day of a moment in a zone, as a sortable "YYYY-MM-DD".
function dayKey(sec, tz) {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', ...(tz ? { timeZone: tz } : {}) }).format(new Date(sec * 1000));
}

// lastSeenParts: which wording applies, and its values. Pure data; seenText turns it into a string.
export function lastSeenParts(sec, nowSec, { tz } = {}) {
  if (!sec || sec <= 0) return null;
  const diff = Math.max(0, nowSec - sec);
  if (diff < 60) return { key: 'chat.r7.seen_now' };
  if (diff < 3600) return { key: 'chat.r7.seen_min', n: Math.floor(diff / 60) };
  const day = dayKey(sec, tz);
  const today = dayKey(nowSec, tz);
  if (day === today) return { key: 'chat.r7.seen_today', at: 'time' };
  if (day === dayKey(nowSec - 86400, tz)) return { key: 'chat.r7.seen_yesterday', at: 'time' };
  return { key: 'chat.r7.seen_date', at: 'datetime' };
}

// seenText: the "terakhir dilihat ..." line, or '' when the person was never seen.
export function seenText(sec, nowSec, { t, lang, tz }) {
  const p = lastSeenParts(sec, nowSec, { tz });
  if (!p) return '';
  if (p.key === 'chat.r7.seen_min') return t(p.key, { n: p.n });
  if (p.at === 'time') return t(p.key, { time: formatTime(sec, lang, { tz }) });
  if (p.at === 'datetime') return t(p.key, { when: formatDateTime(sec, lang, { tz, now: new Date(nowSec * 1000) }) });
  return t(p.key);
}

// presenceLine: what a direct chat header says about the other person.
export function presenceLine(member, nowSec, opts) {
  if (!member) return { online: false, text: '' };
  if (member.online) return { online: true, text: opts.t('chat.r7.online') };
  return { online: false, text: seenText(member.lastSeenAt, nowSec, opts) };
}

// onlineCount: how many of the members are online. The viewer counts as online while looking at the
// chat, so their own entry (set when the page loaded, before its first focus report) is not trusted.
export function onlineCount(members, meId) {
  const list = members || [];
  return list.filter((m) => m.personId !== meId && m.online).length + (list.some((m) => m.personId === meId) ? 1 : 0);
}
