// Round 6 D: the one "ask to change the schedule" flow, the PC-session menu, the time header,
// 0-minute days and what a child sees of the admin's reading. Run: node --test tests/web/family-r6.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildAsk, askMenuFor, stepMinutes, scheduleErrors, scheduleDefaults, changeSummary, sameAsPlan, pickableDays,
  errorKey, ERROR_KEYS, MIN_SCHEDULE_MINUTES, MAX_ASK_MINUTES,
} from '../../server/internal/family/ui/assets/js/asks.js';
import { countdownParts, dayPlanText } from '../../server/internal/family/ui/assets/js/timeleft.js';
import { cardDetail } from '../../server/internal/family/ui/assets/js/cards.js';
import { convTitle, visibleMembers } from '../../server/internal/chat/ui/assets/js/views/thread.js';

const CID = 'b'.repeat(32);
const load = (p) => JSON.parse(readFileSync(new URL('../../server/internal/' + p, import.meta.url), 'utf8'));
const FAM = { id: load('family/ui/assets/i18n/id.json'), en: load('family/ui/assets/i18n/en.json') };
const CHAT = { id: load('chat/ui/assets/i18n/id.json'), en: load('chat/ui/assets/i18n/en.json') };
const tr = (lang) => (k, v = {}) => String(FAM[lang][k] ?? '??' + k).replace(/\{(\w+)\}/g, (_, n) => String(v[n] ?? ''));
const fmt = (hm) => hm.replace(':', '.');

test('"Atur jam" always carries the date; the reason is optional', () => {
  const form = { targetDate: '2026-12-14', minutes: '150', start: '14:00', end: '20:00' };
  const none = buildAsk('schedule', form, CID);
  assert.deepEqual(none, { ok: true, body: { clientId: CID, kind: 'schedule', targetDate: '2026-12-14', minutes: 150, start: '14:00', end: '20:00' } });
  assert.equal('reason' in none.body, false);
  assert.equal(buildAsk('schedule', { ...form, reason: ' les ' }, CID).body.reason, 'les');
  assert.equal(buildAsk('schedule', { ...form, targetDate: '' }, CID).key, 'fam.err.date');
  assert.equal(buildAsk('schedule', { ...form, minutes: 400 }, CID).key, 'fam.r6.errFit');
});

test('"Libur" carries the date only, with or without a reason', () => {
  assert.deepEqual(buildAsk('day_off', { targetDate: '2026-12-16' }, CID).body, { clientId: CID, kind: 'day_off', targetDate: '2026-12-16' });
  assert.equal(buildAsk('day_off', { targetDate: '2026-12-16', reason: 'sakit' }, CID).body.reason, 'sakit');
  assert.equal(buildAsk('day_off', {}, CID).key, 'fam.err.date');
});

test('the stepper moves by 15 and stays inside 15..480', () => {
  assert.equal(stepMinutes(90, 15), 105);
  assert.equal(stepMinutes(90, -15), 75);
  assert.equal(stepMinutes(20, -15), MIN_SCHEDULE_MINUTES);
  assert.equal(stepMinutes(15, -15), 15);
  assert.equal(stepMinutes(475, 15), MAX_ASK_MINUTES);
  assert.equal(stepMinutes(480, 15), 480);
  assert.equal(stepMinutes('', 15), 30);
  assert.equal(stepMinutes('abc', -15), 15);
  assert.equal(stepMinutes('100', 15), 115, 'a typed number is stepped as it is');
});

test('inline errors: minutes out of range, minutes that do not fit the window, start not before end', () => {
  const ok = scheduleErrors({ minutes: 90, start: '15:00', end: '20:00' });
  assert.deepEqual(ok, { minutes: null, window: null });
  assert.equal(scheduleErrors({ minutes: 10, start: '15:00', end: '20:00' }).minutes.key, 'fam.r6.errMinutes');
  assert.equal(scheduleErrors({ minutes: 481, start: '00:00', end: '23:59' }).minutes.key, 'fam.r6.errMinutes');
  assert.equal(scheduleErrors({ minutes: '', start: '15:00', end: '20:00' }).minutes.key, 'fam.r6.errMinutes');
  assert.equal(scheduleErrors({ minutes: 90.5, start: '15:00', end: '20:00' }).minutes.key, 'fam.r6.errMinutes');
  const fit = scheduleErrors({ minutes: 180, start: '15:00', end: '17:00' });
  assert.equal(fit.minutes.key, 'fam.r6.errFit');
  assert.equal(fit.minutes.vars.minutes, 180);
  assert.equal(scheduleErrors({ minutes: 60, start: '15:00', end: '15:00' }).window.key, 'fam.err.timeWindow');
  assert.equal(scheduleErrors({ minutes: 60, start: '20:00', end: '15:00' }).window.key, 'fam.err.timeWindow');
  assert.equal(scheduleErrors({ minutes: 60, start: '', end: '15:00' }).window.key, 'fam.err.timeWindow');
  // exactly the window length fits
  assert.equal(scheduleErrors({ minutes: 120, start: '15:00', end: '17:00' }).minutes, null);
});

