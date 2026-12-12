// Real-browser check of the family app on the VPS server (pcserver), run before every hand-over:
//   node tests/browser/family-app.e2e.mjs [--keep] [--shots <dir>]
// It builds pcserver, starts it on a free port with a throw-away data folder, seeds an admin
// session, two children and a linked phone, and drives headless Edge/Chrome through what broke
// in the first field test of project 5: live messages, push opt-in, the settings deadlock,
// language, the two tabs, the chat switch and the phone link flow. Exit 1 on any failure.
// Needs Go and Edge or Chrome (BROWSER_PATH); the push steps also need the internet.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { launch, sleep, findBrowser } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });

if (!findBrowser()) {
  console.error('FAIL: no Edge or Chrome found; set BROWSER_PATH');
  process.exit(1);
}

const H = (s) => createHash('sha256').update(s).digest('hex');
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

const work = mkdtempSync(join(tmpdir(), 'pc-e2e-'));
const exe = join(work, process.platform === 'win32' ? 'pcserver.exe' : 'pcserver');
const data = join(work, 'data');
mkdirSync(data);
execFileSync('go', ['build', '-o', exe, './cmd/pcserver'], { cwd: join(root, 'server'), stdio: 'inherit' });
const port = await freePort();
const httpPort = await freePort();
const O = `https://localhost:${port}`;
let server = null;
function startServer() {
  server = spawn(exe, [], {
    cwd: work, stdio: 'ignore',
    env: { ...process.env, PCS_DOMAIN: 'localhost', PCS_ORIGIN: O, PCS_TLS_MODE: 'dev', PCS_HTTPS_ADDR: `127.0.0.1:${port}`,
      PCS_HTTP_ADDR: `127.0.0.1:${httpPort}`, PCS_DATA_DIR: data, PCS_TZ: 'Asia/Jakarta' },
  });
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
db.exec('PRAGMA busy_timeout=5000');
db.prepare(`INSERT INTO pcs(pc_id,name,secret_hash,created_at) VALUES('pc1','Rumah',?,?)`).run(H('secret'), now());
db.exec(`INSERT INTO children VALUES('pc1','S-KAKAK','Kakak'),('pc1','S-ADIK','Adik')`);
db.prepare(`INSERT INTO admin_user(user_handle,created_at) VALUES(x'01',?)`).run(now());
db.prepare(`INSERT INTO admin_sessions(token_hash,created_at,expires_at) VALUES(?,?,?)`).run(H('ADMINTOKEN'), now(), now() + 86400);
db.prepare(`INSERT INTO devices(device_id,pc_id,child_sid,key_hash,name,status,created_at,kind) VALUES('dev-kakak','pc1','S-KAKAK',?,'HP Kakak','active',?,'phone')`).run(H('KAKAKTOKEN'), now());
db.exec(`INSERT INTO server_kv(k,v) VALUES('language','id') ON CONFLICT(k) DO UPDATE SET v='id'`);
db.exec(`INSERT INTO server_kv(k,v) VALUES('admin_name','Bunda Rina') ON CONFLICT(k) DO UPDATE SET v='Bunda Rina'`);
// The admin language is loaded at start: restart once so the seeded preset applies.
server.kill(); await sleep(400); startServer();
if (!(await healthy())) { console.error('FAIL: pcserver did not restart'); process.exit(1); }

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
const admin = await launch('admin', { lang: 'en-US' }); // an English browser: the pages must still follow the admin's Indonesian preset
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
  await admin.goto(O + '/', 4000);
  const ta = await tabs(admin);
  check('admin: / opens the app with the children tab first and a Chat tab', ta.length === 2 && ta[0].on, JSON.stringify(ta));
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

  await phoneB.goto('about:blank', 300); // its open app would see its socket refused below, which is expected

  // ---- PC session: one session per child, notifications on by default ----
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

  const pc = await launch('pc'); phones.push(pc);
  await pc.send('Browser.grantPermissions', { origin: O, permissions: ['notifications'] });
  await pcOpen(pc);
  const pcMe = JSON.parse(await pc.evalJs(`fetch('/api/chat/me').then(r => r.text())`));
  check('pc: the redeem URL opens the chat as a PC session', pcMe.method === 'pc_session' && pcActive().length === 1, JSON.stringify(pcDevices()));
  const dev1 = pcActive()[0]?.device_id;
  check('pc: with permission already granted, push is on without pressing anything', await waitFor(() => pushRows().some((r) => r.credential_id === dev1), 15000), JSON.stringify(pushRows()));
  const sub1 = pushRows().find((r) => r.credential_id === dev1)?.endpoint;
  await pcOpen(pc); // the cookie is still in the profile
  check('pc: reopening re-uses the session (same device, one active row)', pcActive().length === 1 && pcActive()[0].device_id === dev1 && pcDevices().length === 1, JSON.stringify(pcDevices()));
  check('pc: the push subscription survives the reopen without asking again', pushRows().length === 1 && pushRows()[0].credential_id === dev1 && pushRows()[0].endpoint === sub1, JSON.stringify(pushRows()));
  await pc.send('Network.clearBrowserCookies');
  await pcOpen(pc); // a reopen that lost its cookie
  check('pc: a reopen without the cookie revokes the old PC session', pcActive().length === 1 && pcActive()[0].device_id !== dev1 && pcDevices().find((d) => d.device_id === dev1)?.status === 'revoked', JSON.stringify(pcDevices()));
  check('pc: the new session re-registers the existing browser subscription', await waitFor(() => pushRows().length === 1 && pushRows()[0].credential_id === pcActive()[0]?.device_id, 15000), JSON.stringify(pushRows()));
  // permission 'default': ask once, on the first gesture, and remember
  const pc2 = await launch('pc2'); phones.push(pc2);
  await pc2.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { window.__asks = 0; const o = Notification.requestPermission.bind(Notification); Notification.requestPermission = (...a) => { window.__asks++; sessionStorage.setItem('asks', String(+sessionStorage.getItem('asks') + 1)); return o(...a); }; })()` });
  await pc2.send('Browser.setPermission', { permission: { name: 'notifications' }, setting: 'prompt', origin: O }).catch(() => {});
  await pcOpen(pc2);
  const perm0 = await pc2.evalJs('Notification.permission');
  const asks0 = Number(await pc2.evalJs(`sessionStorage.getItem('asks') || 0`));
  check('pc: permission "default" is not asked on load (browsers need a gesture)', perm0 !== 'default' || asks0 === 0, `permission ${perm0}, asked ${asks0}`);
  if (perm0 === 'default') {
    await pc2.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 200, y: 400, button: 'left', clickCount: 1 });
    await pc2.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 200, y: 400, button: 'left', clickCount: 1 });
    await sleep(1500);
    const asks1 = Number(await pc2.evalJs(`sessionStorage.getItem('asks') || 0`));
    check('pc: the first gesture asks once', asks1 === 1, 'asked ' + asks1);
    await pcOpen(pc2);
    await pc2.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 200, y: 400, button: 'left', clickCount: 1 });
    await pc2.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 200, y: 400, button: 'left', clickCount: 1 });
    await sleep(1000);
    check('pc: the answer is remembered, so a later open does not ask again', Number(await pc2.evalJs(`sessionStorage.getItem('asks') || 0`)) === asks1);
  }

  // permission 'denied': short steps, no dead button
  const pc3 = await launch('pc3'); phones.push(pc3);
  await pc3.send('Browser.setPermission', { permission: { name: 'notifications' }, setting: 'denied', origin: O });
  await pcOpen(pc3);
  await pc3.goto(O + '/chat#/settings', 2500);
  check('pc: denied shows steps to unblock the site and no "turn on" button', Boolean(await pc3.until(`/izin situs|site permissions/i.test(document.body.innerText)`, 6000))
    && !(await pc3.evalJs(`[...document.querySelectorAll('button')].some(b => /aktifkan pemberitahuan/i.test(b.textContent))`)),
    await pc3.evalJs(`Notification.permission + ' | ' + location.href + ' | ' + document.body.innerText.slice(0, 300).replace(/\s+/g, ' ')`));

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

  for (const b of [kid, admin, ...phones]) {
    // A PC window that is reopened or revoked on purpose sees its old socket refused.
    const p = b.problems().filter((x) => !(b.name.startsWith('pc') && /WebSocket connection to/.test(x)));
    check(`${b.name}: no uncaught errors or CSP violations`, p.length === 0, p.slice(0, 3).join(' | '));
  }
  if (shots) { await kid.shot(join(shots, 'kid.png')); await admin.shot(join(shots, 'admin.png')); }
} catch (e) {
  check('the run finished', false, e.stack || String(e));
} finally {
  for (const b of [kid, admin, ...phones]) b.close();
  try { db.close(); } catch { /* closed */ }
  server.kill();
  if (!keep) setTimeout(() => { try { rmSync(work, { recursive: true, force: true }); } catch { /* locked */ } }, 1500);
}
console.log(results.join('\n'));
console.log(failed ? `\n${failed} FAILED` : '\nALL BROWSER CHECKS PASSED');
process.exitCode = failed ? 1 : 0;
