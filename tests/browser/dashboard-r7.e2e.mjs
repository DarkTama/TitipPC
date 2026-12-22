// Round 7 dashboard check in a real browser: Pengaturan as tabs, Jadwal as a month calendar, the richer Aktivitas timeline.
//   node tests/browser/dashboard-r7.e2e.mjs [--shots <dir>]
// The real dashboard files (src/ParentalControl.Service/wwwroot) are served by a small local http server on 127.0.0.1 with
// canned /api/admin answers, so no Go server and no VPS are needed. Take the browser lock first (see CLAUDE.md).
// With --shots it also saves screenshots of the three pages at 360, 1366 and 1920 px, light and dark.
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, findBrowser, cleanup } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const www = join(root, 'src', 'ParentalControl.Service', 'wwwroot');
const args = process.argv.slice(2);
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
if (!findBrowser()) { console.error('FAIL: no Edge or Chrome found; set BROWSER_PATH'); process.exit(1); }

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ' :: ' + String(detail).slice(0, 300)}`);
  if (!ok) failures.push(name);
};

// ─ The canned PC ─
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayIso = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return iso(d); };
const today = dayIso(0);
const J = (o, status = 200) => ({ status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(o) });
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html', '.svg': 'image/svg+xml' };
const days = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, dayName: '', isCustom: d === 0 || d === 6, dailyMinutes: d === 0 || d === 6 ? 180 : 90, scheduleStart: d === 0 || d === 6 ? '08:00' : '15:00', scheduleEnd: '20:00' }));
// Exceptions: a holiday of five days from the 9th (crosses a week break whatever the weekday), a lone day, and a past one.
const monthStart = new Date(); monthStart.setDate(1);
const monthIso = (day) => { const d = new Date(monthStart); d.setDate(day); return iso(d); };
const holiday = { dailyMinutes: 300, scheduleStart: '07:00', scheduleEnd: '21:00' };
const exceptionList = [
  { id: 1, date: monthIso(2), dailyMinutes: 30, scheduleStart: '16:00', scheduleEnd: '17:00' },
  ...[9, 10, 11, 12, 13].map((day, i) => ({ id: 10 + i, date: monthIso(day), ...holiday })),
  { id: 30, date: monthIso(27), dailyMinutes: 60, scheduleStart: '15:00', scheduleEnd: '16:00' }
];
const apiSeen = [];
const part = (key, minutes, label = key) => ({ key, label, minutes });
const breakdownFor = (user) => (user === 'Kakak'
  ? [{ hour: 9, parts: [part('brave', 19, 'Brave'), part('discord', 6, 'Discord')] },
    { hour: 14, parts: [part('discord', 20, 'Discord')] },
    { hour: 16, parts: [part('minecraft', 30, 'Minecraft'), part('roblox', 10, 'Roblox'), part('chrome', 8, 'Chrome'), part('word', 4, 'Word'), part('notepad', 3, 'Notepad'), part('calc', 2, 'Kalkulator'), part('paint', 1, 'Paint')] },
    { hour: 21, parts: [part('discord', 12, 'Discord')] }]
  : [{ hour: 9, parts: [part('u1', 26, 'Kakak'), part('u2', 15, 'Adik')] }, { hour: 14, parts: [part('u1', 20, 'Kakak')] }, { hour: 16, parts: [part('u1', 35, 'Kakak'), part('u2', 20, 'Adik')] }]);
const handle = (url) => {
  const path = url.pathname;
  apiSeen.push(path + url.search);
  if (path === '/api/admin/dashboard') {
    const user = url.searchParams.get('user') || 'all';
    const week = url.searchParams.get('range') === 'week';
    return J({
      children: [
        { userId: 1, sid: 'S-KAKAK', username: 'Kakak', hasLimit: true, remainingMinutes: 12, usedMinutes: 78, totalAllowed: 90, windowStart: '15:00', windowEnd: '20:00', session: null, lastSeen: null },
        { userId: 2, sid: 'S-ADIK', username: 'Adik', hasLimit: true, remainingMinutes: 60, usedMinutes: 30, totalAllowed: 90, windowStart: '15:00', windowEnd: '20:00', session: null, lastSeen: null }],
      requests: [], sessions: [], events: [], turn: null, turns: [], vpsOutage: null,
      totalMinutes: week ? 300 : 120, hourlyTimeline: new Array(24).fill(0), hourlyBreakdown: week ? breakdownFor(user).map((h) => ({ ...h, parts: h.parts.map((p) => ({ ...p, minutes: p.minutes * 3 })) })) : breakdownFor(user),
      appUsage: [{ userId: 1, username: 'Kakak', processName: 'minecraft', displayName: 'Minecraft', windowTitle: '', minutes: 30, percentage: 50 }]
    });
  }
  if (path === '/api/admin/settings') {
    return J({
      telegramNotifySignIn: true, telegramNotifySignOut: false, telegramNotifyAdminLogon: false, telegramConfigured: true,
      alertIntervals: '15,5,1', maxDailyRequests: 3, turnWrapUpMinutes: 10, promptResponsePresets: 'Oke, segera logout', languagePreset: 'id',
      linkChildren: [{ sid: 'S-KAKAK', username: 'Kakak', mode: 'required' }], linkModes: { 'S-KAKAK': 'required' }, linkFreeMinutes: 15,
      linkCoverIdleMinutes: 3, chatEnabled: true, language: 'id', adminName: 'Bunda Rina', dayoffTemplate: { minutes: 480, start: '07:00', end: '22:00' },
      vpsAlertMinutes: 5, viaVps: false, messages: {}, messageDefaults: {}
    });
  }
  if (path === '/api/admin/schedule') {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    if ((from && !to) || (to && !from)) return J({ error: 'range' }, 400);
    const base = { userId: Number(url.searchParams.get('userId')), username: 'Kakak', hasLimit: true, baseDailyMinutes: 90, baseScheduleStart: '15:00', baseScheduleEnd: '20:00', days };
    return J({
      ...base,
      upcomingExceptions: exceptionList.filter((e) => e.date >= today),
      exceptions: from ? exceptionList.filter((e) => e.date >= from && e.date <= to) : null
    });
  }
  if (path === '/api/admin/session-lane') {
    const date = url.searchParams.get('date') || today;
    const user = url.searchParams.get('user') || 'all';
    const crossing = date !== today; // a past day: Kakak's session started the day before and ends in the morning
    const kakak = {
      userId: 1, username: 'Kakak', carry: crossing ? 'login' : 'logout', carryLock: null,
      events: crossing
        ? [{ time: '01:30:00', kind: 'logout' }, { time: '09:46:00', kind: 'login' }, { time: '09:53:00', kind: 'logout' }]
        : [{ time: '00:05:00', kind: 'login' }, { time: '00:12:00', kind: 'session_locked' }, { time: '00:20:00', kind: 'session_unlocked' }]
    };
    const adik = { userId: 2, username: 'Adik', carry: null, carryLock: null, events: [] };
    const d = new Date();
    return J({ date, now: `${iso(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`, children: user === 'Kakak' ? [kakak] : [kakak, adik] });
  }
  if (path === '/api/admin/vps/status') return J({ enabled: false, connected: false });
  if (path.startsWith('/api/admin/devices')) return J({ devices: [] });
  if (path === '/api/admin/apps') return J({ apps: [] });
  if (path === '/api/admin/events') return J({ date: today, total: 0, events: [] });
  if (path === '/api/admin/passkeys') return J([]);
  if (path.startsWith('/api/')) return J({});
  return null;
};
const server = createServer((rq, rs) => {
  const url = new URL(rq.url, 'http://127.0.0.1');
  let p = url.pathname;
  let out = null;
  if (p === '/admin') p = '/admin/dash';
  if (p.startsWith('/assets/')) {
    const f = normalize(join(www, decodeURIComponent(p.slice(8))));
    if (f.startsWith(www) && existsSync(f) && statSync(f).isFile()) out = { status: 200, headers: { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }, body: readFileSync(f) };
  } else if (p === '/admin/dash') {
    out = { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: readFileSync(join(www, 'admin', 'index.html'), 'utf8').split('__APP_VERSION__').join('r7') };
  } else {
    out = handle(url);
  }
  out = out || { status: 404, headers: {}, body: 'not found' };
  rs.writeHead(out.status, out.headers);
  rs.end(out.body);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}/admin/dash`;

// ─ The browser ─
const b = await launch('r7', { lang: 'id-ID', mobile: false });
const mark = b.mark();
const view = (w, h = 900, mobile = false) => b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
const theme = (mode) => b.evalJs(`(() => { localStorage.setItem('pc.theme', ${JSON.stringify(mode)}); document.documentElement.dataset.theme = ${JSON.stringify(mode)}; return 1; })()`);
// A full load each time (about:blank first), so an unsaved-changes question of the page left behind cannot get in the way.
const open = async (hash, wait = 1500) => { await b.goto('about:blank', 150); await b.goto(BASE + hash, wait); };
const jsText = (expr) => b.evalJs(expr);
const noSideScroll = () => b.evalJs('document.documentElement.scrollWidth <= window.innerWidth + 1');
const rectOf = (selector) => b.evalJs(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, b: r.bottom, r: r.right }; })()`);
const click = async (selector) => {
  await b.evalJs(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'center', inline: 'nearest' })`);
  await sleep(120);
  const r = await rectOf(selector);
  if (!r) throw new Error('no ' + selector);
  const x = r.x + r.w / 2; const y = r.y + r.h / 2;
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  await sleep(300);
};
const hover = async (selector) => {
  const r = await rectOf(selector);
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x + r.w / 2, y: r.y + r.h / 2 });
  await sleep(250);
};
const key = async (k) => {
  await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k });
  await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k });
  await sleep(300);
};
const shoot = async (name, vp) => {
  if (!shots) return;
  await sleep(300);
  const m = await b.send('Page.getLayoutMetrics');
  const cs = m.result.cssContentSize || m.result.contentSize;
  const r = await b.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: vp, height: Math.min(Math.ceil(cs.height), 2400), scale: 1 }, captureBeyondViewport: true });
  writeFileSync(join(shots, `${name}.png`), Buffer.from(r.result.data, 'base64'));
};

