// Run: node --test tests/web/r7-presence-strip.test.mjs
// R7-I: the status strip's priority and dismissal, the "terakhir dilihat" wording, presence in the store,
// and the family layer's "PC mati" note, "di PC" note and "Dasbor (PC mati)" link.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { netNote, stripNote, settleDismissed, NET_GRACE_MS } from '../../server/internal/chat/ui/assets/js/statusstrip.js';
import { lastSeenParts, seenText, presenceLine, onlineCount } from '../../server/internal/chat/ui/assets/js/presence.js';
import { createStore } from '../../server/internal/chat/ui/assets/js/store.js';
import { init } from '../../server/internal/family/ui/assets/js/main.js';

// ---- the strip ----

test('the connection note waits for the grace time and says offline or connecting', () => {
  assert.equal(netNote({ down: false, downMs: 99999, navOnline: true }), null);
  assert.equal(netNote({ down: true, downMs: NET_GRACE_MS - 1, navOnline: true }), null, 'a quick reconnect never flashes');
  const connecting = netNote({ down: true, downMs: NET_GRACE_MS, navOnline: true });
  assert.deepEqual([connecting.key, connecting.spinner, connecting.dismissible], ['chat.r7.net_connecting', true, false]);
  const offline = netNote({ down: true, downMs: 5000, navOnline: false });
  assert.deepEqual([offline.key, offline.spinner, offline.dismissible], ['chat.r7.net_offline', false, false]);
});

test('priority: the connection first, then the provider note, then nothing', () => {
  const pc = { id: 'pc-off', text: 'PC mati', dismissible: true };
  const down = { down: true, downMs: 3000, navOnline: true };
  assert.equal(stripNote({ net: down, providerNotes: [pc] }).id, 'net');
  assert.equal(stripNote({ net: { down: false }, providerNotes: [pc] }).id, 'pc-off');
  assert.equal(stripNote({ net: { down: false }, providerNotes: [pc] }).tone, 'neutral');
  assert.equal(stripNote({ net: { down: false }, providerNotes: [] }), null);
  assert.equal(stripNote({ net: { down: true, downMs: 100 }, providerNotes: [] }), null);
  assert.equal(stripNote({ net: { down: false }, providerNotes: [null, { id: 'x', text: '' }] }), null);
});

test('a dismissed provider note stays closed until its state changes; the connection note cannot be closed', () => {
  const pc = { id: 'pc-off', text: 'PC mati', dismissible: true };
  const dismissed = new Set(['pc-off']);
  assert.equal(stripNote({ net: { down: false }, providerNotes: [pc], dismissed }), null);
  // the PC starts: the note is gone, so its dismissal is forgotten ...
  settleDismissed(dismissed, []);
  assert.equal(dismissed.size, 0);
  // ... and when it stops again the note is back
  assert.equal(stripNote({ net: { down: false }, providerNotes: [pc], dismissed }).id, 'pc-off');
  // the connection note ignores dismissals
  assert.equal(stripNote({ net: { down: true, downMs: 4000, navOnline: true }, providerNotes: [], dismissed: new Set(['net']) }).id, 'net');
  // a note that is still on keeps its dismissal
  const keep = settleDismissed(new Set(['pc-off']), [pc]);
  assert.ok(keep.has('pc-off'));
});

// ---- "terakhir dilihat" ----

const t = (key, v = {}) => key + (v.n !== undefined ? ':' + v.n : '') + (v.time ? ':' + v.time : '') + (v.when ? ':' + v.when : '');
const TZ = 'Asia/Jakarta';
// 2026-12-14 12:00 Jakarta = 05:00 UTC
const NOW = Date.UTC(2026, 11, 14, 5, 0, 0) / 1000;
const at = (d, h, m) => Date.UTC(2026, 11, d, h - 7, m, 0) / 1000; // a Jakarta wall-clock time

