// Real-browser check of the family app on the VPS server (pcserver), run before every hand-over:
//   node tests/browser/family-app.e2e.mjs [--keep] [--shots <dir>]
// It builds pcserver, starts it on a free port with a throw-away data folder, seeds an admin
// session, two children and a linked phone, and drives headless Edge/Chrome through what broke
// in the first field test of project 5: live messages, push opt-in, the settings deadlock,
// language, the two tabs, the chat switch and the phone link flow. A fake PC (fakepc.mjs) plays the PC
// end of the tunnel, so forwarded pages, PC online and VPS -> PC calls are covered. Exit 1 on any failure.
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
import { connectFakePC } from './fakepc.mjs';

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

// ---- fake PC (see fakepc.mjs): plays the PC end of the tunnel ----
const onlineNow = () => fetch(O + '/api/vps/online').then((r) => r.json()).then((j) => j.online, () => null);
const wasOnline = await onlineNow();
let fake = null;
try {
  fake = await connectFakePC({ origin: O, pcId: 'pc1', secret: 'secret', children: [{ sid: 'S-KAKAK', name: 'Kakak' }, { sid: 'S-ADIK', name: 'Adik' }],
    handlers: { 'chat.alert': async () => ({}) } }); // the real PC turns chat.alert into a popup; the fake only records it
} catch (e) { console.error('FAIL: fake PC did not connect: ' + e.message); server.kill(); process.exit(1); }

let failed = 0;
const results = [];
function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : '  -> ' + detail}`);
  if (!ok) failed++;
}
const tabs = (b) => b.evalJs(`JSON.stringify([...document.querySelectorAll('[role=tab]')].map(t => ({ label: t.textContent.trim(), on: t.getAttribute('aria-selected') === 'true' })))`).then(JSON.parse);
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

  await phoneB.goto('about:blank', 300); // its open app would see its socket refused below, which is expected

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

  fake.close();
  check('fake PC: the VPS notices the PC gone (offline)', await (async () => { for (let i = 0; i < 20; i++) { if ((await onlineNow()) === false) return true; await sleep(250); } return false; })());

  for (const b of [kid, admin, ...phones]) {
    const p = b.problems();
    check(`${b.name}: no uncaught errors or CSP violations`, p.length === 0, p.slice(0, 3).join(' | '));
  }
  if (shots) { await kid.shot(join(shots, 'kid.png')); await admin.shot(join(shots, 'admin.png')); }
} catch (e) {
  check('the run finished', false, e.stack || String(e));
} finally {
  for (const b of [kid, admin, ...phones]) b.close();
  try { db.close(); } catch { /* closed */ }
  try { fake.close(); } catch { /* closed */ }
  server.kill();
  if (!keep) setTimeout(() => { try { rmSync(work, { recursive: true, force: true }); } catch { /* locked */ } }, 1500);
}
console.log(results.join('\n'));
console.log(failed ? `\n${failed} FAILED` : '\nALL BROWSER CHECKS PASSED');
process.exitCode = failed ? 1 : 0;
