// Run: node --test tests/web/timeline-model.test.mjs
// The Aktivitas timeline model: stacking, top 5 + "Lainnya", the Y axis, the schedule shading, the session lane
// (over midnight, still open, lock gaps) and the texts of the tooltips.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  stackHours, axisFor, shadeRange, sessionLane, nowFraction, describeHour, describeSpan, clockText, OTHER_KEY, OTHER_COLOR
} from '../../src/ParentalControl.Service/wwwroot/js/admin/timeline-model.js';

const part = (key, minutes, label = key) => ({ key, label, minutes });

test('stackHours: 24 hours, biggest part at the bottom, totals and the maximum', () => {
  const { series, hours, max } = stackHours([
    { hour: 9, parts: [part('discord', 6, 'Discord'), part('brave', 19, 'Brave')] },
    { hour: 14, parts: [part('discord', 20, 'Discord')] }
  ]);
  assert.equal(hours.length, 24);
  assert.deepEqual(series.map(s => [s.key, s.color, s.minutes]), [['discord', 1, 26], ['brave', 2, 19]]);
  assert.deepEqual(hours[9].parts.map(p => [p.key, p.minutes]), [['discord', 6], ['brave', 19]], 'stack order = legend order');
  assert.equal(hours[9].total, 25);
  assert.equal(hours[14].total, 20);
  assert.equal(hours[3].total, 0);
  assert.deepEqual(hours[3].parts, []);
  assert.equal(max, 25);
});

test('stackHours: the top 5 for the whole range keep their colours, the rest is one "Lainnya"', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const breakdown = [
    { hour: 8, parts: names.map((n, i) => part(n, 30 - i * 3)) },   // a30 b27 c24 d21 e18 f15 g12
    { hour: 20, parts: [part('g', 40), part('a', 1)] }              // g is 52 in all: it moves into the top
  ];
  const { series, hours } = stackHours(breakdown, { otherLabel: 'Lainnya' });
  assert.deepEqual(series.map(s => s.key), ['g', 'a', 'b', 'c', 'd', OTHER_KEY]);
  assert.equal(series.at(-1).label, 'Lainnya');
  assert.equal(series.at(-1).color, OTHER_COLOR);
  assert.equal(series.at(-1).minutes, 18 + 15, 'e and f');
  assert.deepEqual(series.filter(s => s.key !== OTHER_KEY).map(s => s.color), [1, 2, 3, 4, 5]);
  const eight = hours[8].parts;
  assert.equal(eight.at(-1).key, OTHER_KEY);
  assert.equal(eight.at(-1).minutes, 33);
  assert.equal(hours[8].total, 30 + 27 + 24 + 21 + 18 + 15 + 12);
  assert.equal(hours[20].parts.some(p => p.key === OTHER_KEY), false, 'no "Lainnya" in an hour that has no small parts');
  // five or fewer parts: no "Lainnya" at all
  assert.equal(stackHours([{ hour: 1, parts: names.slice(0, 5).map(n => part(n, 5)) }]).series.some(s => s.key === OTHER_KEY), false);
});

test('stackHours: empty and odd input', () => {
  assert.deepEqual(stackHours([]).series, []);
  assert.equal(stackHours(undefined).hours.length, 24);
  assert.equal(stackHours([{ hour: 2, parts: [part('x', 0), part('y', -3), part('z', 'nope')] }]).max, 0);
});

test('axisFor: one day is 0-60 with lines at 15, 30, 45, 60; several days scale to the maximum', () => {
  assert.deepEqual(axisFor({ days: 1, max: 26 }), { top: 60, ticks: [15, 30, 45, 60] });
  assert.deepEqual(axisFor({ days: 1, max: 0 }), { top: 60, ticks: [15, 30, 45, 60] });
  assert.equal(axisFor({ days: 1, max: 95 }).top, 105, 'two children in one hour');
  assert.deepEqual(axisFor({ days: 7, max: 100 }), { top: 120, ticks: [30, 60, 90, 120] });
  assert.deepEqual(axisFor({ days: 7, max: 40 }), { top: 45, ticks: [15, 30, 45] });
  assert.deepEqual(axisFor({ days: 7, max: 0 }), { top: 15, ticks: [15] });
  const big = axisFor({ days: 7, max: 410 });
  assert.ok(big.top >= 410 && big.ticks.length <= 4 && big.ticks.at(-1) === big.top, JSON.stringify(big));
});

