// The real PC dashboard (src/TitipPC.Service/wwwroot) served by the fake PC, so a real browser can
// run the Beranda through the VPS. Only the data is made up: the dashboard, settings and VPS status
// answers. The device list and the approve/decline calls go to the VPS the way the real PC does
// (fake.rpc devices.list / devices.approve / devices.decline), so the VPS stays the source of truth.
//
//   const dash = realDashboardPages({ root, fakeRef: { fake: null }, children });
//   connectFakePC({ ..., pages: dash.pages });   // then: dash.state.real = true to serve the real page
//   dash.state.calls                              // [{ path, body }] the dashboard POSTs it saw
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, normalize, extname } from 'node:path';
import { DEFAULT_PAGES } from './fakepc.mjs';
import { qrMatrix } from '../../server/internal/family/ui/assets/js/qr.js';

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.html': 'text/html', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const json = (obj, status = 200) => ({ status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(obj) });

// Twelve apps a child used today: display names with their process names, one app under two process names, our own chat.
export const ACTIVITY_APPS = [
  { processName: 'RobloxPlayerBeta', displayName: 'Roblox', windowTitle: 'Roblox', minutes: 52 },
  { processName: 'msedge', displayName: 'Microsoft Edge', windowTitle: 'YouTube', minutes: 40 },
  { processName: 'msedge_proxy', displayName: 'Microsoft Edge', windowTitle: '', minutes: 4 },
  { processName: 'family-chat', displayName: 'Chat Keluarga', windowTitle: 'Keluarga', minutes: 7 },
  { processName: 'explorer', displayName: 'File Explorer', windowTitle: 'Downloads', minutes: 6 },
  { processName: 'Minecraft.Windows', displayName: 'Minecraft', windowTitle: 'Minecraft', minutes: 30 },
  { processName: 'Spotify', displayName: 'Spotify', windowTitle: 'Spotify Free', minutes: 20 },
  { processName: 'WINWORD', displayName: 'Microsoft Word', windowTitle: 'PR IPA', minutes: 18 },
  { processName: 'notepad', displayName: 'Notepad', windowTitle: 'catatan', minutes: 9 },
  { processName: 'mspaint', displayName: 'Paint', windowTitle: 'gambar', minutes: 8 },
  { processName: 'Discord', displayName: 'Discord', windowTitle: 'Discord', minutes: 12 },
  { processName: 'oldtool', windowTitle: '', minutes: 3 },
];
function activityDashboard(kids) {
  const hourly = Array.from({ length: 24 }, (_, h) => (h >= 15 && h <= 20 ? 20 + ((h * 7) % 35) : h === 8 ? 12 : 0));
  return {
    appUsage: ACTIVITY_APPS.map((a) => ({ userId: 1, username: kids[0]?.username, ...a, percentage: 0 })),
    hourlyTimeline: hourly,
    totalMinutes: ACTIVITY_APPS.reduce((n, a) => n + a.minutes, 0),
  };
}

