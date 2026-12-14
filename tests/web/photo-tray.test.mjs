import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCEPT_ATTR, IMAGE_TYPES, isImageFile, pickImage, formatBytes, createTray } from '../../server/internal/chat/ui/assets/js/attach.js';
import { readFileSync } from 'node:fs';

const f = (name, type) => ({ name, type });

test('the picker list is explicit: no image/* wildcard, and only types pack() can decode', () => {
  assert.ok(!ACCEPT_ATTR.includes('*'));
  assert.deepEqual([...IMAGE_TYPES], ['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
  for (const x of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', '.jpg', '.jpeg', '.png', '.webp', '.gif']) assert.ok(ACCEPT_ATTR.split(',').includes(x), x);
  assert.ok(!/heic|heif|svg|bmp|tiff/i.test(ACCEPT_ATTR));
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
