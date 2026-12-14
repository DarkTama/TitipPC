import { test } from 'node:test';
import assert from 'node:assert/strict';
import { init, payloadOf } from '../../server/internal/family/ui/assets/js/main.js';

test('payloadOf reads objects, JSON strings and junk', () => {
  assert.deepEqual(payloadOf({ payload: { a: 1 } }), { a: 1 });
  assert.deepEqual(payloadOf({ payload: '{"b":2}' }), { b: 2 });
  assert.deepEqual(payloadOf({ payload: 'nope' }), {});
  assert.deepEqual(payloadOf({}), {});
  assert.deepEqual(payloadOf(null), {});
});

test('init plugs the family layer into every chat hook', async () => {
  const got = { kinds: [], frames: [], routes: [], tabs: [], headers: 0, settings: 0, senders: 0, badges: 0 };
  const registry = {
    registerKindRenderer: (k) => got.kinds.push(k),
    registerFrameHook: (f) => got.frames.push(f),
    registerRoute: (r) => got.routes.push(r),
    registerTab: (spec) => got.tabs.push(spec),
    registerHeaderAction: () => got.headers++,
    registerSettingsSection: () => got.settings++,
    registerSender: () => got.senders++,
    registerNameBadge: () => got.badges++,
  };
  await init({ registry, me: () => ({ role: 'child' }), meta: () => ({ pcOnline: true }) });
  assert.deepEqual(got.kinds.sort(), ['card', 'system']);
  assert.deepEqual([...new Set(got.frames)].sort(), ['atpc', 'card', 'ready', 'snapshot']);
  assert.deepEqual(got.routes, [], 'the tab owns #/fam and #/ask');
  assert.equal(got.tabs.length, 1);
  assert.equal(got.tabs[0].id, 'fam');
  assert.equal(got.tabs[0].default, true);
  assert.deepEqual(got.tabs[0].routes, ['ask']);
  assert.equal(got.headers, 1, 'one header action: the Dasbor link');
  assert.equal(got.settings, 0, 'the chat settings sheet has no admin section any more');
  assert.equal(got.senders, 1);
  assert.equal(got.badges, 1);
});

test('asks go through the outbox: sender registered, retries reuse the outbox client id', async () => {
  const { makeAskSender, directConvId } = await import('../../server/internal/family/ui/assets/js/asks.js');
  const { createOutbox } = await import('../../server/internal/chat/ui/assets/js/outbox.js');

  const senders = {};
  const registry = {
    registerKindRenderer() {}, registerFrameHook() {}, registerRoute() {}, registerTab() {},
    registerHeaderAction() {}, registerSettingsSection() {}, registerNameBadge() {},
    registerSender: (kind, fn) => (senders[kind] = fn),
  };
  await init({ registry, me: () => ({ role: 'child' }), meta: () => ({}) });
  assert.equal(typeof senders.ask, 'function');

  const adm = [{ role: 'admin', mode: 'participant' }, { role: 'child', mode: 'participant' }];
  const pair = [{ role: 'child', mode: 'participant' }, { role: 'child', mode: 'participant' }];
  assert.equal(directConvId([{ id: 1, kind: 'group', members: adm }, { id: 7, kind: 'direct', members: adm }]), 7);
  // The private chat with a sibling comes first by id but is not the chat with the admin.
  assert.equal(directConvId([{ id: 3, kind: 'direct', members: pair }, { id: 7, kind: 'direct', members: adm }]), 7);
  assert.equal(directConvId([{ id: 3, kind: 'direct', members: pair }]), 0);
  assert.equal(directConvId([]), 0);

  // A fake outbox storage and a flaky api: first call has no network, second works.
  const rows = new Map();
  const storage = {
    getAll: async () => [...rows.values()], put: async (r) => rows.set(r.clientId, { ...r }),
    remove: async (id) => rows.delete(id), clear: async () => rows.clear(),
  };
  const outbox = createOutbox(storage, { makeId: () => 'outbox-client-0001' });
  const seen = [];
  let online = false;
  const api = {
    ask: async (body) => {
      seen.push(body);
      return online ? { ok: true, status: 200, body: { id: 5 } } : { ok: false, status: 0, body: { code: 'network' } };
    },
  };
  const sender = makeAskSender(api);

  const item = await outbox.enqueue({ conv: 7, kind: 'ask', payload: { kind: 'extra_time', minutes: 30, reason: 'PR' } });
  assert.equal((await outbox.list()).length, 1, 'one pending item while offline');
  await outbox.flush(sender);
  let left = await outbox.list();
  assert.equal(left.length, 1);
  assert.equal(left[0].state, 'pending', 'a network error leaves it pending');

  online = true;
  await outbox.flush(sender);
  assert.equal((await outbox.list()).length, 0, 'the answer clears the outbox');
  assert.equal(seen.length, 2);
  assert.equal(seen[0].clientId, item.clientId);
  assert.equal(seen[1].clientId, item.clientId, 'a retry is the same ask');
  assert.deepEqual({ ...seen[1], clientId: undefined }, { kind: 'extra_time', minutes: 30, reason: 'PR', clientId: undefined });

  // A refusal is final: marked failed, not held.
  const bad = createOutbox({ ...storage }, { makeId: () => 'outbox-client-0002' });
  await bad.enqueue({ conv: 7, kind: 'ask', payload: { kind: 'turn' } });
  await bad.flush(makeAskSender({ ask: async () => ({ ok: false, status: 409, body: { code: 'request.pending' } }) }));
  const [failed] = await bad.list();
  assert.equal(failed.state, 'failed');
  assert.equal(failed.error, 'request.pending');
});

// The "Dasbor" link: a header action only an admin gets, pointing at the PC dashboard.
test('the Dasbor header link is for admins only and goes to /admin', async () => {
  const fake = () => {
    const node = { children: [], append(...c) { this.children.push(...c); }, set textContent(v) { this.text = v; } };
    return node;
  };
  const had = globalThis.document;
  try {
    const made = {};
    for (const role of ['admin', 'child', undefined]) {
      let action = null;
      const registry = {
        registerKindRenderer() {}, registerFrameHook() {}, registerRoute() {}, registerTab() {}, registerSender() {},
        registerNameBadge() {}, registerSettingsSection() {}, registerHeaderAction: (fn) => { action = fn; },
      };
      await init({ registry, me: () => ({ role }), meta: () => ({}) });
      globalThis.document = { createElement: fake }; // only while the action draws
      made[role] = action({ icon: () => ({ icon: true }) });
      globalThis.document = had;
    }
    assert.ok(made.admin, 'admin gets the link');
    assert.equal(made.admin.href, '/admin');
    assert.equal(made.admin.className, 'dash-link');
    assert.equal(made.child, null);
    assert.equal(made[undefined], null, 'no link before the role is known');
  } finally {
    globalThis.document = had;
  }
});