const TABS = ['umum', 'waktu', 'hp-chat', 'jam-tenang', 'pin', 'riwayat', 'telegram', 'keamanan'];
const visiblePanels = () => b.evalJs(`[...document.querySelectorAll('[role=tabpanel]')].filter(p => !p.hidden).map(p => p.dataset.group)`);
const selectedTab = () => b.evalJs(`[...document.querySelectorAll('[role=tab]')].filter(t => t.getAttribute('aria-selected') === 'true').map(t => t.dataset.tab)`);

try {
  // ════ Pengaturan ════
  await b.goto(BASE + '#/', 800); // a document first, so localStorage is reachable
  await view(1366, 900);
  await theme('light');
  await open('#/pengaturan', 2500);
  const facts = await b.evalJs(`({
    tabs: [...document.querySelectorAll('[role=tablist] [role=tab]')].map(t => ({ id: t.dataset.tab, ctl: t.getAttribute('aria-controls'), sel: t.getAttribute('aria-selected'), h: t.getBoundingClientRect().height })),
    list: document.querySelector('[role=tablist]')?.getAttribute('aria-label') || '',
    old: document.querySelectorAll('.group-toggle, .settings-block, .group-summary, [aria-expanded], .settings-pills').length
  })`);
  check('Pengaturan: a tablist of 8 tabs with aria-controls, the first selected', facts.tabs.length === 8 && facts.tabs.every((t) => t.ctl === `set-panel-${t.id}`) && facts.tabs[0].sel === 'true' && facts.tabs.slice(1).every((t) => t.sel === 'false') && facts.list, JSON.stringify(facts));
  check('Pengaturan: the tab ids are the stable ids', JSON.stringify(facts.tabs.map((t) => t.id)) === JSON.stringify(TABS));
  check('Pengaturan: no group cards, collapsibles or summaries', facts.old === 0, facts.old);
  check('Pengaturan: tabs are 44 px tall', facts.tabs.every((t) => t.h >= 44), JSON.stringify(facts.tabs.map((t) => t.h)));
  check('Pengaturan: #/pengaturan alone shows only the first tab', JSON.stringify(await visiblePanels()) === '["umum"]', JSON.stringify(await visiblePanels()));
  await shoot('pengaturan-1366-light', 1366);

  for (const id of TABS.slice(1)) {
    await click(`[role=tab][data-tab="${id}"]`);
    const panels = await visiblePanels();
    const hash = await b.evalJs('location.hash');
    const content = await b.evalJs(`(() => { const p = document.getElementById('set-panel-${id}'); return p.textContent.trim().length; })()`);
    check(`Pengaturan: clicking "${id}" shows only that group, in the address`, JSON.stringify(panels) === JSON.stringify([id]) && hash === `#/pengaturan/${id}` && content > 20, JSON.stringify({ panels, hash, content }));
  }
  const tabsAfter = await b.evalJs(`document.querySelectorAll('[role=tab][aria-selected=true]').length`);
  check('Pengaturan: exactly one tab is selected', tabsAfter === 1);

  await open('#/pengaturan/telegram', 2500);
  check('Pengaturan: reload keeps the tab (telegram)', JSON.stringify(await visiblePanels()) === '["telegram"]' && JSON.stringify(await selectedTab()) === '["telegram"]');
  await b.evalJs('history.back()'); await sleep(400);

  await open('#/pengaturan/hp-chat/perangkat', 2500);
  const deep = await b.evalJs(`(() => { const n = document.querySelector('[data-section="devices"]'); const r = n?.getBoundingClientRect(); return { panels: [...document.querySelectorAll('[role=tabpanel]')].filter(p => !p.hidden).map(p => p.dataset.group), top: r?.top, vh: innerHeight, focus: document.activeElement?.tagName }; })()`);
  check('Pengaturan: a deep link opens the right tab and scrolls to the right section', JSON.stringify(deep.panels) === '["hp-chat"]' && deep.top !== undefined && deep.top >= 0 && deep.top < deep.vh, JSON.stringify(deep));

  // keys and history
  await open('#/pengaturan', 2000);
  await b.evalJs(`document.querySelector('[role=tab][data-tab="umum"]').focus()`);
  await key('ArrowRight');
  check('Pengaturan: ArrowRight moves to the next tab', JSON.stringify(await selectedTab()) === '["waktu"]' && (await b.evalJs('document.activeElement.dataset.tab')) === 'waktu');
  await key('End');
  check('Pengaturan: End goes to the last tab', JSON.stringify(await selectedTab()) === '["keamanan"]');
  await key('ArrowRight');
  check('Pengaturan: ArrowRight wraps to the first', JSON.stringify(await selectedTab()) === '["umum"]');
  await key('Home');
  await click('[role=tab][data-tab="pin"]');
  await b.evalJs('history.back()'); await sleep(500);
  check('Pengaturan: back returns to the tab before', JSON.stringify(await selectedTab()) === '["umum"]', JSON.stringify(await selectedTab()));
  await b.evalJs('history.forward()'); await sleep(500);
  check('Pengaturan: forward returns to the next tab', JSON.stringify(await selectedTab()) === '["pin"]');

  // typed text survives a tab switch (no remount)
  await open('#/pengaturan/waktu', 2500);
  await b.evalJs(`(() => { const i = document.getElementById('set-intervals'); i.value = '30,10'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click('[role=tab][data-tab="umum"]');
  await click('[role=tab][data-tab="waktu"]');
  check('Pengaturan: text typed in a tab is still there when the tab is selected again', (await b.evalJs(`document.getElementById('set-intervals').value`)) === '30,10');

  // phone width
  await view(360, 780, true);
  await open('#/pengaturan', 2500);
  const phone = await b.evalJs(`(() => { const l = document.querySelector('[role=tablist]'); return { scroll: l.scrollWidth, client: l.clientWidth, rows: new Set([...l.children].map(t => Math.round(t.getBoundingClientRect().top))).size, side: document.documentElement.scrollWidth <= innerWidth + 1 }; })()`);
  check('Pengaturan 360 px: the tab bar scrolls sideways in one row', phone.scroll > phone.client && phone.rows === 1 && phone.side, JSON.stringify(phone));
  await b.evalJs(`document.querySelector('[role=tab][data-tab="keamanan"]').click()`); await sleep(900);
  const inView = await b.evalJs(`(() => { const l = document.querySelector('[role=tablist]').getBoundingClientRect(); const t = document.querySelector('[role=tab][aria-selected=true]').getBoundingClientRect(); return t.left >= l.left - 1 && t.right <= l.right + 1; })()`);
  check('Pengaturan 360 px: the selected tab scrolls into view', inView);
  await shoot('pengaturan-360-light', 360);
  for (const [vp, h] of [[360, 780], [1366, 900], [1920, 1000]]) {
    for (const mode of ['light', 'dark']) {
      if (vp === 360 && mode === 'light') continue;
      if (vp === 1366 && mode === 'light') continue;
      await view(vp, h, vp === 360); await theme(mode); await open('#/pengaturan/hp-chat', 2000);
      await shoot(`pengaturan-${vp}-${mode}`, vp);
    }
  }
  await view(1920, 1000); await theme('light'); await open('#/pengaturan/hp-chat', 2000); await shoot('pengaturan-1920-light', 1920);
  await view(360, 780, true); await theme('light'); await open('#/pengaturan/hp-chat', 2000);

  // ════ Jadwal ════
  await view(1366, 900);
  await theme('light');
  await open('#/jadwal', 2500);
  const grid = await b.evalJs(`(() => ({
    cells: document.querySelectorAll('.cal-cell').length,
    weekdays: [...document.querySelectorAll('.cal-weekdays span')].map(s => s.textContent),
    title: document.querySelector('.cal-title')?.textContent,
    rows: document.querySelectorAll('.cal-week').length,
    firstMonday: new Date(document.querySelector('.cal-cell').dataset.key + 'T00:00:00').getDay(),
    primary: document.querySelectorAll('#view .btn-primary').length,
    rule: document.querySelector('.cal-cell.is-today .cal-min')?.textContent,
    win: document.querySelector('.cal-cell.is-today .cal-win')?.textContent,
    old: document.querySelectorAll('.sched-pager, .sched-date, .sched-cols, .sched-side').length
  }))()`);
  check('Jadwal: a month grid, 7 columns, Monday first', grid.cells >= 28 && grid.cells % 7 === 0 && grid.cells === grid.rows * 7 && grid.weekdays.length === 7 && /^sen/i.test(grid.weekdays[0]) && grid.firstMonday === 1, JSON.stringify(grid));
  check('Jadwal: the month title is shown', /20\d\d/.test(grid.title || ''), grid.title);
  check('Jadwal: a cell shows the minutes and the window ("08–17" style)', /\d+ mnt/.test(grid.rule || '') && /^\d\d–\d\d/.test(grid.win || ''), JSON.stringify({ r: grid.rule, w: grid.win }));
  check('Jadwal: one primary (gold) button in the view', grid.primary === 1, grid.primary);
  check('Jadwal: the old week list, pager and second column are gone', grid.old === 0, grid.old);
  const order = await b.evalJs(`(() => { const c = document.querySelector('.cal').getBoundingClientRect(); const o = document.querySelector('.sched-overview').getBoundingClientRect(); const q = document.querySelector('.sched-quick').getBoundingClientRect(); return { quickAbove: q.bottom <= c.top + 1, weekBelow: o.top >= c.bottom - 1, sameCol: Math.abs(o.left - c.left) < 2 }; })()`);
  check('Jadwal: quick actions above the calendar, "Minggu standar" below it (no second column)', order.quickAbove && order.weekBelow && order.sameCol, JSON.stringify(order));
  const marks = await b.evalJs(`(() => ({
    exceptions: document.querySelectorAll('.cal-cell.is-exception').length,
    band: [...document.querySelectorAll('.cal-cell.is-band')].map(c => c.dataset.key),
    bandStarts: document.querySelectorAll('.cal-cell.band-start').length,
    today: document.querySelectorAll('.cal-cell.is-today').length,
    pastDimmed: document.querySelectorAll('.cal-cell.is-past').length,
    out: document.querySelectorAll('.cal-cell.is-out').length
  }))()`);
  check('Jadwal: exceptions are marked, one band of 5 days, today has a ring, past days and other-month days are marked',
    marks.exceptions >= 6 && marks.band.length === 5 && marks.bandStarts >= 1 && marks.today === 1 && marks.pastDimmed >= 1, JSON.stringify(marks));
  await shoot('jadwal-1366-light', 1366);

  // a click on a date opens the same sheet as a row of the old list
  await b.evalJs(`document.querySelector('.cal-cell:not(.is-past):not(.is-exception)').click()`); await sleep(500);
  const sheet = await b.evalJs(`(() => { const s = document.querySelector('dialog.sheet'); return { open: !!s, title: s?.querySelector('.sheet-title')?.textContent, save: !!s?.querySelector('button[type=submit]') }; })()`);
  check('Jadwal: clicking a date opens the exception sheet for that date', sheet.open && sheet.save, JSON.stringify(sheet));
  await b.evalJs(`document.querySelector('dialog.sheet')?.close()`); await sleep(300);
  // a past date can be looked at, not edited
  await b.evalJs(`document.querySelector('.cal-cell.is-past:not(.is-out)')?.click()`); await sleep(500);
  const past = await b.evalJs(`(() => { const s = document.querySelector('dialog.sheet'); return { open: !!s, save: !!s?.querySelector('button[type=submit]') }; })()`);
  check('Jadwal: a past date opens a read-only view (no Save)', past.open && !past.save, JSON.stringify(past));
  await b.evalJs(`document.querySelector('dialog.sheet')?.close()`); await sleep(300);

  // month navigation
  const t0 = await b.evalJs(`document.querySelector('.cal-title').textContent`);
  await click('[data-key="next-month"]'); await sleep(600);
  const t1 = await b.evalJs(`document.querySelector('.cal-title').textContent`);
  const ranged = apiSeen.some((p) => /\/api\/admin\/schedule\?.*from=\d{4}-\d\d-\d\d&to=\d{4}-\d\d-\d\d/.test(p));
  await click('[data-key="this-month"]'); await sleep(600);
  const t2 = await b.evalJs(`document.querySelector('.cal-title').textContent`);
  check('Jadwal: next month, then "Hari ini" back; the grid asks the schedule for its date range', t1 !== t0 && t2 === t0 && ranged, JSON.stringify({ t0, t1, t2, ranged }));
  await shoot('jadwal-1366-light-month', 1366);

  // phone
  await view(360, 780, true);
  await open('#/jadwal', 2500);
  const ph = await b.evalJs(`(() => ({
    side: document.documentElement.scrollWidth <= innerWidth + 1,
    ruleHidden: getComputedStyle(document.querySelector('.cal-rule')).display === 'none',
    dots: document.querySelectorAll('.cal-dot').length,
    detailShown: getComputedStyle(document.querySelector('.cal-detail')).display !== 'none',
    cellH: document.querySelector('.cal-cell').getBoundingClientRect().height
  }))()`);
  check('Jadwal 360 px: no horizontal scroll; cells show the date and a dot only', ph.side && ph.ruleHidden && ph.dots >= 1 && ph.detailShown && ph.cellH >= 44, JSON.stringify(ph));
  const target = await b.evalJs(`document.querySelector('.cal-cell.is-exception:not(.is-past)')?.dataset.key`);
  if (target) {
    await click(`.cal-cell[data-key="${target}"]`);
    const tap = await b.evalJs(`(() => ({ sheet: !!document.querySelector('dialog.sheet'), detail: document.querySelector('.cal-detail')?.textContent || '', edit: !!document.querySelector('.cal-detail button') }))()`);
    check('Jadwal 360 px: tapping a date selects it and shows its details with an edit button (no sheet yet)', !tap.sheet && /\d+ mnt/.test(tap.detail) && tap.edit, JSON.stringify(tap));
    await click('.cal-detail button');
    check('Jadwal 360 px: the edit button opens the sheet', await b.evalJs(`!!document.querySelector('dialog.sheet')`));
    await b.evalJs(`document.querySelector('dialog.sheet')?.close()`);
  } else check('Jadwal 360 px: an exception cell exists to tap', false);
  await shoot('jadwal-360-light', 360);
  await theme('dark'); await shoot('jadwal-360-dark', 360);
  for (const [vp, h] of [[1366, 900], [1920, 1000]]) {
    for (const mode of ['light', 'dark']) {
      if (vp === 1366 && mode === 'light') continue;
      await view(vp, h); await theme(mode); await open('#/jadwal', 2200); await shoot(`jadwal-${vp}-${mode}`, vp);
    }
  }

  // ════ Aktivitas ════
  await view(1366, 900);
  await theme('light');
  await open('#/aktivitas', 3000);
  const act = await b.evalJs(`(() => ({
    cols: document.querySelectorAll('.tl-col').length,
    labelled: [...document.querySelectorAll('.tl-col')].every(c => (c.getAttribute('aria-label') || '').includes('·')),
    segs: document.querySelectorAll('.tl-seg').length,
    yl: [...document.querySelectorAll('.tl-ylabel')].map(s => s.textContent),
    legend: [...document.querySelectorAll('.tl-key')].map(s => s.textContent),
    lanes: document.querySelectorAll('.tl-lane').length,
    shade: document.querySelectorAll('.tl-shade').length,
    now: document.querySelectorAll('.tl-now').length,
    desc: !!document.getElementById(document.querySelector('.tl')?.getAttribute('aria-describedby') || 'x')?.textContent
  }))()`);
  check('Aktivitas: 24 focusable bars, each with an aria-label, stacked in segments', act.cols === 24 && act.labelled && act.segs >= 4, JSON.stringify({ c: act.cols, l: act.labelled, s: act.segs }));
  check('Aktivitas: one day: the Y axis runs 0-60 with 15/30/45/60', JSON.stringify(act.yl) === JSON.stringify(['0', '15', '30', '45', '60']), JSON.stringify(act.yl));
  check('Aktivitas: "All": one legend entry per child; a lane per child; no schedule shading', act.legend.some((x) => x.startsWith('Kakak')) && act.legend.some((x) => x.startsWith('Adik')) && act.lanes === 2 && act.shade === 0, JSON.stringify(act));
  check('Aktivitas: the "now" line is on today', act.now === 1, act.now);
  check('Aktivitas: the chart has a text alternative', act.desc);
  const hour9 = await b.evalJs(`document.querySelector('.tl-col[data-hour="9"]').getAttribute('aria-label')`);
  check('Aktivitas: the aria-label reads "09.00–10.00 · 41 mnt · Kakak 26, Adik 15"', /^09[.:]00–10[.:]00 · 41 mnt · Kakak 26, Adik 15$/.test(hour9), hour9);
  await hover('.tl-col[data-hour="9"]');
  const tip = await b.evalJs(`(() => { const t = document.querySelector('.tl-tip'); return { shown: !t.hidden, text: t.textContent }; })()`);
  check('Aktivitas: hovering a bar shows the tooltip with the same text', tip.shown && tip.text === hour9, JSON.stringify(tip));
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 }); await sleep(250);
  await b.evalJs(`document.querySelector('.tl-col[data-hour="14"]').focus()`); await sleep(250);
  check('Aktivitas: keyboard focus on a bar shows the tooltip', await b.evalJs(`(() => { const t = document.querySelector('.tl-tip'); return !t.hidden && /Kakak 20/.test(t.textContent); })()`));
  await b.evalJs(`document.activeElement.blur()`);
  const span = await b.evalJs(`document.querySelector('.tl-span')?.getAttribute('aria-label')`);
  check('Aktivitas: a session span has an aria-label ("masuk … · … · mnt")', /Kakak: masuk .* · .* · \d+ mnt/.test(span || ''), span);
  await shoot('aktivitas-1366-light', 1366);

  await click('.act-row .chip[title="Kakak"]'); await sleep(1500);
  const one = await b.evalJs(`(() => ({
    legend: [...document.querySelectorAll('.tl-key')].map(s => s.textContent),
    lanes: document.querySelectorAll('.tl-lane').length,
    shade: (() => { const s = document.querySelector('.tl-shade'); const p = document.querySelector('.tl-plot'); if (!s) return null; const a = s.getBoundingClientRect(), r = p.getBoundingClientRect(); return { left: (a.left - r.left) / r.width * 24, width: a.width / r.width * 24 }; })(),
    other: [...document.querySelectorAll('.tl-key')].some(s => s.textContent.startsWith('Lainnya')),
    apps: document.querySelectorAll('.tl-key .tl-sw[class*="viz-"]').length
  }))()`);
  check('Aktivitas: one child: parts are apps, the top 5 plus "Lainnya"', one.other && one.apps === 6 && one.legend.some((x) => x.startsWith('Minecraft')), JSON.stringify(one.legend));
  check('Aktivitas: one child, one day: the allowed hours (15–20) are shaded behind the bars', one.shade && Math.abs(one.shade.left - 15) < 0.2 && Math.abs(one.shade.width - 5) < 0.2, JSON.stringify(one.shade));
  check('Aktivitas: one child: one lane', one.lanes === 1, one.lanes);
  const seg = await b.evalJs(`document.querySelector('.tl-col[data-hour="16"]').getAttribute('aria-label')`);
  check('Aktivitas: the tooltip text lists the parts of the hour', /^16[.:]00–17[.:]00 · 58 mnt · Minecraft 30, Roblox 10, Chrome 8/.test(seg) && /Lainnya 10$/.test(seg), seg);
  await shoot('aktivitas-1366-light-one', 1366);

  await open('#/aktivitas', 2500);
  await click('.act-row .chip[title="Kakak"]'); await sleep(800);
  const presets = await b.evalJs(`[...document.querySelectorAll('.act-row')][1] ? [...[...document.querySelectorAll('.act-row')][1].children].map(c => c.textContent) : []`);
  await b.evalJs(`[...document.querySelectorAll('.act-row')][1].children[1].click()`); await sleep(1800); // yesterday
  const yday = await b.evalJs(`(() => ({ now: document.querySelectorAll('.tl-now').length, spans: [...document.querySelectorAll('.tl-span')].map(s => s.getAttribute('aria-label')), first: document.querySelector('.tl-span') && (document.querySelector('.tl-span').getBoundingClientRect().left - document.querySelector('.tl-track').getBoundingClientRect().left) }))()`);
  check('Aktivitas: a past day has no "now" line; a session from the day before starts at 00:00 and says so', yday.now === 0 && yday.spans.length === 2 && /sebelum 00[.:]00/.test(yday.spans[0]) && Math.abs(yday.first) < 1, JSON.stringify({ presets, yday }));
  check('Aktivitas: a span reads "masuk 09.46 · keluar 09.53 · 7 mnt"', yday.spans.some((s) => /masuk 09[.:]46 · keluar 09[.:]53 · 7 mnt/.test(s)), JSON.stringify(yday.spans));

  await b.evalJs(`[...document.querySelectorAll('.act-row')][1].children[2].click()`); await sleep(1800); // week
  const week = await b.evalJs(`(() => ({ lanes: document.querySelectorAll('.tl-lane').length, shade: document.querySelectorAll('.tl-shade').length, now: document.querySelectorAll('.tl-now').length, note: document.querySelector('.tl-note')?.textContent || '', yl: [...document.querySelectorAll('.tl-ylabel')].map(s => Number(s.textContent)) }))()`);
  check('Aktivitas: several days: no lane, no shading, no now line; the legend says why; the axis scales to the maximum', week.lanes === 0 && week.shade === 0 && week.now === 0 && week.note.length > 10 && Math.max(...week.yl) >= 90, JSON.stringify(week));
  await shoot('aktivitas-1366-light-week', 1366);

  // phone
  await view(360, 780, true);
  await open('#/aktivitas', 3000);
  const phoneAct = await b.evalJs(`(() => ({ side: document.documentElement.scrollWidth <= innerWidth + 1, x: [...document.querySelectorAll('.tl-x span')].map(s => s.textContent), xFit: [...document.querySelectorAll('.tl-x span')].every(s => s.getBoundingClientRect().right <= innerWidth && s.getBoundingClientRect().left >= 0), plot: document.querySelector('.tl-plot').getBoundingClientRect().width }))()`);
  check('Aktivitas 360 px: no horizontal scroll; hour labels every 3 hours fit', phoneAct.side && phoneAct.x.length === 8 && phoneAct.xFit, JSON.stringify(phoneAct));
  await b.evalJs(`document.querySelector('.tl-col[data-hour="9"]').click()`); await sleep(300);
  check('Aktivitas 360 px: tapping a bar shows the tooltip inside the screen', await b.evalJs(`(() => { const t = document.querySelector('.tl-tip'); const r = t.getBoundingClientRect(); return !t.hidden && r.left >= 0 && r.right <= innerWidth; })()`));
  await shoot('aktivitas-360-light', 360);
  await theme('dark'); await shoot('aktivitas-360-dark', 360);
  for (const [vp, h] of [[1366, 900], [1920, 1000]]) {
    for (const mode of ['light', 'dark']) {
      if (vp === 1366 && mode === 'light') continue;
      await view(vp, h); await theme(mode); await open('#/aktivitas', 2600); await shoot(`aktivitas-${vp}-${mode}`, vp);
    }
  }

  // reduced motion: the tooltip fade is switched off
  await view(1366, 900); await theme('light');
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await open('#/aktivitas', 2500);
  await hover('.tl-col[data-hour="9"]');
  check('Reduced motion: the tooltip has no animation', (await b.evalJs(`getComputedStyle(document.querySelector('.tl-tip')).animationName`)) === 'none');
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

  const problems = b.problems(mark);
  check('No console errors or exceptions in any page', problems.length === 0, problems.join(' | '));
} catch (e) {
  check('The run finished without a script error', false, e.stack || e.message);
  try { console.log('PROBLEMS', b.problems(mark).join(' | ')); console.log('VIEW', (await b.evalJs(`document.getElementById('view').innerText.slice(0, 600)`))); } catch { /* page gone */ }
} finally {
  b.close();
  server.close();
  cleanup();
}
if (process.env.R7_DEBUG) console.log('API', [...new Set(apiSeen.filter((p) => /lane|schedule/.test(p)))].slice(0, 12));
console.log(failures.length ? `\n${failures.length} FAILED: ${failures.join('; ')}` : '\nALL CHECKS PASSED');
process.exit(failures.length ? 1 : 0);
