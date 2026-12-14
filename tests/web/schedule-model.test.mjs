// Run: node tests/web/schedule-model.test.mjs
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

// The model imports nothing, so it loads through a data URL without a bundler or package.json.
const source = await readFile(new URL('../../src/ParentalControl.Service/wwwroot/js/admin/schedule-model.js', import.meta.url), 'utf8');
const model = await import('data:text/javascript,' + encodeURIComponent(source));

const day = { dailyMinutes: 120, scheduleStart: '08:00', scheduleEnd: '17:00' };
assert.equal(model.untilPreset(day, { usedMinutes: 100, totalAllowed: 120 }, '16:00', '21:00').dailyMinutes, 400);
assert.equal(model.untilPreset(day, { usedMinutes: 0, totalAllowed: 120 }, '16:00', '16:30').dailyMinutes, 120);
assert.equal(model.untilPreset(day, { usedMinutes: 100, totalAllowed: 150 }, '16:00', '21:00').dailyMinutes, 370);
assert.equal(model.untilPreset(day, { usedMinutes: 0, totalAllowed: 120 }, '07:00', '10:00').dailyMinutes, 120);
assert.equal(model.untilPreset(day, { usedMinutes: 0, totalAllowed: 120 }, '16:00', '16:00'), null);
assert.equal(model.untilPreset(day, { usedMinutes: 0, totalAllowed: 120 }, '06:00', '08:00'), null);
assert.deepEqual(model.untilPreset(day, { usedMinutes: 100, totalAllowed: 120 }, '16:00', '21:00'),
  { dailyMinutes: 400, scheduleStart: '08:00', scheduleEnd: '21:00' });

const siblings = [{ username: 'B', days: [{ dayOfWeek: 1, scheduleStart: '15:00', scheduleEnd: '20:00' }] }];
assert.deepEqual(model.overlaps({ dayOfWeek: 1, ...day }, siblings), [{ username: 'B', start: '15:00', end: '17:00' }]);
assert.deepEqual(model.overlaps({ dayOfWeek: 1, ...day, scheduleEnd: '15:00' }, siblings), []);
assert.deepEqual(model.overlaps({ dayOfWeek: 2, ...day }, siblings), []);
assert.deepEqual(model.overlaps({ dayOfWeek: 1, ...day, scheduleEnd: '' }, siblings), []);

const v = { dailyMinutes: 240, scheduleStart: '08:00', scheduleEnd: '22:00' };
const groups = model.groupExceptions([
  { id: 1, date: '2026-12-31', ...v }, { id: 2, date: '2027-01-01', ...v }, { id: 3, date: '2027-01-03', ...v }]);
assert.deepEqual(groups.map(g => [g.from, g.to, g.ids]), [['2026-12-31', '2027-01-01', [1, 2]], ['2027-01-03', '2027-01-03', [3]]]);
assert.equal(model.groupExceptions([{ id: 1, date: '2026-12-31', ...v }, { id: 2, date: '2027-01-01', ...v, dailyMinutes: 60 }]).length, 2);

const schedule = {
  hasLimit: true, days: [{ dayOfWeek: 4, ...day }, { dayOfWeek: 6, ...v }],
  upcomingExceptions: [{ id: 9, date: '2026-12-31', dailyMinutes: 60, scheduleStart: '09:00', scheduleEnd: '10:00' }]
};
assert.equal(model.effectiveFor(schedule, '2026-12-31').exceptionId, 9);   // a Thursday
assert.equal(model.effectiveFor(schedule, '2026-12-24').dailyMinutes, 120);
assert.equal(model.effectiveFor(schedule, '2026-12-24').exceptionId, null);
assert.equal(model.holidayValues(schedule).dailyMinutes, 240);
assert.deepEqual(model.holidayValues({ hasLimit: false, days: [{ dayOfWeek: 6, isCustom: false, ...day }] }), v);

assert.equal(model.addDays('2026-12-31', 1), '2027-01-01');
assert.equal(model.addDays('2027-01-01', -1), '2026-12-31');

// ── Month calendar ──
{
  // December 2026 starts on a Tuesday: one leading day (Mon 30 Nov), ends on Thursday 31: three trailing days.
  const grid = model.monthGrid(2026, 12, '2026-12-14');
  assert.equal(grid.weeks.length, 5);
  assert.ok(grid.weeks.every(w => w.length === 7));
  assert.deepEqual([grid.from, grid.to], ['2026-11-30', '2027-01-03']);
  assert.deepEqual(grid.weeks[0].map(c => c.weekday), [1, 2, 3, 4, 5, 6, 0], 'Monday first');
  assert.deepEqual(grid.weeks[0].map(c => c.inMonth), [false, true, true, true, true, true, true]);
  assert.deepEqual(grid.weeks[4].map(c => c.inMonth), [true, true, true, true, false, false, false]);
  assert.equal(grid.weeks.flat().filter(c => c.isToday).length, 1);
  assert.equal(grid.weeks.flat().find(c => c.isToday).date, '2026-12-14');
  assert.ok(grid.weeks.flat().filter(c => c.isPast).every(c => c.date < '2026-12-14'));
  // A month that starts on a Monday has no leading days; February 2027 (28 days, Monday start) is exactly four weeks.
  const feb = model.monthGrid(2027, 2, '');
  assert.equal(feb.weeks.length, 4);
  assert.equal(feb.weeks[0][0].date, '2027-02-01');
  assert.ok(feb.weeks.flat().every(c => c.inMonth && !c.isPast && !c.isToday));
  // A month that starts on a Sunday needs six weeks; never more than 42 days (the range the endpoint serves).
  const aug = model.monthGrid(2027, 8, '');
  assert.equal(aug.weeks.length, 6);
  for (let m = 1; m <= 12; m++) assert.ok(model.monthGrid(2027, m).weeks.length * 7 <= 42);
  assert.deepEqual(model.shiftMonth({ year: 2026, month: 12 }, 1), { year: 2027, month: 1 });
  assert.deepEqual(model.shiftMonth({ year: 2026, month: 1 }, -1), { year: 2025, month: 12 });
  assert.deepEqual(model.shiftMonth({ year: 2026, month: 5 }, 0), { year: 2026, month: 5 });
}

