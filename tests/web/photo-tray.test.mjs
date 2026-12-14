import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCEPT_ATTR, acceptAttr, gifDecision, isGifFile, IMAGE_TYPES, isImageFile, pickImage, formatBytes, createTray } from '../../server/internal/chat/ui/assets/js/attach.js';
import { readFileSync } from 'node:fs';

const f = (name, type) => ({ name, type });

test('the picker list is explicit, each type once, with GIF only while it is allowed', () => {
  const on = acceptAttr({ gif: true }).split(',');
  const off = acceptAttr({ gif: false }).split(',');
  assert.ok(!ACCEPT_ATTR.includes('*'));
  assert.deepEqual(on, ['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
  assert.deepEqual(off, ['image/jpeg', 'image/png', 'image/webp']);
  assert.equal(ACCEPT_ATTR, acceptAttr());
  // no extensions: the Windows dialog made '*.jpg;*.jpeg' appear twice from image/jpeg plus .jpg/.jpeg
  for (const list of [on, off]) {
    assert.equal(new Set(list).size, list.length);
    assert.ok(list.every((x) => x.startsWith('image/')));
  }
  assert.ok(!/heic|heif|svg|bmp|tiff/i.test(ACCEPT_ATTR));
});

test('GIF decision: animated only when allowed and within the limit, otherwise a still or a refusal', () => {
  const gif = (size, name = 'a.gif', type = 'image/gif') => ({ name, type, size });
  const MiB = 1024 * 1024;
  assert.deepEqual(gifDecision(gif(1 * MiB), { enabled: true, mib: 5 }), { mode: 'animated' });
  assert.deepEqual(gifDecision(gif(5 * MiB), { enabled: true, mib: 5 }), { mode: 'animated' }); // exactly the limit
  assert.deepEqual(gifDecision(gif(5 * MiB + 1), { enabled: true, mib: 5 }), { mode: 'too_big', mib: 5 });
  assert.deepEqual(gifDecision(gif(9 * MiB), { enabled: true, mib: 10 }), { mode: 'animated' });
  assert.deepEqual(gifDecision(gif(50 * MiB), { enabled: false, mib: 5 }), { mode: 'still' }); // off: no error, a still
  assert.deepEqual(gifDecision(gif(1, 'x.gif', ''), { enabled: true, mib: 2 }), { mode: 'animated' }); // typeless drop, by extension
  assert.deepEqual(gifDecision({ name: 'a.png', type: 'image/png', size: 99 * MiB }), { mode: 'still' });
  assert.equal(isGifFile({ name: 'a.jpg', type: 'image/jpeg' }), false);
});

test('type check: listed photo types pass, text and other images are refused, a typeless file is judged by extension', () => {
  assert.equal(isImageFile(f('a.jpg', 'image/jpeg')), true);
  assert.equal(isImageFile(f('a.PNG', 'IMAGE/PNG')), true);
  assert.equal(isImageFile(f('notes.txt', 'text/plain')), false);
  assert.equal(isImageFile(f('a.heic', 'image/heic')), false);
  assert.equal(isImageFile(f('a.svg', 'image/svg+xml')), false);
  assert.equal(isImageFile(f('shot.webp', '')), true);
  assert.equal(isImageFile(f('notes.txt', '')), false);
  assert.equal(isImageFile(null), false);
});

test('pickImage takes the first photo and reports a refusal only when nothing was a photo', () => {
  const a = f('a.txt', 'text/plain');
  const b = f('b.png', 'image/png');
  assert.deepEqual(pickImage([a, b]), { image: b, refused: false });
  assert.deepEqual(pickImage([a]), { image: null, refused: true });
  assert.deepEqual(pickImage([]), { image: null, refused: false });
  assert.deepEqual(pickImage(null), { image: null, refused: false });
});

test('size text', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(84 * 1024), '84 KB');
  assert.equal(formatBytes(1.5 * 1024 * 1024), '1.5 MB');
});

test('tray: attach, replace, remove, and send (take) empty it; a newer action overtakes a slow pack', () => {
  const tray = createTray();
  assert.equal(tray.has(), false);
  const first = tray.begin();
  tray.attach({ name: 'one' });
  assert.equal(tray.item().name, 'one');
  assert.notEqual(tray.token(), first);
  const old = tray.attach({ name: 'two' });
  assert.equal(old.name, 'one');
  assert.equal(tray.item().name, 'two');

  const slow = tray.begin(); // a pick is being packed ...
  tray.remove(); // ... and the person removes the photo / switches conversation
  assert.notEqual(tray.token(), slow);
  assert.equal(tray.has(), false);

  tray.attach({ name: 'three' });
  assert.equal(tray.take().name, 'three');
  assert.equal(tray.has(), false);
  assert.equal(tray.take(), null);
});

test('both languages have the photo toast with the real list, the caption placeholder and the tray labels', () => {
  const dir = 'server/internal/chat/ui/assets/i18n/';
  for (const lang of ['id', 'en']) {
    const j = JSON.parse(readFileSync(dir + lang + '.json', 'utf8'));
    for (const k of ['photo_only', 'caption', 'tray_label', 'tray_remove', 'tray_thumb', 'drop_here']) assert.ok(j['chat.r7.' + k], lang + ' ' + k);
    assert.match(j['chat.r7.photo_only'], /JPG, PNG, WebP, GIF/);
  }
  assert.equal(JSON.parse(readFileSync(dir + 'id.json', 'utf8'))['chat.r7.photo_only'], 'Hanya foto (JPG, PNG, WebP, GIF)');
  assert.equal(JSON.parse(readFileSync(dir + 'id.json', 'utf8'))['chat.r7.caption'], 'Tambahkan keterangan…');
});

test('the GIF texts and the outbox cap exist in both languages and for animated GIFs', async () => {
  const { OUTBOX_LIMITS } = await import('../../server/internal/chat/ui/assets/js/outbox.js');
  assert.ok(OUTBOX_LIMITS.gifBytes >= 10 * 1024 * 1024 && OUTBOX_LIMITS.gifBytes > OUTBOX_LIMITS.imageBytes);
  const dir = 'server/internal/chat/ui/assets/i18n/';
  for (const lang of ['id', 'en']) {
    const j = JSON.parse(readFileSync(dir + lang + '.json', 'utf8'));
    for (const k of ['gif_too_big', 'gif_dims', 'gif_badge', 'gif_play']) assert.ok(j['chat.r7.' + k], lang + ' ' + k);
    assert.match(j['chat.r7.gif_too_big'], /\{n\}/);
  }
});
