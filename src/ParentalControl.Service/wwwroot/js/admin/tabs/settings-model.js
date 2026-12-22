// The Settings page as data (one tab per group; routing is in settings-route.js): which group each setting belongs to, in the order shown. No DOM, so a
// node test can check that every setting sits in exactly one group (one control per setting).
//
// A group has a heading and a one-sentence hint (text keys), the settings it holds, and `vps: true`
// when those settings are stored on the VPS: they show only while the dashboard is opened through
// the VPS. On the LAN such a group shows one line that points to the VPS address instead.

export const GROUPS = Object.freeze([
  { id: 'umum', title: 'admin.grp.general.title', hint: 'admin.grp.general.hint', items: ['languages', 'theme', 'adminName', 'updates'] },
  { id: 'waktu', title: 'admin.grp.time.title', hint: 'admin.grp.time.hint', items: ['limits', 'messages'] },
  { id: 'hp-chat', title: 'admin.grp.phones.title', hint: 'admin.grp.phones.hint', items: ['devices', 'chatEnabled', 'link', 'vpsAlert'] },
  { id: 'jam-tenang', title: 'admin.grp.quiet.title', hint: 'admin.grp.quiet.hint', items: ['quietHours'], vps: true },
  { id: 'pin', title: 'admin.grp.pin.title', hint: 'admin.grp.pin.hint', items: ['pin'], vps: true },
  { id: 'riwayat', title: 'admin.grp.history.title', hint: 'admin.grp.history.hint', items: ['retention', 'storage', 'clear'], vps: true },
  { id: 'telegram', title: 'admin.grp.telegram.title', hint: 'admin.grp.telegram.hint', items: ['telegram'] },
  { id: 'keamanan', title: 'admin.grp.security.title', hint: 'admin.grp.security.hint', items: ['passkeys', 'signOut'] },
]);

// Every setting id, in page order.
export const ALL_ITEMS = Object.freeze(GROUPS.flatMap(g => g.items));

// The group a setting is in, or null.
export function groupOf(item) {
  return GROUPS.find(g => g.items.includes(item)) ?? null;
}

// Settings that exist in the old chat app's admin sheet, mapped to where they live now. The chat app
// keeps only personal items (language, theme, notifications, install).
export const MOVED_FROM_CHAT = Object.freeze({
  quietHours: 'quietHours',
  pin: 'pin',
  phones: 'devices',
  chatEnabled: 'chatEnabled',
  adminName: 'adminName',
  dayoffDefaults: 'link',
  retention: 'retention',
  storage: 'storage',
});

// What a VPS group shows: 'live' (opened through the VPS) or the line for the LAN.
export function vpsGroupMode({ viaVps }) {
  return viaVps ? 'live' : 'lan';
}