{
  const std = { dailyMinutes: 120, scheduleStart: '08:00', scheduleEnd: '17:00' };
  const days = [1, 2, 3, 4, 5, 6, 0].map(dayOfWeek => ({ dayOfWeek, isCustom: dayOfWeek === 6, ...std, ...(dayOfWeek === 6 ? { dailyMinutes: 240 } : {}) }));
  const holiday = { dailyMinutes: 300, scheduleStart: '07:00', scheduleEnd: '21:00' };
  // A holiday from Fri 18 Dec to Tue 22 Dec crosses a week break (Sunday 20 -> Monday 21); one lone exception on the 30th;
  // one on the 1st of the month is past the "upcoming" list but comes back through the range answer.
  const schedule = {
    hasLimit: true, days,
    upcomingExceptions: [
      ...['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22'].map((date, i) => ({ id: 10 + i, date, ...holiday })),
      { id: 20, date: '2026-12-30', dailyMinutes: 0, scheduleStart: '08:00', scheduleEnd: '17:00' }
    ],
    exceptions: [{ id: 5, date: '2026-12-01', ...std, dailyMinutes: 30 }]
  };
  const cells = model.monthCells(model.monthGrid(2026, 12, '2026-12-14'), schedule).flat();
  const by = date => cells.find(c => c.date === date);
  assert.equal(by('2026-12-18').rule.kind, 'exception');
  assert.equal(by('2026-12-18').rule.dailyMinutes, 300);
  assert.equal(by('2026-12-19').rule.kind, 'exception'); // beats the custom Saturday
  assert.equal(by('2026-12-15').rule.kind, 'standard');
  assert.equal(by('2026-12-26').rule.kind, 'custom');
  assert.equal(by('2026-12-01').rule.dailyMinutes, 30, 'an exception of the range answer (past) counts');
  // The same rule as the week list: dayRule is effectiveFor plus the kind.
  for (const c of cells) assert.deepEqual(
    { dailyMinutes: c.rule.dailyMinutes, scheduleStart: c.rule.scheduleStart, scheduleEnd: c.rule.scheduleEnd, exceptionId: c.rule.exceptionId },
    model.effectiveFor(schedule, c.date));
  // The band: 18..22 is one range; it ends at Sunday 20 and starts again at Monday 21 (a week break).
  assert.deepEqual(cells.filter(c => c.band).map(c => c.date), ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22']);
  assert.deepEqual(['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22'].map(d => [by(d).bandStart, by(d).bandEnd]),
    [[true, false], [false, false], [false, true], [true, false], [false, true]]);
  assert.equal(by('2026-12-30').band, false, 'a single exception is not a band');
  assert.equal(by('2026-12-30').rule.kind, 'exception');
  // 0 minutes: off, only with a rule that really sets it.
  assert.equal(by('2026-12-30').rule.off, true);
  assert.equal(by('2026-12-15').rule.off, false);
  // Without any limit the days say so (kind none), never "off".
  const open = { hasLimit: false, days: days.map(d => ({ ...d, isCustom: false, dailyMinutes: 0 })), upcomingExceptions: [] };
  const rule = model.dayRule(open, '2026-12-15');
  assert.equal(rule.kind, 'none');
  assert.equal(rule.off, false);
  // Two ranges next to each other with different values are two bands.
  const two = { ...schedule, upcomingExceptions: [
    { id: 1, date: '2026-12-02', ...holiday }, { id: 2, date: '2026-12-03', ...holiday },
    { id: 3, date: '2026-12-04', ...std }, { id: 4, date: '2026-12-05', ...std }], exceptions: [] };
  const c2 = model.monthCells(model.monthGrid(2026, 12, ''), two).flat();
  const d3 = c2.find(c => c.date === '2026-12-03');
  const d4 = c2.find(c => c.date === '2026-12-04');
  assert.equal(d3.bandEnd, true);
  assert.equal(d4.bandStart, true);
  assert.equal(model.shortClock('08:00'), '08');
  assert.equal(model.shortClock('08:30', x => x.replace(':', '.')), '08.30');
}
console.log('schedule-model month calendar ok');
