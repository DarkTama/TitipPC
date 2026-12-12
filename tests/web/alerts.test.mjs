import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertOf, statusOf, levelFromHash, optionProblem, createAlertState } from '../../server/internal/chat/ui/assets/js/alerts.js';

test('the composer starts on Biasa and goes back to Biasa after a send', () => {
  const st = createAlertState(() => ['Oke', 'Nanti']);
  assert.equal(st.level, 'normal');
  assert.equal(st.payload(), null);
  st.setLevel('urgent');
  assert.deepEqual(st.payload(), { level: 'urgent', options: ['Oke', 'Nanti'] });
  st.reset(); // what the composer calls after a message went out
  assert.equal(st.level, 'normal');
  assert.equal(st.payload(), null);
  assert.deepEqual(st.options, []);
  st.setLevel('important');
  assert.deepEqual(st.payload(), { level: 'important' });
  st.setLevel('loud');
  assert.equal(st.level, 'normal');
});

test('the options row exists only for Mendesak, starts from the PC presets and can be edited', () => {
  const st = createAlertState(() => ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
  st.setLevel('important');
  assert.equal(st.showOptions, false);
  assert.equal(st.payload().options, undefined);
  st.setLevel('urgent');
  assert.equal(st.showOptions, true);
  assert.equal(st.options.length, 6);
  st.remove(0);
  assert.equal(st.add('Siap'), '');
  assert.equal(st.add('Siap'), 'dup');
  assert.equal(st.add('x'), 'max');
  st.setLevel('important');
  st.setLevel('urgent');
  assert.equal(st.options[0], 'B', 'a changed list is kept, not reset to the presets');
});

test('option rules: 60 characters, no pipe, at most 6, not empty', () => {
  assert.equal(optionProblem([], '  '), 'empty');
  assert.equal(optionProblem([], 'a|b'), 'pipe');
  assert.equal(optionProblem([], 'x'.repeat(61)), 'long');
  assert.equal(optionProblem([], 'x'.repeat(60)), '');
  assert.equal(optionProblem(['1', '2', '3', '4', '5', '6'], 'z'), 'max');
});

test('the level comes from the route query', () => {
  assert.equal(levelFromHash('#/to/S-1-5-21?level=important'), 'important');
  assert.equal(levelFromHash('#/to/S-1-5-21?x=1&level=urgent'), 'urgent');
  assert.equal(levelFromHash('#/to/S-1-5-21?level=loud'), '');
  assert.equal(levelFromHash('#/to/S-1-5-21'), '');
  assert.equal(levelFromHash(undefined), '');
});

test('a message carries an alert only when the server says so; a deleted one does not', () => {
  assert.equal(alertOf({ payload: { thumb: 'x' } }), null);
  assert.equal(alertOf({ payload: { level: 'normal' } }), null);
  assert.equal(alertOf({ deleted: true, payload: { level: 'urgent' } }), null);
  assert.deepEqual(alertOf({ payload: { level: 'urgent', options: ['Oke'], alert: { status: 'answered', answerId: 7 } } }), { level: 'urgent', options: ['Oke'], status: 'answered', answerId: 7 });
  assert.equal(alertOf({ payload: { level: 'important' } }).status, 'sent');
});

test('status line: where it got to, read, and the link to the answer', () => {
  const a = (status, answerId = 0) => ({ level: 'urgent', status, answerId });
  assert.equal(statusOf(a('shown')).key, 'alert.status.shown');
  assert.equal(statusOf(a('away')).key, 'alert.status.away');
  assert.equal(statusOf(a('expired')).key, 'alert.status.expired');
  assert.equal(statusOf(a('shown'), { read: true }).read, true);
  const done = statusOf(a('answered', 12), { read: true });
  assert.deepEqual([done.key, done.answered, done.read], ['alert.status.answered', true, false]);
  assert.equal(statusOf(null), null);
});
