// Real-browser check of the family app on the VPS server (pcserver), run before every hand-over:
//   node tests/browser/family-app.e2e.mjs [--keep] [--shots <dir>]
// It builds pcserver, starts it on a free port with a throw-away data folder, seeds an admin
// session, two children and a linked phone, and drives headless Edge/Chrome through what broke
// in the first field test of project 5: live messages, push opt-in, the settings deadlock,
// language, the two tabs, the chat switch and the phone link flow. A fake PC (fakepc.mjs) plays the PC
// end of the tunnel, so forwarded pages, PC online and VPS -> PC calls are covered. Exit 1 on any failure.
// Needs Go and Edge or Chrome (BROWSER_PATH); the push steps also need the internet.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { makeGif, inspectGif } from './gifs.mjs';
import { launch, sleep, findBrowser, makeDir, trackProc, stopProc, keepFolders, cleanup, leftovers, startedPids, runDir } from './cdp.mjs';
import { connectFakePC } from './fakepc.mjs';
import { realDashboardPages } from './realdash.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const keep = args.includes('--keep');
if (keep) keepFolders();
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });

if (!findBrowser()) {
  console.error('FAIL: no Edge or Chrome found; set BROWSER_PATH');
  process.exit(1);
}

const H = (s) => createHash('sha256').update(s).digest('hex');
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

const work = makeDir('srv');
const exe = join(work, process.platform === 'win32' ? 'pcserver.exe' : 'pcserver');
const data = join(work, 'data');
mkdirSync(data);
execFileSync('go', ['build', '-o', exe, './cmd/pcserver'], { cwd: join(root, 'server'), stdio: 'inherit' });
const port = await freePort();
const httpPort = await freePort();
const O = `https://localhost:${port}`;
let server = null;
function startServer() {
  stopProc(server);
  server = trackProc(spawn(exe, [], {
    cwd: work, stdio: 'ignore',
    env: { ...process.env, PCS_DOMAIN: 'localhost', PCS_ORIGIN: O, PCS_TLS_MODE: 'dev', PCS_HTTPS_ADDR: `127.0.0.1:${port}`,
      PCS_HTTP_ADDR: `127.0.0.1:${httpPort}`, PCS_DATA_DIR: data, PCS_TZ: 'Asia/Jakarta' },
  }));
}
async function healthy() {
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(O + '/healthz'); if (r.ok) return true; } catch { /* starting */ }
    await sleep(150);
  }
  return false;
}
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // the dev certificate is self-signed
process.removeAllListeners('warning');
startServer();
if (!(await healthy())) { console.error('FAIL: pcserver did not start'); process.exit(1); }

const db = new DatabaseSync(join(data, 'pcserver.db'));
const now = () => Math.floor(Date.now() / 1000);
// Quiet hours that never cover this run: one minute twelve hours from now (PCS_TZ Asia/Jakarta = UTC+7).
// Children have default quiet hours (21.30-06.30), and the sound and notice checks must not depend on the clock.
const hhmm = (ms) => new Date(ms + 7 * 3600e3).toISOString().slice(11, 16);
const noQuietNow = (sid) => {
  const row = db.prepare(`SELECT id FROM chat_person WHERE role='child' AND ref=?`).get(sid);
  if (!row) return false;
  const far = Date.now() + 12 * 3600e3;
  db.prepare(`INSERT INTO chat_person_pref(person_id, quiet_from, quiet_to) VALUES(?,?,?) ON CONFLICT(person_id) DO UPDATE SET quiet_from=excluded.quiet_from, quiet_to=excluded.quiet_to`).run(row.id, hhmm(far), hhmm(far + 60e3));
  return true;
};
db.exec('PRAGMA busy_timeout=5000');
db.prepare(`INSERT INTO pcs(pc_id,name,secret_hash,created_at) VALUES('pc1','Rumah',?,?)`).run(H('secret'), now());
db.exec(`INSERT INTO children VALUES('pc1','S-KAKAK','Kakak'),('pc1','S-ADIK','Adik')`);
db.prepare(`INSERT INTO admin_user(user_handle,created_at) VALUES(x'01',?)`).run(now());
db.prepare(`INSERT INTO admin_sessions(token_hash,created_at,expires_at) VALUES(?,?,?)`).run(H('ADMINTOKEN'), now(), now() + 86400);
db.prepare(`INSERT INTO devices(device_id,pc_id,child_sid,key_hash,name,status,created_at,kind) VALUES('dev-kakak','pc1','S-KAKAK',?,'HP Kakak','active',?,'phone')`).run(H('KAKAKTOKEN'), now());
db.exec(`INSERT INTO server_kv(k,v) VALUES('language','id') ON CONFLICT(k) DO UPDATE SET v='id'`);
db.exec(`INSERT INTO server_kv(k,v) VALUES('admin_name','Bunda Rina') ON CONFLICT(k) DO UPDATE SET v='Bunda Rina'`);
// The admin language is loaded at start: restart once so the seeded preset applies.
stopProc(server); await sleep(400); startServer();
if (!(await healthy())) { console.error('FAIL: pcserver did not restart'); process.exit(1); }

// ---- fake PC (see fakepc.mjs): plays the PC end of the tunnel ----
// The fake PC serves the real dashboard files (src/TitipPC.Service/wwwroot) at /admin/dash, with
// canned answers for the few PC APIs the Settings page reads. The family settings under test live on the
// VPS, so those calls go to the real pcserver and are not faked.
const lanMode = { on: false }; // true: the fake PC says the dashboard was not opened through the VPS
function settingsDashPages() {
  const www = join(root, 'src', 'TitipPC.Service', 'wwwroot');
  const types = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html', '.svg': 'image/svg+xml' };
  const json = (o) => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) });
  const settings = {
    telegramNotifySignIn: false, telegramNotifySignOut: false, telegramNotifyAdminLogon: false, telegramConfigured: true,
    alertIntervals: '15,5,1', maxDailyRequests: 3, turnWrapUpMinutes: 10, promptResponsePresets: '', languagePreset: 'id',
    linkChildren: [{ sid: 'S-KAKAK', username: 'Kakak', mode: 'required' }], linkModes: { 'S-KAKAK': 'required' },
    linkFreeMinutes: 15, linkCoverIdleMinutes: 3, chatEnabled: true, language: 'id', adminName: 'Bunda Rina',
    dayoffTemplate: { minutes: 480, start: '07:00', end: '22:00' }, vpsAlertMinutes: 5, viaVps: true,
  };
  return {
    '/admin/dash': () => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
      // The page as it is: no inline script or style, so the VPS's CSP (default-src 'self') logs nothing.
      body: readFileSync(join(www, 'admin', 'index.html'), 'utf8').split('__APP_VERSION__').join('e2e') }),
    '/api/admin/settings': () => json({ ...settings, viaVps: !lanMode.on }),
    '/api/admin/vps/status': () => json({ enabled: true, connected: true, url: O }),
    '/api/request': () => json({ success: true }), // a live ask reaches the PC; the fake records it in fake.requests
  };
}

const onlineNow = () => fetch(O + '/api/vps/online').then((r) => r.json()).then((j) => j.online, () => null);
const wasOnline = await onlineNow();
let fake = null;
const fakeRef = { fake: null };
const fakeChildren = [{ sid: 'S-KAKAK', name: 'Kakak' }, { sid: 'S-ADIK', name: 'Adik' }];
const dash = realDashboardPages({ root, fakeRef, children: fakeChildren }); // the real Beranda, served by the fake PC
try {
  fake = await connectFakePC({ origin: O, pcId: 'pc1', secret: 'secret', children: fakeChildren, pages: { ...dash.pages, ...settingsDashPages() },
    handlers: { 'chat.alert': async () => ({}), 'chat.notice': async () => ({}), 'chat.cleared': async () => ({}) } }); // the real PC turns these into popups and corner cards; the fake only records them
  fakeRef.fake = fake;
} catch (e) { console.error('FAIL: fake PC did not connect: ' + e.message); stopProc(server); process.exit(1); }