test('shadeRange: the allowed hours of the day; no rule, no limit or a 0-minute day', () => {
  assert.deepEqual(shadeRange({ kind: 'standard', off: false, scheduleStart: '08:00', scheduleEnd: '17:30' }), { from: 8, to: 17.5 });
  assert.deepEqual(shadeRange({ kind: 'exception', off: false, scheduleStart: '07:00', scheduleEnd: '21:00' }), { from: 7, to: 21 });
  assert.equal(shadeRange({ kind: 'none', off: false, scheduleStart: '08:00', scheduleEnd: '22:00' }), null);
  assert.equal(shadeRange(null), null);
  assert.deepEqual(shadeRange({ kind: 'exception', off: true, scheduleStart: '08:00', scheduleEnd: '17:00' }), { from: 0, to: 0 });
  assert.equal(shadeRange({ kind: 'standard', off: false, scheduleStart: '17:00', scheduleEnd: '08:00' }), null);
});

const h = (hh, mm = 0, ss = 0) => `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
const sec = (hh, mm = 0) => hh * 3600 + mm * 60;

test('sessionLane: sign-in to sign-out is a span', () => {
  const lane = sessionLane({ events: [{ time: h(9, 46), kind: 'login' }, { time: h(9, 53), kind: 'logout' }, { time: h(15), kind: 'login' }, { time: h(16, 30), kind: 'logout' }] });
  assert.deepEqual(lane.spans, [
    { start: sec(9, 46), end: sec(9, 53), open: false, fromPrevDay: false },
    { start: sec(15), end: sec(16, 30), open: false, fromPrevDay: false }
  ]);
  assert.deepEqual(lane.gaps, []);
});

test('sessionLane: a session that began the day before starts at 00:00', () => {
  const lane = sessionLane({ carry: 'login', events: [{ time: h(1, 30), kind: 'logout' }, { time: h(9), kind: 'login' }, { time: h(10), kind: 'logout' }] });
  assert.deepEqual(lane.spans[0], { start: 0, end: sec(1, 30), open: false, fromPrevDay: true });
  assert.equal(lane.spans[1].fromPrevDay, false);
  // carry says signed out: the first logout of the day has nothing to close
  assert.deepEqual(sessionLane({ carry: 'logout', events: [{ time: h(1), kind: 'logout' }] }).spans, []);
});

test('sessionLane: a session still open ends at "now" today and at 24:00 on a past day', () => {
  const today = sessionLane({ events: [{ time: h(9), kind: 'login' }], now: '2026-12-14T11:20:30', isToday: true });
  assert.deepEqual(today.spans, [{ start: sec(9), end: sec(11, 20) + 30, open: true, fromPrevDay: false }]);
  const past = sessionLane({ events: [{ time: h(22), kind: 'login' }], now: '2026-12-14T11:20:30', isToday: false });
  assert.equal(past.spans[0].end, 24 * 3600);
  assert.equal(past.spans[0].open, true);
  // open all day, from before midnight
  const all = sessionLane({ carry: 'login', events: [], now: '2026-12-14T06:00:00', isToday: true });
  assert.deepEqual(all.spans, [{ start: 0, end: sec(6), open: true, fromPrevDay: true }]);
  // a login while already open changes nothing; a logout without a login is ignored
  assert.equal(sessionLane({ events: [{ time: h(9), kind: 'login' }, { time: h(9, 5), kind: 'login' }, { time: h(10), kind: 'logout' }] }).spans.length, 1);
  assert.equal(sessionLane({ events: [{ time: h(9), kind: 'logout' }] }).spans.length, 0);
});

test('sessionLane: lock and unlock draw gaps inside a session', () => {
  const lane = sessionLane({
    events: [{ time: h(9), kind: 'login' }, { time: h(9, 10), kind: 'session_locked' }, { time: h(9, 20), kind: 'session_unlocked' },
      { time: h(9, 40), kind: 'session_locked' }, { time: h(9, 45), kind: 'logout' }]
  });
  assert.deepEqual(lane.gaps, [{ start: sec(9, 10), end: sec(9, 20) }, { start: sec(9, 40), end: sec(9, 45) }], 'a logout while locked closes the gap');
  // locked and still open today: the gap runs to now
  const open = sessionLane({ events: [{ time: h(9), kind: 'login' }, { time: h(10), kind: 'session_locked' }], now: '2026-12-14T10:30:00', isToday: true });
  assert.deepEqual(open.gaps, [{ start: sec(10), end: sec(10, 30) }]);
  // a lock with no session open is no gap
  assert.deepEqual(sessionLane({ events: [{ time: h(9), kind: 'session_locked' }, { time: h(9, 5), kind: 'session_unlocked' }] }).gaps, []);
  // locked at 00:00 inside a session from the day before
  assert.deepEqual(sessionLane({ carry: 'login', carryLock: 'session_locked', events: [{ time: h(0, 10), kind: 'session_unlocked' }] }).gaps, [{ start: 0, end: 600 }]);
});

test('nowFraction: only for today', () => {
  assert.equal(nowFraction('2026-12-14T12:00:00', { isToday: true }), 0.5);
  assert.equal(nowFraction('2026-12-14T12:00:00', { isToday: false }), null);
  assert.equal(nowFraction('', { isToday: true }), null);
});

const text = {
  time: t => t.replace(':', '.'), minutes: n => `${n} mnt`, none: 'tidak dipakai',
  in: t => `masuk ${t}`, out: t => `keluar ${t}`, open: t => `masih masuk sampai ${t}`, prev: 'masuk sebelum 00.00'
};

test('tooltip texts', () => {
  const { hours } = stackHours([{ hour: 9, parts: [part('brave', 19, 'Brave'), part('discord', 6, 'Discord')] }]);
  assert.equal(describeHour(hours[9], text), '09.00–10.00 · 25 mnt · Brave 19, Discord 6');
  assert.equal(describeHour(hours[23], text), '23.00–00.00 · tidak dipakai');
  assert.equal(describeSpan({ start: sec(9, 46), end: sec(9, 53), open: false, fromPrevDay: false }, text), 'masuk 09.46 · keluar 09.53 · 7 mnt');
  assert.equal(describeSpan({ start: 0, end: sec(1, 30), open: false, fromPrevDay: true }, text), 'masuk sebelum 00.00 · keluar 01.30 · 90 mnt');
  assert.equal(describeSpan({ start: sec(9), end: sec(11, 20), open: true, fromPrevDay: false }, text), 'masuk 09.00 · masih masuk sampai 11.20 · 140 mnt');
  assert.equal(clockText(3600 * 25), '01:00');
});

test('the palette is in the tokens, light and dark, and the page text exists in both languages', () => {
  const css = fs.readFileSync('src/ParentalControl.Service/wwwroot/css/tokens.css', 'utf8');
  assert.equal((css.match(/--viz-1:/g) || []).length, 3, 'dark, light and system-light');
  for (let i = 1; i <= 6; i++) assert.equal((css.match(new RegExp(`--viz-${i}:`, 'g')) || []).length, 3, `--viz-${i}`);
  for (const lang of ['id', 'en']) {
    const d = JSON.parse(fs.readFileSync(`src/ParentalControl.Service/wwwroot/i18n/${lang}.json`, 'utf8'));
    for (const k of ['admin.r7.tl.other', 'admin.r7.tl.minutes', 'admin.r7.tl.in', 'admin.r7.tl.out', 'admin.r7.tl.open', 'admin.r7.tl.prev_day',
      'admin.r7.tl.summary', 'admin.r7.tl.sessions', 'admin.r7.tl.sessions_week', 'admin.r7.tl.allowed', 'admin.r7.tl.now', 'admin.r7.tl.y_unit',
      'admin.r7.tl.none', 'admin.r7.tl.no_session']) assert.ok(d[k], `${lang} ${k}`);
  }
});
