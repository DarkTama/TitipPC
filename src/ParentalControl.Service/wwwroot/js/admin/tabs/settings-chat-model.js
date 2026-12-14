// The rules behind the chat settings that live on the VPS (quiet hours, history, storage), with no DOM so
// node tests can load them. They moved here from the chat app's old admin sheet.

const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// Children default to 21:30–06:30 on the server.
export const DEFAULT_QUIET = Object.freeze({ from: '21:30', to: '06:30' });

function toMin(hm) {
  return Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
}

// inQuietHours is true when the minute of day falls inside [from, to). A window that crosses midnight
// (21:30–06:30) is handled. from === to means the window is off.
export function inQuietHours(hm, from, to) {
  if (!HM_RE.test(hm || '') || !HM_RE.test(from || '') || !HM_RE.test(to || '')) return false;
  const now = toMin(hm);
  const a = toMin(from);
  const b = toMin(to);
  if (a === b) return false;
  return a < b ? now >= a && now < b : now >= a || now < b;
}

// quietEntry validates one child's row. An empty pair is passed through unchanged (the server skips it
// and keeps what it has). Returns { ok, value } or { ok: false, key } where key is a dashboard text key.
export function quietEntry(personId, from, to) {
  const id = Number(personId);
  if (!Number.isInteger(id) || id <= 0) return { ok: false, key: 'admin.chatset.err.bad_person' };
  const f = String(from ?? '').trim();
  const t = String(to ?? '').trim();
  if (f === '' && t === '') return { ok: true, value: { personId: id, from: '', to: '' } };
  if (!HM_RE.test(f) || !HM_RE.test(t)) return { ok: false, key: 'admin.chatset.err.time_format' };
  if (f === t) return { ok: false, key: 'admin.chatset.err.time_window' };
  return { ok: true, value: { personId: id, from: f, to: t } };
}

// quietPayload validates every row and returns the quietDefaults array for the settings POST.
export function quietPayload(rows) {
  const out = [];
  for (const r of rows || []) {
    const res = quietEntry(r.personId, r.from, r.to);
    if (!res.ok) return res;
    out.push(res.value);
  }
  return { ok: true, value: out };
}

// ---- storage: the bar shows the USED share; warning from 80% used, danger from 95% used ----

export const WARNING_USED_PERCENT = 80;
export const DANGER_USED_PERCENT = 95;

// freePercent gives free space as 0..100 (one decimal), from the bytes or the server's freePercent.
export function freePercent({ diskTotal, diskFree, freePercent: given }) {
  if (Number.isFinite(Number(given))) return Math.max(0, Math.min(100, Number(given)));
  const total = Number(diskTotal);
  const free = Number(diskFree);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free)) return 0;
  return Math.max(0, Math.min(100, Math.round((free / total) * 1000) / 10));
}

// usedBarPercent is the width of the used part of the bar, 0..100 (integer). Used and free are rounded
// together, so the two numbers on screen always add up to 100.
export function usedBarPercent(input) {
  return 100 - Math.round(freePercent(input));
}

// storageLevel gives 'ok' (below 80% used), 'amber' (80% and up) or 'red' (95% and up). The names stay
// 'amber' and 'red' because the CSS classes (storage-amber, storage-red) and the server's `level` use them.
export function storageLevel(input) {
  const used = usedBarPercent(input);
  if (used >= DANGER_USED_PERCENT) return 'red';
  if (used >= WARNING_USED_PERCENT) return 'amber';
  return 'ok';
}

// storageVars: the numbers of "Terpakai {used}% · {free}% kosong".
export function storageVars(input) {
  const used = usedBarPercent(input);
  return { used, free: 100 - used };
}

// formatBytes shows a size in Indonesian style ("12,3 MB"). Input is bytes.
export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const shown = i === 0 ? String(Math.round(v)) : (Math.round(v * 10) / 10).toFixed(1).replace('.', ',');
  return shown + ' ' + units[i];
}

// previewVars gives the vars of the line "akan menghapus {messages} pesan dan {images} foto". The counts
// come from GET /api/chat/admin/retention/preview; nothing is deleted by asking.
export function previewVars({ messages, images }) {
  return {
    messages: String(Math.max(0, Math.floor(Number(messages) || 0))),
    images: String(Math.max(0, Math.floor(Number(images) || 0))),
  };
}

// The months the admin may choose; the server rejects any other value.
export const RETENTION_CHOICES = Object.freeze([1, 2, 3, 6, 12]);

// ---- photo retention ("Simpan foto selama"): never longer than the messages ----

// id -> days. 'same' (the default) follows the message setting. The server clamps with the same table.
export const PHOTO_DAYS = Object.freeze({ '1w': 7, '2w': 14, '1m': 30, '3m': 90 });
export const PHOTO_CHOICES = Object.freeze(['same', '1w', '2w', '1m', '3m']);
// Text keys, written out so a search for a key finds its use.
export const PHOTO_KEYS = Object.freeze({
  same: 'admin.hist.photo.same', '1w': 'admin.hist.photo.1w', '2w': 'admin.hist.photo.2w', '1m': 'admin.hist.photo.1m', '3m': 'admin.hist.photo.3m',
});