test('last seen: just now, minutes ago, today, yesterday, older', () => {
  assert.equal(lastSeenParts(0, NOW), null);
  assert.deepEqual(lastSeenParts(NOW - 30, NOW, { tz: TZ }), { key: 'chat.r7.seen_now' });
  assert.deepEqual(lastSeenParts(NOW - 10 * 60, NOW, { tz: TZ }), { key: 'chat.r7.seen_min', n: 10 });
  assert.equal(lastSeenParts(at(14, 8, 15), NOW, { tz: TZ }).key, 'chat.r7.seen_today');
  assert.equal(lastSeenParts(at(13, 21, 3), NOW, { tz: TZ }).key, 'chat.r7.seen_yesterday');
  assert.equal(lastSeenParts(at(2, 9, 12), NOW, { tz: TZ }).key, 'chat.r7.seen_date');
  // the day follows the zone: 23:30 Jakarta yesterday is "yesterday", not "today", though it is 12 h before in UTC terms
  assert.equal(lastSeenParts(at(13, 23, 30), NOW, { tz: TZ }).key, 'chat.r7.seen_yesterday');
});

test('last seen text uses datefmt: "kemarin 21.03" and "Rab, 2 Des 09.12"', () => {
  const o = { t: (k, v) => ({ 'chat.r7.seen_yesterday': 'kemarin ' + v?.time, 'chat.r7.seen_date': v?.when, 'chat.r7.seen_min': v?.n + ' menit lalu' }[k] || k), lang: 'id', tz: TZ };
  assert.equal(seenText(at(13, 21, 3), NOW, o), 'kemarin 21.03');
  assert.equal(seenText(at(2, 9, 12), NOW, o), 'Rab, 2 Des 09.12');
  assert.equal(seenText(NOW - 600, NOW, o), '10 menit lalu');
  assert.equal(seenText(0, NOW, o), '');
  // a different year shows the year
  assert.match(seenText(Date.UTC(2025, 11, 2, 2, 12) / 1000, NOW, o), /2025/);
});

test('the direct-chat line: online, or last seen, or nothing for a person never seen', () => {
  const o = { t, lang: 'id', tz: TZ };
  assert.deepEqual(presenceLine({ online: true }, NOW, o), { online: true, text: 'chat.r7.online' });
  assert.deepEqual(presenceLine({ online: false, lastSeenAt: NOW - 600 }, NOW, o), { online: false, text: 'chat.r7.seen_min:10' });
  assert.deepEqual(presenceLine({ online: false }, NOW, o), { online: false, text: '' });
  assert.deepEqual(presenceLine(null, NOW, o), { online: false, text: '' });
});

test('the family group counts who is online; the viewer counts as online', () => {
  const members = [{ personId: 1, online: false }, { personId: 2, online: true }, { personId: 3, online: false }, { personId: 4, online: true }];
  assert.equal(onlineCount(members, 1), 3, 'two others plus me');
  assert.equal(onlineCount(members, 3), 3);
  assert.equal(onlineCount(members, 99), 2, 'a viewer who is not a member adds nothing');
  assert.equal(onlineCount([], 1), 0);
});

// ---- presence in the store ----

test('a presence frame updates that person in every conversation, without a full change event', () => {
  const store = createStore();
  store.applyMe({ personId: 1, role: 'admin', name: 'A', convs: [
    { id: 10, kind: 'direct', members: [{ personId: 1, name: 'A' }, { personId: 2, name: 'B', online: false }] },
    { id: 11, kind: 'group', members: [{ personId: 1, name: 'A' }, { personId: 2, name: 'B' }, { personId: 3, name: 'C' }] },
  ] });
  let changes = 0;
  let presence = 0;
  store.subscribe(() => changes++);
  store.onPresence(() => presence++);
  store.applyPresence({ t: 'presence', personId: 2, online: true, lastSeenAt: 0 });
  assert.equal(store.conv(10).members[1].online, true);
  assert.equal(store.conv(11).members[1].online, true);
  assert.equal(store.conv(11).members[2].online, undefined);
  store.applyPresence({ t: 'presence', personId: 2, online: false, lastSeenAt: 1234 });
  assert.equal(store.conv(10).members[1].online, false);
  assert.equal(store.conv(10).members[1].lastSeenAt, 1234);
  assert.equal(changes, 0, 'threads are not re-rendered by presence');
  assert.equal(presence, 2);
  store.applyPresence({ personId: 'x' }); // junk is ignored
  assert.equal(presence, 2);
});

// ---- the family layer ----

function makeRegistry(extra = {}) {
  const got = { status: null, note: null, header: null, frames: {}, notified: 0 };
  const registry = {
    registerKindRenderer() {}, registerRoute() {}, registerTab() {}, registerSender() {}, registerNameBadge() {}, registerSettingsSection() {},
    registerFrameHook: (type, fn) => { (got.frames[type] ||= []).push(fn); },
    registerHeaderAction: (fn) => { got.header = fn; },
    registerStatusProvider: (fn) => { got.status = fn; },
    registerPresenceNote: (fn) => { got.note = fn; },
    notifyStatus: () => { got.notified++; },
    ...extra,
  };
  return { got, registry };
}
const fire = (got, type, frame) => (got.frames[type] || []).forEach((fn) => fn(frame));