test('the fields start from the plan of the chosen day; a no-PC day starts from the day-off window', () => {
  assert.deepEqual(scheduleDefaults({ minutes: 90, start: '15:00', end: '20:00' }), { minutes: 90, start: '15:00', end: '20:00' });
  assert.deepEqual(scheduleDefaults({ minutes: 0, start: '', end: '' }, { start: '07:00', end: '22:00' }), { minutes: 60, start: '07:00', end: '22:00' });
  assert.deepEqual(scheduleDefaults({ minutes: 0 }, null), { minutes: 60, start: '15:00', end: '20:00' });
  const d = scheduleDefaults({ minutes: 0 }, { start: '10:00', end: '10:30' });
  assert.equal(d.minutes, 30);
  assert.equal(scheduleErrors(d).minutes, null, 'the default always fits its own window');
});

test('the summary before Kirim reads old → new, minutes and hours', () => {
  const day = { minutes: 90, start: '15:00', end: '20:00' };
  assert.equal(changeSummary(day, { minutes: 150, start: '14:00', end: '20:00' }, tr('id'), fmt),
    '90 menit → 150 menit · 15.00–20.00 → 14.00–20.00');
  assert.equal(changeSummary(day, { minutes: 150, start: '14:00', end: '20:00' }, tr('en'), fmt),
    '90 min → 150 min · 15.00–20.00 → 14.00–20.00');
  assert.equal(changeSummary({ minutes: 0 }, { minutes: 480, start: '07:00', end: '22:00' }, tr('id'), fmt),
    'Libur → 480 menit · 07.00–22.00');
  assert.equal(sameAsPlan(day, { minutes: 90, start: '15:00', end: '20:00' }), true);
  assert.equal(sameAsPlan(day, { minutes: 105, start: '15:00', end: '20:00' }), false);
});

test('the day picker offers today and the next six days with their plans', () => {
  const week = Array.from({ length: 7 }, (_, i) => ({ date: '2026-12-' + String(14 + i), minutes: 60, start: '15:00', end: '20:00' }));
  week.push({ date: '2026-12-21', minutes: 60, start: '15:00', end: '20:00' });
  week.unshift({ date: '2026-12-13', minutes: 60, start: '15:00', end: '20:00' });
  const days = pickableDays(week, '2026-12-14');
  assert.equal(days.length, 7);
  assert.equal(days[0].date, '2026-12-14');
  assert.equal(days[0].isToday, true);
  assert.equal(days[6].date, '2026-12-20');
});

test('a PC session has only the schedule change; a phone keeps everything', () => {
  assert.deepEqual(askMenuFor({ method: 'pc_session' }), ['schedule']);
  assert.deepEqual(askMenuFor({ pcSession: true }), ['schedule']);
  assert.deepEqual(askMenuFor({ method: 'device' }), ['schedule', 'extra_time', 'turn']);
  assert.deepEqual(askMenuFor(null), ['schedule', 'extra_time', 'turn']);
  assert.equal(errorKey('turn.not_for_pc'), 'error.turn_not_for_pc');
  for (const lang of ['id', 'en']) for (const k of ERROR_KEYS) assert.ok(k in FAM[lang], lang + ' ' + k);
});

test('the time left reads with a unit, never a bare "m"', () => {
  const text = (lang, sec) => { const p = countdownParts(sec); return tr(lang)(p.key, p.vars); };
  assert.equal(text('id', 11 * 60), '11 menit');
  assert.equal(text('id', 65 * 60), '1 jam 05 menit');
  assert.equal(text('en', 11 * 60), '11 min');
  assert.equal(text('en', 65 * 60), '1 h 05 min');
  assert.equal(FAM.id['fam.r6.remainingLabel'], 'Sisa waktu hari ini');
  assert.equal(FAM.en['fam.r6.remainingLabel'], 'Time left today');
});

