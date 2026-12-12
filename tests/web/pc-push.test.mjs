import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoPushPlan, isPcSession, startPcPush, ASKED_KEY } from '../../server/internal/chat/ui/assets/js/push.js';

const base = { pcSession: true, supported: true, standalone: false, isIOS: false, permission: 'default', subscribed: false, asked: false };

test('granted without a subscription subscribes at once, with no prompt', () => {
  assert.equal(autoPushPlan({ ...base, permission: 'granted' }), 'subscribe');
});

test('granted and already subscribed only tells the server again (a new session lost its rows)', () => {
  assert.equal(autoPushPlan({ ...base, permission: 'granted', subscribed: true }), 'sync');
  assert.equal(autoPushPlan({ ...base, permission: 'granted', subscribed: true, asked: true }), 'sync');
});

test('default waits for a gesture, and only until it was asked once', () => {
  assert.equal(autoPushPlan(base), 'wait-gesture');
  assert.equal(autoPushPlan({ ...base, asked: true }), 'none');
});

test('denied does nothing', () => {
  assert.equal(autoPushPlan({ ...base, permission: 'denied' }), 'none');
});

test('not a PC session, unsupported, or iPhone outside the installed app: nothing', () => {
  assert.equal(autoPushPlan({ ...base, pcSession: false, permission: 'granted' }), 'none');
  assert.equal(autoPushPlan({ ...base, supported: false, permission: 'granted' }), 'none');
  assert.equal(autoPushPlan({ ...base, isIOS: true, permission: 'granted' }), 'none');
  assert.equal(autoPushPlan({ ...base, isIOS: true, standalone: true, permission: 'granted' }), 'subscribe');
});

test('a PC session is told by the me answer', () => {
  assert.ok(isPcSession({ pcSession: true }));
  assert.ok(isPcSession({ method: 'pc_session' }));
  assert.ok(!isPcSession({ method: 'device' }));
  assert.ok(!isPcSession(null));
});

function fakeWin({ permission, subscription = null }) {
  const store = new Map();
  const listeners = {};
  const calls = { asks: 0, subscribed: [] };
  const sub = subscription || { toJSON: () => ({ endpoint: 'https://push/x', keys: { p256dh: 'k', auth: 'a' } }) };
  const reg = { pushManager: { getSubscription: async () => subscription, subscribe: async () => sub } };
  const win = {
    Notification: { permission, requestPermission: async () => { calls.asks++; win.Notification.permission = 'granted'; return 'granted'; } },
    PushManager: {},
    navigator: { serviceWorker: { getRegistration: async () => reg, register: async () => reg, ready: Promise.resolve(reg) } },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    document: {
      addEventListener: (ev, fn) => { (listeners[ev] ||= []).push(fn); },
      removeEventListener: (ev, fn) => { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); },
    },
  };
  return { win, store, listeners, calls };
}
const api = (calls) => ({ pushKey: async () => ({ key: 'AAAA' }), pushSubscribe: async (b) => { calls.subscribed.push(b.endpoint); } });

test('startPcPush: granted + subscribed re-registers without asking', async () => {
  const f = fakeWin({ permission: 'granted', subscription: { toJSON: () => ({ endpoint: 'https://push/old', keys: { p256dh: 'k', auth: 'a' } }) } });
  assert.equal(await startPcPush(f.win, api(f.calls), { method: 'pc_session' }), 'sync');
  assert.deepEqual(f.calls.subscribed, ['https://push/old']);
});

test('startPcPush: default asks once, on the first gesture, and remembers', async () => {
  const f = fakeWin({ permission: 'default' });
  assert.equal(await startPcPush(f.win, api(f.calls), { pcSession: true }), 'wait-gesture');
  assert.equal(f.calls.asks, 0, 'nothing is asked on load');
  assert.equal(f.listeners.pointerdown.length, 1);
  f.listeners.pointerdown[0]();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(f.calls.asks, 1);
  assert.equal(f.store.get(ASKED_KEY), '1');
  assert.equal((f.listeners.pointerdown || []).length, 0, 'the listener is gone after the first gesture');
  // next open: asked already
  f.win.Notification.permission = 'default';
  assert.equal(await startPcPush(f.win, api(f.calls), { pcSession: true }), 'none');
});

test('startPcPush: denied and non-PC sessions do nothing', async () => {
  const d = fakeWin({ permission: 'denied' });
  assert.equal(await startPcPush(d.win, api(d.calls), { pcSession: true }), 'none');
  const p = fakeWin({ permission: 'granted' });
  assert.equal(await startPcPush(p.win, api(p.calls), { method: 'device' }), 'none');
  assert.equal(p.calls.subscribed.length, 0);
});
