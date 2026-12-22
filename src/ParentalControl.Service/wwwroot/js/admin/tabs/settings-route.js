// Pengaturan tabs as a pure model (no DOM): the address of a tab, the tab a hash opens, and the key moves of
// a tablist. The address is  #/pengaturan/<group-id>[/<section-id>]  (group ids are in settings-model.js).
// "#/pengaturan" alone opens the first tab. A section id scrolls to that block inside the tab.
import { GROUPS } from './settings-model.js';

export const SETTINGS_HASH = '#/pengaturan';

// The section ids of a hash (item id -> the short word in the address). One per setting block.
export const SECTION_IDS = Object.freeze({
  languages: 'bahasa', theme: 'tema', adminName: 'nama-admin', updates: 'pembaruan',
  limits: 'batas', messages: 'pesan',
  devices: 'perangkat', chatEnabled: 'chat', link: 'hubungkan', vpsAlert: 'peringatan-vps',
  quietHours: 'jam-tenang', pin: 'pin',
  retention: 'retensi', storage: 'penyimpanan', clear: 'hapus',
  telegram: 'telegram', passkeys: 'passkey', signOut: 'keluar'
});

export const TAB_IDS = Object.freeze(GROUPS.map(g => g.id));
export const DEFAULT_TAB = TAB_IDS[0];

const decode = text => {
  try { return decodeURIComponent(text); } catch { return ''; }
};

// The tab and section a hash asks for. An unknown tab falls back to the first; an unknown section is dropped
// (or a section that lives in another tab: the tab wins).
export function parseSettingsHash(hash) {
  const [, head = '', group = '', section = ''] = String(hash ?? '').split('/');
  if (head !== 'pengaturan') return { tab: DEFAULT_TAB, section: null };
  const tab = TAB_IDS.includes(decode(group)) ? decode(group) : DEFAULT_TAB;
  const wanted = decode(section);
  const item = Object.keys(SECTION_IDS).find(id => SECTION_IDS[id] === wanted);
  const inTab = item && GROUPS.find(g => g.id === tab).items.includes(item);
  return { tab, section: inTab ? wanted : null };
}

export function settingsHash(tab, section = null) {
  const id = TAB_IDS.includes(tab) ? tab : DEFAULT_TAB;
  return `${SETTINGS_HASH}/${id}${section ? `/${section}` : ''}`;
}

// The tab that follows a key in a tablist (arrows wrap, Home and End jump), or null for any other key.
export function nextTab(current, key, ids = TAB_IDS) {
  const at = Math.max(0, ids.indexOf(current));
  if (key === 'ArrowRight' || key === 'ArrowDown') return ids[(at + 1) % ids.length];
  if (key === 'ArrowLeft' || key === 'ArrowUp') return ids[(at - 1 + ids.length) % ids.length];
  if (key === 'Home') return ids[0];
  if (key === 'End') return ids[ids.length - 1];
  return null;
}
