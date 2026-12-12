// Run: node --test tests/web/datetime.test.mjs
// One date and time formatter for the dashboard: weekday + day + month (year only when it is not this year),
// 24-hour time in the language's own style, never an ISO string.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { formatDate, formatTime, formatDateTime } from '../../src/ParentalControl.Service/wwwroot/js/components/datetime-core.js';

const year = new Date().getFullYear();

test('date: weekday, day and month in Indonesian; the year only when it is not this year', () => {
  assert.match(formatDate(`${year}-12-14`, 'id'), /^[A-Za-z]{3},? 14 Des$/);
  assert.match(formatDate(`${year - 1}-12-14`, 'id'), new RegExp(`^[A-Za-z]{3},? 14 Des ${year - 1}$`));
  assert.equal(formatDate(new Date(year, 11, 14), 'id'), formatDate(`${year}-12-14`, 'id'));
});

test('date in English', () => {
  assert.match(formatDate(`${year}-12-14`, 'en'), /Dec/);
  assert.match(formatDate(`${year - 2}-12-14`, 'en'), new RegExp(String(year - 2)));
});

test('time: 24 hour; Indonesian uses a dot, English a colon', () => {
  assert.equal(formatTime('15:00', 'id'), '15.00');
  assert.equal(formatTime(new Date(2026, 11, 14, 7, 5), 'id'), '07.05');
  assert.equal(formatTime('15:00', 'en'), '15:00');
  assert.equal(formatTime('15:00:42', 'en'), '15:00');
});

test('date and time together, and unreadable input is returned as it came', () => {
  assert.match(formatDateTime(new Date(year, 11, 14, 15, 0), 'id'), /14 Des, 15\.00$/);
  assert.equal(formatDate('soon', 'id'), 'soon');
  assert.equal(formatTime('later', 'id'), 'later');
  assert.equal(formatTime(null, 'id'), '');
});
