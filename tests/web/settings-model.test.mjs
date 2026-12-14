// Run: node --test tests/web/settings-model.test.mjs
// The dashboard Settings page: every setting is in exactly one group, every group has a heading and a
// one-sentence hint in both languages, and the chat app's old admin settings all have a home here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GROUPS, ALL_ITEMS, groupOf, MOVED_FROM_CHAT, vpsGroupMode } from '../../src/ParentalControl.Service/wwwroot/js/admin/tabs/settings-model.js';

const WWW = 'src/ParentalControl.Service/wwwroot/';
const read = (p) => fs.readFileSync(p, 'utf8');
const dict = (lang) => JSON.parse(read(`${WWW}i18n/${lang}.json`));

test('each setting is in exactly one group', () => {
  assert.equal(new Set(ALL_ITEMS).size, ALL_ITEMS.length, 'a setting is listed twice: ' + ALL_ITEMS.filter((x, i) => ALL_ITEMS.indexOf(x) !== i));
  for (const id of ALL_ITEMS) assert.equal(GROUPS.filter((g) => g.items.includes(id)).length, 1, id);
  assert.equal(groupOf('quietHours').id, 'jam-tenang');
  assert.equal(groupOf('nope'), null);
});

test('the groups are the eight the owner asked for, in order, and every group holds something', () => {
  assert.deepEqual(GROUPS.map((g) => g.id), ['umum', 'waktu', 'hp-chat', 'jam-tenang', 'pin', 'riwayat', 'telegram', 'keamanan']);
  for (const g of GROUPS) assert.ok(g.items.length > 0, g.id);
});

test('quiet hours, PIN and history are the VPS groups; the rest saves through the PC', () => {
  assert.deepEqual(GROUPS.filter((g) => g.vps).map((g) => g.id), ['jam-tenang', 'pin', 'riwayat']);
  assert.equal(vpsGroupMode({ viaVps: true }), 'live');
  assert.equal(vpsGroupMode({ viaVps: false }), 'lan');
});

test('every group has a heading and a one-sentence hint in Indonesian and English', () => {
  for (const lang of ['id', 'en']) {
    const d = dict(lang);
    for (const g of GROUPS) {
      assert.ok(d[g.title] && d[g.title].length < 40, `${lang} ${g.title}`);
      const hint = d[g.hint];
      assert.ok(hint, `${lang} ${g.hint}`);
      assert.equal((hint.match(/[.!?](\s|$)/g) || []).length, 1, `${lang} ${g.hint} is not one sentence: ${hint}`);
    }
  }
});

test('every chat-settings text exists in both languages and no Indonesian label says "retention"', () => {
  const id = dict('id');
  const en = dict('en');
  const keys = Object.keys(id).filter((k) => k.startsWith('admin.chatset.') || k.startsWith('admin.grp.'));
  assert.ok(keys.length > 40);
  for (const k of keys) assert.ok(k in en, `${k} missing in en`);
  for (const k of Object.keys(en).filter((k) => k.startsWith('admin.chatset.') || k.startsWith('admin.grp.'))) assert.ok(k in id, `${k} missing in id`);
  for (const k of keys) assert.ok(!/retention/i.test(id[k]), `${k}: ${id[k]}`);
  assert.equal(id['admin.chatset.retention.label'], 'Simpan riwayat chat selama');
});

test('every setting of the chat app\'s old admin sheet has a place in the dashboard', () => {
  for (const [was, now] of Object.entries(MOVED_FROM_CHAT)) assert.ok(ALL_ITEMS.includes(now), `${was} -> ${now}`);
  // quiet hours, PIN, phone list, chat on/off, admin name, day-off defaults, history, storage
  assert.equal(Object.keys(MOVED_FROM_CHAT).length, 8);
});

test('the page builds a control for every setting id (no id is only in the model)', () => {
  const src = read(`${WWW}js/admin/tabs/settings.js`) + read(`${WWW}js/admin/tabs/settings-chat.js`);
  for (const id of ALL_ITEMS) {
    // card/parts keys in settings.js, the device section's keys, or the VPS cards' node map
    assert.ok(src.split(String.fromCharCode(10)).some((l) => (' ' + l).includes(' ' + id + ':') || l.trim() === id), `${id} has no control`);
  }
  assert.ok(/devices: devicesSlot/.test(src) && /passkeys: passkeysSlot/.test(src));
  assert.ok(/quietHours: quiet\.root/.test(src) && /pin: pin\.root/.test(src) && /retention: retention\.root/.test(src) && /storage: storage\.root/.test(src));
});

test('the quiet-hours row is one row: two labelled time inputs and a dash', () => {
  const src = read(`${WWW}js/admin/tabs/settings-chat.js`);
  assert.ok(/class: 'quiet-times'/.test(src));
  assert.equal((src.match(/type: 'time'/g) || []).length, 2);
  assert.equal((src.match(/'aria-label': t\('admin\.chatset\.quiet\.(from|to)'/g) || []).length, 2);
  const css = read(`${WWW}css/admin/settings.css`);
  assert.ok(/\.quiet-times \{[^}]*display: flex/.test(css));
  assert.ok(!/\.quiet-times \{[^}]*flex-wrap/.test(css), 'the row must not wrap');
});

test('nothing in the chat app still has an admin settings section', () => {
  const main = read('server/internal/family/ui/assets/js/main.js');
  assert.ok(!/registerSettingsSection/.test(main));
  assert.ok(!/mountAdminSettings/.test(read('server/internal/family/ui/assets/js/screens.js')));
});

test('the settings page is tabs: no collapsibles, no group summaries, no scroll-spy, and no permanent gold Save', () => {
  const src = read(`${WWW}js/admin/tabs/settings.js`) + read(`${WWW}js/admin/tabs/settings-chat.js`);
  assert.ok(/role: 'tablist'/.test(src) && /role: 'tab'/.test(src) && /role: 'tabpanel'/.test(src) && /'aria-controls'/.test(src));
  for (const gone of ['aria-expanded', 'group-toggle', 'group-summary', 'IntersectionObserver', 'groupSummary', 'GROUP_STATE_KEY', 'settings-pills']) {
    assert.ok(!src.includes(gone), `${gone} is back`);
  }
  assert.ok(!/btn-primary btn-block[^\n]*t\('common\.save'\)/.test(src), 'a gold Simpan is back');
  assert.ok((src.match(/saveWhenDirty\(/g) || []).length >= 5);
  const css = read(`${WWW}css/admin/settings.css`);
  assert.ok(/\.settings-tabs \{[^}]*position: sticky/.test(css));
  assert.ok(/\.settings-tabs \{[^}]*overflow-x: auto/.test(css) && !/\.settings-tabs \{[^}]*flex-wrap/.test(css), 'the bar scrolls sideways, it does not wrap');
  assert.ok(/\.settings-tab \{[^}]*min-height: 44px/.test(css));
  assert.ok(!fs.existsSync(`${WWW}js/admin/tabs/settings-spy.js`));
});
