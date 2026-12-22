// UI audit screenshots: visits every web screen at phone (390x844) and desktop (1366x768) size, in light
// and dark theme, and saves PNGs. Test tooling only; it asserts nothing and changes no product code.
//   node tests/browser/ui-audit.mjs --shots <dir> [--only <text>[,<text>]]   (only screens whose name contains a text)
// File names: <area>-<screen>-<phone|desktop>-<light|dark>.png. A screen that cannot be reached is logged
// ("MISS ...") and skipped, so one broken page does not stop the rest. Also writes <dir>/_log.txt with the
// console and CSP problems each page printed. Based on family-app.e2e.mjs (same server, fake PC, real
// dashboard files). The "LAN" dashboard is the same files served by a plain local http server (no VPS, no CSP).
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { createServer as httpServer } from 'node:http';
import { join, dirname, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { launch, sleep, findBrowser, makeDir, trackProc, stopProc, cleanup, onCleanup } from './cdp.mjs';
import { connectFakePC } from './fakepc.mjs';
import { realDashboardPages } from './realdash.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const shots = opt('--shots');
const only = (opt('--only') || '').split(',').filter(Boolean); // names that contain any of these
const wanted = (name) => only.length === 0 || only.some((o) => name.includes(o));
if (!shots) { console.error('usage: node tests/browser/ui-audit.mjs --shots <dir>'); process.exit(1); }
mkdirSync(shots, { recursive: true });
if (!findBrowser()) { console.error('FAIL: no Edge or Chrome found; set BROWSER_PATH'); process.exit(1); }

const H = (s) => createHash('sha256').update(s).digest('hex');
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const now = () => Math.floor(Date.now() / 1000);

const work = makeDir('audit');
const exe = join(work, process.platform === 'win32' ? 'pcserver.exe' : 'pcserver');
const data = join(work, 'data');
mkdirSync(data);
execFileSync('go', ['build', '-o', exe, './cmd/pcserver'], { cwd: join(root, 'server'), stdio: 'inherit' });
const port = await freePort(), httpPort = await freePort(), lanPort = await freePort();
const O = `https://localhost:${port}`;
const LAN = `http://127.0.0.1:${lanPort}`;
let server = null;
const startServer = () => {
  stopProc(server);
  server = trackProc(spawn(exe, [], { cwd: work, stdio: 'ignore', env: { ...process.env, PCS_DOMAIN: 'localhost', PCS_ORIGIN: O, PCS_TLS_MODE: 'dev',
    PCS_HTTPS_ADDR: `127.0.0.1:${port}`, PCS_HTTP_ADDR: `127.0.0.1:${httpPort}`, PCS_DATA_DIR: data, PCS_TZ: 'Asia/Jakarta' } }));
};
const healthy = async () => { for (let i = 0; i < 100; i++) { try { if ((await fetch(O + '/healthz')).ok) return true; } catch { /* starting */ } await sleep(150); } return false; };
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
process.removeAllListeners('warning');
startServer();
if (!(await healthy())) { console.error('FAIL: pcserver did not start'); process.exit(1); }

const db = new DatabaseSync(join(data, 'pcserver.db'));
db.exec('PRAGMA busy_timeout=5000');
onCleanup(() => db.close()); // also after a failure: an open database keeps the run folder
db.prepare(`INSERT INTO pcs(pc_id,name,secret_hash,created_at) VALUES('pc1','Rumah',?,?)`).run(H('secret'), now());
db.exec(`INSERT INTO children VALUES('pc1','S-KAKAK','Kakak'),('pc1','S-ADIK','Adik')`);
db.prepare(`INSERT INTO admin_user(user_handle,created_at) VALUES(x'01',?)`).run(now());
db.prepare(`INSERT INTO admin_sessions(token_hash,created_at,expires_at) VALUES(?,?,?)`).run(H('ADMINTOKEN'), now(), now() + 86400);
db.prepare(`INSERT INTO devices(device_id,pc_id,child_sid,key_hash,name,status,created_at,kind) VALUES('dev-kakak','pc1','S-KAKAK',?,'HP Kakak','active',?,'phone')`).run(H('KAKAKTOKEN'), now());
db.prepare(`INSERT INTO devices(device_id,pc_id,child_sid,key_hash,name,status,created_at,kind) VALUES('dev-adik','pc1','S-ADIK',?,'HP Adik Baru','pending',?,'phone')`).run(H('ADIKTOKEN'), now() - 120);
db.exec(`INSERT INTO server_kv(k,v) VALUES('language','id') ON CONFLICT(k) DO UPDATE SET v='id'`);
db.exec(`INSERT INTO server_kv(k,v) VALUES('admin_name','Bunda Rina') ON CONFLICT(k) DO UPDATE SET v='Bunda Rina'`);
stopProc(server); await sleep(400); startServer();
if (!(await healthy())) { console.error('FAIL: pcserver did not restart'); process.exit(1); }

// ---- fake PC with the real dashboard files and richer canned answers ----
const www = join(root, 'src', 'TitipPC.Service', 'wwwroot');
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html', '.svg': 'image/svg+xml' };
const J = (o, status = 200) => ({ status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(o) });
const lan = { on: false };
const days = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, isCustom: d === 0 || d === 6, dailyMinutes: d === 0 || d === 6 ? 180 : 90, scheduleStart: d === 0 || d === 6 ? '08:00' : '15:00', scheduleEnd: '20:00' }));
const settings = () => ({
  telegramNotifySignIn: true, telegramNotifySignOut: false, telegramNotifyAdminLogon: false, telegramConfigured: true,
  alertIntervals: '15,5,1', maxDailyRequests: 3, turnWrapUpMinutes: 10, promptResponsePresets: 'Oke, segera logout\nNanti ya', languagePreset: 'id',
  linkChildren: [{ sid: 'S-KAKAK', username: 'Kakak', mode: 'required' }, { sid: 'S-ADIK', username: 'Adik', mode: 'free' }],
  linkModes: { 'S-KAKAK': 'required', 'S-ADIK': 'free' }, linkFreeMinutes: 15, linkCoverIdleMinutes: 3, chatEnabled: true, language: 'id', adminName: 'Bunda Rina',
  dayoffTemplate: { minutes: 480, start: '07:00', end: '22:00' }, vpsAlertMinutes: 5, viaVps: !lan.on,
});
const dashRef = { fake: null };
const kids = [{ sid: 'S-KAKAK', name: 'Kakak' }, { sid: 'S-ADIK', name: 'Adik' }];
const dash = realDashboardPages({ root, fakeRef: dashRef, children: kids });
const richDashboard = () => J({
  children: [
    { userId: 1, sid: 'S-KAKAK', username: 'Kakak', hasLimit: true, remainingMinutes: 12, usedMinutes: 78, totalAllowed: 90, windowStart: '15:00', windowEnd: '20:00', session: { sessionId: 1, isLocked: false, isAppLive: true, currentApp: 'Minecraft' }, lastSeen: null },
    { userId: 2, sid: 'S-ADIK', username: 'Adik', hasLimit: true, remainingMinutes: 60, usedMinutes: 30, totalAllowed: 90, windowStart: '15:00', windowEnd: '20:00', session: null, lastSeen: null }],
  requests: [{ id: 11, requestType: 'time', userId: 1, username: 'Kakak', requestedMinutes: 30, reason: 'Mau selesaikan tugas kelompok yang dikumpulkan besok pagi, tinggal bagian akhir saja.', createdAt: '15:40:00' }],
  sessions: [], events: [{ id: 1, at: '15:02', kind: 'login', username: 'Kakak', text: 'Kakak masuk' }], turn: null, turns: [], vpsOutage: null,
});
const handle = (path, method, bodyText) => {
  if (path === '/api/admin/dashboard') return richDashboard();
  if (path === '/api/admin/settings') return J(settings());
  if (path === '/api/admin/vps/status') return J({ enabled: true, connected: true, url: O });
  if (path === '/api/admin/schedule') return J({ hasLimit: true, baseDailyMinutes: 90, baseScheduleStart: '15:00', baseScheduleEnd: '20:00', days, exceptions: [{ id: 1, date: new Date(Date.now() + 86400000).toISOString().slice(0, 10), dailyMinutes: 0, scheduleStart: '00:00', scheduleEnd: '00:00' }] });
  if (path === '/api/admin/schedule-exception/range') return J([]);
  if (path === '/api/admin/schedule/siblings') return J([]);
  if (path === '/api/admin/apps') return J({ apps: [{ name: 'Minecraft', minutes7: 240, minutes30: 800, lastUsed: '2026-12-12' }, { name: 'Chrome', minutes7: 120, minutes30: 500, lastUsed: '2026-12-13' }, { name: 'Roblox Studio Beta Edition Launcher', minutes7: 30, minutes30: 90, lastUsed: '2026-12-10' }] });
  if (path === '/api/admin/events') return J({ date: new Date().toISOString().slice(0, 10), total: 3, events: [{ id: 1, at: '15:02', kind: 'login', username: 'Kakak', text: 'Kakak masuk' }, { id: 2, at: '16:10', kind: 'limit', username: 'Kakak', text: 'Batas waktu hampir habis' }] });
  if (path === '/api/admin/passkeys') return J([{ id: 'a', name: 'Laptop Bunda', createdAt: '2026-11-01' }]);
  if (path.startsWith('/api/admin/captures')) return J(null);
  if (path === '/api/admin/update/check') return J({ available: false });
  if (path === '/api/chat/admin/settings') return J({ enabled: true });
  if (path.startsWith('/api/admin/') || path.startsWith('/api/turn') || path.startsWith('/api/request')) return J({});
  return null;
};
const dashPages = {
  '/admin/dash': () => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: readFileSync(join(www, 'admin', 'index.html'), 'utf8').split('__APP_VERSION__').join('audit') }),
  '/admin/login': () => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: readFileSync(join(www, 'admin', 'login.html'), 'utf8').split('__APP_VERSION__').join('audit') }),
};
const apiPage = (req) => handle(req.path, req.method, req.bodyText) || { status: 404, headers: { 'content-type': 'application/json' }, body: '{"error":"not_found"}' };
const pages = { ...dash.pages, ...dashPages, '/api/admin/dashboard': apiPage, '/api/admin/settings': apiPage, '/api/admin/vps/status': apiPage,
  '/api/admin/schedule': apiPage, '/api/admin/apps': apiPage, '/api/admin/events': apiPage, '/api/admin/passkeys': apiPage, '/api/admin/captures': apiPage,
  '/api/admin/update': apiPage, '/api/admin/schedule-exception': apiPage, '/api/chat/admin/settings': apiPage, '/api/chat/admin/storage': apiPage,
  '/api/turn': apiPage, '/api/request': apiPage };
