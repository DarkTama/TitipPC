// Run: node --test tests/web/to-route.test.mjs
// '/chat#/to/<childSid>': parsing the hash and finding the direct conversation with the child.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTo, directConvWith } from '../../server/internal/chat/ui/assets/js/to-route.js';

test('parseTo reads the SID and the important level, and ignores other hashes', () => {
  assert.deepEqual(parseTo('#/to/S-1-5-21-7'), { sid: 'S-1-5-21-7', level: '' });
  assert.deepEqual(parseTo('#/to/S-1-5?level=important'), { sid: 'S-1-5', level: 'important' });
  assert.deepEqual(parseTo('#/to/S-1-5?level=whatever'), { sid: 'S-1-5', level: '' });
  assert.equal(parseTo('#/c/12'), null);
  assert.equal(parseTo('#/to/'), null);
  assert.equal(parseTo(''), null);
});

test('directConvWith picks the direct chat that has the child by SID, not a group', () => {
  const convs = [
    { id: 1, kind: 'group', members: [{ role: 'child', ref: 'S-A' }] },
    { id: 2, kind: 'direct', members: [{ role: 'admin' }, { role: 'child', ref: 'S-B' }] },
    { id: 3, kind: 'direct', members: [{ role: 'admin' }, { role: 'child', ref: 'S-A' }] }
  ];
  assert.equal(directConvWith(convs, 'S-A'), 3);
  assert.equal(directConvWith(convs, 'S-B'), 2);
  assert.equal(directConvWith(convs, 'S-C'), 0);
  assert.equal(directConvWith(convs, ''), 0);
});