test('PC mati: the note differs for a child and for the admin, and is silent until the state is known', async () => {
  for (const [role, key] of [['child', 'fam.r7.pc_off_child'], ['admin', 'fam.r7.pc_off_admin']]) {
    const { got, registry } = makeRegistry();
    await init({ registry, me: () => ({ role }), meta: () => ({}) });
    assert.equal(got.status(), null, 'unknown: nothing');
    fire(got, 'snapshot', { pcOnline: true });
    assert.equal(got.status(), null, 'on: nothing');
    fire(got, 'snapshot', { pcOnline: false });
    const n = got.status();
    assert.deepEqual([n.id, n.text, n.tone, n.dismissible], ['pc-off', key, 'neutral', true]);
    assert.ok(got.notified >= 2, 'every change tells the strip');
    fire(got, 'ready', { pcOnline: true });
    assert.equal(got.status(), null);
  }
});

test('"di PC" is shown for the children the server named, to the admin only', async () => {
  const admin = makeRegistry();
  await init({ registry: admin.registry, me: () => ({ role: 'admin' }), meta: () => ({ pcOnline: true, atPc: [7] }) });
  assert.equal(admin.got.note({ personId: 7, role: 'child' }), 'fam.r7.at_pc');
  assert.equal(admin.got.note({ personId: 8, role: 'child' }), null);
  fire(admin.got, 'atpc', { t: 'atpc', persons: [8] });
  assert.equal(admin.got.note({ personId: 7, role: 'child' }), null);
  assert.equal(admin.got.note({ personId: 8, role: 'child' }), 'fam.r7.at_pc');
  assert.equal(admin.got.note({ personId: 8, role: 'admin' }), null);
  const kid = makeRegistry();
  await init({ registry: kid.registry, me: () => ({ role: 'child' }), meta: () => ({ atPc: [7] }) });
  assert.equal(kid.got.note({ personId: 7, role: 'child' }), null, 'a child never learns where another child is');
});

test('the Dasbor link becomes "Dasbor (PC mati)" and stops being a link while the PC is off', async () => {
  const had = globalThis.document;
  const fake = (tag) => ({ tag, children: [], attrs: {}, append(...c) { this.children.push(...c); }, setAttribute(k, v) { this.attrs[k] = v; }, set textContent(v) { this.text = v; } });
  try {
    const { got, registry } = makeRegistry();
    await init({ registry, me: () => ({ role: 'admin' }), meta: () => ({ pcOnline: true }) });
    globalThis.document = { createElement: fake };
    let a = got.header({ icon: () => ({}) });
    assert.equal([a.tag, a.href].join(' '), 'a /admin');
    fire(got, 'snapshot', { pcOnline: false });
    a = got.header({ icon: () => ({}) });
    assert.equal(a.tag, 'span');
    assert.equal(a.href, undefined);
    assert.equal(a.attrs['aria-disabled'], 'true');
    assert.match(a.className, /dash-off/);
    assert.equal(a.children[1].text, 'fam.r7.dash_off');
  } finally {
    globalThis.document = had;
  }
});

test('a stale ready meta does not undo what the snapshot and atpc frames said', async () => {
  const { got, registry } = makeRegistry();
  let listener = null;
  let meta = { pcOnline: true, atPc: [7] };
  const first = meta;
  const store = { subscribe: (fn) => { listener = fn; }, touchPresence() {} };
  await init({ registry, store, me: () => ({ role: 'admin' }), meta: () => meta });
  fire(got, 'snapshot', { pcOnline: false });
  fire(got, 'atpc', { persons: [] });
  listener(); // any later store change re-reads the same old meta
  assert.ok(got.status(), 'the PC stays off');
  assert.equal(got.note({ personId: 7, role: 'child' }), null, '"di PC" stays gone');
  meta = { pcOnline: true, atPc: [9] }; // a new meta object (a poll or a reconnect) does count
  listener();
  assert.equal(got.status(), null);
  assert.equal(got.note({ personId: 9, role: 'child' }), 'fam.r7.at_pc');
});
