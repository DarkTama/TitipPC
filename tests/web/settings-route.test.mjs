// Run: node --test tests/web/settings-route.test.mjs
// Pengaturan tabs: the address of a tab, the tab a hash opens (deep links), the key moves of the tablist,
// and that the dashboard router hands a tab change to the page instead of remounting it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GROUPS } from '../../src/ParentalControl.Service/wwwroot/js/admin/tabs/settings-model.js';
import {
  parseSettingsHash, settingsHash, nextTab, TAB_IDS, DEFAULT_TAB, SECTION_IDS
} from '../../src/ParentalControl.Service/wwwroot/js/admin/tabs/settings-route.js';

const WWW = 'src/ParentalControl.Service/wwwroot/';

test('the tab ids are the stable ids of the eight groups', () => {
  assert.deepEqual(TAB_IDS, ['umum', 'waktu', 'hp-chat', 'jam-tenang', 'pin', 'riwayat', 'telegram', 'keamanan']);
  assert.equal(DEFAULT_TAB, 'umum');
});

test('hash and tab go both ways', () => {
  for (const id of TAB_IDS) {
    assert.equal(settingsHash(id), `#/pengaturan/${id}`);
    assert.deepEqual(parseSettingsHash(settingsHash(id)), { tab: id, section: null });
  }
  assert.equal(settingsHash('nope'), '#/pengaturan/umum');
});

test('#/pengaturan alone, or an unknown tab, opens the first tab', () => {
  assert.deepEqual(parseSettingsHash('#/pengaturan'), { tab: 'umum', section: null });
  assert.deepEqual(parseSettingsHash('#/pengaturan/'), { tab: 'umum', section: null });
  assert.deepEqual(parseSettingsHash('#/pengaturan/tidak-ada'), { tab: 'umum', section: null });
  assert.deepEqual(parseSettingsHash('#/pengaturan/%E0%A4%A'), { tab: 'umum', section: null }); // a bad escape
});

test('deep links: a section of the tab it lives in', () => {
  assert.deepEqual(parseSettingsHash('#/pengaturan/hp-chat/perangkat'), { tab: 'hp-chat', section: 'perangkat' });
  assert.deepEqual(parseSettingsHash('#/pengaturan/hp-chat/chat'), { tab: 'hp-chat', section: 'chat' });
  assert.deepEqual(parseSettingsHash('#/pengaturan/keamanan/passkey'), { tab: 'keamanan', section: 'passkey' });
  // a section that lives in another tab, or does not exist, is dropped; the tab stays
  assert.deepEqual(parseSettingsHash('#/pengaturan/umum/perangkat'), { tab: 'umum', section: null });
  assert.deepEqual(parseSettingsHash('#/pengaturan/waktu/xyz'), { tab: 'waktu', section: null });
  assert.equal(settingsHash('hp-chat', 'perangkat'), '#/pengaturan/hp-chat/perangkat');
});

test('every setting has one section id, and each lives in the tab that lists it', () => {
  const items = GROUPS.flatMap(g => g.items);
  assert.deepEqual(Object.keys(SECTION_IDS).sort(), [...items].sort());
  assert.equal(new Set(Object.values(SECTION_IDS)).size, items.length);
  for (const g of GROUPS) for (const item of g.items) {
    assert.deepEqual(parseSettingsHash(settingsHash(g.id, SECTION_IDS[item])), { tab: g.id, section: SECTION_IDS[item] });
  }
});

test('tablist keys: arrows wrap, Home and End jump, other keys are left alone', () => {
  assert.equal(nextTab('umum', 'ArrowRight'), 'waktu');
  assert.equal(nextTab('keamanan', 'ArrowRight'), 'umum');
  assert.equal(nextTab('umum', 'ArrowLeft'), 'keamanan');
  assert.equal(nextTab('pin', 'Home'), 'umum');
  assert.equal(nextTab('pin', 'End'), 'keamanan');
  assert.equal(nextTab('pin', 'a'), null);
  assert.equal(nextTab('pin', 'Tab'), null);
});

test('the router gives a tab change to the open page (no remount) and reads the tab from the address', () => {
  const main = fs.readFileSync(`${WWW}js/admin/main.js`, 'utf8');
  assert.ok(/parseSettingsHash\(hash\)/.test(main));
  assert.ok(/mounted\.view\.onRoute\(next\.params\)/.test(main));
  const page = fs.readFileSync(`${WWW}js/admin/tabs/settings.js`, 'utf8');
  assert.ok(/onRoute:/.test(page));
});

test('every tab title and the tablist label exist in both languages', () => {
  for (const lang of ['id', 'en']) {
    const d = JSON.parse(fs.readFileSync(`${WWW}i18n/${lang}.json`, 'utf8'));
    assert.ok(d['admin.r7.set.tabs']);
    for (const g of GROUPS) assert.ok(d[g.title], `${lang} ${g.title}`);
  }
});
