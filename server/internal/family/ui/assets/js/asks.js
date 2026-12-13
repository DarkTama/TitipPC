// Child asks: the payload for each ask kind, the client id that makes a retry safe,
// and the mapping from a server error code to a message. Pure, so node tests load it.

import { isTime, timeToMinutes } from './cards.js';
import { weekRows } from './timeleft.js';

export const ASK_KINDS = Object.freeze(['extra_time', 'schedule', 'day_off', 'turn']);
export const MAX_ASK_MINUTES = 480;
export const MAX_ASK_REASON = 200;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// newClientId makes the 128-bit id the server uses to de-duplicate an ask or a message.
// cryptoObj defaults to the browser's crypto; tests pass a fake.
export function newClientId(cryptoObj = globalThis.crypto) {
  const bytes = new Uint8Array(16);
  cryptoObj.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// buildAsk checks the form for one ask kind and returns { ok: true, body } or
// { ok: false, key } with the i18n key of the first problem.
// The PC still applies its own rules (daily limit, pending rule, disabled days).
export function buildAsk(kind, form = {}, clientId) {
  if (!ASK_KINDS.includes(kind)) return { ok: false, key: 'error.bad_kind' };
  if (typeof clientId !== 'string' || clientId.length < 16 || clientId.length > 64) {
    return { ok: false, key: 'error.bad_client_id' };
  }
  const reason = String(form.reason ?? '').trim();
  if (reason.length > MAX_ASK_REASON) return { ok: false, key: 'fam.err.reasonLong' };

  const body = { clientId, kind };
  if (reason) body.reason = reason;

  if (kind === 'extra_time') {
    const m = Number(form.minutes);
    if (!Number.isInteger(m) || m < 1 || m > MAX_ASK_MINUTES) return { ok: false, key: 'fam.err.minutesRange' };
    body.minutes = m;
    return { ok: true, body };
  }
  if (kind === 'schedule') {
    if (!isDate(form.targetDate)) return { ok: false, key: 'fam.err.date' };
    const m = Number(form.minutes);
    if (!Number.isInteger(m) || m < 1 || m > MAX_ASK_MINUTES) return { ok: false, key: 'fam.err.minutesRange' };
    if (!isTime(form.start) || !isTime(form.end) || timeToMinutes(form.start) >= timeToMinutes(form.end)) {
      return { ok: false, key: 'fam.err.timeWindow' };
    }
    if (m > timeToMinutes(form.end) - timeToMinutes(form.start)) {
      return { ok: false, key: 'fam.r6.errFit', vars: { minutes: m } };
    }
    body.targetDate = form.targetDate;
    body.minutes = m;
    body.start = form.start;
    body.end = form.end;
    return { ok: true, body };
  }
  if (kind === 'day_off') {
    if (!isDate(form.targetDate)) return { ok: false, key: 'fam.err.date' };
    body.targetDate = form.targetDate;
    return { ok: true, body };
  }
  // turn: nothing else to send
  return { ok: true, body };
}

// ---- the one "ask to change the schedule" flow ---------------------------------------------

export const MIN_SCHEDULE_MINUTES = 15;
export const MINUTES_STEP = 15;

// Menu entries of the Waktu tab, in order. "Minta ubah jadwal" covers both day_off and schedule on the wire.
// A PC session is the child using the PC right now: no turn (they are the one on it) and no extra
// time (the widget on the PC has that button).
export function askMenuFor(me) {
  const pc = isPcSessionMe(me);
  return pc ? ['schedule'] : ['schedule', 'extra_time', 'turn'];
}

export function isPcSessionMe(me) {
  return Boolean(me && (me.method === 'pc_session' || me.pcSession === true));
}

// stepMinutes moves the minutes field by one step and keeps it inside 15..480.
// A value that is not a number counts as the lower bound.
export function stepMinutes(value, delta) {
  const n = Number(value);
  const base = Number.isFinite(n) && String(value).trim() !== '' ? Math.round(n) : MIN_SCHEDULE_MINUTES;
  return Math.min(MAX_ASK_MINUTES, Math.max(MIN_SCHEDULE_MINUTES, base + delta));
}

// scheduleErrors checks the "Atur jam" fields. Each problem is { key, vars } or null:
//   minutes: not a whole number in 15..480, or more than the window can hold
//   window:  a start that is not before the end
export function scheduleErrors({ minutes, start, end } = {}) {
  const out = { minutes: null, window: null };
  const m = Number(minutes);
  const okMinutes = String(minutes ?? '').trim() !== '' && Number.isInteger(m);
  if (!okMinutes || m < MIN_SCHEDULE_MINUTES || m > MAX_ASK_MINUTES) {
    out.minutes = { key: 'fam.r6.errMinutes', vars: { min: MIN_SCHEDULE_MINUTES, max: MAX_ASK_MINUTES } };
  }
  const hasWindow = isTime(start) && isTime(end);
  if (!hasWindow || timeToMinutes(start) >= timeToMinutes(end)) {
    out.window = { key: 'fam.err.timeWindow' };
  } else if (!out.minutes && m > timeToMinutes(end) - timeToMinutes(start)) {
    out.minutes = { key: 'fam.r6.errFit', vars: { minutes: m } };
  }
  return out;
}

// scheduleDefaults prefills "Atur jam" with the plan of the chosen day. A day with no PC has no plan to
// copy, so it starts from one hour inside the day-off window (or 15.00–20.00 without a template).
export function scheduleDefaults(day, template) {
  const minutes = Number(day && day.minutes) || 0;
  if (minutes > 0 && isTime(day.start) && isTime(day.end)) {
    return { minutes: Math.min(MAX_ASK_MINUTES, Math.max(MIN_SCHEDULE_MINUTES, minutes)), start: day.start, end: day.end };
  }
  const start = template && isTime(template.start) ? template.start : '15:00';
  const end = template && isTime(template.end) ? template.end : '20:00';
  const room = Math.max(MIN_SCHEDULE_MINUTES, timeToMinutes(end) - timeToMinutes(start));
  return { minutes: Math.min(60, room), start, end };
}

// changeSummary: the one line above Kirim, e.g. "90 menit → 150 menit · 15.00–20.00 → 14.00–20.00".
// tr(key, vars) is the i18n function and fmt(hhmm) the clock formatter, passed in so this stays pure.
export function changeSummary(day, next, tr, fmt) {
  const was = Number(day && day.minutes) || 0;
  if (was <= 0) {
    return tr('fam.r6.sumFromOff', { minutes: next.minutes, start: fmt(next.start), end: fmt(next.end) });
  }
  return tr('fam.r6.sumChange', {
    from: was, to: next.minutes,
    fromStart: fmt(day.start), fromEnd: fmt(day.end), toStart: fmt(next.start), toEnd: fmt(next.end),
  });
}

// sameAsPlan: nothing to ask when the fields still equal the day's plan.
export function sameAsPlan(day, next) {
  return Number(day && day.minutes) === Number(next.minutes) && day.start === next.start && day.end === next.end;
}

// pickableDays: today and the next six days, each with its plan, from the child's week.
export function pickableDays(week, todayDate) {
  return weekRows(week, todayDate).filter((d) => d.date >= todayDate).slice(0, 7);
}

// Error codes the server and the PC send. Anything else shows the generic line.
const KNOWN_CODES = Object.freeze([
  'bad_request', 'bad_body', 'bad_kind', 'bad_client_id', 'bad_child', 'bad_action', 'bad_minutes',
  'bad_text', 'bad_time', 'bad_pin', 'forbidden', 'not_found', 'unknown_child', 'not_signed_in',
  'pc_offline', 'pc_timeout', 'pc_error', 'bad_gateway', 'server', 'card_queued', 'already_resolved',
  'turn.pc_off', 'turn.not_for_pc', 'unsupported_card_kind', 'unsupported_card',
  'request.pending', 'request.limit_reached', 'request.disabled', 'request.minutes_extension',
  'request.minutes_schedule', 'request.bad_date', 'request.not_allowed',
  'vps.offline', 'locked', 'bad_person', 'bad_quiet_hours', 'bad_retention_months', 'bad_admin_name',
]);

// errorKey maps a server code ("request.pending") to "error.request_pending".
// Unknown codes map to "error.generic"; the raw code is never shown.
export function errorKey(code) {
  const c = String(code ?? '');
  if (!KNOWN_CODES.includes(c)) return 'error.generic';
  return 'error.' + c.replace(/\./g, '_');
}

// queuedAnswer is true when the VPS took an ask into the offline queue (PC was off).
export function queuedAnswer(resp) {
  return Boolean(resp && resp.queued === true);
}

// directConvId finds the child's chat with the admin, where an ask's pending card sits.
// 0 when the chat list has none yet.
export function directConvId(convs) {
  // A child also has private chats with the other children; the one that counts has the admin as a participant.
  const c = (convs || []).find((x) => x && x.kind === 'direct' && (x.members || []).some((m) => m.role === 'admin' && m.mode === 'participant'));
  return c ? c.id : 0;
}

// makeAskSender is the outbox sender for kind 'ask'. The outbox item carries the form in
// `payload`; its own clientId becomes the ask's clientId, so a retry after a lost answer
// is the same ask. Throws what the shell's wrapSend understands: { network: true } holds
// the line, anything else is final for that item.
export function makeAskSender(api) {
  return async (item) => {
    const res = await api.ask({ ...item.payload, clientId: item.clientId });
    if (res.ok) return { ask: res.body };
    if (res.status === 0) throw { network: true, code: 'network' };
    throw { status: res.status, code: res.body && res.body.code };
  };
}

// famSettingsPayload checks the admin's chat switch and day-off template before they go to the
// PC (through the VPS). The PC and the VPS check again.
export function famSettingsPayload({ chatEnabled, minutes, start, end, adminName } = {}) {
  let name;
  if (adminName !== undefined) {
    name = String(adminName).trim();
    if (name.length < 1 || [...name].length > 40 || [...name].some((c) => c.charCodeAt(0) < 32 || (c.charCodeAt(0) > 126 && c.charCodeAt(0) < 160))) return { ok: false, key: 'fam.err.adminName' };
  }
  const m = Number(minutes);
  if (!Number.isInteger(m) || m < 1 || m > MAX_ASK_MINUTES) return { ok: false, key: 'fam.err.minutesRange' };
  if (!isTime(start) || !isTime(end) || timeToMinutes(start) >= timeToMinutes(end)) {
    return { ok: false, key: 'fam.err.timeWindow' };
  }
  const body = { chatEnabled: Boolean(chatEnabled), dayoffTemplate: { minutes: m, start, end } };
  if (name !== undefined) body.adminName = name;
  return { ok: true, body };
}

// Keys the family UI needs for the codes above; the i18n parity test checks them.
export const ERROR_KEYS = Object.freeze(
  [...KNOWN_CODES.map((c) => 'error.' + c.replace(/\./g, '_')), 'error.generic'],
);