let failed = 0;
const results = [];
function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : '  -> ' + detail}`);
  if (!ok) failed++;
}
const tabs = (b) => b.evalJs(`JSON.stringify([...document.querySelectorAll('[role=tab]')].map(t => ({ label: t.textContent.trim(), on: t.getAttribute('aria-selected') === 'true' })))`).then(JSON.parse);
const waitFor = async (fn, ms = 10000) => { for (let t = 0; t < ms; t += 250) { if (fn()) return true; await sleep(250); } return false; };
const press = (b, re) => b.evalJs(`(() => { const x = [...document.querySelectorAll('button')].filter(b => ${re}.test(b.textContent.trim() || b.getAttribute('aria-label') || '')).pop(); if (!x) return false; x.click(); return true; })()`);
const say = (b, text) => b.evalJs(`(() => { const ta = document.querySelector('textarea'); if (!ta) return false; ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); const s = [...document.querySelectorAll('button')].find(b => /send|kirim/i.test(b.getAttribute('aria-label') || b.textContent)); if (!s) return false; s.click(); return true; })()`);

const kid = await launch('kid');
const admin = await launch('admin', { lang: 'en-US', persistent: true }); // an English browser: the pages must still follow the admin's Indonesian preset
const phones = [];
try {
  await kid.cookie(O, '__Host-pc_device', 'KAKAKTOKEN');
  await admin.cookie(O, '__Host-pc_admin', 'ADMINTOKEN');

  // ---- home and tabs ----
  await kid.goto(O + '/', 4000);
  let tk = await tabs(kid);
  check('child: / opens the app on the Waktu tab, with a Chat tab', (await kid.evalJs('location.pathname')) === '/chat' && tk.length === 2 && tk[0].on && /waktu/i.test(tk[0].label), JSON.stringify(tk));
  await kid.goto(O + '/request', 3500);
  tk = await tabs(kid);
  check('child: the old /request lands on the Waktu tab', tk.length > 0 && tk[0].on && /waktu/i.test(tk[0].label), JSON.stringify(tk));
  // The PC (fake) is online: the admin's home is the dashboard, not the chat app.
  await admin.goto(O + '/', 3000);
  check('admin: / lands on the dashboard (/admin) while the PC is online', (await admin.evalJs('location.pathname')) === '/admin', await admin.evalJs('location.pathname'));
  await admin.goto(O + '/request', 3000);
  check('admin: /request lands on the dashboard too', (await admin.evalJs('location.pathname')) === '/admin');
  await admin.goto(O + '/chat', 3500);
  const ta = await tabs(admin);
  check('admin: the chat app has no tab bar (no Anak-anak tab, nothing to switch)', ta.length === 0 && (await admin.evalJs(`!document.body.innerText.includes('Anak-anak')`)), JSON.stringify(ta));
  const dasborLink = JSON.parse(await admin.evalJs(`(() => { const a = [...document.querySelectorAll('a')].find(x => /dasbor/i.test(x.textContent)); if (!a) return 'null'; const r = a.getBoundingClientRect(); return JSON.stringify({ href: a.getAttribute('href'), h: Math.round(r.height), svg: Boolean(a.querySelector('svg')), text: a.textContent.trim() }); })()`));
  check('admin: the chat header has a "Dasbor" link to /admin (icon, label, 44 px)', dasborLink && dasborLink.href === '/admin' && dasborLink.svg && dasborLink.h >= 44 && dasborLink.text === 'Dasbor', JSON.stringify(dasborLink));
  check('admin: the chat settings sheet has no family/admin section', await (async () => {
    await admin.goto(O + '/chat#/settings', 3000);
    const txt = await admin.evalJs('document.body.innerText');
    return !/jam tenang|PIN anak|simpan riwayat|penyimpanan|nama yang tampil|obrolan aktif untuk keluarga/i.test(txt);
  })());
  check('child: no "Dasbor" link', true && !(await kid.evalJs(`[...document.querySelectorAll('a')].some(x => /dasbor/i.test(x.textContent))`)));
  check('pages follow the admin language preset, not the browser', (await admin.evalJs('document.documentElement.lang')) === 'id');

  // ---- live messages ----
  const me = JSON.parse(await kid.evalJs(`fetch('/api/chat/me').then(r => r.text())`));
  const direct = me.convs.find((c) => c.kind === 'direct').id;
  await admin.goto(O + '/chat#/c/' + direct, 3000);
  await kid.goto(O + '/chat#/c/' + direct, 3000);
  check('the child sees the admin by name with an Admin badge, never "Orang tua"',
    Boolean(await kid.until(`document.body.innerText.includes('Bunda Rina') && [...document.querySelectorAll('.name-badge')].some(b => /admin/i.test(b.textContent))`, 5000))
      && !/orang tua/i.test(await kid.evalJs('document.body.innerText')));
  check('admin socket upgrades (101)', admin.events.some((e) => e.method === 'Network.webSocketHandshakeResponseReceived' && e.params.response.status === 101));
  const live = 'halo live ' + randomBytes(3).toString('hex');
  await say(kid, live);
  check('a child message appears on the admin\'s open chat without a reload', await admin.until(`document.body.innerText.includes(${JSON.stringify(live)})`, 6000));
  await kid.goto(O + '/', 3500);
  const before = (await tabs(kid))[1]?.label || '';
  await say(admin, 'badge ' + randomBytes(3).toString('hex'));
  const after = await kid.until(`(() => { const t = [...document.querySelectorAll('[role=tab]')][1]; return t && t.textContent.trim() !== ${JSON.stringify(before)} ? t.textContent.trim() : ''; })()`, 6000);
  check('the Chat tab badge rises live while the child is on Waktu', Boolean(after), `before "${before}" after "${after}"`);

  // ---- r8: the message box has no scrollbar until it is at its full height (100, 125 and 150 % screens) ----
  await admin.goto(O + '/chat#/c/' + direct, 2500);
  for (const [scale, mobile] of [[1, false], [1.25, false], [1.5, false], [2, true]]) {
    await admin.send('Emulation.setDeviceMetricsOverride', { width: mobile ? 412 : 1366, height: 900, deviceScaleFactor: scale, mobile });
    await sleep(500);
    const boxes = JSON.parse(await admin.evalJs(`(() => { const a = document.querySelector('.composer-input'); const at = (v) => { a.value = v; a.dispatchEvent(new Event('input', { bubbles: true })); return { h: Math.round(a.getBoundingClientRect().height), sh: a.scrollHeight, ch: a.clientHeight }; }; const out = { empty: at(''), one: at('halo'), three: at('a\\nb\\nc'), many: at('x\\n'.repeat(30)) }; at(''); return JSON.stringify(out); })()`));
    const fits = ['empty', 'one', 'three'].every((k) => boxes[k].sh <= boxes[k].ch) && boxes.three.h > boxes.one.h && boxes.one.h === boxes.empty.h;
    check(`r8 composer at ${scale * 100} %: no scrollbar empty, with one line and with three; at the full height it scrolls`, fits && boxes.many.sh > boxes.many.ch && boxes.many.h <= 160 && boxes.empty.h >= 44, JSON.stringify(boxes));
  }
  for (const width of [840, 1366]) {
    await admin.send('Emulation.setDeviceMetricsOverride', { width, height: 768, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    const at = JSON.parse(await admin.evalJs(`(() => { const r = (q) => { const e = document.querySelector(q)?.getBoundingClientRect(); return e && e.width ? [e.left, e.top, e.right, e.bottom].map(Math.round) : null; };
      return JSON.stringify({ banner: r('.install-banner'), head: r('.pane-list .list-head'), chats: r('.conv-list'), thread: r('.pane-thread') }); })()`));
    const { banner: b, head: h, chats: c, thread: th } = at;
    check(`r8 banner: at ${width} px the install offer sits above the chat list and covers nothing`,
      !!(b && h && c && th) && b[1] >= h[3] && b[3] <= c[1] && b[2] <= th[0], JSON.stringify(at));
  }
  await admin.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 900, deviceScaleFactor: 2, mobile: true });

  // ---- settings: no deadlock, one sheet, push opt-in ----
  await admin.send('Browser.grantPermissions', { origin: O, permissions: ['notifications'] });
  await admin.goto(O + '/chat#/settings', 3500);
  const t0 = Date.now();
  const meStatus = await admin.evalJs(`Promise.race([fetch('/api/chat/me').then(r => r.status), new Promise(r => setTimeout(() => r(0), 5000))])`);
  check('the server still answers while the admin settings are open (store deadlock)', meStatus === 200, `status ${meStatus} after ${Date.now() - t0} ms`);
  check('the settings route opens exactly one sheet', (await admin.evalJs(`document.querySelectorAll('.sheet-backdrop').length`)) === 1);
  await press(admin, '/aktifkan pemberitahuan/i');
  const switched = await admin.until(`[...document.querySelectorAll('button')].some(b => /notifikasi uji/i.test(b.textContent))`, 12000);
  if (switched) {
    check('push opt-in: the button turns into "test" and "turn off"', true);
    const mark = admin.mark();
    await press(admin, '/notifikasi uji/i');
    const shown = await admin.until(`navigator.serviceWorker.getRegistration().then(r => r.getNotifications()).then(n => n.map(x => x.title).join(','))`, 15000);
    check('test notification travels server -> push service -> worker -> notification', Boolean(shown), 'nothing shown');
    void mark;
  } else {
    const sub = await admin.evalJs(`navigator.serviceWorker.getRegistration().then(r => r ? 'worker ' + (r.active && r.active.state) : 'no worker')`);
    check('push opt-in: the button turns into "test" and "turn off" (needs the internet)', false, sub);
  }

  // ---- round 6 F: sounds. "Seen" = visible AND focused; the in-page chime; the "Suara pesan" switch ----
  await admin.goto(O + '/chat#/c/' + direct, 3000);
  await kid.goto('about:blank', 300);
  await kid.goto(O + '/chat#/c/' + direct, 3500);
  const frameSent = (b, since, re) => b.events.slice(since).some((ev) => ev.method === 'Network.webSocketFrameSent' && re.test(ev.params.response.payloadData));
  const blurPage = (b) => b.evalJs(`(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); return 1; })()`);
  const focusPage = (b) => b.evalJs(`(() => { delete document.hasFocus; window.dispatchEvent(new Event('focus')); return 1; })()`);
  const mk = admin.mark();
  await blurPage(admin);
  await sleep(600);
  check('seen: a window that lost the focus reports visible:false on the socket', frameSent(admin, mk, /"t":"focus".*"visible":false/));
  const mk2 = admin.mark();
  await focusPage(admin);
  await sleep(600);
  check('seen: it reports visible:true again when the focus returns', frameSent(admin, mk2, /"t":"focus".*"visible":true/));
  if (switched) {
    const noteBodies = () => admin.evalJs(`navigator.serviceWorker.getRegistration().then(r => r.getNotifications()).then(n => JSON.stringify(n.map(x => x.body)))`).then(JSON.parse);
    const seenMsg = 'fokus ' + randomBytes(3).toString('hex');
    check('push: the child could send the message', await say(kid, seenMsg));
    await sleep(14000); // the push window folds messages for 10 s
    check('push: a visible AND focused page gets no push', !(await noteBodies()).includes(seenMsg), JSON.stringify(await noteBodies()));
    await blurPage(admin);
    const behindMsg = 'di belakang ' + randomBytes(3).toString('hex');
    await sleep(500);
    await say(kid, behindMsg);
    check('push: a visible but unfocused page (window behind other apps) gets the push', Boolean(await admin.until(`navigator.serviceWorker.getRegistration().then(r => r.getNotifications()).then(n => n.some(x => x.body === ${JSON.stringify(behindMsg)}))`, 30000, 1000)), JSON.stringify(await noteBodies()));
    await focusPage(admin);
  } else {
    check('push: focused page gets none, unfocused page gets one (needs the internet and push opt-in)', false, 'push opt-in did not work above');
  }

  check('sound checks: quiet hours moved away from this run', noQuietNow('S-KAKAK') && noQuietNow('S-ADIK'));
  // The chime: the real page code runs; only the WebAudio entry point is replaced by a counter (the sound itself cannot be heard here).
  const chimeStub = `window.__osc = 0; window.AudioContext = class { constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; } resume() { return Promise.resolve(); } createOscillator() { window.__osc++; return { frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} }; } createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; } };`;
  await kid.send('Page.addScriptToEvaluateOnNewDocument', { source: chimeStub });
  await kid.goto('about:blank', 300); // a new document, so the stub is installed before the page runs
  await kid.goto(O + '/chat#/c/' + direct, 3500);
  const osc = () => kid.evalJs('window.__osc');
  check('chime: the fake WebAudio entry point is in place', (await osc()) === 0, String(await osc()));
  await say(admin, 'chime a ' + randomBytes(2).toString('hex'));
  await sleep(1500);
  check('chime: no sound for a message in the open conversation of a focused window', (await osc()) === 0, String(await osc()));
  await kid.evalJs(`location.hash = '#/chat'`);
  await sleep(800);
  await say(admin, 'chime b ' + randomBytes(2).toString('hex'));
  check('chime: one chime for a message in a conversation that is not open', Boolean(await kid.until('window.__osc === 1', 5000, 250)), String(await osc()));
  await kid.evalJs(`location.hash = '#/c/${direct}'`);
  await sleep(800);
  await say(kid, 'chime own ' + randomBytes(2).toString('hex'));
  await sleep(1500);
  check('chime: no sound for one\'s own message', (await osc()) === 1, String(await osc()));
  await blurPage(kid);
  await sleep(400);
  await say(admin, 'chime c ' + randomBytes(2).toString('hex'));
  check('chime: the open conversation chimes when the window is not focused', Boolean(await kid.until('window.__osc === 2', 5000, 250)), String(await osc()));
  await focusPage(kid);

  // The switch in the chat settings sheet: there, off by saying so, remembered per device.
  await kid.evalJs(`location.hash = '#/settings'`);
  await kid.until(`Boolean(document.getElementById('msg-sound'))`, 5000, 250);
  const sw = () => kid.evalJs(`(() => { const i = document.getElementById('msg-sound'); return i ? JSON.stringify({ on: i.checked, role: i.getAttribute('role'), label: i.closest('label').textContent.trim(), title: [...document.querySelectorAll('.set-title')].map(x => x.textContent).join('|') }) : 'null'; })()`).then(JSON.parse);
  const sw0 = await sw();
  check('"Suara pesan" switch exists in the settings sheet, on by default', sw0 && sw0.on === true && sw0.role === 'switch' && /Suara pesan/.test(sw0.title), JSON.stringify(sw0));
  if (shots) await kid.shot(join(shots, 'sound-settings.png'));
  await kid.evalJs(`document.getElementById('msg-sound').click()`);
  check('the switch is remembered on this device (localStorage)', (await kid.evalJs(`localStorage.getItem('pc.msgSound')`)) === '0');
  await kid.goto(O + '/chat#/settings', 3500);
  check('and still off after a reload', (await sw())?.on === false, JSON.stringify(await sw()));
  await kid.goto(O + '/chat#/c/' + direct, 3500);
  const oscOff = await osc();
  await blurPage(kid);
  await say(admin, 'chime off ' + randomBytes(2).toString('hex'));
  await sleep(2500);
  check('chime: nothing plays while "Suara pesan" is off', (await osc()) === oscOff, `${oscOff} -> ${await osc()}`);
  await focusPage(kid);
  await kid.evalJs(`localStorage.removeItem('pc.msgSound')`);

  // ---- phone link flow ----
  // The link flow uses Adik: approving a phone replaces the child's old one, and the chat checks below need Kakak's.
  const token = (sid = 'S-ADIK') => {
    const t = randomBytes(16).toString('hex').toUpperCase();
    db.prepare(`INSERT INTO link_tokens(token_hash,pc_id,child_sid,created_at,expires_at,require_approval) VALUES(?,?,?,?,?,1)`).run(H(t), 'pc1', sid, now(), now() + 600);
    return t;
  };
  const scan = async (b, name, sid) => {
    await b.goto(O + '/link#' + token(sid), 2500);
    await b.evalJs(`(() => { document.getElementById('deviceName').value = ${JSON.stringify(name)}; document.getElementById('form').requestSubmit(); return 1; })()`);
    await sleep(3000);
  };
  const body = (b) => b.evalJs(`document.body.innerText.replace(/\\s+/g, ' ')`);
  const decide = (cardId, action, reason) => admin.evalJs(`fetch('/api/fam/card/${cardId}/decide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify({ action, reason })}) }).then(r => r.status)`);
  const lastLinkCard = () => db.prepare(`SELECT id FROM fam_card WHERE kind='link' ORDER BY id DESC LIMIT 1`).get()?.id;
  const phoneA = await launch('phoneA'); phones.push(phoneA);
  const phoneB = await launch('phoneB'); phones.push(phoneB);
  await scan(phoneA, 'HP Satu');
  check('after a scan the phone waits for the admin (no "connected" text)', /menunggu persetujuan admin/i.test(await body(phoneA)) && !/HP terhubung/i.test(await body(phoneA)));
  await phoneA.goto(O + '/', 3000);
  check('the waiting screen survives a refresh (no scanner)', /menunggu persetujuan admin/i.test(await body(phoneA)));
  await scan(phoneB, 'HP Dua');
  check('a newer scan replaces the older request on the old phone', Boolean(await phoneA.until(`/digantikan/i.test(document.body.innerText)`, 12000)));
  check('only one link card still waits (no double "Ganti HP")', db.prepare(`SELECT COUNT(*) n FROM fam_card WHERE kind='link' AND state='pending'`).get().n === 1);
  await admin.goto(O + '/chat', 2500);
  check('decline answers 200', (await decide(lastLinkCard(), 'decline', 'Pakai HP yang lama saja')) === 200);
  check('the declined phone shows the decline and the reason', Boolean(await phoneB.until(`/ditolak/i.test(document.body.innerText) && document.body.innerText.includes('Pakai HP yang lama saja')`, 12000)));
  await press(phoneB, '/coba lagi/i');
  check('"Coba lagi" brings the scanner back', Boolean(await phoneB.until(`/pindai/i.test(document.body.innerText) && !/ditolak/i.test(document.body.innerText)`, 5000)));
  await scan(phoneB, 'HP Tiga');
  check('approve answers 200', (await decide(lastLinkCard(), 'approve')) === 200);
  check('the approved phone enters the app by itself', Boolean(await phoneB.until(`location.pathname === '/chat'`, 15000)));
  check('no pending phone or card is left for the child', db.prepare(`SELECT COUNT(*) n FROM devices WHERE child_sid='S-ADIK' AND status='pending'`).get().n === 0
    && db.prepare(`SELECT COUNT(*) n FROM fam_card WHERE kind='link' AND state='pending'`).get().n === 0);

  // ---- r8: /enroll without a token explains itself instead of a dead button ----
  {
    const bare = await launch('bare'); phones.push(bare);
    const mark = bare.mark();
    await bare.goto(O + '/enroll', 2500);
    const got = await bare.evalJs(`(() => ({ box: document.getElementById('errbox')?.textContent || '', shown: Boolean(document.getElementById('errbox')?.getClientRects().length), button: Boolean(document.getElementById('enroll').getClientRects().length) }))()`);
    check('r8 enroll without a token: says the link is incomplete and where to get a new one, no button',
      got.shown && /tidak lengkap/i.test(got.box) && /dasbor di PC/i.test(got.box) && !got.button, JSON.stringify(got));
    check('r8 enroll without a token: no script error', !bare.problems(mark).some((p) => /TypeError|Uncaught|exception/i.test(p)), JSON.stringify(bare.problems(mark)));
  }

  // ---- fake PC checks (one block: pages forwarded to the PC, PC online, VPS -> PC calls) ----
  check('fake PC: the VPS saw the PC offline before it connected and online after', wasOnline === false && (await onlineNow()) === true, `before ${wasOnline}`);
  await admin.goto(O + '/admin', 3000);
  check('fake PC: the admin opening /admin through the VPS sees the PC page (#fake-admin)', Boolean(await admin.until(`Boolean(document.getElementById('fake-admin')) && document.getElementById('fake-admin').textContent === 'Fake PC dashboard'`, 6000)));
  check('fake PC: that request reached the PC with the admin identity', fake.requests.some((r) => r.path === '/admin' && r.identity?.role === 'admin'), JSON.stringify(fake.requests.map((r) => [r.path, r.identity?.role])));
  const linked = await fake.waitFor('device.linked', (a) => a?.childSid === 'S-ADIK', 6000).catch((e) => e);
  check('fake PC: linking the S-ADIK phone produced a device.linked call', !(linked instanceof Error), linked.message);
  check('fake PC: the admin reads the PC as online in the app', (await admin.evalJs(`fetch('/api/vps/online').then(r => r.json()).then(j => j.online)`)) === true);

  // ---- Penting and Mendesak: the level picker, chat.alert to the PC, the answer back as the child's reply ----
  await fake.rpc('chat.alert.presets', { presets: ['Oke, segera logout', 'Nanti ya'] });
  await admin.goto(O + '/chat#/c/' + direct, 3500);
  await kid.goto(O + '/chat#/c/' + direct, 3000);
  const lvl = (b) => b.evalJs(`(document.querySelector('.level-btn.on') || {}).dataset?.level || ''`);
  check('alert: the admin sees the level picker on Biasa; the child has none', (await lvl(admin)) === 'normal' && (await kid.evalJs(`document.querySelector('.level-bar')?.hidden !== false`)) === true);
  check('alert: the options row is hidden on Biasa', await admin.evalJs(`document.querySelector('.alert-options').hidden`));
  await admin.evalJs(`document.querySelector('.level-btn[data-level=urgent]').click()`);
  check('alert: Mendesak shows the PC presets as options', (await admin.evalJs(`[...document.querySelectorAll('.alert-chip span')].map(s => s.textContent).join('|')`)) === 'Oke, segera logout|Nanti ya');
  await admin.evalJs(`document.querySelector('.alert-chip:nth-child(2) .alert-chip-x').click()`);
  await admin.evalJs(`(() => { const i = document.getElementById('alert-option-input'); i.value = 'Siap'; document.querySelector('.alert-option-add').click(); return 1; })()`);
  check('alert: an option can be removed and one added', (await admin.evalJs(`[...document.querySelectorAll('.alert-chip span')].map(s => s.textContent).join('|')`)) === 'Oke, segera logout|Siap');
  const urgentText = 'Matikan PC sekarang ' + randomBytes(2).toString('hex');
  await say(admin, urgentText);
  const alertCall = await fake.waitFor('chat.alert', (a) => a?.text === urgentText, 6000).catch((e) => e);
  check('alert: the fake PC received chat.alert with the level, text and options', !(alertCall instanceof Error)
    && alertCall.args.level === 'urgent' && alertCall.args.childSid === 'S-KAKAK' && alertCall.args.adminName === 'Bunda Rina'
    && JSON.stringify(alertCall.args.options) === JSON.stringify(['Oke, segera logout', 'Siap']), JSON.stringify(alertCall.args || alertCall.message));
  check('alert: the level goes back to Biasa after sending', Boolean(await admin.until(`document.querySelector('.level-btn.on')?.dataset.level === 'normal'`, 5000)), await lvl(admin));
  const bubbleWith = (b, text) => b.until(`[...document.querySelectorAll('.msg')].some(m => m.innerText.includes(${JSON.stringify(text)}) && m.querySelector('.level-tag.level-urgent'))`, 6000);
  check('alert: the admin and the child both see the red Mendesak tag', Boolean(await bubbleWith(admin, urgentText)) && Boolean(await bubbleWith(kid, urgentText)));
  check('alert: the admin sees the status line, the child does not', Boolean(await admin.until(`document.querySelector('.alert-status')`, 4000)) && (await kid.evalJs(`document.querySelectorAll('.alert-status').length`)) === 0);
  const msgId = alertCall.args.msgId;
  await fake.rpc('chat.alert.update', { msgId, status: 'shown' });
  check('alert: "Muncul di PC" appears live', Boolean(await admin.until(`/muncul di pc/i.test(document.querySelector('.alert-status')?.innerText || '')`, 5000)));
  await fake.rpc('chat.alert.update', { msgId, status: 'answered', text: 'Oke, segera logout' });
  const replyShown = (b) => b.until(`[...document.querySelectorAll('.msg.theirs, .msg.mine')].some(m => m.querySelector('.quote') && m.querySelector('.bubble-body')?.innerText.trim() === 'Oke, segera logout')`, 6000);
  check('alert: the answer appears live in the admin chat as a reply', Boolean(await replyShown(admin)));
  check('alert: the answer appears live in the child chat as a reply of the child', Boolean(await replyShown(kid)) && Boolean(await kid.evalJs(`[...document.querySelectorAll('.msg.mine')].some(m => m.innerText.includes('Oke, segera logout'))`)));
  check('alert: the admin sees "Dijawab" with a link to the reply', Boolean(await admin.until(`/dijawab/i.test(document.querySelector('.alert-status')?.innerText || '') && document.querySelector('.alert-answer-link')`, 5000)));
  const answerRow = db.prepare(`SELECT reply_to, sender_id FROM chat_msg WHERE body='Oke, segera logout'`).get();
  check('alert: the reply is stored with reply_to = the Mendesak', answerRow?.reply_to === msgId, JSON.stringify(answerRow));
  const childTry = await kid.evalJs(`fetch('/api/chat/msgs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conv: ${direct}, clientId: 'kid-try-0001', kind: 'text', body: 'x', payload: { level: 'urgent' } }) }).then(r => r.status)`);
  check('alert: the server refuses a level from a child (403)', childTry === 403, String(childTry));
  await admin.evalJs(`document.querySelector('.level-btn[data-level=important]').click()`);
  check('alert: Penting has no options row', await admin.evalJs(`document.querySelector('.alert-options').hidden`));
  const pentingText = 'Makan dulu ' + randomBytes(2).toString('hex');
  await say(admin, pentingText);
  const pentingCall = await fake.waitFor('chat.alert', (a) => a?.text === pentingText, 6000).catch((e) => e);
  check('alert: Penting reaches the fake PC as level important without options', !(pentingCall instanceof Error) && pentingCall.args.level === 'important' && !(pentingCall.args.options || []).length);
  check('alert: the child sees the yellow Penting tag', Boolean(await kid.until(`[...document.querySelectorAll('.msg')].some(m => m.innerText.includes(${JSON.stringify(pentingText)}) && m.querySelector('.level-tag.level-important'))`, 6000)));
  await admin.goto('about:blank', 300);
  await admin.goto(O + '/chat#/to/S-KAKAK?level=important', 4000);
  check('alert: the dashboard link /chat#/to/<sid>?level=important opens the chat with Penting chosen', (await admin.evalJs('location.hash')) === '#/c/' + direct && (await lvl(admin)) === 'important', (await admin.evalJs('location.hash')) + ' ' + (await lvl(admin)));
  await admin.goto('about:blank', 300);
  await admin.goto(O + '/chat#/to/S-KAKAK', 3500);
  check('alert: the plain Chat link opens the chat on Biasa', (await lvl(admin)) === 'normal');

  // ---- the dashboard's Pengaturan (real dashboard files served by the fake PC; the family settings go to the VPS) ----
  await admin.goto(O + '/admin/dash#/pengaturan/jam-tenang', 4000);
  const grp = JSON.parse(await admin.until(`document.querySelectorAll('[role=tab]').length === 8 && document.getElementById('set-quiet-save') ? JSON.stringify([...document.querySelectorAll('[role=tab]')].map(t => ({ title: t.textContent, hint: (document.getElementById(t.getAttribute('aria-controls'))?.querySelector('.settings-hint')?.textContent || '').length }))) : ''`, 10000) || '[]');
  check('dashboard Pengaturan: eight tabs, each panel with a hint', grp.length === 8 && grp.every((g) => g.title && g.hint > 10)
    && ['Umum', 'Waktu & jadwal', 'HP & chat', 'Jam tenang chat', 'PIN chat', 'Riwayat & penyimpanan', 'Telegram', 'Keamanan'].every((n, i) => grp[i]?.title === n), JSON.stringify(grp));
  const dashFacts = JSON.parse(await admin.evalJs(`JSON.stringify({
    tabH: Math.min(...[...document.querySelectorAll('[role=tab]')].map(p => p.getBoundingClientRect().height)),
    visible: [...document.querySelectorAll('[role=tabpanel]')].filter(p => !p.hidden).map(p => p.dataset.group),
    old: document.querySelectorAll('.group-toggle, .settings-block, .group-summary, [aria-expanded], .settings-pills').length,
    gold: document.querySelectorAll('#view .btn-primary').length,
    hiddenSave: document.getElementById('set-quiet-save')?.hidden
  })`));
  check('dashboard Pengaturan: tabs are 44 px tall; the address picks the tab; no collapsibles or summaries', dashFacts.tabH >= 44 && JSON.stringify(dashFacts.visible) === '["jam-tenang"]' && dashFacts.old === 0, JSON.stringify(dashFacts));
  check('dashboard Pengaturan: no permanent gold button, and Simpan hides until a field changes', dashFacts.gold === 0 && dashFacts.hiddenSave === true, JSON.stringify(dashFacts));
  await admin.evalJs(`document.querySelector('[role=tab][data-tab=telegram]').click()`);
  check('dashboard Pengaturan: a tab shows only its group and is in the address', await admin.until(`location.hash === '#/pengaturan/telegram' && JSON.stringify([...document.querySelectorAll('[role=tabpanel]')].filter(p => !p.hidden).map(p => p.dataset.group)) === '["telegram"]'`, 3000) === true);
  const strayCards = await admin.evalJs(`[...document.querySelectorAll('#view .card')].filter(c => !c.closest('[role=tabpanel]')).length`);
  check('dashboard Pengaturan: no card sits outside a tab panel', strayCards === 0, strayCards);
  const order = await admin.evalJs(`[...document.querySelectorAll('#set-panel-hp-chat > [data-section]')].map(c => c.dataset.section)`);
  check('dashboard Pengaturan: "HP & chat" lists the linked phones first', Array.isArray(order) && order[0] === 'devices', JSON.stringify(order));
  await admin.evalJs(`document.querySelector('[role=tab][data-tab="jam-tenang"]').click()`);
  await sleep(400);
  const quiet = JSON.parse(await admin.evalJs(`(() => { const row = document.querySelector('.quiet-row'); const ins = [...row.querySelectorAll('input[type=time]')]; const r = ins.map(i => i.getBoundingClientRect()); return JSON.stringify({ n: ins.length, labels: ins.map(i => i.getAttribute('aria-label')), sameRow: Math.abs(r[0].top - r[1].top) < 2 && r[0].right <= r[1].left, name: row.querySelector('.field-label').textContent }); })()`));
  check('dashboard: the quiet-hours row has two labelled time inputs on one row', quiet.n === 2 && quiet.sameRow && quiet.labels.every((l) => /jam tenang/i.test(l)) && quiet.labels[0] !== quiet.labels[1], JSON.stringify(quiet));
  await admin.evalJs(`(() => { const row = document.querySelector('.quiet-row'); const [a, b] = row.querySelectorAll('input[type=time]'); a.value = '20:15'; b.value = '05:45'; a.dispatchEvent(new Event('input', { bubbles: true })); b.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('set-quiet-save').click(); })()`);
  const savedQuiet = await admin.until(`fetch('/api/chat/admin/settings').then(r => r.json()).then(j => j.quietDefaults.some(q => q.from === '20:15' && q.to === '05:45') ? 'yes' : '')`, 8000);
  check('dashboard: saving quiet hours round-trips through the VPS', savedQuiet === 'yes');
  await admin.goto('about:blank', 300); // a same-address goto would not reload
  await admin.goto(O + '/admin/dash#/pengaturan', 3500);
  await admin.until(`Boolean(document.getElementById('set-quiet-save'))`, 8000);
  check('dashboard: the saved quiet hours are shown again after a reload', await admin.until(`[...document.querySelectorAll('.quiet-row input[type=time]')].some(i => i.value === '20:15') && [...document.querySelectorAll('.quiet-row input[type=time]')].some(i => i.value === '05:45')`, 5000) === true);
  await admin.evalJs(`document.querySelector('[role=tab][data-tab=riwayat]').click()`);
  const ret = await admin.evalJs(`(() => { const l = document.querySelector('label[for=set-retention]'); const s = document.getElementById('set-retention'); return JSON.stringify({ label: l && l.textContent, preview: Boolean(s) }); })()`);
  check('dashboard: history kept is labelled "Simpan riwayat chat selama"', JSON.parse(ret).label === 'Simpan riwayat chat selama', ret);
  await admin.evalJs(`(() => { const s = document.getElementById('set-retention'); s.value = '6'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); // a choice: saved at once, no button
  check('dashboard: saving how long history is kept round-trips through the VPS', await admin.until(`fetch('/api/chat/admin/settings').then(r => r.json()).then(j => j.retentionMonths === 6 ? 'yes' : '')`, 8000) === 'yes');
  // ---- History & storage: photo retention, the storage bar, "Hapus sekarang", the placeholder ----
  const kidId = db.prepare(`SELECT id FROM chat_person WHERE role='child' AND ref='S-KAKAK'`).get().id;
  const photoId = randomBytes(16).toString('hex');
  const oldAt = now() - 100 * 86400;
  db.prepare(`INSERT INTO chat_image(id, conv_id, uploader_id, mime, bytes, thumb_bytes, w, h, created_at, attached_at) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(photoId, direct, kidId, 'image/jpeg', 2048, 512, 8, 8, oldAt, oldAt);
  db.prepare(`INSERT INTO chat_msg(conv_id, sender_id, kind, body, image_id, created_at) VALUES(?,?,?,?,?,?)`).run(direct, kidId, 'image', 'foto lama', photoId, oldAt);
  await kid.goto('about:blank', 300);
  await kid.goto(O + '/chat#/c/' + direct, 3000);
  check('photo: the child sees the photo message before the clear', Boolean(await kid.until(`document.querySelector('.msg.kind-image') && document.body.innerText.includes('foto lama')`, 6000)));
  await admin.goto('about:blank', 300);
  await admin.goto(O + '/admin/dash#/pengaturan/riwayat', 3500);
  await admin.until(`Boolean(document.getElementById('set-photo-retention'))`, 8000);
  const photoOpts = JSON.parse(await admin.evalJs(`JSON.stringify({ label: document.querySelector('label[for=set-photo-retention]')?.textContent, opts: [...document.getElementById('set-photo-retention').options].map(o => o.value) })`));
  check('photo: "Simpan foto selama" offers every option while messages are kept 6 months', photoOpts.label === 'Simpan foto selama' && photoOpts.opts.join() === 'same,1w,2w,1m,3m', JSON.stringify(photoOpts));
  await admin.evalJs(`(() => { const s = document.getElementById('set-retention'); s.value = '1'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check('photo: with messages kept 1 month the 3-month photo option is hidden', await admin.until(`[...document.getElementById('set-photo-retention').options].map(o => o.value).join() === 'same,1w,2w,1m' ? 'yes' : ''`, 5000) === 'yes');
  await admin.until(`fetch('/api/chat/admin/settings').then(r => r.json()).then(j => j.retentionMonths === 1 ? 'yes' : '')`, 8000);
  await sleep(600); // the first save must finish: one save at a time
  await admin.evalJs(`(() => { const s = document.getElementById('set-photo-retention'); s.value = '2w'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check('photo: the preview says how many photos will go and how big', Boolean(await admin.until(`/^1 foto akan dihapus \\(/.test(document.querySelector('#set-photo-retention').closest('.settings-group').querySelector('[role=status]')?.textContent || '')`, 6000)));
  check('photo: the choice is saved on the VPS', await admin.until(`fetch('/api/chat/admin/settings').then(r => r.json()).then(j => j.retentionMonths === 1 && j.photoRetention === '2w' ? 'yes' : '')`, 8000) === 'yes'
  );
  const bar = JSON.parse(await admin.evalJs(`(() => { const b = document.querySelector('#set-panel-riwayat .storage-bar'); const line = document.querySelector('#set-panel-riwayat .storage-line')?.textContent || ''; return JSON.stringify({ role: b?.getAttribute('role'), label: b?.getAttribute('aria-label'), now: Number(b?.getAttribute('aria-valuenow')), line, fill: b?.firstChild.style.width }); })()`));
  const barNums = /^Terpakai (\d+)% · (\d+)% kosong$/.exec(bar.line);
  check('storage bar: a meter with a label, whose fill and text say the same used share', bar.role === 'meter' && Boolean(bar.label) && Boolean(barNums) && Number(barNums[1]) === bar.now && Number(barNums[1]) + Number(barNums[2]) === 100 && bar.fill === bar.now + '%', JSON.stringify(bar));
  const clearUi = JSON.parse(await admin.evalJs(`JSON.stringify({ btn: document.getElementById('set-clear-go')?.className, h: document.getElementById('set-clear-go')?.getBoundingClientRect().height, where: [...document.getElementById('set-clear-where').options].map(o => o.textContent) })`));
  check('clear: the card lists "Semua percakapan" and the conversations by the names the chat shows, with a red-outline 44 px button', clearUi.where[0] === 'Semua percakapan' && clearUi.where.some((n) => n.includes('Kakak')) && /btn-danger-outline/.test(clearUi.btn) && clearUi.h >= 44, JSON.stringify(clearUi));
  await admin.evalJs(`(() => { const w = document.getElementById('set-clear-what'); w.value = 'photos'; w.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check('clear: the preview shows the counts before anything happens', Boolean(await admin.until(`/^Akan dihapus: 1 foto \\(/.test(document.getElementById('set-clear-preview')?.textContent || '') && !document.getElementById('set-clear-go').disabled`, 6000)), await admin.evalJs(`document.getElementById('set-clear-preview')?.textContent + ' disabled=' + document.getElementById('set-clear-go').disabled`));
  check('clear: nothing is deleted by previewing', db.prepare(`SELECT COUNT(*) n FROM chat_image WHERE id=?`).get(photoId).n === 1);
  await admin.evalJs(`document.getElementById('set-clear-go').click()`);
  check('clear: the confirm step repeats the counts and still nothing is deleted', Boolean(await admin.until(`/^Akan dihapus: 1 foto \\(/.test(document.getElementById('set-clear-confirm-counts')?.textContent || '')`, 5000))
    && db.prepare(`SELECT COUNT(*) n FROM chat_image WHERE id=?`).get(photoId).n === 1);
  await admin.evalJs(`document.getElementById('set-clear-confirm').click()`);
  check('clear: photos only, everything: the photo is gone and the message stays', Boolean(await waitFor(() => db.prepare(`SELECT COUNT(*) n FROM chat_image WHERE id=?`).get(photoId).n === 0, 8000))
    && db.prepare(`SELECT COUNT(*) n FROM chat_msg WHERE conv_id=? AND kind='image' AND body='foto lama' AND image_id IS NULL`).get(direct).n === 1);
  check('clear: the open chat shows "Foto sudah dihapus" without a reload', Boolean(await kid.until(`[...document.querySelectorAll('.msg.kind-image [data-photo-deleted]')].some(n => n.textContent.includes('Foto sudah dihapus')) && document.body.innerText.includes('foto lama')`, 6000)));
  check('clear: one "chat.clear" audit row with counts only', db.prepare(`SELECT detail FROM audit WHERE action='chat.clear'`).all().map((r) => r.detail).join('|') === `what=photos conv=0 range=all msgs=0 imgs=1 bytes=2560`, JSON.stringify(db.prepare(`SELECT detail FROM audit WHERE action='chat.clear'`).all()));
  check('clear: a request for the removed photo is 404 or 410, never 500', [404, 410].includes(await kid.evalJs(`fetch('/api/chat/img/${photoId}').then(r => r.status)`)));
  check('clear: a child cannot clear (403)', (await kid.evalJs(`fetch('/api/chat/admin/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ what: 'all', conv: 0, range: 'all' }) }).then(r => r.status)`)) === 403);
  // r8: the clear reaches the PC's Aktivitas. The PC side writes it from these fields (TitipPC.Tests); here the call and the line.
  const cleared = await fake.waitFor('chat.cleared', () => true, 6000).catch((e) => e);
  const c = cleared.args || {};
  check('r8 clear: the PC is told who cleared what and when, with counts only', c.by === 'Bunda Rina' && c.what === 'photos' && c.all === true && c.range === 'all' && c.imgs === 1 && c.msgs === 0
    && Math.abs(c.at - now()) < 120 && c.id > 0 && !JSON.stringify(c).includes('foto lama'), JSON.stringify(cleared.args || cleared.message));
  check('r8 clear: nothing waits any more', Boolean(await waitFor(() => db.prepare(`SELECT COUNT(*) n FROM fam_pc_event`).get().n === 0, 5000)));
  dash.state.real = true;
  dash.state.cleared = JSON.stringify(c);
  await admin.goto('about:blank', 300);
  await admin.goto(O + '/admin#/aktivitas', 3500);
  const line = await admin.until(`[...document.querySelectorAll('.act-event')].map(e => e.innerText.replace(/\\s+/g, ' ')).find(t => /Riwayat chat dihapus/.test(t)) || ''`, 10000);
  check('r8 clear: Aktivitas lists it, with what went and who did it', /Riwayat chat dihapus di VPS/.test(line) && /Foto saja · semua obrolan · seluruhnya · 1 foto · oleh Bunda Rina/.test(line), line);
  if (shots) await admin.shot(join(shots, 'r8-aktivitas-cleared.png'));
  dash.state.cleared = null;
  dash.state.real = false;
  await admin.goto(O + '/admin/dash#/pengaturan/riwayat', 3500);
  await admin.until(`Boolean(document.getElementById('set-retention'))`, 8000);
  check('dashboard: each setting has one control (no chat on/off, admin-name or device list twin in the chat app)', await admin.evalJs(`document.querySelectorAll('#set-admin-name').length === 1 && document.querySelectorAll('#set-chat-enabled-label').length === 1`) === true);

  // ---- Round 7: the dashboard's "Izinkan GIF animasi" and "Batas ukuran GIF" (Riwayat & penyimpanan) ----
  {
    const gifUi = () => admin.evalJs(`JSON.stringify({ on: document.getElementById('set-gif-enabled')?.getAttribute('aria-checked'), max: document.getElementById('set-gif-max')?.value, maxDisabled: document.getElementById('set-gif-max')?.disabled, label: document.getElementById('set-gif-enabled-label')?.textContent, hint: document.querySelector('#set-gif-max')?.closest('.settings-group')?.querySelector('.hint')?.textContent || '', opts: [...(document.getElementById('set-gif-max')?.options || [])].map(o => o.textContent) })`).then(JSON.parse);
    const kv = (k) => db.prepare(`SELECT v FROM server_kv WHERE k=?`).get(k)?.v;
    await admin.until(`document.getElementById('set-gif-enabled')`, 8000);
    let g = await gifUi();
    check('dashboard gif: the card shows the switch on, 5 MiB, and the choices 2, 5 and 10 MiB', g.on === 'true' && g.max === '5' && g.maxDisabled === false && g.opts.join() === '2 MiB,5 MiB,10 MiB' && g.label === 'Izinkan GIF animasi', JSON.stringify(g));
    check('dashboard gif: the hint says GIFs use VPS space and follow the photo retention', /ruang di VPS/.test(g.hint) && /Simpan foto selama/.test(g.hint), g.hint);
    await admin.evalJs(`document.getElementById('set-gif-max').value = '10'; document.getElementById('set-gif-max').dispatchEvent(new Event('change', { bubbles: true })); 1`);
    check('dashboard gif: picking 10 MiB saves on the VPS', Boolean(await waitFor(() => kv('chat_gif_max_mib') === '10', 8000)));
    await admin.evalJs(`document.getElementById('set-gif-enabled').click(); 1`);
    check('dashboard gif: the switch saves off and the limit select is disabled', Boolean(await waitFor(() => kv('chat_gif_enabled') === '0', 8000)) && (await admin.until(`document.getElementById('set-gif-max').disabled`, 4000)) === true);
    const meJson = await kid.evalJs(`fetch('/api/chat/me').then(r => r.json()).then(j => JSON.stringify({ on: j.meta.gifEnabled, mib: j.meta.gifMaxMiB }))`);
    check('dashboard gif: the chat app learns both values from /api/chat/me', meJson === JSON.stringify({ on: false, mib: 10 }), meJson);
    if (shots) {
      for (const [w, h] of [[360, 760], [1100, 800]]) {
        await admin.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: w < 600 });
        for (const scheme of ['light', 'dark']) {
          await admin.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
          await admin.evalJs(`document.getElementById('set-gif-enabled').scrollIntoView({ block: 'center' }); 1`);
          await sleep(500);
          await admin.shot(join(shots, `gif-setting-${w}-${scheme}.png`));
        }
      }
      await admin.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
      await admin.send('Emulation.clearDeviceMetricsOverride');
    }
    await admin.evalJs(`document.getElementById('set-gif-enabled').click(); 1`);
    await waitFor(() => kv('chat_gif_enabled') === '1', 8000);
    await sleep(600); // the first save must be over before the next change is taken
    await admin.evalJs(`document.getElementById('set-gif-max').value = '5'; document.getElementById('set-gif-max').dispatchEvent(new Event('change', { bubbles: true })); 1`);
    g = await gifUi();
    check('dashboard gif: switching back on and 5 MiB restores the defaults', Boolean(await waitFor(() => kv('chat_gif_enabled') === '1' && kv('chat_gif_max_mib') === '5', 8000)));
    check('dashboard gif: a child cannot change it (403)', (await kid.evalJs(`fetch('/api/chat/admin/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gifEnabled: false }) }).then(r => r.status)`)) === 403);
  }
  lanMode.on = true; // the PC now says: not through the VPS
  await admin.goto('about:blank', 300);
  await admin.goto(O + '/admin/dash#/pengaturan', 3500);
  const lanLines = await admin.until(`(() => { const l = [...document.querySelectorAll('.settings-panel .vps-lan')].map(x => x.textContent); return l.length === 3 ? JSON.stringify(l) : ''; })()`, 8000);
  check('dashboard on the LAN: the three VPS groups show one line naming the VPS host', Boolean(lanLines) && JSON.parse(lanLines).every((l) => l === `Buka dasbor lewat localhost:${port} untuk mengatur ini.`), lanLines);
  check('dashboard on the LAN: no VPS form is drawn', await admin.evalJs(`!document.getElementById('set-quiet-save') && !document.getElementById('set-retention')`) === true);
  lanMode.on = false;

  await phoneB.goto('about:blank', 300); // its open app would see its socket refused below, which is expected

  // ---- PC session: one session per child, no web push, new messages as chat.notice to the PC ----
  // fam.session.create is a tunnel op; the test seeds the same kv record it writes and opens the redeem URL.
  const pcToken = () => {
    const t = randomBytes(16).toString('hex');
    db.prepare(`INSERT INTO server_kv(k,v) VALUES(?,?)`).run('pcsess:' + H(t), JSON.stringify({ pcId: 'pc1', childSid: 'S-KAKAK', childName: 'Kakak', to: 'chat', expiresAt: now() + 60 }));
    return t;
  };
  const pcDevices = () => db.prepare(`SELECT device_id, status FROM devices WHERE kind='pc' AND child_sid='S-KAKAK' ORDER BY created_at, rowid`).all();
  const pcActive = () => pcDevices().filter((d) => d.status === 'active');
  const pushRows = () => db.prepare(`SELECT credential_id, endpoint FROM chat_push WHERE credential_id IN (SELECT device_id FROM devices WHERE kind='pc')`).all();
  const pcOpen = async (b) => { await b.goto(O + '/pc#' + pcToken(), 1500); await b.until(`location.pathname === '/chat'`, 8000); await sleep(800); };

  const pc = await launch('pc'); phones.push(pc); // no push on a PC session, so no real profile or permissions are needed
  await pcOpen(pc);
  const pcMe = JSON.parse(await pc.evalJs(`fetch('/api/chat/me').then(r => r.text())`));
  check('pc: the redeem URL opens the chat as a PC session', pcMe.method === 'pc_session' && pcActive().length === 1, JSON.stringify(pcDevices()));
  const dev1 = pcActive()[0]?.device_id;
  await sleep(1500); // the old page subscribed by itself here
  check('pc: no push subscription is made, even when the browser would allow it', pushRows().length === 0, JSON.stringify(pushRows()));
  await pcOpen(pc); // the cookie is still in the profile
  check('pc: reopening re-uses the session (same device, one active row)', pcActive().length === 1 && pcActive()[0].device_id === dev1 && pcDevices().length === 1, JSON.stringify(pcDevices()));
  await pc.send('Network.clearBrowserCookies');
  await pcOpen(pc); // a reopen that lost its cookie
  check('pc: a reopen without the cookie revokes the old PC session', pcActive().length === 1 && pcActive()[0].device_id !== dev1 && pcDevices().find((d) => d.device_id === dev1)?.status === 'revoked', JSON.stringify(pcDevices()));
  check('pc: still no push rows after the new session', pushRows().length === 0, JSON.stringify(pushRows()));

  // the server refuses a push subscription from a PC session
  const subRes = await pc.evalJs(`fetch('/api/chat/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: 'https://push.example/x', keys: { p256dh: 'k', auth: 'a' } }) }).then(r => r.status)`);
  check('pc: the server refuses a push subscription from a PC session', subRes === 403 && pushRows().length === 0, String(subRes));

  // settings sheet on a PC session: one line, no push controls, no unblock steps
  await pc.goto(O + '/chat#/settings', 2500);
  const sheetText = await pc.evalJs(`document.body.innerText`);
  check('pc: the settings sheet shows the single line about the corner of the screen', /Pesan baru muncul di pojok layar PC ini\.|New messages appear in the corner of this PC's screen\./.test(sheetText), sheetText.slice(0, 200).replace(/\s+/g, ' '));
  check('pc: the settings sheet has no push button and no unblock steps', !/aktifkan pemberitahuan|turn on notifications|izin situs|site permissions/i.test(sheetText)
    && !(await pc.evalJs(`[...document.querySelectorAll('button')].some(b => /pemberitahuan|notification/i.test(b.textContent))`)));
  await pc.goto(O + '/chat#/c/' + direct, 1500);

  // chat.notice: a Biasa message to a child who has a PC session goes to the PC as a notice card
  const kakakPerson = db.prepare(`SELECT id FROM chat_person WHERE role='child' AND ref='S-KAKAK'`).get().id;
  noQuietNow('S-KAKAK'); // no quiet hours now, whatever the clock says
  await kid.goto('about:blank', 300);
  await pc.goto('about:blank', 500); // nobody is looking at the chat
  const noticeText = 'Sudah makan belum? ' + randomBytes(2).toString('hex');
  await admin.goto(O + '/chat#/c/' + direct, 2500);
  await say(admin, noticeText);
  const noticeCall = await fake.waitFor('chat.notice', (a) => a?.text === noticeText, 8000).catch((e) => e);
  const dbMsg = db.prepare(`SELECT id, conv_id FROM chat_msg WHERE body=?`).get(noticeText);
  check('notice: the fake PC received chat.notice with the message id, conversation, sender, text and recipient',
    !(noticeCall instanceof Error) && noticeCall.args.msgId === dbMsg?.id && noticeCall.args.convId === direct && noticeCall.args.from === 'Bunda Rina'
    && noticeCall.args.sid === 'S-KAKAK', JSON.stringify(noticeCall.args || noticeCall.message));
  const longText = 'Panjang ' + 'x'.repeat(200);
  await admin.until(`document.querySelector('textarea')?.value === ''`, 5000); // the previous message has left the composer
  await say(admin, longText);
  const longCall = await fake.waitFor('chat.notice', (a) => String(a?.text).startsWith('Panjang '), 15000).catch((e) => e);
  check('notice: a long message is cut to 80 characters', !(longCall instanceof Error) && [...longCall.args.text].length === 80 && longCall.args.text.endsWith('…'), JSON.stringify(longCall.args || longCall.message));
  // a Mendesak keeps chat.alert and sends no notice
  const noticesBefore = fake.calls.filter((c) => c.op === 'chat.notice').length;
  await admin.evalJs(`document.querySelector('.level-btn[data-level=important]').click()`);
  const pentingNotice = 'Penting tanpa notice ' + randomBytes(2).toString('hex');
  await say(admin, pentingNotice);
  await fake.waitFor('chat.alert', (a) => a?.text === pentingNotice, 6000).catch(() => null);
  await sleep(1200);
  check('notice: a Penting sends chat.alert and no chat.notice', fake.calls.filter((c) => c.op === 'chat.notice').length === noticesBefore
    && fake.calls.some((c) => c.op === 'chat.alert' && c.args?.text === pentingNotice));
  // the chat of the PC session open and visible: no notice (the child is looking at it)
  await pc.goto(O + '/chat#/c/' + direct, 2500);
  const noticesOpen = fake.calls.filter((c) => c.op === 'chat.notice').length;
  const whileOpen = 'Sedang dibaca ' + randomBytes(2).toString('hex');
  await say(admin, whileOpen);
  await sleep(2500);
  check('notice: no chat.notice while the chat window of that child is open and visible', fake.calls.filter((c) => c.op === 'chat.notice').length === noticesOpen);
  // r8: on the PC no card comes while the chat window is focused, so the page itself sounds for another conversation.
  await pc.send('Page.addScriptToEvaluateOnNewDocument', { source: chimeStub });
  await pc.goto('about:blank', 300);
  await pc.goto(O + '/chat#/c/' + direct, 3000);
  const pcOsc = () => pc.evalJs('window.__osc');
  const group = JSON.parse(await pc.evalJs(`fetch('/api/chat/me').then(r => r.text())`)).convs.find((c) => c.id !== direct && c.kind !== 'direct')?.id;
  const sendTo = (conv) => admin.evalJs(`fetch('/api/chat/msgs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conv: ${conv}, clientId: 'r8-' + Math.random().toString(36).slice(2, 14), kind: 'text', body: 'r8 ${randomBytes(2).toString('hex')}' }) }).then(r => r.status)`);
  const heard = async (conv) => { const n = await pcOsc(); const st = await sendTo(conv); await sleep(2500); return st === 200 || st === 201 ? (await pcOsc()) - n : 'send ' + st; };
  const inOpen = await heard(direct);
  check('r8 pc sound: a message in the open conversation of the focused chat window is silent', inOpen === 0, String(inOpen));
  const noticesGroup = fake.calls.filter((c) => c.op === 'chat.notice').length;
  const inOther = await heard(group);
  check('r8 pc sound: a message in another conversation makes one sound in the focused window, and no card is asked from the PC', inOther === 1 && fake.calls.filter((c) => c.op === 'chat.notice').length === noticesGroup, `conv ${group}: ${inOther}`);
  await blurPage(pc);
  await sleep(600);
  const behind = await heard(group);
  check('r8 pc sound: with the window behind, the page stays silent and the PC gets the card (which sounds by itself)', behind === 0 && fake.calls.filter((c) => c.op === 'chat.notice').length === noticesGroup + 1, `${behind}`);
  await focusPage(pc);
  await pc.evalJs(`localStorage.setItem('pc.msgSound', '0')`);
  await sleep(600);
  const off = await heard(group);
  check('r8 pc sound: nothing with "Suara pesan" off', off === 0, String(off));
  await pc.evalJs(`localStorage.removeItem('pc.msgSound')`);
  await pc.goto('about:blank', 300);

  // ---- Beranda "Perlu tindakan" (round 2, worker H): the real dashboard files through the fake PC ----
  {
    const phoneC = await launch('phoneC'); phones.push(phoneC);
    const cardOf = (deviceName) => db.prepare(`SELECT state, payload FROM fam_card WHERE kind='link' AND payload LIKE ? ORDER BY id DESC LIMIT 1`).get(`%${deviceName}%`);
    const pendingId = (name) => db.prepare(`SELECT device_id id FROM devices WHERE child_sid='S-ADIK' AND status='pending' AND name=?`).get(name)?.id;
    const click = (sel) => admin.evalJs(`(() => { const x = document.querySelector(${JSON.stringify(sel)}); if (!x) return false; x.click(); return true; })()`);
    dash.state.real = true;

    await scan(phoneC, 'HP Empat', 'S-ADIK');
    const idEmpat = pendingId('HP Empat');
    check('beranda: the scan is pending on the VPS', Boolean(idEmpat));
    await admin.goto(O + '/admin', 3500);
    check('beranda: "Perlu tindakan" shows "Adik ingin menghubungkan HP Empat"',
      Boolean(await admin.until(`(() => { const b = document.querySelector('.action-box'); return b && /Perlu tindakan/.test(b.innerText) && /Adik ingin menghubungkan HP Empat/.test(b.innerText); })()`, 12000)),
      await admin.evalJs(`document.body.innerText.slice(0, 300)`));
    check('beranda: the old "HP baru terhubung" strip is gone', !(await admin.evalJs(`Boolean(document.querySelector('.new-device')) || /HP baru terhubung/.test(document.body.innerText)`)));
    check('beranda: the buttons are Setujui and Tolak, 44 px high',
      (await admin.evalJs(`[...document.querySelectorAll('.action-box .action-buttons button')].map(b => b.textContent.trim() + ':' + Math.round(b.getBoundingClientRect().height)).join(',')`)) === 'Setujui:44,Tolak:44');
    const lines = await admin.evalJs(`[...document.querySelectorAll('.child-card')].map(c => c.querySelector('.child-name').textContent + '=' + (c.querySelector('.child-phone')?.textContent.trim() || '')).join('|')`);
    check('beranda: phone lines per child (HP name, Menunggu persetujuan)', /Adik=Menunggu persetujuan/.test(lines) && /Kakak=HP: HP Kakak/.test(lines), lines);

    // Tolak with a reason: the card closes, the phone's status shows "ditolak" and the reason.
    await click(`[data-focus="phone:${idEmpat}:decline"]`);
    await admin.until(`Boolean(document.getElementById('phone-decline-reason'))`, 4000);
    await admin.evalJs(`(() => { const t = document.getElementById('phone-decline-reason'); t.value = 'Ini bukan HP kamu'; return 1; })()`);
    await press(admin, '/^Tolak HP ini$/');
    check('beranda: Tolak sends the reason to devices.decline',
      Boolean(await (async () => { for (let i = 0; i < 30; i++) { if (dash.state.calls.some((c) => c.path.endsWith('/decline') && c.body.reason === 'Ini bukan HP kamu' && c.body.id === idEmpat)) return true; await sleep(200); } return false; })()));
    check('beranda: the declined phone shows "ditolak" and the reason', Boolean(await phoneC.until(`/ditolak/i.test(document.body.innerText) && document.body.innerText.includes('Ini bukan HP kamu')`, 12000)));
    check('beranda: the link card in the chat closed as declined with the reason', cardOf('HP Empat')?.state === 'declined' && cardOf('HP Empat').payload.includes('Ini bukan HP kamu'), JSON.stringify(cardOf('HP Empat')));
    check('beranda: the row went away by itself', Boolean(await admin.until(`!document.querySelector('.action-box')`, 8000)));

    // Setujui: the phone page turns linked and the card closes as approved.
    await press(phoneC, '/coba lagi/i');
    await scan(phoneC, 'HP Lima', 'S-ADIK');
    const idLima = pendingId('HP Lima');
    await admin.goto(O + '/admin', 3500);
    check('beranda: a new pending link shows again after a reload (server is the source, nothing in the browser)',
      Boolean(await admin.until(`/Adik ingin menghubungkan HP Lima/.test(document.querySelector('.action-box')?.innerText || '')`, 12000)));
    await click(`[data-focus="phone:${idLima}:approve"]`);
    check('beranda: approving there turns the phone page to linked (enters the app)', Boolean(await phoneC.until(`location.pathname === '/chat'`, 15000)));
    check('beranda: the link card closed as approved', cardOf('HP Lima')?.state === 'approved', JSON.stringify(cardOf('HP Lima')));
    check('beranda: the row went away after approving', Boolean(await admin.until(`!document.querySelector('.action-box')`, 8000)));
    check('beranda: Adik now shows "HP: HP Lima"', Boolean(await admin.until(`[...document.querySelectorAll('.child-card')].some(c => /Adik/.test(c.innerText) && /HP: HP Lima/.test(c.innerText))`, 12000)));

    // Chat opens the conversation with that child through the VPS.
    const adikCard = `[...document.querySelectorAll('.child-card')].find(c => /Adik/.test(c.querySelector('.child-name').textContent))`;
    await admin.evalJs(`(() => { const b = [...${adikCard}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Chat'); b.click(); return 1; })()`);
    check('beranda: Chat opens /chat straight to the conversation with Adik',
      Boolean(await admin.until(`location.pathname === '/chat' && location.hash.startsWith('#/c/')`, 15000)), await admin.evalJs('location.href'));
    const adikConv = db.prepare(`SELECT c.id FROM chat_conv c JOIN chat_member m ON m.conv_id=c.id JOIN chat_person p ON p.id=m.person_id WHERE c.kind='direct' AND p.ref='S-ADIK'`).get()?.id;
    check('beranda: that conversation is the direct one with Adik', (await admin.evalJs('location.hash')) === '#/c/' + adikConv, `${await admin.evalJs('location.hash')} vs ${adikConv}`);
    await phoneC.goto('about:blank', 300); // its phone is revoked below; its old socket would be refused (expected)
    // Cabut on Beranda: the same confirm sheet and endpoint as Settings; the line refreshes afterwards.
    await admin.goto('about:blank', 300);
    await admin.goto(O + '/admin', 3500);
    const cabutSel = `[...document.querySelectorAll('.child-card')].find(c => /Adik/.test(c.querySelector('.child-name').textContent))?.querySelector('.child-phone [data-revoke]')`;
    check('beranda: an active phone has a red-outline "Cabut" button, 44 px high',
      Boolean(await admin.until(`Boolean(${cabutSel})`, 12000)) && (await admin.evalJs(`(() => { const b = ${cabutSel}; const r = b.getBoundingClientRect(); return b.classList.contains('btn-danger-outline') && Math.round(r.height) >= 44 && !b.disabled; })()`)) === true);
    await admin.evalJs(`${cabutSel}.click()`);
    check('beranda: Cabut asks first (confirm sheet naming the phone)', Boolean(await admin.until(`/HP Lima/.test(document.querySelector('[role=dialog], dialog, .sheet')?.innerText || '')`, 4000)));
    await press(admin, '/^Cabut$/');
    check('beranda: confirming calls /api/admin/devices/revoke with that phone\'s id',
      Boolean(await (async () => { for (let i = 0; i < 30; i++) { if (dash.state.calls.some((c) => c.path === '/api/admin/devices/revoke' && c.body.id === idLima)) return true; await sleep(200); } return false; })()));
    check('beranda: the phone line refreshes (HP Lima is gone from Adik)', Boolean(await admin.until(`!${cabutSel} && ![...document.querySelectorAll('.child-card')].some(c => /Adik/.test(c.innerText) && /HP: HP Lima/.test(c.innerText))`, 12000)));

    // r8: a child with no phone has "Hubungkan HP" on its card; it works by keyboard and ends on the child's phone.
    const linkBtn = `[...document.querySelectorAll('.child-card')].find(c => /Adik/.test(c.querySelector('.child-name').textContent))?.querySelector('[data-focus="link:S-ADIK"]')`;
    check('r8 beranda: "Belum terhubung" comes with a "Hubungkan HP" button, 44 px high',
      Boolean(await admin.until(`Boolean(${linkBtn})`, 12000)) && (await admin.evalJs(`(() => { const b = ${linkBtn}; return b.tagName === 'BUTTON' && !b.disabled && b.textContent.trim() === 'Hubungkan HP' && b.getBoundingClientRect().height >= 44 && /Belum terhubung/.test(b.parentElement.textContent); })()`)) === true);
    db.prepare(`DELETE FROM link_tokens WHERE child_sid='S-ADIK'`).run(); // the checks above used up this child's codes for the hour
    await admin.evalJs(`${linkBtn}.focus(); 1`);
    for (const type of ['keyDown', 'keyUp']) await admin.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
    const sheetOk = await admin.until(`(() => { const s = document.querySelector('dialog.sheet'); return Boolean(s && s.querySelector('svg.link-qr[role=img] path') && /^\\d{3} \\d{3}$/.test(s.querySelector('.link-code')?.textContent || '') && /Berlaku \\d+:\\d\\d lagi/.test(s.innerText)); })()`, 10000);
    check('r8 beranda: Enter on it opens the sheet with QR, 6-digit code and time left', sheetOk === true, await admin.evalJs(`document.querySelector('dialog.sheet')?.innerText`));
    check('r8 beranda: the code was asked for that child', dash.state.calls.some((c) => c.path === '/api/admin/link/start' && c.body.sid === 'S-ADIK'));
    if (shots) await admin.shot(join(shots, 'r8-link-sheet.png'));
    const code = (await admin.evalJs(`document.querySelector('.link-code')?.textContent || ''`)).replace(/\D/g, '');
    const row = db.prepare(`SELECT COUNT(*) n FROM link_tokens WHERE child_sid='S-ADIK' AND expires_at>?`).get(now());
    check('r8 beranda: the VPS holds a live link for that child', row.n >= 1 && code.length === 6, JSON.stringify(row));
    await phoneC.goto(O + '/', 3000);
    await phoneC.evalJs(`fetch('/api/vps/link/redeem', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: '${code}', deviceName: 'HP Enam' }) }).then(r => r.status)`);
    check('r8 beranda: the phone used the code and the sheet says so', Boolean(await admin.until(`/HP Enam sudah memindai kode/.test(document.querySelector('dialog.sheet')?.innerText || '')`, 15000)), await admin.evalJs(`document.querySelector('dialog.sheet')?.innerText`));
    await press(admin, '/^Tutup$/');
    check('r8 beranda: closing it shows the new phone waiting for approval', Boolean(await admin.until(`!document.querySelector('dialog.sheet') && /Adik ingin menghubungkan HP Enam/.test(document.querySelector('.action-box')?.innerText || '')`, 15000)));
    db.prepare(`UPDATE devices SET status='revoked' WHERE child_sid='S-ADIK' AND name='HP Enam'`).run();
    dash.state.real = false;
  }

  // ---- Round 6 G: Aktivitas in two panels (the real dashboard files through the fake PC) ----
  {
    const desk = await launch('desk', { mobile: false }); phones.push(desk);
    await desk.cookie(O, '__Host-pc_admin', 'ADMINTOKEN');
    dash.state.real = true;
    const resize = (w, h) => desk.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    const open = async (w, h, eventTotal = 3) => {
      dash.state.eventTotal = eventTotal;
      await resize(w, h);
      await desk.goto('about:blank', 300);
      await desk.goto(O + '/admin#/aktivitas', 3000);
      await desk.until(`document.querySelectorAll('.act-pane-events .act-event').length > 0 && document.querySelectorAll('.act-pane-apps .act-app').length > 0`, 12000);
      await sleep(300);
    };
    const rects = () => desk.evalJs(`(() => { const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, h: b.height, w: b.width }; };
      return JSON.stringify({ apps: r('.act-pane-apps'), events: r('.act-pane-events'), card: r('.act-events-card'), scroll: r('.act-events-scroll'), title: r('.act-events-card .act-card-title'), foot: r('.act-events-card .act-events-foot'),
        doc: document.documentElement.scrollHeight, vw: innerWidth, vh: innerHeight }); })()`).then(JSON.parse);
    const setTheme = (mode) => desk.evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(mode)}; 1`);
    for (const [w, h] of [[1366, 768], [1920, 1080]]) {
      await open(w, h);
      const small = await rects();
      check(`aktivitas ${w}: the apps and the events sit side by side, apps on the left`, small.apps && small.events && small.apps.r <= small.events.l + 1 && Math.abs(small.apps.t - small.events.t) < 8, JSON.stringify([small.apps, small.events]));
      check(`aktivitas ${w}: the content uses the wide screen (more than 1180 px of it)`, small.events.r - small.apps.l > 1180 || w < 1500, JSON.stringify([small.apps.l, small.events.r]));
      // The top block (filters, totals, timeline) comes first; scrolled to the panels, the events card fills the viewport.
      await desk.evalJs(`window.scrollTo(0, document.querySelector('.act-panes').getBoundingClientRect().top + scrollY - 12); 1`);
      const fit = await rects();
      check(`aktivitas ${w}: the events card is as tall as the viewport (and sits inside it once the panels are in view)`, fit.card.h >= fit.vh - 96 && fit.card.t >= 0 && fit.card.b <= fit.vh, JSON.stringify([fit.card, fit.vh]));
      const facts = JSON.parse(await desk.evalJs(`JSON.stringify({
        order: Boolean(document.querySelector('.act-pane-apps').compareDocumentPosition(document.querySelector('.act-pane-events')) & Node.DOCUMENT_POSITION_FOLLOWING),
        tabindex: document.querySelector('.act-events-scroll').getAttribute('tabindex'), role: document.querySelector('.act-events-scroll').getAttribute('role'),
        label: document.querySelector('.act-events-scroll').getAttribute('aria-label'),
        panel: [...document.querySelectorAll('.act-pane-title')].map(e => e.textContent),
        names: [...document.querySelectorAll('.act-pane-apps .act-app-name')].map(e => e.textContent),
        procs: [...document.querySelectorAll('.act-pane-apps .act-app-proc')].map(e => e.textContent),
        shownToday: document.querySelectorAll('.act-pane-apps > .stack .act-apps li').length,
        allBtn: [...document.querySelectorAll('.act-pane-apps button')].map(b => b.textContent.trim()),
        events: document.querySelector('.act-events').innerText
      })`));
      check(`aktivitas ${w}: left before right in the DOM; the scroll area is focusable and labelled; panel titles Aplikasi / Kejadian`,
        facts.order && facts.tabindex === '0' && facts.role === 'region' && facts.label && facts.panel.join() === 'Aplikasi,Kejadian', JSON.stringify(facts));
      check(`aktivitas ${w}: today's apps show the top 8, then "Tampilkan semua (11)"`, facts.shownToday === 8 && facts.allBtn.includes('Tampilkan semua (11)'), JSON.stringify([facts.shownToday, facts.allBtn]));
      check(`aktivitas ${w}: friendly names (Roblox, Microsoft Edge once, Chat Keluarga), process names as small text, no raw "msedge" name`,
        facts.names.includes('Roblox') && facts.names.filter((n) => n === 'Microsoft Edge').length === 1 && !facts.names.includes('msedge') && !facts.names.includes('RobloxPlayerBeta')
        && facts.procs.includes('RobloxPlayerBeta') && facts.procs.includes('msedge'), JSON.stringify([facts.names, facts.procs]));
      check(`aktivitas ${w}: the sign-in events are in Indonesian with the number, never "Remaining: 4h 26m"`, /Sisa waktu 29m/.test(facts.events) && /Sisa waktu 4j 26m/.test(facts.events) && !/Remaining/i.test(facts.events), facts.events);
      await desk.evalJs(`[...document.querySelectorAll('.act-pane-apps button')].find(b => /Tampilkan semua/.test(b.textContent)).click(); 1`);
      check(`aktivitas ${w}: "Tampilkan semua" reveals every app`, Boolean(await desk.until(`document.querySelectorAll('.act-pane-apps > .stack .act-apps li').length === 11`, 3000)));
      // 200 events: the list scrolls inside its card and the page does not grow.
      await open(w, h, 300);
      await desk.evalJs(`[...document.querySelectorAll('.act-events-card button')].find(b => /Tampilkan lebih banyak/.test(b.textContent))?.click(); 1`);
      await desk.until(`document.querySelectorAll('.act-event').length === 200`, 6000);
      const big = await rects();
      const scr = JSON.parse(await desk.evalJs(`(() => { const s = document.querySelector('.act-events-scroll'); const before = scrollY; s.scrollTop = 600; return JSON.stringify({ n: document.querySelectorAll('.act-event').length, scrollable: s.scrollHeight > s.clientHeight + 200, overflow: getComputedStyle(s).overflowY, top: s.scrollTop, pageMoved: scrollY !== before }); })()`));
      await desk.evalJs(`window.scrollTo(0, document.querySelector('.act-panes').getBoundingClientRect().top + scrollY - 12); 1`);
      const after = await rects();
      check(`aktivitas ${w}: 200 events scroll inside their card (the card is the scroll area)`, scr.n === 200 && scr.scrollable && scr.overflow === 'auto' && scr.top > 0 && !scr.pageMoved, JSON.stringify(scr));
      check(`aktivitas ${w}: the page is no taller with 200 events than with 3`, Math.abs(big.doc - small.doc) <= 2, `3 events ${small.doc}px, 200 events ${big.doc}px`);
      check(`aktivitas ${w}: the card title stays on top and "Tampilkan lebih banyak" at the bottom while the list is scrolled`, after.title.t >= 0 && after.title.b < after.vh / 3 && after.foot && after.foot.b <= after.vh && after.foot.t > after.vh / 2, JSON.stringify([after.title, after.foot]));
      if (shots) {
        for (const mode of ['dark', 'light']) {
          await open(w, h, 300);
          await setTheme(mode); // after the page loaded: a navigation drops it
          await desk.evalJs(`window.scrollTo(0, 0); 1`);
          await desk.evalJs(`[...document.querySelectorAll('.act-events-card button')].find(b => /Tampilkan lebih banyak/.test(b.textContent))?.click(); document.querySelector('.act-events-scroll').scrollTop = 200; 1`);
          await sleep(400);
          await desk.shot(join(shots, `r6-aktivitas-${w}-${mode}-top.png`));
          await desk.evalJs(`window.scrollTo(0, document.querySelector('.act-panes').getBoundingClientRect().top + scrollY - 12); 1`);
          await sleep(300);
          await desk.shot(join(shots, `r6-aktivitas-${w}-${mode}-panels.png`));
        }
        await setTheme('dark');
      }
      await setTheme('dark');
    }
    // Below 1200 px nothing changes: one column, apps above events, no inner scroll area.
    await open(1000, 800, 200);
    const narrow = await rects();
    const narrowFacts = JSON.parse(await desk.evalJs(`(() => { const s = document.querySelector('.act-events-scroll'); return JSON.stringify({ tabindex: s.getAttribute('tabindex'), overflow: getComputedStyle(s).overflowY, titleShown: getComputedStyle(document.querySelector('.act-pane-title')).display }); })()`));
    check('aktivitas 1000: one column, apps above the events, the list is not an inner scroll area', narrow.apps.b <= narrow.events.t + 1 && narrowFacts.tabindex === null && narrowFacts.overflow === 'visible' && narrowFacts.titleShown === 'none', JSON.stringify([narrow.apps, narrow.events, narrowFacts]));
    // Frequently used apps (one child): top 8 and its own name rule.
    await open(1366, 768);
    await desk.evalJs(`[...document.querySelectorAll('.act-filters .chip')].find(b => b.textContent.trim() === 'Kakak').click(); 1`);
    await desk.until(`document.querySelectorAll('.act-pane-apps .act-apps').length >= 2`, 8000);
    const freq = JSON.parse(await desk.evalJs(`(() => { const lists = [...document.querySelectorAll('.act-pane-apps .act-apps')]; const f = lists[lists.length - 1]; return JSON.stringify({ rows: f.querySelectorAll('li').length, btn: [...document.querySelectorAll('.act-pane-apps button')].map(b => b.textContent.trim()).filter(t => /Tampilkan semua/.test(t)), names: [...f.querySelectorAll('.act-app-name')].map(e => e.textContent) }); })()`));
    check('aktivitas: "Aplikasi sering dipakai" shows the top 8 with a "Tampilkan semua" button, one row per app', freq.rows === 8 && freq.btn.length >= 1 && freq.names.filter((n) => n === 'Microsoft Edge').length <= 1, JSON.stringify(freq));
    dash.state.eventTotal = 3;
    dash.state.real = false;
  }

  // ---- Round 6 D: one "Minta ubah jadwal" flow, the PC-session menu, sheets close on a route change ----
  {
    const tzDay = (d) => new Date(Date.now() + 7 * 3600e3 + d * 86400e3).toISOString().slice(0, 10); // PCS_TZ Asia/Jakarta
    const plan = (d, m) => ({ date: tzDay(d), minutes: m, start: m ? '15:00' : '', end: m ? '20:00' : '', isException: d === 2 });
    const week = [plan(0, 90), plan(1, 90), plan(2, 0), plan(3, 90), plan(4, 90), plan(5, 180), plan(6, 180)];
    await fake.rpc('fam.snapshot', { asOf: now(), children: [
      { sid: 'S-KAKAK', name: 'Kakak', remainingMin: 11, usedMin: 79, totalMin: 90, today: week[0], week, active: true, locked: false, linkMode: 'required', capped: false },
      { sid: 'S-ADIK', name: 'Adik', remainingMin: 60, usedMin: 30, totalMin: 90, today: week[0], week, active: false, locked: false, linkMode: 'remind', capped: false }] });
    const setVal = (b, sel, v) => b.evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const clickSel = (b, sel) => b.evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`);
    const clickRow = (b, i) => b.evalJs(`(() => { const e = document.querySelectorAll('.week .week-btn')[${i}]; if (!e) return false; e.click(); return true; })()`);
    const sheetText = (b) => b.evalJs(`document.querySelector('.sheet')?.innerText.replace(/\\s+/g, ' ') || ''`);
    const askBodies = () => fake.requests.filter((r) => r.path === '/api/request').map((r) => JSON.parse(r.bodyText));
    const waitAsk = async (n) => { for (let i = 0; i < 40 && askBodies().length < n; i++) await sleep(250); return askBodies(); };
    const fmtDay = (d) => new Intl.DateTimeFormat('id-ID', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(tzDay(d) + 'T12:00:00Z')).replace(/\./g, '');

    await kid.cookie(O, '__Host-pc_device', 'KAKAKTOKEN');
    await kid.goto(O + '/chat', 3500);
    const head = await kid.evalJs(`JSON.stringify({ label: document.querySelector('.time-label')?.textContent, big: document.querySelector('.big-number')?.textContent })`).then(JSON.parse);
    check('waktu: the big number has a label and a unit ("Sisa waktu hari ini" / "11 menit")', head.label === 'Sisa waktu hari ini' && /^(10|11) menit$/.test(head.big || ''), JSON.stringify(head));
    const rows = await kid.evalJs(`JSON.stringify([...document.querySelectorAll('.week li')].map(li => ({ tag: li.firstElementChild.tagName, h: Math.round(li.firstElementChild.getBoundingClientRect().height), text: li.innerText.replace(/\\s+/g, ' ') })))`).then(JSON.parse);
    check('waktu: every day of "Minggu ini" is a button, at least 44 px tall', rows.length === 7 && rows.every((r) => r.tag === 'BUTTON' && r.h >= 44), JSON.stringify(rows));
    check('waktu: a 0-minute exception day reads "Tidak ada PC · Khusus" with no time window', /Tidak ada PC · Khusus/.test(rows[2].text) && !/\d\.\d\d/.test(rows[2].text), rows[2].text);
    check('waktu: no button says "Minta libur" or "Ubah jadwal" any more; the menu has the three asks', await kid.evalJs(`JSON.stringify([...document.querySelectorAll('.ask-host')].length ? [...document.querySelectorAll('.time-view .actions button')].map(b => b.textContent.trim()) : [])`) === JSON.stringify(['Minta ubah jadwal', 'Minta tambahan waktu', 'Minta giliran']));
    check('phone: the install banner is still offered', await kid.evalJs(`Boolean(document.querySelector('.install-banner'))`) === true);

    // a day row -> the sheet with that day and its plan, then "Atur jam" with no reason
    await clickRow(kid, 1);
    await sleep(600);
    const st1 = await sheetText(kid);
    check('ask: the sheet names the day and its current plan first', st1.includes(`${fmtDay(1)} · sekarang 90 menit · 15.00–20.00`), st1.slice(0, 220));
    check('ask: "Atur jam" starts filled with the plan of that day', await kid.evalJs(`document.querySelector('#ask-minutes').value === '90' && document.querySelector('#ask-start').value === '15:00' && document.querySelector('#ask-end').value === '20:00'`) === true);
    check('ask: the steppers are 44 px and the reason is optional', await kid.evalJs(`[...document.querySelectorAll('.step-btn')].every(b => b.getBoundingClientRect().height >= 44 && b.getBoundingClientRect().width >= 44)`) === true && /alasan \(opsional\)/i.test(st1));
    await clickSel(kid, '.step-btn:last-of-type'); // the "+" button
    await sleep(150);
    await kid.evalJs(`[...document.querySelectorAll('.step-btn')].find(b => b.textContent === '+').click(); 1`);
    await setVal(kid, '#ask-start', '14:00');
    await sleep(300);
    const st2 = await sheetText(kid);
    check('ask: the summary line shows old → new before Kirim', st2.includes('90 menit → 120 menit · 15.00–20.00 → 14.00–20.00') || st2.includes('90 menit → 135 menit · 15.00–20.00 → 14.00–20.00'), st2.slice(0, 400));
    await setVal(kid, '#ask-minutes', '400');
    await sleep(300);
    const bad = await kid.evalJs(`JSON.stringify({ err: document.querySelector('#ask-minutes-err')?.textContent, shown: !document.querySelector('#ask-minutes-err').hidden, kirim: [...document.querySelectorAll('.sheet-actions .btn')].find(b => b.textContent === 'Kirim').disabled })`).then(JSON.parse);
    check('ask: minutes that do not fit the window show an inline error and Kirim waits', bad.shown && /tidak muat/.test(bad.err) && bad.kirim === true, JSON.stringify(bad));
    await setVal(kid, '#ask-start', '21:00');
    await sleep(200);
    check('ask: start after end shows an inline error under the times', await kid.evalJs(`!document.querySelector('#ask-window-err').hidden && /setelah/.test(document.querySelector('#ask-window-err').textContent)`) === true);
    await setVal(kid, '#ask-start', '14:00');
    await setVal(kid, '#ask-minutes', '150');
    await sleep(200);
    await press(kid, /^Kirim$/);
    const asks1 = await waitAsk(1);
    check('ask: "Atur jam" with no reason reaches the PC with targetDate, minutes, start and end', asks1.length >= 1 && asks1[0].requestType === 'schedule_change' && asks1[0].targetDate === tzDay(1)
      && asks1[0].minutes === 150 && asks1[0].requestedStart === '14:00' && asks1[0].requestedEnd === '20:00' && asks1[0].reason === '', JSON.stringify(asks1[0]));
    await sleep(800);
    check('ask: the sheet closed after sending', await kid.evalJs(`!document.querySelector('.sheet-backdrop')`) === true);

    // "Minta ubah jadwal" asks for the day first, then Libur uses the admin's template
    await press(kid, /^Minta ubah jadwal$/);
    await sleep(500);
    const pick = await kid.evalJs(`JSON.stringify([...document.querySelectorAll('.day-pick li')].map(li => li.innerText.replace(/\\s+/g, ' ')))`).then(JSON.parse);
    check('day picker: today and the next 6 days, each with its current plan', pick.length === 7 && (await kid.evalJs(`document.querySelector('.day-pick .week-day').dataset.today`)) === 'Hari ini' && pick[1].includes('90 menit · 15.00–20.00') && /^.*Tidak ada PC · Khusus$/.test(pick[2]), JSON.stringify(pick));
    await kid.evalJs(`document.querySelectorAll('.day-pick .week-btn')[3].click(); 1`);
    await sleep(500);
    await clickSel(kid, '[data-mode=dayoff]');
    await sleep(300);
    const st3 = await sheetText(kid);
    check('ask: Libur shows what the admin\'s template gives, with nothing to fill in', /480 menit · 07\.00–22\.00/.test(st3) && await kid.evalJs(`document.querySelector('#ask-minutes').offsetParent === null`) === true && /480 menit/.test(st3), st3.slice(0, 300));
    await press(kid, /^Kirim$/);
    const asks2 = await waitAsk(2);
    check('ask: "Libur" with no reason reaches the PC with targetDate and the template', asks2.length >= 2 && asks2[1].requestType === 'schedule_change' && asks2[1].targetDate === tzDay(3)
      && asks2[1].minutes === 480 && asks2[1].requestedStart === '07:00' && asks2[1].requestedEnd === '22:00', JSON.stringify(asks2[1]));
    await sleep(800);

    // a sheet closes when the route changes (tab switch, Back)
    await clickRow(kid, 1);
    await sleep(500);
    const open1 = await kid.evalJs(`document.querySelectorAll('.sheet-backdrop').length`);
    await kid.evalJs(`location.hash = '#/chat'; 1`);
    await sleep(500);
    check('route: switching to the Chat tab closes an open ask sheet', open1 === 1 && (await kid.evalJs(`document.querySelectorAll('.sheet-backdrop').length`)) === 0, `open ${open1}`);
    await kid.evalJs(`location.hash = '#/fam'; 1`);
    await sleep(500);
    await press(kid, /^Minta giliran$/);
    await sleep(400);
    const open2 = await kid.evalJs(`document.querySelectorAll('.sheet-backdrop').length`);
    await kid.evalJs(`history.back(); 1`);
    await sleep(600);
    check('route: the Back button closes the "Minta giliran" sheet', open2 === 1 && (await kid.evalJs(`document.querySelectorAll('.sheet-backdrop').length`)) === 0, `open ${open2}`);

    // a PC session: only the schedule change
    await pc.goto(O + '/chat', 3500);
    const pcAsks = await pc.evalJs(`JSON.stringify([...document.querySelectorAll('.time-view .actions button')].map(b => b.textContent.trim()))`).then(JSON.parse);
    check('pc session: no "Minta giliran" and no "Minta tambahan waktu"; the schedule change stays', JSON.stringify(pcAsks) === JSON.stringify(['Minta ubah jadwal']), JSON.stringify(pcAsks));
    check('pc session: no install banner', await pc.evalJs(`!document.querySelector('.install-banner') && !/aplikasi ini bisa dipasang/i.test(document.body.innerText)`) === true);
    await pc.goto(O + '/chat#/settings', 2500);
    check('pc session: no "Pasang aplikasi" in settings', await pc.evalJs(`!/pasang aplikasi|install app/i.test(document.body.innerText)`) === true, (await pc.evalJs(`document.body.innerText`)).slice(0, 300));
    const turnRes = await pc.evalJs(`fetch('/api/fam/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clientId: 'pc-turn-' + Date.now() + 'abcdef', kind: 'turn' }) }).then(async r => r.status + ' ' + (await r.text()))`);
    check('pc session: the server refuses a turn ask (403 turn.not_for_pc)', /^403 .*turn\.not_for_pc/.test(turnRes), turnRes);
    await pc.goto(O + '/chat', 3000);
    await clickRow(pc, 1);
    await sleep(500);
    check('pc session: a day row opens the same schedule sheet', /sekarang 90 menit/.test(await sheetText(pc)));
    await pc.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`);

    // nobody tells a child that the admin reads: every conversation, titles and member lists
    // The private chat between the two children is real now: the VPS makes it when the PC says hello, with the admin as an observer.
    const pid = (sid) => db.prepare(`SELECT id FROM chat_person WHERE role='child' AND ref=?`).get(sid).id;
    const adminPid = db.prepare(`SELECT id FROM chat_person WHERE role='admin' AND ref IS NULL`).get().id;
    const sibId = db.prepare(`SELECT c.id FROM chat_conv c WHERE c.kind='direct'
      AND EXISTS (SELECT 1 FROM chat_member WHERE conv_id=c.id AND person_id=?) AND EXISTS (SELECT 1 FROM chat_member WHERE conv_id=c.id AND person_id=?)`).get(pid('S-KAKAK'), pid('S-ADIK'))?.id;
    check('pair chat: the VPS made a private Kakak-Adik chat, the admin is an observer in it', Boolean(sibId)
      && db.prepare(`SELECT mode FROM chat_member WHERE conv_id=? AND person_id=?`).get(sibId, adminPid)?.mode === 'observer', String(sibId));
    const meConvs = await kid.evalJs(`fetch('/api/chat/me').then(r => r.json()).then(j => JSON.stringify(j.convs.map(c => ({ id: c.id, kind: c.kind, members: (c.members || []).map(m => m.name + ':' + m.mode) }))))`).then(JSON.parse);
    let readerText = false;
    const titles = {};
    await kid.goto('about:blank', 300); // a fresh page, so the list includes the conversation added behind its back
    for (const c of meConvs) {
      await kid.goto('about:blank', 200);
      await kid.goto(O + '/chat#/c/' + c.id, 2200);
      const txt = await kid.evalJs(`document.body.innerText`);
      if (/dapat membaca semua|can read all|membaca semua obrolan/i.test(txt)) readerText = true;
      titles[c.id] = await kid.evalJs(`document.querySelector('.thread-title')?.innerText + ' | ' + document.querySelector('.thread-sub')?.innerText`);
    }
    await kid.goto('about:blank', 300);
    await kid.goto(O + '/chat#/chat', 2500);
    const listText = await kid.evalJs(`document.body.innerText`);
    const listNames = await kid.evalJs(`JSON.stringify([...document.querySelectorAll('.conv-name')].map(e => e.innerText))`).then(JSON.parse);
    check('no conversation says the admin can read all chats (child, every conversation and the list)', meConvs.length >= 3 && !readerText && !/dapat membaca semua|can read all/i.test(listText), JSON.stringify(meConvs));
    check('a child never sees the admin (observer) in a sibling conversation: title, header and list', /^Adik \| /.test(titles[sibId]) && !/admin|bunda/i.test(titles[sibId]) && listNames.includes('Adik'), JSON.stringify({ titles, listNames }));
    check('family group: a child sees it titled "Keluarga", not a list of names', /^Keluarga \|/.test(titles[meConvs.find((c) => c.kind === 'group')?.id] || '') && listNames.includes('Keluarga'), JSON.stringify({ titles, listNames }));
    check('pair chat: the child receives no admin among the members of the private chat (API)', !meConvs.find((c) => c.id === sibId).members.some((m) => /Bunda Rina/.test(m)), JSON.stringify(meConvs.find((c) => c.id === sibId)));
    await admin.goto(O + '/chat#/c/' + sibId, 2200);
    const adminHead = await admin.evalJs(`document.querySelector('.thread-title')?.innerText`);
    check('the admin still sees the other children in that conversation, and no reader notice', /Kakak/.test(adminHead) && /Adik/.test(adminHead) && !/dapat membaca semua|can read all/i.test(await admin.evalJs(`document.body.innerText`)), adminHead);
    // Kakak writes to Adik in their private chat; Adik receives it live; the admin reads along but cannot answer.
    {
      // Adik's phone from the link flow was replaced by later ones; give Adik a fresh phone for this part.
      db.prepare(`UPDATE devices SET status='revoked' WHERE child_sid='S-ADIK' AND status='active' AND kind='phone'`).run();
      db.prepare(`INSERT INTO devices(device_id,pc_id,child_sid,key_hash,name,status,created_at,kind) VALUES('dev-adik-pair','pc1','S-ADIK',?,'HP Adik','active',?,'phone')`).run(H('ADIKTOKEN'), now());
      const adik = await launch('adik'); phones.push(adik);
      await adik.cookie(O, '__Host-pc_device', 'ADIKTOKEN');
      await adik.goto(O + '/chat#/c/' + sibId, 3500);
      await admin.goto('about:blank', 300);
      await admin.goto(O + '/chat#/c/' + sibId, 3500);
      await kid.goto('about:blank', 300);
      await kid.goto(O + '/chat#/c/' + sibId, 3000);
      const hello = 'halo dik ' + randomBytes(3).toString('hex');
      await say(kid, hello);
      check('pair chat: Adik receives the message of Kakak live in their private chat', Boolean(await adik.until(`document.body.innerText.includes(${JSON.stringify(hello)})`, 8000)));
      const adikView = JSON.parse(await adik.evalJs(`JSON.stringify({ title: document.querySelector('.thread-title')?.innerText, sub: document.querySelector('.thread-sub')?.innerText, text: document.body.innerText })`));
      check('pair chat: Adik sees "Kakak" in the header and no admin anywhere in the conversation', adikView.title === 'Kakak' && !/Bunda Rina/.test(adikView.sub + adikView.text) && !/dapat membaca semua|can read all/i.test(adikView.text), JSON.stringify({ t: adikView.title, s: adikView.sub }));
      check('pair chat: the admin reads the message of Kakak live', Boolean(await admin.until(`document.body.innerText.includes(${JSON.stringify(hello)})`, 8000)));
      const adminView = JSON.parse(await admin.evalJs(`JSON.stringify({ title: document.querySelector('.thread-title')?.innerText, sub: document.querySelector('.thread-sub')?.innerText, composerShown: Boolean(document.querySelector('.composer') && !document.querySelector('.composer').hidden && document.querySelector('.composer').getBoundingClientRect().height > 0) })`));
      check('pair chat: the admin sees "Kakak ↔ Adik" (either order), a read-only line, and no composer', /^(Kakak ↔ Adik|Adik ↔ Kakak)$/.test(adminView.title) && /dibaca/i.test(adminView.sub) && !adminView.composerShown, JSON.stringify(adminView));
      const adminPost = await admin.evalJs(`fetch('/api/chat/msgs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conv: ${sibId}, clientId: 'adm-pair-e2e-1', kind: 'text', body: 'x' }) }).then(r => r.status)`);
      check('pair chat: the server refuses a post from the admin (observer)', adminPost === 403, String(adminPost));
      await admin.goto('about:blank', 300);
      await admin.goto(O + '/chat#/chat', 3000);
      const adminList = JSON.parse(await admin.evalJs(`JSON.stringify({ rows: [...document.querySelectorAll('.conv-list > li')].map(li => li.querySelector('.conv-name')?.innerText || li.innerText), badges: [...document.querySelectorAll('.conv .badge')].length })`));
      const pairRow = adminList.rows.findIndex((r) => /^(Kakak ↔ Adik|Adik ↔ Kakak)$/.test(r));
      const ownRows = adminList.rows.map((r, i) => (/^(Kakak|Adik)$/.test(r) ? i : -1)).filter((i) => i >= 0);
      check('pair chat: the admin list puts the chat of the children in its own section after their own chats', pairRow > 0 && ownRows.every((i) => i < pairRow) && adminList.rows.some((r) => /antar anak/i.test(r)), JSON.stringify(adminList.rows));
      const obsUnread = await admin.evalJs(`fetch('/api/chat/me').then(r => r.json()).then(j => j.convs.find(c => c.id === ${sibId}).unread)`);
      check('pair chat: the observed chat does not count toward the unread count of the admin', obsUnread === 0, String(obsUnread));
      await adik.goto('about:blank', 300);
      await adik.goto(O + '/chat#/chat', 3000);
      const adikList = JSON.parse(await adik.evalJs(`JSON.stringify([...document.querySelectorAll('.conv-name')].map(e => e.innerText))`));
      check('pair chat: the list of Adik shows "Kakak" for the private chat', adikList.includes('Kakak') && adikList.includes('Keluarga'), JSON.stringify(adikList));
    }
    if (shots) { await kid.goto(O + '/chat', 2500); await clickRow(kid, 1); await sleep(500); await kid.shot(join(shots, 'r6-ask-sheet.png')); await kid.evalJs(`location.hash = '#/chat'; 1`); }
  }


  // ---- chat switched off ----
  db.exec(`INSERT INTO server_kv(k,v) VALUES('chat_enabled','0') ON CONFLICT(k) DO UPDATE SET v='0'`);
  await kid.cookie(O, '__Host-pc_device', 'KAKAKTOKEN');
  const mark = kid.mark();
  await kid.goto(O + '/', 4000);
  tk = await tabs(kid);
  check('chat off: only the Waktu tab', tk.length === 1 && /waktu/i.test(tk[0].label), JSON.stringify(tk));
  check('chat off: no socket is opened', kid.since(mark, 'Network.webSocketCreated').length === 0);
  check('chat off: the message API refuses', (await kid.evalJs(`fetch('/api/chat/msgs?conv=${direct}').then(r => r.status)`)) === 403);
  db.exec(`UPDATE server_kv SET v='1' WHERE k='chat_enabled'`);


  // ---- Round 7: photo tray (pick, paste, drop; caption; one photo per message) ----
  {
    const other = (me.convs.find((c) => c.id !== direct) || {}).id;
    const fv = (b) => b.evalJs(`Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); 1`);
    await kid.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
    await kid.goto(O + '/chat#/c/' + direct, 2500);
    await fv(kid);
    await kid.until(`document.querySelector('textarea')`, 6000);
    // Page helpers: a generated PNG, a file set on the input, a paste and a drop with a DataTransfer.
    const helperJs = `(() => {
      window.__png = (w, h, name) => new Promise((res) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#c0392b'); g.addColorStop(1, '#2980b9'); x.fillStyle = g; x.fillRect(0, 0, w, h); x.fillStyle = '#fff'; x.font = '28px sans-serif'; x.fillText(name, 16, 48); c.toBlob((b) => res(new File([b], name, { type: 'image/png' })), 'image/png'); });
      window.__dt = (f) => { const d = new DataTransfer(); d.items.add(f); return d; };
      window.__pick = async (f) => { const i = document.querySelector('.composer input[type=file]'); i.files = window.__dt(f).files; i.dispatchEvent(new Event('change', { bubbles: true })); };
      return 1; })()`;
    await kid.evalJs(helperJs);
    const imgCount = () => db.prepare(`SELECT COUNT(*) n FROM chat_msg WHERE conv_id=? AND kind='image'`).get(direct).n;
    const trayInfo = () => kid.evalJs(`JSON.stringify({ shown: !!document.querySelector('.photo-tray') && !document.querySelector('.photo-tray').hidden, thumbs: document.querySelectorAll('.photo-tray-thumb').length, src: document.querySelector('.photo-tray-thumb')?.src || '', size: document.querySelector('.photo-tray-size')?.textContent || '', xLabel: document.querySelector('.photo-tray-x')?.getAttribute('aria-label') || '', xTag: document.querySelector('.photo-tray-x')?.tagName || '', ph: document.querySelector('textarea').placeholder, toast: document.querySelector('.toast-host')?.innerText || '' })`).then(JSON.parse);
    const before = imgCount();

    check('photo: the file input lists the explicit photo types, not image/*', await kid.evalJs(`(() => { const a = document.querySelector('.composer input[type=file]').accept; return !a.includes('*') && ['image/jpeg','image/png','image/webp','image/gif'].every((t) => a.includes(t)) && !/heic|heif/i.test(a); })()`));
    await kid.evalJs(`window.__png(480, 300, 'eins.png').then(window.__pick)`);
    check('photo: picking a photo shows the tray, with a size and a labelled remove button', Boolean(await kid.until(`document.querySelector('.photo-tray') && !document.querySelector('.photo-tray').hidden`, 8000)));
    let ti = await trayInfo();
    check('photo: the tray has one thumbnail, the packed size, a keyboard-reachable X and the caption placeholder', ti.thumbs === 1 && /^\d+(\.\d)? (B|KB|MB)$/.test(ti.size) && ti.xTag === 'BUTTON' && ti.xLabel === 'Hapus foto' && ti.ph === 'Tambahkan keterangan…', JSON.stringify(ti));
    await sleep(1500);
    check('photo: attaching sends nothing', imgCount() === before);
    const firstSrc = ti.src;
    await kid.evalJs(`window.__png(200, 120, 'zwei.png').then(window.__pick)`);
    await kid.until(`document.querySelector('.photo-tray-thumb') && document.querySelector('.photo-tray-thumb').src !== ${JSON.stringify(firstSrc)}`, 8000);
    ti = await trayInfo();
    check('photo: a second pick replaces the first (one photo per message)', ti.thumbs === 1 && ti.src !== firstSrc, JSON.stringify(ti));
    await kid.evalJs(`document.querySelector('.photo-tray-x').click()`);
    ti = await trayInfo();
    check('photo: the X empties the tray and brings the normal placeholder back', !ti.shown && ti.thumbs === 0 && ti.ph !== 'Tambahkan keterangan…', JSON.stringify(ti));

    // paste: an image attaches, a text paste does not
    const textPaste = await kid.evalJs(`(() => { const d = new DataTransfer(); d.setData('text/plain', 'teks biasa'); const e = new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }); document.querySelector('textarea').dispatchEvent(e); return e.defaultPrevented; })()`);
    check('photo: a text paste is left to the browser', textPaste === false && !(await trayInfo()).shown);
    await kid.evalJs(`window.__png(320, 200, 'paste.png').then((f) => { const e = new ClipboardEvent('paste', { clipboardData: window.__dt(f), bubbles: true, cancelable: true }); document.querySelector('textarea').dispatchEvent(e); window.__pasteCancelled = e.defaultPrevented; })`);
    check('photo: Ctrl+V of a PNG attaches it to the tray', Boolean(await kid.until(`document.querySelector('.photo-tray') && !document.querySelector('.photo-tray').hidden && window.__pasteCancelled === true`, 8000)));

    // send with a caption: one image message whose body is the caption
    const caption = 'Keterangan ' + randomBytes(2).toString('hex');
    await kid.evalJs(`(() => { const ta = document.querySelector('textarea'); ta.value = ${JSON.stringify(caption)}; ta.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.composer-send').click(); return 1; })()`);
    const sent = await waitFor(() => db.prepare(`SELECT id, body, kind FROM chat_msg WHERE conv_id=? AND kind='image' AND body=?`).get(direct, caption), 10000);
    check('photo: Send creates one image message whose body is the caption', Boolean(sent) && imgCount() === before + 1, JSON.stringify(sent));
    ti = await trayInfo();
    check('photo: after Send the tray and the input are empty', !ti.shown && (await kid.evalJs(`document.querySelector('textarea').value`)) === '', JSON.stringify(ti));

    // refused files: a text file by the picker and by a drop
    await kid.evalJs(`window.__pick(new File(['hallo'], 'catatan.txt', { type: 'text/plain' }))`);
    await sleep(600);
    ti = await trayInfo();
    check('photo: a .txt file gets the toast with the real list and no tray', ti.toast === 'Hanya foto (JPG, PNG, WebP, GIF)' && !ti.shown, JSON.stringify(ti));
    // drop: the veil shows while dragging; a photo drops into the tray; a text file gets the toast
    const dropEv = (type, f) => `(() => { const d = window.__dt(${f}); const e = new DragEvent('${type}', { dataTransfer: d, bubbles: true, cancelable: true }); document.querySelector('.thread').dispatchEvent(e); return e.defaultPrevented; })()`;
    await kid.evalJs(`window.__png(300, 200, 'drop.png').then((f) => { window.__dropFile = f; })`);
    await kid.until(`window.__dropFile`, 4000);
    await kid.evalJs(dropEv('dragenter', 'window.__dropFile'));
    check('photo: dragging a file over the conversation shows the drop target', (await kid.evalJs(`!!document.querySelector('.drop-veil') && !document.querySelector('.drop-veil').hidden`)) === true);
    await kid.evalJs(dropEv('drop', 'window.__dropFile'));
    check('photo: dropping a photo puts it in the tray and hides the drop target', Boolean(await kid.until(`document.querySelector('.photo-tray') && !document.querySelector('.photo-tray').hidden && document.querySelector('.drop-veil').hidden`, 8000)));
    await kid.evalJs(`document.querySelector('.photo-tray-x').click(); document.querySelector('.toast-host')?.replaceChildren(); 1`);
    await kid.evalJs(dropEv('dragenter', `new File(['x'], 'a.txt', { type: 'text/plain' })`));
    await kid.evalJs(dropEv('drop', `new File(['x'], 'a.txt', { type: 'text/plain' })`));
    await sleep(400);
    ti = await trayInfo();
    check('photo: dropping a text file gets the same toast and no tray', ti.toast === 'Hanya foto (JPG, PNG, WebP, GIF)' && !ti.shown, JSON.stringify(ti));

    // the tray is cleared on a conversation switch, the typed draft is kept
    await kid.evalJs(`window.__png(200, 140, 'switch.png').then(window.__pick)`);
    await kid.until(`document.querySelector('.photo-tray') && !document.querySelector('.photo-tray').hidden`, 8000);
    if (other) {
      await kid.evalJs(`location.hash = '#/c/${other}'; 1`);
      await sleep(900);
      check('photo: switching conversation clears the tray', !(await trayInfo()).shown);
      await kid.evalJs(`location.hash = '#/c/${direct}'; 1`);
      await sleep(600);
    }
    if (shots) {
      for (const [w, h, mobile] of [[360, 740, true], [1100, 760, false]]) {
        for (const theme of ['light', 'dark']) {
          await kid.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
          await kid.evalJs(`localStorage.setItem('pc.theme', '${theme}')`);
          await kid.goto('about:blank', 200);
          await kid.goto(O + '/chat#/c/' + direct, 2500);
          await fv(kid);
          await kid.until(`document.querySelector('textarea')`, 6000);
          await kid.evalJs(helperJs);
          await kid.evalJs(`window.__png(480, 300, 'foto.png').then(window.__pick)`);
          await kid.until(`document.querySelector('.photo-tray') && !document.querySelector('.photo-tray').hidden`, 8000);
          await kid.evalJs(`(() => { const ta = document.querySelector('textarea'); ta.value = 'Ini keterangannya'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
          await sleep(300);
          await kid.shot(join(shots, `photo-tray-${w}-${theme}.png`));
        }
      }
      await kid.evalJs(`localStorage.removeItem('pc.theme')`);
    }
    await kid.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 900, deviceScaleFactor: 2, mobile: true });
    await kid.goto('about:blank', 300);
  }

  // ---- Round 7: animated GIF (setting on/off, limit, metadata, playing, reduced motion) ----
  {
    const fvG = (b) => b.evalJs(`Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); 1`);
    const setGifKv = (on, mib) => {
      for (const [k, v] of [['chat_gif_enabled', on ? '1' : '0'], ['chat_gif_max_mib', String(mib)]]) db.prepare(`INSERT INTO server_kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`).run(k, v);
    };
    const b64 = (u8) => Buffer.from(u8).toString('base64');
    const gifHelpers = `(() => {
      window.__pickB64 = (b64, name, type) => { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); const f = new File([u], name, { type }); const i = document.querySelector('.composer input[type=file]'); const d = new DataTransfer(); d.items.add(f); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true })); return f.size; };
      window.__bytes = (url) => fetch(url).then(async (r) => ({ type: r.headers.get('content-type'), b64: btoa(String.fromCharCode(...new Uint8Array(await r.arrayBuffer()))) }));
      return 1; })()`;
    const openChatG = async () => {
      await kid.goto(O + '/chat#/c/' + direct, 2500);
      await fvG(kid);
      await kid.until(`document.querySelector('textarea')`, 6000);
      await kid.evalJs(gifHelpers);
    };
    const pickGif = (bytes, name = 'anim.gif', type = 'image/gif') => kid.evalJs(`window.__pickB64(${JSON.stringify(b64(bytes))}, ${JSON.stringify(name)}, ${JSON.stringify(type)})`);
    const trayShown = () => kid.evalJs(`!!document.querySelector('.photo-tray') && !document.querySelector('.photo-tray').hidden`);
    const toastText = () => kid.evalJs(`document.querySelector('.toast-host')?.innerText || ''`);
    const sendWith = (caption) => kid.evalJs(`(() => { const ta = document.querySelector('textarea'); ta.value = ${JSON.stringify(caption)}; ta.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.composer-send').click(); return 1; })()`);
    const rowByCaption = async (c) => { for (let t = 0; t < 12000; t += 250) { const r = db.prepare(`SELECT m.id, m.payload, i.id iid, i.mime, i.bytes FROM chat_msg m JOIN chat_image i ON i.id = m.image_id WHERE m.conv_id=? AND m.body=?`).get(direct, c); if (r) return r; await sleep(250); } return null; };
    const fetched = async (url) => { const r = await kid.evalJs(`window.__bytes(${JSON.stringify(url)}).then(JSON.stringify)`); const o = JSON.parse(r); return { type: o.type, bytes: Buffer.from(o.b64, 'base64') }; };

    await kid.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
    setGifKv(true, 5);
    await openChatG();
    check('gif: while GIF is allowed the picker lists image/gif once', await kid.evalJs(`(() => { const l = document.querySelector('.composer input[type=file]').accept.split(','); return l.includes('image/gif') && new Set(l).size === l.length && l.every((x) => x.startsWith('image/')); })()`));

    // 1. on: an animated GIF keeps every frame, loses its metadata, keeps its loop count
    const anim = makeGif({ frames: 4, w: 48, h: 32, loop: 3, comment: 'SECRET-NOTE', xmp: 'gps=42' });
    await pickGif(anim);
    check('gif: picking an animated GIF puts it in the tray, sends nothing', Boolean(await kid.until(`document.querySelector('.photo-tray') && !document.querySelector('.photo-tray').hidden`, 8000)));
    const cap1 = 'Gif ' + randomBytes(2).toString('hex');
    await sendWith(cap1);
    const row1 = await rowByCaption(cap1);
    check('gif: the stored image is image/gif and the message payload says so', Boolean(row1) && row1.mime === 'image/gif' && JSON.parse(row1.payload || '{}').mime === 'image/gif', JSON.stringify(row1));
    const back = row1 ? await fetched('/api/chat/img/' + row1.iid) : null;
    const info = back ? inspectGif(back.bytes) : {};
    check('gif: downloaded back it is served as image/gif with all 4 frames and the loop count 3', Boolean(back) && back.type === 'image/gif' && info.frames === 4 && info.loop === 3, JSON.stringify({ type: back?.type, frames: info.frames, loop: info.loop }));
    check('gif: the comment and the XMP-like extension are gone', Boolean(back) && !info.hasComment && !info.hasXmp && !info.text.includes('SECRET-NOTE') && !info.text.includes('gps=42'));
    const th = row1 ? await fetched('/api/chat/img/' + row1.iid + '?t=1') : null;
    check('gif: its thumbnail is a still image of the first frame', Boolean(th) && /^image\/(jpeg|webp)$/.test(th.type) && th.bytes.length > 0 && th.bytes.slice(0, 3).toString('latin1') !== 'GIF');
    check('gif: the bubble shows the GIF file itself (not the thumbnail) with a GIF badge', Boolean(await kid.until(`(() => { const b = [...document.querySelectorAll('.gif-box')].pop(); return b && b.querySelector('.gif-badge')?.textContent === 'GIF' && !/t=1/.test(b.querySelector('img').src) && b.querySelector('img').src.includes('/api/chat/img/'); })()`, 8000)));
    await kid.evalJs(`[...document.querySelectorAll('.gif-box .img-btn')].pop().click()`);
    check('gif: the viewer opens on the GIF with the badge', Boolean(await kid.until(`document.querySelector('.viewer .viewer-badge') && /t=1/.test(document.querySelector('.viewer-img').src) === false`, 5000)));
    if (shots) await kid.shot(join(shots, 'gif-viewer-360-light.png'));
    await kid.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 1`);

    // 2. over the limit: the toast names the limit and nothing enters the tray
    setGifKv(true, 2);
    await openChatG();
    await pickGif(makeGif({ frames: 2, commentBytes: 2 * 1024 * 1024 + 2000 }), 'big.gif');
    await sleep(900);
    check('gif: over the limit gets a toast with the limit in MiB and no tray', (await toastText()) === 'GIF terlalu besar (maksimal 2 MiB)' && !(await trayShown()), await toastText());

    // 3. off: the picker leaves GIF out, a picked GIF goes as a still (no error), live without a reload
    setGifKv(false, 5);
    await fvG(kid); // foreground: the page re-reads /api/chat/me
    await sleep(1200);
    await kid.evalJs(`document.querySelector('.composer-attach').click(); 1`);
    check('gif: with GIF off the picker leaves image/gif out (after a foreground refresh, no reload)', await kid.evalJs(`!document.querySelector('.composer input[type=file]').accept.includes('image/gif')`));
    await kid.evalJs(`document.querySelector('.toast-host')?.replaceChildren(); 1`); // the limit toast of the step before may still be showing
    await pickGif(makeGif({ frames: 3, w: 40, h: 40, loop: 0 }));
    check('gif: with GIF off a picked GIF still enters the tray, with no error', Boolean(await kid.until(`document.querySelector('.photo-tray') && !document.querySelector('.photo-tray').hidden`, 8000)) && (await toastText()) === '');
    const cap3 = 'Still ' + randomBytes(2).toString('hex');
    await sendWith(cap3);
    const row3 = await rowByCaption(cap3);
    const still = row3 ? await fetched('/api/chat/img/' + row3.iid) : null;
    check('gif: with GIF off it was stored as a still JPEG or WebP', Boolean(row3) && row3.mime !== 'image/gif' && still.bytes.slice(0, 3).toString('latin1') !== 'GIF' && JSON.parse(row3.payload || '{}').mime !== 'image/gif', JSON.stringify(row3));
    check('gif: the server refuses a GIF upload while GIF is off (415 gif_off)', (await kid.evalJs(`(async () => { const f = new FormData(); f.append('conv', '${direct}'); f.append('file', new File([Uint8Array.from(atob(${JSON.stringify(b64(anim))}), (c) => c.charCodeAt(0))], 'a.gif', { type: 'image/gif' })); const r = await fetch('/api/chat/images', { method: 'POST', body: f }); return r.status + ' ' + (await r.json()).code; })()`)) === '415 gif_off');

    // 4. reduced motion: the first frame with a play control; a tap plays
    setGifKv(true, 5);
    await kid.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await openChatG();
    const still4 = await kid.until(`(() => { const b = [...document.querySelectorAll('.gif-box')].pop(); return b && b.querySelector('.gif-play') && /t=1/.test(b.querySelector('img').src) ? 'yes' : ''; })()`, 8000);
    check('gif: with reduced motion the bubble shows the first frame and a play button', still4 === 'yes');
    if (shots) await kid.shot(join(shots, 'gif-reduced-360-light.png'));
    await kid.evalJs(`[...document.querySelectorAll('.gif-box .gif-play')].pop().click()`);
    check('gif: the play button loads and plays the GIF and goes away', Boolean(await kid.until(`(() => { const b = [...document.querySelectorAll('.gif-box')].pop(); return b && !b.querySelector('.gif-play') && !/t=1/.test(b.querySelector('img').src); })()`, 5000)));
    await kid.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

    if (shots) {
      for (const [w, h, mobile] of [[360, 740, true], [1100, 760, false]]) {
        for (const theme of ['light', 'dark']) {
          await kid.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
          await kid.evalJs(`localStorage.setItem('pc.theme', '${theme}')`);
          await kid.goto('about:blank', 200);
          await openChatG();
          await kid.until(`document.querySelector('.gif-box')`, 6000);
          await kid.shot(join(shots, `gif-bubble-${w}-${theme}.png`));
          await kid.evalJs(`[...document.querySelectorAll('.gif-box .img-btn')].pop().click()`);
          await sleep(500);
          await kid.shot(join(shots, `gif-viewer-${w}-${theme}.png`));
        }
      }
      await kid.evalJs(`localStorage.removeItem('pc.theme')`);
    }
    setGifKv(true, 5);
    await kid.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 900, deviceScaleFactor: 2, mobile: true });
    await kid.goto('about:blank', 300);
  }

  // ---- Round 7 I: online and "terakhir dilihat", "di PC" (PC still online) ----
  // Several roles share one browser window, so only one tab is really "visible": the presence checks make
  // each page report itself visible (the page code under test reads document.visibilityState).
  const forceVisible = (b) => b.evalJs(`Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); 1`);
  const go = async (b, url, ms = 3000) => { await b.goto(url, ms); await forceVisible(b); await sleep(600); };
  const matrix = async (b, name, url, ready) => {
    if (!shots) return;
    for (const [w, h, mobile] of [[360, 740, true], [1100, 760, false]]) {
      for (const theme of ['light', 'dark']) {
        await b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
        await b.evalJs(`localStorage.setItem('pc.theme', '${theme}')`);
        await b.goto('about:blank', 200); // a real reload, so the theme is read again
        await b.goto(url, 2500);
        await forceVisible(b);
        if (ready) await b.until(ready, 6000);
        await b.shot(join(shots, `r7-${name}-${w}-${theme}.png`));
      }
    }
    await b.evalJs(`localStorage.removeItem('pc.theme')`);
    await b.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 900, deviceScaleFactor: 2, mobile: true });
  };
  const visibleStrips = (b) => b.evalJs(`JSON.stringify([...document.querySelectorAll('.status-strip')].filter(x => !x.hidden && x.offsetParent !== null).map(x => ({ text: x.innerText.trim(), role: x.getAttribute('role'), spin: Boolean(x.querySelector('.strip-spin')), close: x.querySelector('.strip-close') ? Math.round(x.querySelector('.strip-close').getBoundingClientRect().height) : 0 })))`).then(JSON.parse);
  {
    for (const b of phones) b.close(); // other windows of the same children would keep them "online"
    // The PC's snapshot as the earlier checks left it; only Kakak's "signed in" flag is changed, and put back after.
    const snapRow = db.prepare('SELECT json FROM fam_snapshot').get();
    const baseSnap = snapRow ? JSON.parse(snapRow.json) : { children: [] };
    const snap = (active) => fake.rpc('fam.snapshot', { ...baseSnap, asOf: now(), children: baseSnap.children.map((c) => (c.sid === 'S-KAKAK' ? { ...c, active } : c)) });
    await snap(false); // nobody is at the PC yet
    await go(admin, O + '/chat#/c/' + direct, 3500);
    await go(kid, O + '/chat#/c/' + direct, 3500);
    const sub = (b) => b.evalJs(`document.querySelector('.thread-sub')?.innerText.trim() || ''`);
    check('presence: the admin\'s thread header says "online" with a green dot while the child has the chat open',
      Boolean(await admin.until(`/^online/.test(document.querySelector('.thread-sub')?.innerText.trim() || '') && Boolean(document.querySelector('.thread-head .pdot'))`, 8000)), await sub(admin));
    check('presence: the child sees the admin online too (children and admin see each other)',
      Boolean(await kid.until(`/^online/.test(document.querySelector('.thread-sub')?.innerText.trim() || '')`, 8000)), (await sub(kid)) + ' / admin page ' + (await admin.evalJs(`document.visibilityState + ' focus=' + document.hasFocus()`)));
    await matrix(admin, 'presence-thread', O + '/chat#/c/' + direct, `/^online/.test(document.querySelector('.thread-sub')?.innerText.trim() || '')`);
    await go(admin, O + '/chat#/c/' + direct, 3000);

    // The child's page goes away: its socket closes and the admin sees "terakhir dilihat" without any reload.
    await kid.goto('about:blank', 300);
    check('presence: when the child\'s socket closes, the admin\'s header says "terakhir dilihat ..." and the dot goes',
      Boolean(await admin.until(`/^terakhir dilihat/.test(document.querySelector('.thread-sub')?.innerText.trim() || '') && !document.querySelector('.thread-head .pdot')`, 8000)), await sub(admin));
    await matrix(admin, 'lastseen-thread', O + '/chat#/c/' + direct, `/terakhir dilihat/.test(document.querySelector('.thread-sub')?.innerText || '')`);
    await go(admin, O + '/chat#/chat', 3000);
    check('presence: no green dot in the list while the child is away', (await admin.evalJs(`document.querySelectorAll('.conv-list .pdot').length`)) === 0);

    // The child comes back: the admin, sitting on the list, gets the green dot at once.
    await go(kid, O + '/chat#/c/' + direct, 3000);
    check('presence: a child\'s socket opening gives the admin\'s list a green dot', Boolean(await admin.until(`document.querySelectorAll('.conv-list .pdot').length >= 1`, 8000)));
    await matrix(admin, 'presence-list', O + '/chat#/chat', `document.querySelectorAll('.conv-list .pdot').length >= 1`);

    // "Di PC": the PC's snapshot says Kakak is signed in; only the admin sees it.
    await go(admin, O + '/chat#/c/' + direct, 3000);
    await snap(true);
    check('"di PC": the admin\'s header says "online · di PC" while the PC reports the child signed in', Boolean(await admin.until(`/di PC/.test(document.querySelector('.thread-sub')?.innerText || '')`, 8000)), await sub(admin));
    check('"di PC": the child never sees it', !/di PC/.test(await sub(kid)) && !/di PC/.test(await kid.evalJs('document.body.innerText')));
    if (shots) await admin.shot(join(shots, 'r7-atpc-header.png'));
    await fake.rpc('fam.snapshot', baseSnap);

    // The family group: the number online and a dot per member.
    const grp = me.convs.find((c) => c.kind === 'group').id;
    await go(admin, O + '/chat#/c/' + grp, 3500);
    const grpSub = await admin.until(`document.querySelector('.thread-sub')?.innerText || ''`, 6000);
    check('group: the header shows "N online" and a member list with dots', /\d+ online/.test(grpSub) && (await admin.evalJs(`document.querySelectorAll('.thread-sub .member .pdot').length`)) >= 2, grpSub);
    await matrix(admin, 'presence-group', O + '/chat#/c/' + grp, `/\\d+ online/.test(document.querySelector('.thread-sub')?.innerText || '')`);

    // The dashboard tab that will outlive the PC.
    dash.state.real = true; // the real dashboard files, not the plain fake page
    await admin.goto(O + '/admin#/aktivitas', 4000);
    check('offline flow: the real dashboard is open at /admin through the VPS', (await admin.evalJs('location.pathname')) === '/admin');
  }

  const dashAt = await admin.evalJs('location.pathname + location.hash');
  fake.close();
  check('fake PC: the VPS notices the PC gone (offline)', await (async () => { for (let i = 0; i < 20; i++) { if ((await onlineNow()) === false) return true; await sleep(250); } return false; })());
  // ---- Round 7 I: the open dashboard goes to the offline page; Chat from there; the "PC mati" strip ----
  {
    // The tab that was open when the PC went away makes its next call (the dashboard does this on a timer).
    await admin.evalJs(`Object.defineProperty(document, 'hidden', { get: () => false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); location.href`); // the dashboard refreshes when its tab is shown again: its own api() call
    check('offline flow: the open dashboard tab ends on the offline page by itself', Boolean(await admin.until(`location.pathname === '/v/offline.html'`, 10000)), await admin.evalJs('location.href'));
    check('offline flow: it remembers where it was (path and hash)', (await admin.evalJs(`new URLSearchParams(location.search).get('next')`)) === dashAt, `${await admin.evalJs('location.search')} vs ${dashAt}`);
    const off = () => admin.evalJs(`(() => { const b = document.getElementById('open-chat'); const r = b ? b.getBoundingClientRect() : null; return JSON.stringify({ shown: Boolean(b) && !b.hidden && b.offsetParent !== null, href: b?.getAttribute('href'), h: r ? Math.round(r.height) : 0, primary: b ? b.classList.contains('btn-primary') : false, primaries: [...document.querySelectorAll('.btn-primary')].filter(x => x.offsetParent !== null).length, lead: document.getElementById('lead')?.innerText || '' }); })()`).then(JSON.parse);
    await admin.until(`document.getElementById('lead')?.innerText.includes('Chat dan pesan keluarga')`, 6000);
    const o1 = await off();
    check('offline page, chat on: one primary "Buka Chat" button to /chat (44 px) and the new lead text', o1.shown && o1.href === '/chat' && o1.h >= 44 && o1.primary && o1.primaries === 1 && /Chat dan pesan keluarga tetap jalan/.test(o1.lead) && /menunggu sampai PC menyala/.test(o1.lead), JSON.stringify(o1));
    await matrix(admin, 'offline', await admin.evalJs('location.href'), `Boolean(document.getElementById('open-chat'))`);
    // Chat off: no button, the old text.
    db.exec(`UPDATE server_kv SET v='0' WHERE k='chat_enabled'`);
    await admin.goto(O + '/v/offline.html?next=' + encodeURIComponent(dashAt), 3000);
    const o2 = await off();
    check('offline page, chat off: no button and the old lead text', !o2.shown && /mencabut HP/.test(o2.lead) && o2.primaries === 0, JSON.stringify(o2));
    db.exec(`UPDATE server_kv SET v='1' WHERE k='chat_enabled'`);

    // The PC comes back: the offline page sends the visitor back to where they were, hash included.
    fake = await connectFakePC({ origin: O, pcId: 'pc1', secret: 'secret', children: fakeChildren, pages: { ...dash.pages, ...settingsDashPages() },
      handlers: { 'chat.alert': async () => ({}), 'chat.notice': async () => ({}), 'chat.cleared': async () => ({}) } });
    fakeRef.fake = fake;
    check('offline flow: with the PC back, the offline page returns to the dashboard, hash kept', Boolean(await admin.until(`location.pathname + location.hash === ${JSON.stringify(dashAt)}`, 20000, 500)), await admin.evalJs('location.href'));
    await sleep(6000); // let the dashboard finish loading its files before the PC goes again
    fake.close();
    check('offline flow: the VPS notices the PC gone again', await (async () => { for (let i = 0; i < 20; i++) { if ((await onlineNow()) === false) return true; await sleep(250); } return false; })());

    // "Buka Chat" opens the chat.
    const trig = await admin.evalJs(`Object.defineProperty(document, 'hidden', { get: () => false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); location.href`);
    const reachedOff = await admin.until(`location.pathname === '/v/offline.html' && Boolean(document.getElementById('open-chat')) && !document.getElementById('open-chat').hidden`, 12000);
    check('offline flow: the dashboard tab opened again ends on the offline page once more', Boolean(reachedOff), trig + ' | ' + await admin.evalJs(`fetch('/api/admin/dashboard').then(async r => r.status + ' ' + (await r.text()).slice(0, 80)) .then(x => location.href + ' | api -> ' + x + ' | online ' + document.hidden)`) + ' | vps online=' + await onlineNow());
    await admin.evalJs(`document.getElementById('open-chat')?.click(); 1`);
    check('offline flow: "Buka Chat" opens /chat', Boolean(await admin.until(`location.pathname === '/chat'`, 8000)), await admin.evalJs('location.href'));
  }
  await admin.goto(O + '/', 3500);
  check('admin: / lands in the chat app (/chat) while the PC is offline, so chat still works', (await admin.evalJs('location.pathname')) === '/chat', await admin.evalJs('location.pathname'));

  {
    // The strip: "PC mati" on the list, in a thread and in the settings; the connection note first.
    await admin.goto(O + '/chat#/c/' + direct, 3500);
    await kid.goto(O + '/chat#/c/' + direct, 3500);
    const sa = await visibleStrips(admin);
    check('strip: the admin sees "PC mati · dasbor tidak bisa dibuka" inside a thread (role=status)', sa.length === 1 && sa[0].text === 'PC mati · dasbor tidak bisa dibuka' && sa[0].role === 'status' && sa[0].close >= 44, JSON.stringify(sa));
    const sk = await visibleStrips(kid);
    check('strip: the child sees "PC mati · pesan tetap terkirim, permintaan menunggu PC menyala" inside a thread', sk.length === 1 && sk[0].text === 'PC mati · pesan tetap terkirim, permintaan menunggu PC menyala', JSON.stringify(sk));
    await matrix(admin, 'strip-thread', O + '/chat#/c/' + direct, `document.querySelector('.status-strip:not([hidden])')`);
    await matrix(admin, 'strip-list', O + '/chat#/chat', `document.querySelector('.status-strip:not([hidden])')`);
    await admin.goto(O + '/chat#/chat', 3000);
    check('strip: also on the list, with no old "Menghubungkan" line next to it', (await visibleStrips(admin)).length === 1 && (await admin.evalJs(`document.querySelectorAll('.netbar').length`)) === 0);
    const dashLink = await admin.evalJs(`(() => { const x = document.querySelector('.dash-link'); return x ? JSON.stringify({ tag: x.tagName, text: x.innerText.trim(), disabled: x.getAttribute('aria-disabled'), href: x.getAttribute('href') }) : 'null'; })()`);
    check('the Dasbor link says "Dasbor (PC mati)" and is not a link while the PC is off', dashLink !== 'null' && JSON.parse(dashLink).tag === 'SPAN' && JSON.parse(dashLink).text === 'Dasbor (PC mati)' && JSON.parse(dashLink).disabled === 'true' && !JSON.parse(dashLink).href, dashLink);
    await admin.evalJs(`location.hash = '#/settings'`);
    check('strip: the settings sheet carries it too', Boolean(await admin.until(`document.querySelector('.sheet .status-strip:not([hidden])')`, 5000)));
    await admin.evalJs(`location.hash = '#/chat'`);
    await sleep(500);
    // Closing it holds for the session, on every view of the page.
    await admin.evalJs(`document.querySelector('.list .status-strip .strip-close').click()`);
    await admin.evalJs(`location.hash = '#/c/${direct}'`);
    await sleep(800);
    check('strip: closed once, it stays closed on the other views', (await visibleStrips(admin)).length === 0);

    // The connection: server gone for a moment, then the browser offline.
    stopProc(server);
    check('strip: after the socket is down for 2 s the child sees "Menghubungkan ke server…" with a spinner',
      Boolean(await kid.until(`[...document.querySelectorAll('.status-strip')].some(x => !x.hidden && x.offsetParent !== null && x.innerText.includes('Menghubungkan ke server') && x.querySelector('.strip-spin'))`, 12000, 500)), JSON.stringify(await visibleStrips(kid)));
    if (shots) await kid.shot(join(shots, 'r7-strip-net.png'));
    await kid.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    check('strip: and "Tidak ada koneksi internet" when the browser itself is offline',
      Boolean(await kid.until(`[...document.querySelectorAll('.status-strip')].some(x => !x.hidden && x.offsetParent !== null && x.innerText.trim() === 'Tidak ada koneksi internet')`, 8000, 500)), JSON.stringify(await visibleStrips(kid)));
    await kid.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    startServer();
    check('strip: pcserver is back', await healthy());
    check('strip: the connection note goes when the socket is back (the PC note stays)',
      Boolean(await kid.until(`(() => { const v = [...document.querySelectorAll('.status-strip')].filter(x => !x.hidden && x.offsetParent !== null).map(x => x.innerText.trim()); return v.length === 1 && v[0].startsWith('PC mati'); })()`, 30000, 500)), JSON.stringify(await visibleStrips(kid)));
  }

  // ---- Round 6 D, PC off: the ask is queued, not rejected ----
  {
    const tzDay = (d) => new Date(Date.now() + 7 * 3600e3 + d * 86400e3).toISOString().slice(0, 10);
    const tomorrow = tzDay(1);
    await kid.goto(O + '/chat', 3500);
    await kid.evalJs(`document.querySelectorAll('.week .week-btn')[1].click(); 1`);
    await sleep(500);
    await kid.evalJs(`[...document.querySelectorAll('.step-btn')].find(b => b.textContent === '+').click(); 1`);
    await sleep(200);
    await press(kid, /^Kirim$/);
    await sleep(2500);
    const qrow = db.prepare(`SELECT kind, state, payload FROM fam_card WHERE kind IN ('schedule','day_off') AND state='queued' ORDER BY id DESC LIMIT 1`).get();
    const qp = qrow ? JSON.parse(qrow.payload) : {};
    check('offline: a schedule change is queued (not rejected), with its date, minutes and hours, and no reason', Boolean(qrow) && (qp.payload || qp).targetDate === tomorrow && Number((qp.payload || qp).minutes) === 105 && (qp.payload || qp).start === '15:00' && (qp.payload || qp).end === '20:00' && !(qp.payload || qp).reason, JSON.stringify(qrow));
    await kid.goto(O + '/chat', 3500);
    const hist = await kid.evalJs(`document.querySelector('.history')?.innerText.replace(/\\s+/g, ' ') || ''`);
    check('history: the request card shows the date asked for', /Tanggal/.test(hist) && /Ubah jadwal/.test(hist), hist.slice(0, 300));
    if (shots) await kid.shot(join(shots, 'r6-history.png'));
  }


  for (const b of [kid, admin, ...phones]) {
    // A PC window that is reopened or revoked on purpose sees its old socket refused.
    const p = b.problems().filter((x) => !(b.name.startsWith('pc') && /WebSocket connection to/.test(x)) && !/WebSocket connection to .*ERR_CONNECTION_REFUSED/.test(x) && !/WebSocket connection to .*429/.test(x)); // refused: the strip check stops the server on purpose; 429: the test churn passes the chat upgrade rate limit
    check(`${b.name}: no uncaught errors or CSP violations`, p.length === 0, p.slice(0, 3).join(' | '));
  }
  if (shots) { await kid.shot(join(shots, 'kid.png')); await admin.shot(join(shots, 'admin.png')); }
} catch (e) {
  check('the run finished', false, e.stack || String(e));
} finally {
  for (const b of [kid, admin, ...phones]) b.close();
  try { db.close(); } catch { /* closed */ }
  try { fake.close(); } catch { /* closed */ }
  stopProc(server);
}
// Nothing of this run may stay behind: no Edge or pcserver PID, no folder.
await sleep(500);
cleanup();
{
  const left = leftovers();
  if (keep) console.log('(--keep) folders kept in ' + runDir);
  else check(`cleanup: none of the ${startedPids.length} started Edge/pcserver processes and no run folder remain`, left.pids.length === 0 && !left.dir, JSON.stringify(left));
}
console.log(results.join('\n'));
console.log(failed ? `\n${failed} FAILED` : '\nALL BROWSER CHECKS PASSED');
process.exitCode = failed ? 1 : 0;
