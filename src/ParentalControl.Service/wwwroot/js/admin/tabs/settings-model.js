// The Settings page as data: which group each setting belongs to, in the order shown. No DOM, so a
// node test can check that every setting sits in exactly one group (one control per setting).
//
// A group has a heading and a one-sentence hint (text keys), the settings it holds, and `vps: true`
// when those settings are stored on the VPS: they show only while the dashboard is opened through
// the VPS. On the LAN such a group shows one line that points to the VPS address instead.

export const GROUPS = Object.freeze([
  { id: 'general', title: 'admin.grp.general.title', hint: 'admin.grp.general.hint', items: ['languages', 'theme', 'adminName', 'updates'] },
  { id: 'time', title: 'admin.grp.time.title', hint: 'admin.grp.time.hint', items: ['limits', 'messages'] },
  { id: 'phones', title: 'admin.grp.phones.title', hint: 'admin.grp.phones.hint', items: ['chatEnabled', 'link', 'devices', 'vpsAlert'] },
  { id: 'quiet', title: 'admin.grp.quiet.title', hint: 'admin.grp.quiet.hint', items: ['quietHours'], vps: true },
  { id: 'pin', title: 'admin.grp.pin.title', hint: 'admin.grp.pin.hint', items: ['pin'], vps: true },
  { id: 'history', title: 'admin.grp.history.title', hint: 'admin.grp.history.hint', items: ['retention', 'storage'], vps: true },
  { id: 'telegram', title: 'admin.grp.telegram.title', hint: 'admin.grp.telegram.hint', items: ['telegram'] },
  { id: 'security', title: 'admin.grp.security.title', hint: 'admin.grp.security.hint', items: ['passkeys', 'signOut'] },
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

// ─ Collapsible groups. The open or closed state is kept per device (localStorage, key GROUP_STATE_KEY).
// Groups that are rarely used start closed; every other group starts open.
export const GROUP_STATE_KEY = 'pc.settings.groups';
export const CLOSED_BY_DEFAULT = Object.freeze(['history', 'telegram', 'security']);

// The saved state as { groupId: boolean }, or {} when it is missing or damaged.
export function parseGroupState(raw) {
  try {
    const value = JSON.parse(raw ?? '');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === 'boolean'));
  } catch {
    return {};
  }
}

export function groupIsOpen(id, saved = {}) {
  return typeof saved[id] === 'boolean' ? saved[id] : !CLOSED_BY_DEFAULT.includes(id);
}

// ─ One-line summary of a group's current values, shown next to its heading.
// groupSummary(id, { settings, dashLang, childLang, theme, vps, t }) -> string ('' when nothing is known yet).
//   settings: the /api/admin/settings answer (null before it arrives); t: the translate function.
//   vps: what the VPS cards know: { quiet: [{ name, from, to }], pinned, pinTotal, retentionMonths, freePercent, passkeys }.
export function groupSummary(id, { settings, dashLang, childLang, theme, vps = {}, t }) {
  const s = settings;
  const langName = code => t(code === 'en' ? 'common.lang.en' : 'common.lang.id');
  const parts = [];
  switch (id) {
    case 'general':
      parts.push(t('admin.settings.sum.lang', { dash: langName(dashLang), child: s?.languagePreset ? langName(childLang ?? s.languagePreset) : '…' }));
      parts.push(t('admin.settings.sum.theme', { theme: t(`common.theme.${theme}`) }));
      break;
    case 'time': {
      if (!s) return t('admin.settings.sum.loading');
      const list = String(s.alertIntervals ?? '').trim();
      parts.push(list ? t('admin.settings.sum.intervals', { list: list.split(',').join(', ') }) : t('admin.settings.sum.intervals_off'));
      parts.push(Number(s.maxDailyRequests) > 0 ? t('admin.settings.sum.requests', { n: s.maxDailyRequests }) : t('admin.settings.sum.requests_off'));
      break;
    }
    case 'phones': {
      if (!s) return t('admin.settings.sum.loading');
      parts.push(t(s.chatEnabled === false ? 'admin.settings.sum.chat_off' : 'admin.settings.sum.chat_on'));
      const modes = Object.values(s.linkModes ?? {});
      if (modes.length) {
        const first = modes[0];
        if (modes.every(m => m === first)) parts.push(t('admin.settings.sum.link', { mode: t(`admin.settings.link.mode_${first}`) }));
      }
      break;
    }
    case 'quiet': {
      const rows = (vps.quiet ?? []).filter(q => q.from && q.to);
      if (vps.quiet === undefined) return '';
      parts.push(rows.length
        ? rows.slice(0, 2).map(q => t('admin.settings.sum.quiet', q)).join(', ') + (rows.length > 2 ? ` +${rows.length - 2}` : '')
        : t('admin.settings.sum.quiet_none'));
      break;
    }
    case 'pin':
      if (vps.pinTotal === undefined) return '';
      parts.push(t('admin.settings.sum.pin', { n: vps.pinned ?? 0, total: vps.pinTotal }));
      break;
    case 'history':
      if (vps.retentionMonths === undefined) return '';
      parts.push(t('admin.settings.sum.retention', { n: vps.retentionMonths }));
      if (vps.freePercent !== undefined) parts.push(t('admin.settings.sum.storage', { free: Math.round(vps.freePercent) }));
      break;
    case 'telegram': {
      if (!s) return t('admin.settings.sum.loading');
      if (s.telegramConfigured === false) return t('admin.settings.sum.telegram_unset');
      const on = ['telegramNotifySignIn', 'telegramNotifySignOut', 'telegramNotifyAdminLogon'].filter(k => s[k]).length;
      parts.push(t('admin.settings.sum.telegram_on', { n: on }));
      break;
    }
    case 'security':
      if (vps.passkeys === undefined) return '';
      parts.push(t('admin.settings.sum.security', { n: vps.passkeys }));
      break;
    default:
      return '';
  }
  return parts.join(' · ');
}