// The photo options that are not longer than `months` of messages ('same' is always there).
export function photoChoicesFor(months) {
  const m = Number(months);
  return PHOTO_CHOICES.filter(id => id === 'same' || (Number.isFinite(m) && PHOTO_DAYS[id] <= m * 30));
}

// A photo choice that is too long for `months` becomes 'same'; an unknown one too.
export function clampPhoto(value, months) {
  return photoChoicesFor(months).includes(value) ? value : 'same';
}

// previewPhotoVars: the numbers of "{n} foto akan dihapus ({size})".
export function previewPhotoVars({ photoImages, photoBytes }) {
  return {
    n: String(Math.max(0, Math.floor(Number(photoImages) || 0))),
    size: formatBytes(photoBytes),
  };
}

// ---- animated GIF ("Izinkan GIF animasi", "Batas ukuran GIF") ----

// The limits in MiB the admin may choose; the server rejects any other value.
export const GIF_CHOICES = Object.freeze([2, 5, 10]);
export const DEFAULT_GIF_MIB = 5;

// gifState: what the settings reply says about GIFs. Unknown or missing values mean the defaults (on, 5 MiB).
export function gifState(body) {
  const mib = Number(body?.gifMaxMiB);
  return { enabled: body?.gifEnabled !== false, mib: GIF_CHOICES.includes(mib) ? mib : DEFAULT_GIF_MIB };
}

// gifBody: the one field a change posts (the switch or the limit), checked against the choices.
export function gifBody(change) {
  const out = {};
  if (typeof change?.enabled === 'boolean') out.gifEnabled = change.enabled;
  if (change && 'mib' in change) {
    const mib = Number(change.mib);
    if (!GIF_CHOICES.includes(mib)) return null;
    out.gifMaxMiB = mib;
  }
  return Object.keys(out).length ? out : null;
}

// ---- manual clear ("Hapus sekarang") ----

export const CLEAR_WHAT = Object.freeze(['all', 'photos']);
export const CLEAR_RANGES = Object.freeze(['all', '1w', '1m', '3m']);
export const CLEAR_WHAT_KEYS = Object.freeze({ all: 'admin.hist.clear.what.all', photos: 'admin.hist.clear.what.photos' });
export const CLEAR_RANGE_KEYS = Object.freeze({
  all: 'admin.hist.clear.range.all', '1w': 'admin.hist.clear.range.1w', '1m': 'admin.hist.clear.range.1m', '3m': 'admin.hist.clear.range.3m',
});

// The query string of the preview call, or null when the choice is not valid.
export function clearQuery({ what, conv, range }) {
  const c = Number(conv ?? 0);
  if (!CLEAR_WHAT.includes(what) || !CLEAR_RANGES.includes(range) || !Number.isInteger(c) || c < 0) return null;
  return `?what=${what}&conv=${c}&range=${range}`;
}

// The body of the clear call.
export function clearBody({ what, conv, range }) {
  return clearQuery({ what, conv, range }) ? { what, conv: Number(conv ?? 0), range } : null;
}

// "Akan dihapus: 120 pesan, 14 foto (23 MB)" vars, from the preview or the result counts.
export function clearVars({ messages, images, bytes }) {
  const n = v => String(Math.max(0, Math.floor(Number(v) || 0)));
  return { messages: n(messages), images: n(images), size: formatBytes(bytes) };
}

// True when there is nothing to delete (the clear button stays off).
export function clearEmpty(counts) {
  return !(Number(counts?.messages) > 0 || Number(counts?.images) > 0);
}

// The name of a conversation as the chat shows it: its title, else the other members' names.
// `me` is the admin's person id; `fallback` is the text for a conversation with no name.
export function convLabel(conv, me, fallback) {
  if (conv?.title) return conv.title;
  const names = (conv?.members ?? []).filter(m => m.personId !== me).map(m => m.name).filter(Boolean);
  return names.join(', ') || fallback;
}

// ---- the same-origin VPS calls ----

// Paths the dashboard calls on the VPS when it is served through it (cookie is the admin's).
export const VPS_PATHS = Object.freeze({
  chatSettings: '/api/chat/admin/settings',
  me: '/api/chat/me',
  clearPreview: '/api/chat/admin/clear/preview',
  clear: '/api/chat/admin/clear',
  storage: '/api/chat/admin/storage',
  retentionPreview: '/api/chat/admin/retention/preview',
  pinStatus: '/api/chat/pin/status',
  pinSet: '/api/chat/pin/set',
  pinClear: '/api/chat/pin/clear',
  pinResetLock: '/api/chat/pin/reset-lock',
});

// vpsHost: the host of the VPS address ("https://pc.example.com/x" -> "pc.example.com"), or '' when
// the address is empty or not a URL.
export function vpsHost(url) {
  try {
    return new URL(String(url || '')).host;
  } catch {
    return '';
  }
}