export function realDashboardPages({ root, fakeRef, children = [] }) {
  const www = join(root, 'src', 'TitipPC.Service', 'wwwroot');
  // activity: what /api/admin/events says about the day. `eventTotal` events exist; the request's `limit` caps what is returned.
  const state = { real: false, calls: [], eventTotal: 3 };
  const rpc = (op, args) => fakeRef.fake.rpc(op, args);

  const kids = children.map((c, i) => ({
    userId: i + 1, sid: c.sid, username: c.name, hasLimit: true, remainingMinutes: 60, usedMinutes: 30, totalAllowed: 90,
    windowStart: '08:00', windowEnd: '20:00', session: null, lastSeen: null
  }));

  const pages = {
    '/admin': (req) => {
      if (!state.real) return DEFAULT_PAGES['/admin'](req);
      const html = readFileSync(join(www, 'admin', 'index.html'), 'utf8').replace('__APP_VERSION__', 'e2e');
      return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }, body: html };
    },
    '/assets/': (req) => {
      const file = normalize(join(www, decodeURIComponent(req.path.slice('/assets/'.length))));
      if (!file.startsWith(www) || !existsSync(file) || !statSync(file).isFile()) return { status: 404, headers: {}, body: 'not found' };
      return { status: 200, headers: { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' }, body: readFileSync(file) };
    },
    '/api/admin/dashboard': () => json({ children: kids, requests: [], sessions: [], events: [], turn: null, turns: [], vpsOutage: null, ...activityDashboard(kids) }),
    '/api/admin/events': (req) => {
      const limit = Number(new URLSearchParams(req.query || '').get('limit')) || 100;
      const n = Math.min(limit, state.eventTotal);
      const events = Array.from({ length: n }, (_, i) => i === 0
        ? { time: '08:00', username: kids[0]?.username, isSystem: false, kind: 'login', details: 'remaining:1740' }
        : i === 1
          ? { time: '08:01', username: kids[1]?.username, isSystem: false, kind: 'login', details: 'Remaining: 4h 26m' }
          : { time: `${String(8 + Math.floor(i / 60) % 12).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`, username: kids[i % kids.length]?.username, isSystem: false, kind: i % 2 ? 'sleep' : 'wake', details: '' });
      // state.cleared: the data of a history clear, as the PC stores it (the event's details).
      if (state.cleared) events.unshift({ time: '08:05', username: null, isSystem: false, kind: 'chat_cleared', details: state.cleared });
      return json({ date: new Date().toISOString().slice(0, 10), total: state.eventTotal, events });
    },
    '/api/admin/apps': () => json({ apps: ACTIVITY_APPS.map((a) => ({ ...a, minutes7: a.minutes * 3, minutes30: a.minutes * 8, lastUsed: new Date().toISOString().slice(0, 10) })) }),
    '/api/admin/settings': () => json({ viaVps: true, chatEnabled: true, languagePreset: 'id', turnWrapUpMinutes: 5 }),
    '/api/admin/vps/status': () => json({ enabled: true, connected: true, url: 'https://localhost' }),
    // "Hubungkan HP": the PC asks the VPS for the link (link.create) and sends the QR as rows of modules.
    '/api/admin/link/start': async (req) => {
      const { sid } = JSON.parse(req.bodyText || '{}');
      const kid = kids.find((k) => k.sid === sid);
      state.calls.push({ path: req.path, body: { sid } });
      try {
        state.linkFrom = fakeRef.fake.calls.length;
        const made = await rpc('link.create', { childSid: sid, childName: kid?.username ?? '', requireApproval: true });
        const rows = qrMatrix(made.url).map((r) => r.map((d) => (d ? '1' : '0')).join(''));
        const quiet = '0'.repeat(rows.length + 8);
        const qr = [quiet, quiet, quiet, quiet, ...rows.map((r) => `0000${r}0000`), quiet, quiet, quiet, quiet];
        return json({ url: made.url, code: made.code, secondsLeft: 600, address: new URL(made.url).host, qr });
      } catch (e) { return json({ code: 'vps.' + String(e.message || e) }, 502); }
    },
    '/api/admin/link/status': () => {
      const hit = fakeRef.fake.calls.slice(state.linkFrom ?? 0).find((c) => c.op === 'device.linked');
      return json(hit ? { state: 'linked', deviceName: hit.args.deviceName } : { state: 'waiting' });
    },
    '/api/admin/devices': async (req) => {
      const path = req.path;
      let body = {};
      try { body = JSON.parse(req.bodyText || '{}'); } catch { /* none */ }
      if (req.method === 'POST') state.calls.push({ path, body });
      try {
        if (path === '/api/admin/devices') return json(await rpc('devices.list', {}));
        if (path === '/api/admin/devices/approve') return json(await rpc('devices.approve', { id: body.id }));
        if (path === '/api/admin/devices/revoke') return json(await rpc('devices.revoke', { id: body.id }));
        if (path === '/api/admin/devices/decline') return json(await rpc('devices.decline', { id: body.id, reason: body.reason || '' }));
      } catch (e) { return json({ code: 'vps.' + String(e.message || e) }, 502); }
      return json({ error: 'not_found' }, 404);
    }
  };
  return { pages, state };
}
