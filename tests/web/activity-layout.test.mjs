// Run: node --test tests/web/activity-layout.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const wwwroot = new URL('../../src/ParentalControl.Service/wwwroot/', import.meta.url);
const source = await readFile(new URL('js/admin/activity-model.js', wwwroot), 'utf8');
const m = await import('data:text/javascript,' + encodeURIComponent(source));
const css = await readFile(new URL('css/admin/activity.css', wwwroot), 'utf8');

test('two panels from 1200 px, one column below', () => {
  assert.equal(m.TWO_PANEL_MIN, 1200);
  assert.equal(m.layoutFor(1200), 'two');
  assert.equal(m.layoutFor(1366), 'two');
  assert.equal(m.layoutFor(1920), 'two');
  assert.equal(m.layoutFor(1199), 'one');
  assert.equal(m.layoutFor(390), 'one');
});

test('the stylesheet switches at the same width as the model', () => {
  assert.ok(css.includes(`@media (min-width: ${m.TWO_PANEL_MIN}px)`));
  // Below it the panels are a plain column: no grid, no sticky pane, no scroll area.
  const base = css.slice(css.indexOf('Two panels'), css.indexOf('@media (min-width: 1200px)'));
  assert.ok(!/grid-template-columns/.test(base));
  assert.ok(!/overflow-y/.test(base));
  assert.ok(!/sticky/.test(base));
  const wide = css.slice(css.indexOf('@media (min-width: 1200px)'));
  assert.ok(/grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/.test(wide));
  assert.ok(/overflow-y: auto/.test(wide));
});

test('top 8 first, the rest behind "Tampilkan semua"', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ n: i }));
  const first = m.topRows(rows, false);
  assert.equal(first.shown.length, 8);
  assert.equal(first.total, 12);
  assert.equal(first.canExpand, true);
  const all = m.topRows(rows, true);
  assert.equal(all.shown.length, 12);
  assert.equal(all.canExpand, false);
  assert.equal(m.topRows(rows.slice(0, 8), false).canExpand, false);
  assert.equal(m.topRows([], false).canExpand, false);
});

test('apps are grouped by display name, with the process name as secondary text', () => {
  const rows = m.groupApps([
    { username: 'A', processName: 'msedge', displayName: 'Microsoft Edge', windowTitle: 'Docs', minutes: 20 },
    { username: 'A', processName: 'msedge_proxy', displayName: 'Microsoft Edge', windowTitle: '', minutes: 5 },
    { username: 'A', processName: 'RobloxPlayerBeta', displayName: 'Roblox', windowTitle: 'Roblox', minutes: 30 },
    { username: 'A', processName: 'family-chat', displayName: 'Chat Keluarga', windowTitle: 'Keluarga', minutes: 7 },
    { username: 'A', processName: 'oldapp', windowTitle: '', minutes: 3 }
  ], { chatName: 'Family chat' });
  assert.deepEqual(rows.map(r => [r.name, r.minutes]), [['Roblox', 30], ['Microsoft Edge', 25], ['Family chat', 7], ['oldapp', 3]]);
  assert.equal(rows[0].process, 'RobloxPlayerBeta');
  assert.equal(rows[2].process, null);        // the chat marker is never shown
  assert.equal(rows[3].process, null);        // no display name: the process name is the name, not repeated under it
});

test('the sign-in detail: the new structured form and the older English text', () => {
  assert.equal(m.loginRemainingSeconds('remaining:1740'), 1740);
  assert.equal(m.loginRemainingSeconds('Remaining: 4h 26m'), (4 * 60 + 26) * 60);
  assert.equal(m.loginRemainingSeconds(''), null);
  assert.equal(m.loginRemainingSeconds('Web Admin granted 30 min'), null);
});