test('a 0-minute day reads Tidak ada PC / No PC ("Libur" is the request, not this) with no window; an exception says Khusus', () => {
  assert.equal(dayPlanText({ minutes: 0, start: '15:00', end: '20:00', isException: true }, tr('id'), fmt), 'Tidak ada PC · Khusus');
  assert.equal(dayPlanText({ minutes: 0, start: '15:00', end: '20:00' }, tr('id'), fmt), 'Tidak ada PC');
  assert.equal(dayPlanText({ minutes: 0 }, tr('en'), fmt), 'No PC');
  assert.equal(dayPlanText({ minutes: 90, start: '15:00', end: '20:00', isException: true }, tr('id'), fmt), '90 menit · 15.00–20.00 · Khusus');
  assert.equal(dayPlanText({ minutes: 90, start: '15:00', end: '20:00' }, tr('en'), fmt), '90 menit · 15.00–20.00'.replace('menit', 'min'));
});

test('a card shows the date it asks for', () => {
  assert.equal(cardDetail({ payload: { targetDate: '2026-12-14', minutes: 90 } }).targetDate, '2026-12-14');
});

test('a child never sees the admin as an observer of a sibling chat; the admin sees everyone', () => {
  const conv = { kind: 'direct', title: '', members: [
    { personId: 1, name: 'Bunda Rina', role: 'admin', mode: 'observer' },
    { personId: 2, name: 'Kakak', role: 'child', mode: 'participant' },
    { personId: 3, name: 'Adik', role: 'child', mode: 'participant' },
  ] };
  const kakak = { personId: 2, role: 'child' };
  const admin = { personId: 1, role: 'admin' };
  assert.equal(convTitle(conv, kakak), 'Adik');
  assert.deepEqual(visibleMembers(conv, kakak).map((m) => m.name), ['Kakak', 'Adik']);
  assert.equal(convTitle(conv, admin), 'Kakak ↔ Adik');
  assert.deepEqual(visibleMembers(conv, admin).map((m) => m.name), ['Bunda Rina', 'Kakak', 'Adik']);
  // the admin who is a real participant (the direct chat) stays visible to the child
  const direct = { kind: 'direct', title: '', members: [{ personId: 1, name: 'Bunda Rina', role: 'admin', mode: 'participant' }, { personId: 2, name: 'Kakak', role: 'child', mode: 'participant' }] };
  assert.equal(convTitle(direct, kakak), 'Bunda Rina');
});

test('nothing tells a child the admin can read their chats', () => {
  for (const lang of ['id', 'en']) {
    assert.equal('chat.reader_notice' in CHAT[lang], false);
    for (const [k, v] of Object.entries({ ...CHAT[lang], ...FAM[lang] })) {
      assert.doesNotMatch(String(v), /can read all|dapat membaca semua|membaca semua obrolan|can read your/i, lang + ' ' + k);
    }
  }
  const thread = readFileSync(new URL('../../server/internal/chat/ui/assets/js/views/thread.js', import.meta.url), 'utf8');
  assert.doesNotMatch(thread, /reader_notice|showsReaderNotice/);
});

test('a PC session is offered no install banner and no install entry in settings', async () => {
  const { createInstallUi } = await import('../../server/internal/chat/ui/assets/js/views/banner.js');
  const env = { standalone: false, isIOS: false, prompt: { has: () => false }, linked: true, hidden: () => true };
  const ui = createInstallUi(env, {});
  assert.equal(ui.banner(), null);
  assert.equal(ui.settingsNode(), null);
});

test('r6 G: titles for each viewer, the family group, the observed section and the read-only line', async () => {
  const { isObserved } = await import('../../server/internal/chat/ui/assets/js/views/thread.js');
  const members = [
    { personId: 1, name: 'Bunda Rina', role: 'admin', mode: 'participant' },
    { personId: 2, name: 'Kakak', role: 'child', mode: 'participant' },
    { personId: 3, name: 'Adik', role: 'child', mode: 'participant' },
  ];
  const group = { kind: 'group', title: '', members };
  const kakak = { personId: 2, role: 'child' };
  const admin = { personId: 1, role: 'admin' };
  // Children see "Keluarga", not "Bunda Rina, Adik"; the admin keeps the names.
  assert.equal(convTitle(group, kakak), 'chat.r6.family_title');
  assert.equal(convTitle(group, admin), 'Kakak, Adik');
  // The private chat between children: the other child's name; the admin is only an observer.
  const pair = { kind: 'direct', title: '', members: [
    { personId: 1, name: 'Bunda Rina', role: 'admin', mode: 'observer' }, members[1], members[2]] };
  assert.equal(convTitle(pair, kakak), 'Adik');
  assert.equal(convTitle(pair, { personId: 3, role: 'child' }), 'Kakak');
  assert.equal(convTitle(pair, admin), 'Kakak ↔ Adik');
  assert.equal(isObserved(pair, admin), true);
  assert.equal(isObserved(pair, kakak), false);
  assert.equal(isObserved({ kind: 'direct', members: [members[0], members[1]] }, admin), false);
});