// real "devices" handler from realdash is under '/api/admin/devices'; keep it.
pages['/api/admin/devices'] = dash.pages['/api/admin/devices'];

let fake;
try {
  fake = await connectFakePC({ origin: O, pcId: 'pc1', secret: 'secret', children: kids, pages, handlers: { 'chat.alert': async () => ({}) } });
  dashRef.fake = fake; dash.state.real = true;
} catch (e) { console.error('FAIL: fake PC did not connect: ' + e.message); stopProc(server); process.exit(1); }


// What the PC tells the VPS: the child snapshot (Waktu tab) and a few request cards.
const iso = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const plan = (d, m) => ({ date: iso(d), minutes: m, start: '15:00', end: '20:00', isException: d === 2 });
const snapChild = (sid, name, rem, used, total, mode) => ({ sid, name, remainingMin: rem, usedMin: used, totalMin: total, today: plan(0, total),
  week: [0, 1, 2, 3, 4, 5, 6].map((d) => plan(d, d === 2 ? 0 : d > 4 ? 180 : 90)), active: sid === 'S-KAKAK', locked: false, linkMode: mode, capped: false });
try {
  await fake.rpc('fam.snapshot', { children: [snapChild('S-KAKAK', 'Kakak', 12, 78, 90, 'required'), snapChild('S-ADIK', 'Adik', 60, 30, 90, 'remind')], asOf: now() });
  const card = (refId, sid, kind, state, payload) => fake.rpc('fam.card.upsert', { refKind: 'grace', refId, childSid: sid, kind, state, payload, queueSeq: null }).catch(() => {});
  await card('g1', 'S-KAKAK', 'extra_time', 'pending', { minutes: 30, reason: 'Mau selesaikan tugas kelompok' });
  await card('g2', 'S-KAKAK', 'extra_time', 'approved', { minutes: 15 });
  await card('g3', 'S-KAKAK', 'day_off', 'declined', { date: iso(3), reason: 'Ada ujian' });
} catch (e) { /* the pages still render, just emptier */ }

