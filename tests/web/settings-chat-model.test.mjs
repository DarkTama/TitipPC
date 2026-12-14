// Run: node --test tests/web/settings-chat-model.test.mjs
// The VPS-side chat settings rules the dashboard uses (they moved here from the chat app's admin sheet).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  storageLevel, usedBarPercent, formatBytes, previewVars, RETENTION_CHOICES, freePercent,
  quietEntry, quietPayload, inQuietHours, DEFAULT_QUIET, vpsHost,
  storageVars, photoChoicesFor, clampPhoto, previewPhotoVars, clearQuery, clearBody, clearVars, clearEmpty, convLabel,
} from '../../src/ParentalControl.Service/wwwroot/js/admin/tabs/settings-chat-model.js';

test('storage level: ok below 80% used, amber from 80, red from 95', () => {
  assert.equal(storageLevel({ diskTotal: 100, diskFree: 50 }), 'ok');
  assert.equal(storageLevel({ diskTotal: 100, diskFree: 21 }), 'ok'); // 79% used
  assert.equal(storageLevel({ diskTotal: 100, diskFree: 20 }), 'amber'); // 80% used
  assert.equal(storageLevel({ diskTotal: 100, diskFree: 6 }), 'amber'); // 94% used
  assert.equal(storageLevel({ diskTotal: 100, diskFree: 5 }), 'red'); // 95% used
  assert.equal(storageLevel({ freePercent: 0 }), 'red');
  assert.equal(storageLevel({ freePercent: 100 }), 'ok');
});

test('storage text: the used and free numbers always add up to 100 and match the bar', () => {
  assert.deepEqual(storageVars({ freePercent: 36 }), { used: 64, free: 36 });
  assert.equal(usedBarPercent({ freePercent: 36 }), 64);
  for (const f of [0, 0.4, 36.5, 63.5, 99.5, 100]) {
    const v = storageVars({ freePercent: f });
    assert.equal(v.used + v.free, 100, String(f));
    assert.equal(v.used, usedBarPercent({ freePercent: f }));
  }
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

test('photo choices: never longer than the messages, "same" always there', () => {
  assert.deepEqual(photoChoicesFor(1), ['same', '1w', '2w', '1m']);
  assert.deepEqual(photoChoicesFor(2), ['same', '1w', '2w', '1m']);
  assert.deepEqual(photoChoicesFor(3), ['same', '1w', '2w', '1m', '3m']);
  assert.deepEqual(photoChoicesFor(12), ['same', '1w', '2w', '1m', '3m']);
  assert.equal(clampPhoto('3m', 1), 'same');
  assert.equal(clampPhoto('1m', 1), '1m');
  assert.equal(clampPhoto('bogus', 12), 'same');
  assert.equal(clampPhoto(undefined, 3), 'same');
});

test('photo preview vars and the clear card rules', () => {
  assert.deepEqual(previewPhotoVars({ photoImages: 4, photoBytes: 3 * 1024 * 1024 }), { n: '4', size: '3,0 MB' });
  assert.equal(clearQuery({ what: 'photos', conv: 0, range: 'all' }), '?what=photos&conv=0&range=all');
  assert.equal(clearQuery({ what: 'all', conv: 7, range: '1m' }), '?what=all&conv=7&range=1m');
  for (const bad of [{ what: 'x', conv: 0, range: 'all' }, { what: 'all', conv: -1, range: 'all' }, { what: 'all', conv: 0, range: '1y' }, { what: 'all', conv: 1.5, range: 'all' }]) {
    assert.equal(clearQuery(bad), null);
    assert.equal(clearBody(bad), null);
  }
  assert.deepEqual(clearBody({ what: 'all', range: '3m' }), { what: 'all', conv: 0, range: '3m' });
  assert.deepEqual(clearVars({ messages: 120, images: 14, bytes: 23 * 1024 * 1024 }), { messages: '120', images: '14', size: '23,0 MB' });
  assert.equal(clearEmpty({ messages: 0, images: 0 }), true);
  assert.equal(clearEmpty({ messages: 0, images: 2 }), false);
  assert.equal(clearEmpty(null), true);
});

test('conversation names are the ones the chat shows', () => {
  const conv = { title: '', members: [{ personId: 1, name: 'Admin' }, { personId: 2, name: 'Ayu' }, { personId: 3, name: 'Budi' }] };
  assert.equal(convLabel(conv, 1, '?'), 'Ayu, Budi');
  assert.equal(convLabel({ title: 'Keluarga', members: [] }, 1, '?'), 'Keluarga');
  assert.equal(convLabel({ title: '', members: [] }, 1, 'Tanpa nama'), 'Tanpa nama');
});

test('GIF setting: defaults are on and 5 MiB, unknown values fall back, only 2, 5 and 10 are posted', async () => {
  const { GIF_CHOICES, DEFAULT_GIF_MIB, gifState, gifBody } = await import('../../src/ParentalControl.Service/wwwroot/js/admin/tabs/settings-chat-model.js');
  assert.deepEqual([...GIF_CHOICES], [2, 5, 10]);
  assert.equal(DEFAULT_GIF_MIB, 5);
  assert.deepEqual(gifState({}), { enabled: true, mib: 5 });
  assert.deepEqual(gifState(undefined), { enabled: true, mib: 5 });
  assert.deepEqual(gifState({ gifEnabled: false, gifMaxMiB: 10 }), { enabled: false, mib: 10 });
  assert.deepEqual(gifState({ gifEnabled: true, gifMaxMiB: 7 }), { enabled: true, mib: 5 });
  assert.deepEqual(gifBody({ enabled: false }), { gifEnabled: false });
  assert.deepEqual(gifBody({ mib: 2 }), { gifMaxMiB: 2 });
  assert.deepEqual(gifBody({ enabled: true, mib: '10' }), { gifEnabled: true, gifMaxMiB: 10 });
  assert.equal(gifBody({ mib: 3 }), null);
  assert.equal(gifBody({}), null);
  assert.equal(gifBody(null), null);
});
