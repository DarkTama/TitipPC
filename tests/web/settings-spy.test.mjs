// Run: node --test tests/web/settings-spy.test.mjs
// The Settings pills: which group is "being read" (pure pick), and the item order inside "HP & chat".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickActive } from '../../src/ParentalControl.Service/wwwroot/js/admin/tabs/settings-spy.js';
import { GROUPS } from '../../src/ParentalControl.Service/wwwroot/js/admin/tabs/settings-model.js';

const tops = (...t) => t.map((top, i) => ({ id: `g${i}`, top }));

test('pickActive: the last group whose top passed the reading line', () => {
  assert.equal(pickActive(tops(300, 700, 900), 120), 'g0'); // nothing passed yet: the first
  assert.equal(pickActive(tops(-400, 100, 500), 120), 'g1');
  assert.equal(pickActive(tops(-900, -300, -10), 120), 'g2');
  assert.equal(pickActive(tops(-400, 120, 500), 120), 'g1'); // exactly on the line counts
  assert.equal(pickActive(tops(-400, 122, 500), 120), 'g0'); // 1px of tolerance only
});

test('pickActive: the end of the page picks the last group; empty gives null', () => {
  assert.equal(pickActive(tops(-900, -500, 400), 120, true), 'g2');
  assert.equal(pickActive([], 120), null);
});

test('"HP & chat": linked phones first, then chat, then Link phone', () => {
  const phones = GROUPS.find((g) => g.id === 'phones');
  assert.deepEqual(phones.items, ['devices', 'chatEnabled', 'link', 'vpsAlert']);
});