// LAN: a plain local http server with the same pages (no VPS, no CSP).
lan.on = false;
const lanSrv = httpServer(async (rq, rs) => {
  const url = new URL(rq.url, LAN);
  let p = url.pathname;
  const chunks = []; for await (const c of rq) chunks.push(c);
  const req = { method: rq.method, path: p, bodyText: Buffer.concat(chunks).toString('utf8'), headers: rq.headers };
  let out = null;
  if (p === '/admin') p = '/admin/dash';
  if (p.startsWith('/assets/')) {
    const f = normalize(join(www, decodeURIComponent(p.slice(8))));
    if (f.startsWith(www) && existsSync(f) && statSync(f).isFile()) out = { status: 200, headers: { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }, body: readFileSync(f) };
  } else if (p === '/admin/dash') {
    const html = readFileSync(join(www, 'admin', 'index.html'), 'utf8').split('__APP_VERSION__').join('audit');
    out = { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: html };
  } else if (p === '/admin/login') out = dashPages['/admin/login']();
  else if (p.startsWith('/api/admin/devices')) out = J({ devices: [] });
  else if (p === '/api/admin/settings') out = J({ ...settings(), viaVps: false });
  else if (p === '/api/admin/vps/status') out = J({ enabled: false, connected: false });
  else out = handle(p, rq.method, req.bodyText);
  out = out || { status: 404, headers: {}, body: 'not found' };
  rs.writeHead(out.status, out.headers); rs.end(out.body);
}).listen(lanPort, '127.0.0.1');

