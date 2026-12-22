// Run: node --test tests/web/offline-redirect.test.mjs
// R7-I: the dashboard's request helper and the offline page decide where the visitor goes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offlineRedirect, api } from '../../src/ParentalControl.Service/wwwroot/js/admin/api.js';
import { nextPath, offlineView } from '../../server/internal/web/assets/js/offlinecore.js';

test('503 pc_offline and 504 pc_timeout from the VPS go to the offline page with the current path and hash', () => {
  assert.equal(offlineRedirect(503, 'pc_offline', '/admin', '#/schedule'), '/v/offline.html?next=' + encodeURIComponent('/admin#/schedule'));
  assert.equal(offlineRedirect(504, 'pc_timeout', '/admin', ''), '/v/offline.html?next=%2Fadmin');
  assert.equal(offlineRedirect(503, 'pc_offline', '/admin/x', undefined), '/v/offline.html?next=%2Fadmin%2Fx');
});

test('every other failure keeps the normal error handling (no redirect)', () => {
  for (const [s, c] of [[503, 'other'], [503, undefined], [504, 'other'], [504, undefined], [500, 'pc_offline'], [502, 'pc_timeout'], [401, 'pc_offline'], [0, 'pc_offline'], [400, 'bad'], [404, undefined]]) {
    assert.equal(offlineRedirect(s, c, '/admin', ''), null, `${s} ${c}`);
  }
});

test('the return path is always the dashboard, whatever the page URL is', () => {
  assert.equal(offlineRedirect(503, 'pc_offline', '/evil', '#x'), '/v/offline.html?next=' + encodeURIComponent('/admin#x'));
  assert.equal(offlineRedirect(503, 'pc_offline', '/administrator', ''), '/v/offline.html?next=%2Fadmin');
});

function stubBrowser(res) {
  const calls = { replace: [], href: [] };
  globalThis.location = { pathname: '/admin', hash: '#/activity', replace: (u) => calls.replace.push(u), set href(v) { calls.href.push(v); } };
  globalThis.fetch = async () => res;
  return calls;
}
const resp = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => body });

test('api(): a pc_offline answer navigates and never settles; other errors throw as before', async () => {
  const calls = stubBrowser(resp(503, '{"code":"pc_offline"}'));
  const settled = await Promise.race([api('/api/admin/x').then(() => 'resolved', () => 'rejected'), new Promise((r) => setTimeout(() => r('pending'), 30))]);
  assert.equal(settled, 'pending');
  assert.deepEqual(calls.replace, ['/v/offline.html?next=' + encodeURIComponent('/admin#/activity')]);

  const other = stubBrowser(resp(503, '{"code":"busy"}'));
  await assert.rejects(api('/api/admin/x'), { status: 503, code: 'busy' });
  assert.deepEqual(other.replace, []);

  stubBrowser(resp(500, '{"error":"boom"}'));
  await assert.rejects(api('/api/admin/x'), { status: 500, serverMessage: 'boom' });

  globalThis.fetch = async () => { throw new Error('aborted'); }; // a LAN fetch timeout: status 0, not a VPS answer
  await assert.rejects(api('/api/admin/x'), { status: 0 });
});

test('the offline page returns to next with its hash and refuses anything but admin or request', () => {
  assert.equal(nextPath('?next=' + encodeURIComponent('/admin#/schedule')), '/admin#/schedule');
  assert.equal(nextPath('?next=%2Frequest'), '/request');
  assert.equal(nextPath('?next=%2Fadmin%2Fx%3Fa%3D1%23h'), '/admin/x?a=1#h');
  assert.equal(nextPath('?next=https%3A%2F%2Fevil.example'), '/');
  assert.equal(nextPath('?next=%2F%2Fevil.example'), '/');
  assert.equal(nextPath('?next=%2Fadministrat'), '/');
  assert.equal(nextPath(''), '/');
});

test('the offline page shows the Chat button and the new lead only when chat is on', () => {
  assert.deepEqual(offlineView({ chatEnabled: true }), { chat: true, leadKey: 'vps.r7.offline_lead_chat' });
  assert.deepEqual(offlineView({ chatEnabled: false }), { chat: false, leadKey: 'offline.lead' });
  assert.deepEqual(offlineView({}), { chat: false, leadKey: 'offline.lead' });
  assert.deepEqual(offlineView(null), { chat: false, leadKey: 'offline.lead' });
});
