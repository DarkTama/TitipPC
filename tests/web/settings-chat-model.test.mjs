// Run: node --test tests/web/settings-chat-model.test.mjs
// The VPS-side chat settings rules the dashboard uses (they moved here from the chat app's admin sheet).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  storageLevel, usedBarPercent, formatBytes, previewVars, RETENTION_CHOICES, freePercent,
  quietEntry, quietPayload, inQuietHours, DEFAULT_QUIET, vpsHost,
} from '../../src/ParentalControl.Service/wwwroot/js/admin/tabs/settings-chat-model.js';

test('storage level: ok above 20% free, amber under 20, red under 10', () => {
  assert.equal(storageLevel({ diskTotal: 100, diskFree: 50 }), 'ok');
  assert.equal(storageLevel({ diskTotal: 100, diskFree: 20 }), 'ok');
  assert.equal(storageLevel({ diskTotal: 100, diskFree: 19 }), 'amber');
  assert.equal(storageLevel({ diskTotal: 100, diskFree: 10 }), 'amber');
  assert.equal(storageLevel({ diskTotal: 100, diskFree: 9 }), 'red');
  assert.equal(storageLevel({ freePercent: 5 }), 'red');
});

test('free percent is clamped and safe with a zero total', () => {
  assert.equal(freePercent({ diskTotal: 0, diskFree: 0 }), 0);
  assert.equal(freePercent({ freePercent: 150 }), 100);
  assert.equal(usedBarPercent({ diskTotal: 100, diskFree: 25 }), 75);
});

test('sizes read in Indonesian style', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536 * 1024), '1,5 MB');
  assert.equal(formatBytes(-1), '0 B');
  assert.equal(formatBytes(NaN), '0 B');
});

test('retention preview gives the counts, nothing else', () => {
  assert.deepEqual(previewVars({ messages: 1200, images: 34 }), { messages: '1200', images: '34' });
  assert.deepEqual(previewVars({ messages: -3 }), { messages: '0', images: '0' });
});

test('retention choices are exactly the server list', () => {
  assert.deepEqual([...RETENTION_CHOICES], [1, 2, 3, 6, 12]);
});

test('quiet hours cross midnight and an equal pair is off', () => {
  assert.equal(inQuietHours('22:00', '21:30', '06:30'), true);
  assert.equal(inQuietHours('03:00', '21:30', '06:30'), true);
  assert.equal(inQuietHours('06:30', '21:30', '06:30'), false);
  assert.equal(inQuietHours('12:00', '21:30', '06:30'), false);
  assert.equal(inQuietHours('10:00', '09:00', '17:00'), true);
  assert.equal(inQuietHours('10:00', '08:00', '08:00'), false);
  assert.equal(inQuietHours('bad', '21:30', '06:30'), false);
  assert.deepEqual(DEFAULT_QUIET, { from: '21:30', to: '06:30' });
});

test('quiet entries validate format, order of pair and the person', () => {
  assert.deepEqual(quietEntry(4, '21:30', '06:30'), { ok: true, value: { personId: 4, from: '21:30', to: '06:30' } });
  assert.equal(quietEntry(4, '9:30', '06:30').key, 'admin.chatset.err.time_format');
  assert.equal(quietEntry(4, '21:30', '21:30').key, 'admin.chatset.err.time_window');
  assert.equal(quietEntry(0, '21:30', '06:30').key, 'admin.chatset.err.bad_person');
  assert.deepEqual(quietEntry(4, '', ''), { ok: true, value: { personId: 4, from: '', to: '' } });
});

test('quiet payload stops at the first bad row', () => {
  const ok = quietPayload([{ personId: 1, from: '21:30', to: '06:30' }]);
  assert.equal(ok.ok, true);
  assert.equal(quietPayload([{ personId: 1, from: '21:30', to: '06:30' }, { personId: 2, from: 'x', to: '' }]).key, 'admin.chatset.err.time_format');
});

test('the VPS host comes out of the address, and junk gives nothing', () => {
  assert.equal(vpsHost('https://pc.example.com/x'), 'pc.example.com');
  assert.equal(vpsHost('http://localhost:8443'), 'localhost:8443');
  assert.equal(vpsHost(''), '');
  assert.equal(vpsHost('not a url'), '');
  assert.equal(vpsHost(undefined), '');
});
