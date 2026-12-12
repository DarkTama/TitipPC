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

// ---- storage: thresholds match the server's uploads rule (amber under 20% free, red under 10%) ----

export const AMBER_FREE_PERCENT = 20;
export const RED_FREE_PERCENT = 10;

// freePercent gives free space as 0..100 (one decimal), from the bytes or the server's freePercent.
export function freePercent({ diskTotal, diskFree, freePercent: given }) {
  if (Number.isFinite(Number(given))) return Math.max(0, Math.min(100, Number(given)));
  const total = Number(diskTotal);
  const free = Number(diskFree);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free)) return 0;
  return Math.max(0, Math.min(100, Math.round((free / total) * 1000) / 10));
}

// storageLevel gives 'ok', 'amber' or 'red'. Red also means uploads have stopped.
export function storageLevel(input) {
  const pct = freePercent(input);
  if (pct < RED_FREE_PERCENT) return 'red';
  if (pct < AMBER_FREE_PERCENT) return 'amber';
  return 'ok';
}

// usedBarPercent is the width of the used part of the bar, 0..100 (integer).
export function usedBarPercent(input) {
  return Math.round(100 - freePercent(input));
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

// ---- the same-origin VPS calls ----

// Paths the dashboard calls on the VPS when it is served through it (cookie is the admin's).
export const VPS_PATHS = Object.freeze({
  chatSettings: '/api/chat/admin/settings',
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
