import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as push from '../../server/internal/chat/ui/assets/js/push.js';

const { isPcSession, notificationsPlan, dropPcPush } = push;

test('a PC session is told apart from a phone', () => {
  assert.ok(isPcSession({ pcSession: true }));
  assert.ok(isPcSession({ method: 'pc_session' }));
  assert.ok(!isPcSession({ method: 'device' }));
  assert.ok(!isPcSession(null));
});

test('the settings sheet on a PC session shows one line and no push controls; a phone keeps push', () => {
  assert.equal(notificationsPlan({ method: 'pc_session' }), 'pc-line');
  assert.equal(notificationsPlan({ pcSession: true }), 'pc-line');
  assert.equal(notificationsPlan({ method: 'device' }), 'push');
  assert.equal(notificationsPlan({ role: 'admin' }), 'push');
  assert.equal(notificationsPlan(null), 'push');
});

test('the PC line exists in Indonesian and English, and the unblock steps are gone', () => {
  const dir = new URL('../../server/internal/chat/ui/assets/i18n/', import.meta.url);
  const id = JSON.parse(readFileSync(new URL('id.json', dir), 'utf8'));
  const en = JSON.parse(readFileSync(new URL('en.json', dir), 'utf8'));
  assert.equal(id['chat.pcnotice.line'], 'Pesan baru muncul di pojok layar PC ini.');
  assert.equal(en['chat.pcnotice.line'], "New messages appear in the corner of this PC's screen.");
  for (const d of [id, en]) assert.ok(!Object.keys(d).some((k) => k.startsWith('chat.pcpush.')));
});

test('there is no auto-subscribe left: autoPushPlan and startPcPush are gone', () => {
  assert.equal(push.autoPushPlan, undefined);
  assert.equal(push.startPcPush, undefined);
  const app = readFileSync(new URL('../../server/internal/chat/ui/assets/js/app.js', import.meta.url), 'utf8');
  assert.ok(!app.includes('startPcPush') && !app.includes('autoPushPlan'));
});

test('dropPcPush only touches a PC session and unsubscribes a leftover subscription', async () => {
  let unsubscribed = 0;
  const sub = { unsubscribe: async () => { unsubscribed++; } };
  const reg = { pushManager: { getSubscription: async () => sub } };
  const win = { PushManager: {}, Notification: { permission: 'granted' }, navigator: { serviceWorker: { getRegistration: async () => reg, register: async () => reg, ready: Promise.resolve(reg) } } };
  assert.equal(await dropPcPush(win, { method: 'device' }), 'none');
  assert.equal(unsubscribed, 0);
  assert.equal(await dropPcPush(win, { method: 'pc_session' }), 'dropped');
  assert.equal(unsubscribed, 1);
});
