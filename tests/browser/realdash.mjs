// The real PC dashboard (src/ParentalControl.Service/wwwroot) served by the fake PC, so a real browser can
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

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.html': 'text/html', '.png': 'image/png', '.woff2': 'font/woff2' };
const json = (obj, status = 200) => ({ status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(obj) });

export function realDashboardPages({ root, fakeRef, children = [] }) {
  const www = join(root, 'src', 'ParentalControl.Service', 'wwwroot');
  const state = { real: false, calls: [] };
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
    '/api/admin/dashboard': () => json({ children: kids, requests: [], sessions: [], events: [], turn: null, turns: [], vpsOutage: null }),
    '/api/admin/settings': () => json({ viaVps: true, chatEnabled: true, languagePreset: 'id', turnWrapUpMinutes: 5 }),
    '/api/admin/vps/status': () => json({ enabled: true, connected: true, url: 'https://localhost' }),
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
