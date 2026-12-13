// Run: node --test tests/web/home-model.test.mjs
// Beranda's model: "Perlu tindakan" holds pending phones and requests together, stays empty (hidden)
// when nothing waits, and every child card gets the right phone line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sessionIdOf, actionRows, chatHref, chatTarget, pendingPhones, phoneLine } from '../../src/ParentalControl.Service/wwwroot/js/admin/tabs/home-model.js';

const phone = (id, childSid, status, createdAt = 100, kind = 'phone') => ({ id, childSid, childName: childSid, name: 'HP ' + id, kind, status, createdAt });

test('pendingPhones keeps only pending phones, oldest first', () => {
  const list = [phone('b', 'S1', 'pending', 200), phone('a', 'S1', 'pending', 100), phone('c', 'S1', 'active'), phone('d', 'S1', 'declined'), phone('e', 'S1', 'superseded'), phone('f', 'S1', 'pending', 50, 'pc')];
  assert.deepEqual(pendingPhones(list).map(d => d.id), ['a', 'b']);
  assert.deepEqual(pendingPhones(null), []);
});

test('the action box puts phones, requests and escalated turns in one list', () => {
  const rows = actionRows({
    phones: pendingPhones([phone('p1', 'S1', 'pending')]),
    requests: [{ id: 7 }],
    turns: [{ id: 3, status: 'ESCALATED' }, { id: 4, status: 'COUNTDOWN' }]
  });
  assert.deepEqual(rows.map(r => r.key), ['phone:p1', 'request:7', 'turn:3']);
});

test('the action box is empty, so hidden, when nothing waits', () => {
  assert.deepEqual(actionRows({ phones: [], requests: [], turns: [{ id: 4, status: 'COUNTDOWN' }] }), []);
  assert.deepEqual(actionRows({}), []);
});

test('phone line: hidden, none, pending and active', () => {
  const child = { sid: 'S1' };
  const devices = [phone('old', 'S1', 'revoked'), phone('d2', 'S2', 'active')];
  assert.equal(phoneLine(child, devices, false).state, 'hidden');
  assert.equal(phoneLine(child, null, true).state, 'hidden');
  assert.equal(phoneLine({}, devices, true).state, 'none');
  assert.equal(phoneLine(child, devices, true).state, 'none');
  assert.deepEqual(phoneLine(child, [...devices, phone('a1', 'S1', 'active', 10)], true), { state: 'active', device: 'HP a1', devices: [{ id: 'a1', name: 'HP a1', kind: 'phone', childName: 'S1' }] });
  assert.deepEqual(phoneLine(child, [phone('a1', 'S1', 'active'), phone('p1', 'S1', 'pending')], true), { state: 'pending', deviceId: 'p1', device: 'HP p1' });
});

test('Chat and Pesan: the chat app through the VPS, the old sheet on the LAN', () => {
  assert.equal(chatTarget({ viaVps: true, chatEnabled: true }), 'vps');
  assert.equal(chatTarget({ viaVps: true, chatEnabled: false }), 'off');
  assert.equal(chatTarget({ viaVps: false, chatEnabled: true }), 'lan');
  assert.equal(chatTarget(null), 'lan');
  assert.equal(chatHref('S-1-5-21-9'), '/chat#/to/S-1-5-21-9');
  assert.equal(chatHref('S-1-5-21-9', true), '/chat#/to/S-1-5-21-9?level=important');
});

test('the old "HP baru terhubung" strip and its localStorage dismiss are gone', () => {
  const src = fs.readFileSync('src/ParentalControl.Service/wwwroot/js/admin/tabs/home.js', 'utf8');
  assert.ok(!/newDevices|newDevicesDismissed|localStorage/.test(src));
});

test('every new Beranda string exists in both languages', () => {
  const id = JSON.parse(fs.readFileSync('src/ParentalControl.Service/wwwroot/i18n/id.json', 'utf8'));
  const en = JSON.parse(fs.readFileSync('src/ParentalControl.Service/wwwroot/i18n/en.json', 'utf8'));
  const src = fs.readFileSync('src/ParentalControl.Service/wwwroot/js/admin/tabs/home.js', 'utf8');
  const keys = [...src.matchAll(/t\(\s*'(admin\.(?:action|home)\.[\w.]+)'/g)].map(m => m[1]);
  assert.ok(keys.length > 10);
  for (const k of keys) assert.ok(id[k] && en[k], k);
});

test('sessionIdOf: the Kunci button gets a number, or null so it is disabled with a reason', () => {
  assert.equal(sessionIdOf({ sessionId: 3, isLocked: false }), 3);
  assert.equal(sessionIdOf({ sessionId: 0 }), 0);
  assert.equal(sessionIdOf({ id: 3 }), null, 'a session without sessionId (the audit\'s test data used "id")');
  assert.equal(sessionIdOf({ sessionId: '3' }), null);
  assert.equal(sessionIdOf({ sessionId: -1 }), null);
  assert.equal(sessionIdOf(null), null);
  assert.equal(sessionIdOf(undefined), null);
});

test('BUG-3: the real /api/admin/dashboard always sends sessionId, and Beranda uses it only through sessionIdOf', () => {
  const cs = fs.readFileSync('src/ParentalControl.Service/Web/WebServerHost.cs', 'utf8');
  // both session objects of the dashboard answer (the sessions list and each child's session) carry sessionId
  assert.ok(/session = session == null \? null : new \{ sessionId = session\.SessionId,/.test(cs), 'child session lacks sessionId');
  assert.ok(/\{\s*sessionId,\s*username = activeSession\.Username/.test(cs), 'the session list lacks sessionId');
  const home = fs.readFileSync('src/ParentalControl.Service/wwwroot/js/admin/tabs/home.js', 'utf8');
  assert.ok(/lockButton\(username, sessionIdOf\(child\.session\)/.test(home));
  assert.ok(/const sessionId = sessionIdOf\(session\)/.test(home));
});