// ---- the browsers ----
const VP = { phone: { w: 390, h: 844, mobile: true }, desktop: { w: 1366, h: 768, mobile: false } };
const log = [];
const MISS = [];
let cur = { vp: 'phone', theme: 'light' };
async function setView(b, vp, theme) {
  const v = VP[vp];
  await b.send('Emulation.setDeviceMetricsOverride', { width: v.w, height: v.h, deviceScaleFactor: 1, mobile: v.mobile });
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
  await b.send('Emulation.setTouchEmulationEnabled', { enabled: v.mobile });
}
async function themeNow(b, theme) { // both pages' stores
  await b.evalJs(`(() => { try { localStorage.setItem('pc.theme', ${JSON.stringify(theme)}); } catch (e) {} document.documentElement.dataset.theme = ${JSON.stringify(theme)}; return 1; })()`);
}
async function shoot(b, name, { full = false } = {}) {
  if (!wanted(name)) return;
  await sleep(350);
  let clip;
  if (full) {
    const m = await b.send('Page.getLayoutMetrics');
    const cs = m.result.cssContentSize || m.result.contentSize;
    clip = { x: 0, y: 0, width: cs.width, height: Math.min(cs.height, 3000), scale: 1 };
  }
  const r = await b.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip, captureBeyondViewport: true } : {}) });
  if (!r.result?.data) { MISS.push(name + ' (no data)'); return; }
  writeFileSync(join(shots, `${name}-${cur.vp}-${cur.theme}.png`), Buffer.from(r.result.data, 'base64'));
}
const within = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout ' + what)), ms))]);
function visit(b, area, screen, url, o = {}) { return within(visit1(b, area, screen, url, o), 40000, area + '-' + screen).catch((e) => { MISS.push(`${area}-${screen}: ${e.message}`); }); }
async function visit1(b, area, screen, url, { prep, wait = 2500, full = false } = {}) {
  if (!wanted(area + '-' + screen)) return;
  const mark = b.mark();
  try {
    await b.goto('about:blank', 200);
    await b.goto(url, wait);
    await themeNow(b, cur.theme);
    if (prep) await prep(b);
    await shoot(b, `${area}-${screen}`, { full });
    const pr = b.problems(mark);
    if (pr.length) log.push(`[${cur.vp}/${cur.theme}] ${area}-${screen}: ${[...new Set(pr)].join(' | ').slice(0, 400)}`);
  } catch (e) { MISS.push(`${area}-${screen}: ${e.message}`.slice(0, 200)); }
}
const press = (b, re) => b.evalJs(`(() => { const x = [...document.querySelectorAll('button,a,[role=tab]')].filter(b => !b.disabled && ${re}.test((b.textContent || '').trim() || b.getAttribute('aria-label') || '')).pop(); if (!x) return false; x.click(); return true; })()`);
async function sheet(b, area, screen, re, { wait = 900, after } = {}) {
  const ok = await press(b, re);
  if (!ok) { MISS.push(`${area}-${screen}: button ${re} not found`); return; }
  await sleep(wait);
  if (after) await after(b);
  await shoot(b, `${area}-${screen}`);
  await b.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`);
  await sleep(300);
}
const say = (b, text) => b.evalJs(`(() => { const ta = document.querySelector('textarea'); if (!ta) return false; ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);

const kid = await launch('akid');
const admin = await launch('aadmin');
const anon = await launch('aanon');
const pcb = await launch('apc');
const stateB = await launch('astate'); // unlinked page with a faked status answer
await kid.cookie(O, '__Host-pc_device', 'KAKAKTOKEN');
await admin.cookie(O, '__Host-pc_admin', 'ADMINTOKEN');
const unlinkedStates = {
  scanner: null,
  pending: { status: 'pending', childName: 'Adik', createdAt: now() - 90 },
  declined: { status: 'declined', childName: 'Adik', createdAt: now() - 600, reason: 'Pakai HP yang lama saja' },
  expired: { status: 'expired', childName: 'Adik', createdAt: now() - 7200 },
  superseded: { status: 'superseded', childName: 'Adik', createdAt: now() - 300 },
};
let kidMe = null, direct = null;
try {
  await kid.goto(O + '/chat', 3000);
  kidMe = JSON.parse(await kid.evalJs(`fetch('/api/chat/me').then(r => r.text())`));
  direct = kidMe.convs.find((c) => c.kind === 'direct').id;
  // a few messages so the thread is not empty
  for (const [who, text] of [[kid, 'Kak, boleh tambah waktu mainnya?'], [admin, 'Boleh, 30 menit ya. Setelah itu tidur.'], [kid, 'Siap, terima kasih!']]) {
    await who.goto(O + '/chat#/c/' + direct, 2500);
    await say(who, text);
    await who.evalJs(`[...document.querySelectorAll('button')].find(b => /send|kirim/i.test(b.getAttribute('aria-label') || b.textContent))?.click(); 1`);
    await sleep(800);
  }
} catch (e) { MISS.push('setup chat: ' + e.message); }

const pcToken = () => {
  const t = randomBytes(16).toString('hex');
  db.prepare(`INSERT INTO server_kv(k,v) VALUES(?,?)`).run('pcsess:' + H(t), JSON.stringify({ pcId: 'pc1', childSid: 'S-KAKAK', childName: 'Kakak', to: 'chat', expiresAt: now() + 120 }));
  return t;
};

for (const vp of ['phone', 'desktop']) for (const theme of ['light', 'dark']) {
  cur = { vp, theme };
  for (const b of [kid, admin, anon, pcb, stateB]) await setView(b, vp, theme);
  console.log('--- ' + vp + ' ' + theme);

  // 1. VPS chat app: admin
  await visit(admin, 'chat-admin', 'list', O + '/chat', { wait: 3000 });
  await visit(admin, 'chat-admin', 'thread', O + '/chat#/c/' + direct, { wait: 3000 });
  await visit(admin, 'chat-admin', 'composer-urgent', O + '/chat#/c/' + direct, { wait: 3000, prep: async (b) => {
    await b.evalJs(`document.querySelector('.level-btn[data-level=urgent]')?.click(); 1`); await sleep(500);
    await say(b, 'Matikan PC sekarang ya, sudah malam.'); await sleep(300); } });
  await visit(admin, 'chat-admin', 'settings', O + '/chat#/settings', { wait: 3000, full: true });
  // 1b. child
  await visit(kid, 'chat-kid', 'waktu', O + '/chat', { wait: 3500, full: true });
  await visit(kid, 'chat-kid', 'obrolan', O + '/chat#/chat', { wait: 3000 });
  await visit(kid, 'chat-kid', 'thread', O + '/chat#/c/' + direct, { wait: 3000 });
  await visit(kid, 'chat-kid', 'ask-sheet', O + '/chat', { wait: 3500, prep: async (b) => {
    if (!(await press(b, /minta|tambah|ask/i))) MISS.push('chat-kid-ask-sheet: no ask button'); await sleep(900); } });
  await visit(kid, 'chat-kid', 'ask-hash', O + '/chat#/ask', { wait: 3000 });
  await visit(kid, 'chat-kid', 'settings', O + '/chat#/settings', { wait: 3000, full: true });
  // PC session window
  await visit(pcb, 'chat-pc', 'session', O + '/pc#' + pcToken(), { wait: 4500 });
  // offline page (admin only) and PC-off page
  await visit(admin, 'vps', 'offline', O + '/v/offline.html', { wait: 2500 });
  // 2. phone link pages
  await visit(anon, 'link', 'unlinked-scanner', O + '/v/unlinked.html', { wait: 3000 });
  await visit(anon, 'link', 'unlinked-code', O + '/v/unlinked.html', { wait: 2500, prep: async (b) => { await press(b, /masukkan kode/i); await sleep(400); } });
  await visit(anon, 'link', 'unlinked-code-error', O + '/v/unlinked.html', { wait: 2500, prep: async (b) => {
    await press(b, /masukkan kode/i); await b.evalJs(`document.getElementById('code').value='12'; document.getElementById('codeForm').requestSubmit(); 1`); await sleep(900); } });
  for (const [st, reply] of Object.entries(unlinkedStates)) {
    if (!reply) continue;
    await stateB.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__fake = ${JSON.stringify(reply)}; const of = window.fetch; window.fetch = (u, o) => String(u).includes('/api/vps/link/status') ? Promise.resolve(new Response(JSON.stringify(window.__fake), { status: 200, headers: { 'content-type': 'application/json' } })) : of(u, o);` }).then(async (r) => {
      await visit(stateB, 'link', 'unlinked-' + st, O + '/v/unlinked.html', { wait: 3000 });
      await stateB.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: r.result.identifier });
    });
  }
  await visit(anon, 'link', 'link-bad-token', O + '/link#BADTOKEN', { wait: 3000 });
  await visit(anon, 'link', 'login', O + '/v/login.html', { wait: 3000 });
  await visit(anon, 'link', 'enroll', O + '/enroll', { wait: 3000 });

  // 3. PC dashboard through the VPS and on the LAN
  for (const [where, base] of [['vps', O], ['lan', LAN]]) {
    const b = where === 'vps' ? admin : anon;
    if (where === 'lan') await setView(b, vp, theme);
    const a = 'dash-' + where;
    await visit(b, a, 'beranda', base + '/admin/dash#/beranda', { wait: 4000, full: true });
    await visit(b, a, 'jadwal', base + '/admin/dash#/jadwal', { wait: 3500, full: true });
    await visit(b, a, 'aktivitas', base + '/admin/dash#/aktivitas', { wait: 3500, full: true });
    await visit(b, a, 'pengaturan', base + '/admin/dash#/pengaturan', { wait: 4000, full: true });
    await visit(b, a, 'obrolan', base + '/admin/dash#/obrolan', { wait: 3000 });
    if (where === 'vps' || vp === 'phone') {
      await visit(b, a, 'sheet-pesan', base + '/admin/dash#/beranda', { wait: 4000, prep: async (x) => { if (!(await press(x, /^pesan$/i))) MISS.push(a + '-sheet-pesan: no Pesan button'); await sleep(900); } });
      await visit(b, a, 'sheet-kunci', base + '/admin/dash#/beranda', { wait: 4000, prep: async (x) => { if (!(await press(x, /^kunci$/i))) MISS.push(a + '-sheet-kunci: no Kunci button'); await sleep(900); } });
      await visit(b, a, 'sheet-pengecualian', base + '/admin/dash#/jadwal', { wait: 3500, prep: async (x) => {
        await x.evalJs(`(document.querySelector('.cal-day, .sched-date, [data-date], .week-row button, .date-btn') || {}).click?.(); 1`); await sleep(900); } });
    }
    await visit(b, a, 'login', base + '/admin/login', { wait: 2500 });
  }
}
console.log('MISS:\n' + MISS.join('\n'));
writeFileSync(join(shots, '_log.txt'), log.join('\n') + '\n\nMISS:\n' + MISS.join('\n') + '\n');
for (const b of [kid, admin, anon, pcb, stateB]) { try { await b.close?.(); } catch { /* ignore */ } }
lanSrv.close(); fake.close(); stopProc(server);
await sleep(500);
cleanup();
process.exit(0);
