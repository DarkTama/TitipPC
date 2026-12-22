// A small Chrome DevTools Protocol driver for a headless Edge or Chrome. Test tooling only.
// All roles share one browser (a browser context each); see launch(). The debugging port is chosen by the
// browser (--remote-debugging-port=0) and read back from DevToolsActivePort.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, statSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CANDIDATES = [
  process.env.BROWSER_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/microsoft-edge',
].filter(Boolean);

// ---- lifecycle: every browser, server and folder a run starts is removed again ----
// Folders live under %TEMP%\pc-tests\<run-id>\ (the .NET tests use the same parent); runs older than 24 h are swept at start.
// Processes are killed by PID (with their children), never by image name.
export const runRoot = join(tmpdir(), 'pc-tests');
export const runDir = join(runRoot, 'b' + Date.now().toString(36) + '-' + process.pid);
const livePids = new Set();
export const startedPids = [];
let keepDirs = false;
export const keepFolders = (v = true) => { keepDirs = v; };

function sweepOld() {
  try {
    for (const d of readdirSync(runRoot)) {
      const p = join(runRoot, d);
      try { if (Date.now() - statSync(p).mtimeMs > 24 * 3600 * 1000) rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* locked: next time */ }
    }
  } catch { /* no root yet */ }
}
sweepOld();
mkdirSync(runDir, { recursive: true });

const closers = [];
/** Runs before the run folder is deleted: close what this process itself holds open in it (a database),
 *  or Windows keeps the file and the whole folder stays. */
export function onCleanup(fn) { closers.push(fn); }

export function makeDir(name) { return mkdtempSync(join(runDir, name + '-')); }

export function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(pid, 'SIGKILL');
  } catch { /* already gone */ }
}
export function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
export function trackProc(proc) { if (proc?.pid) { livePids.add(proc.pid); startedPids.push(proc.pid); } return proc; }
export function stopProc(proc) { if (proc?.pid) { killTree(proc.pid); livePids.delete(proc.pid); } }

/** Synchronous (it runs inside 'exit'): kill what is still running, then delete the run folder. Safe to call twice. */
export function cleanup() {
  for (const pid of [...livePids]) { killTree(pid); livePids.delete(pid); }
  for (const fn of closers.splice(0)) { try { fn(); } catch { /* closed already */ } }
  if (keepDirs) return;
  try { rmSync(runDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 }); } catch { /* reported by leftovers() */ }
}
/** What a finished run left behind: started PIDs still alive, and the run folder if it still exists. */
export function leftovers() {
  return { pids: startedPids.filter(pidAlive), dir: existsSync(runDir) ? runDir : null };
}
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, () => { cleanup(); process.exit(1); });
process.on('uncaughtException', (e) => { console.error(e); cleanup(); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error(e); cleanup(); process.exit(1); });

export function findBrowser() {
  return CANDIDATES.find((p) => existsSync(p)) || null;
}

// Flags that keep a test browser light: no GPU process, no extensions or component downloads.
const LIGHT = ['--disable-gpu', '--disable-extensions', '--disable-component-update', '--disable-sync',
  '--disable-features=Translate,OptimizationHints,MediaRouter', '--mute-audio'];

async function wsConnect(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }); });
  let id = 0;
  const wait = new Map();
  const events = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method) events.push(m);
  });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return { ws, send, events };
}

// Starts one headless browser with its own profile and returns its debugging port.
async function startBrowser(name) {
  const exe = findBrowser();
  if (!exe) throw new Error('no Edge or Chrome found (set BROWSER_PATH)');
  const dir = makeDir('edge-' + name);
  const proc = spawn(exe, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`,
    '--ignore-certificate-errors', '--no-first-run', '--no-default-browser-check', '--lang=id-ID',
    '--window-size=412,900', ...LIGHT, 'about:blank',
  ], { stdio: 'ignore' });
  trackProc(proc);
  let port = null;
  for (let i = 0; i < 150 && !port; i++) {
    const f = join(dir, 'DevToolsActivePort');
    if (existsSync(f)) port = readFileSync(f, 'utf8').split(/\r?\n/)[0].trim() || null;
    if (!port) await sleep(100);
  }
  if (!port) { stopProc(proc); throw new Error(name + ': the browser did not open a debugging port'); }
  let page = null;
  for (let i = 0; i < 100 && !page; i++) {
    try {
      page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page') || null;
    } catch { /* not up yet */ }
    if (!page) await sleep(100);
  }
  if (!page) { stopProc(proc); throw new Error(name + ': no page target'); }
  const browser = await wsConnect((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
  const userAgent = (await browser.send('Browser.getVersion')).result.userAgent;
  return { proc, dir, port, browser, userAgent, firstPage: page, firstTaken: false };
}

// One browser serves every role: each launch gets its own browser context (separate cookies and storage), so a run
// costs one Edge instead of one per role. A context is off-the-record, where push does not work, so a role that
// needs push passes { persistent: true }: the first one takes the shared browser's own profile, any later one gets a
// browser of its own.
let shared = null;

export async function launch(name, { lang = 'id-ID', mobile = true, persistent = false } = {}) {
  if (!shared) shared = await startBrowser('shared');
  let host = shared;
  let pageWsUrl;
  let ctxId = null;
  let own = false;
  if (persistent && !shared.firstTaken) {
    shared.firstTaken = true;
    pageWsUrl = shared.firstPage.webSocketDebuggerUrl;
  } else if (persistent) {
    host = await startBrowser(name);
    own = true;
    host.firstTaken = true;
    pageWsUrl = host.firstPage.webSocketDebuggerUrl;
  } else {
    ctxId = (await shared.browser.send('Target.createBrowserContext', { disposeOnDetach: false })).result.browserContextId;
    const targetId = (await shared.browser.send('Target.createTarget', { url: 'about:blank', browserContextId: ctxId })).result.targetId;
    pageWsUrl = `ws://127.0.0.1:${shared.port}/devtools/page/${targetId}`;
  }
  const conn = await wsConnect(pageWsUrl);
  const { ws, events } = conn;
  // Browser-wide calls made from a page (permissions) must name the page's context.
  const send = (method, params = {}) => conn.send(method, ctxId && method.startsWith('Browser.') ? { browserContextId: ctxId, ...params } : params);
  // The language this role's browser speaks: Accept-Language, navigator.languages and Intl.
  await send('Network.setUserAgentOverride', { userAgent: host.userAgent, acceptLanguage: lang });
  await send('Emulation.setLocaleOverride', { locale: lang });
  await send('Network.enable'); await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
  if (mobile) await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 900, deviceScaleFactor: 2, mobile: true });
  // A headless page can report itself hidden, and the app only polls while visible.
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(name + ': ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
    return r.result?.result?.value;
  };
  return {
    name, send, evalJs, events,
    cookie: (origin, cname, value) => send('Network.setCookie', { url: origin, name: cname, value, secure: true, httpOnly: true, path: '/', sameSite: 'Strict' }),
    async goto(url, ms = 2500) { await send('Page.navigate', { url }); await sleep(ms); },
    // Polls fn() (a page expression) until it returns truthy or the time is up; returns the last value.
    async until(expr, ms = 10000, step = 250) {
      let v;
      for (let t = 0; t < ms; t += step) {
        try { v = await evalJs(expr); } catch { v = undefined; }
        if (v) return v;
        await sleep(step);
      }
      return v;
    },
    mark() { return events.length; },
    since(mark, method) { return events.slice(mark).filter((e) => e.method === method); },
    // Uncaught exceptions and console/CSP errors, minus expected network refusals.
    problems(mark = 0) {
      return events.slice(mark).flatMap((e) => {
        if (e.method === 'Runtime.exceptionThrown') {
          const d = e.params.exceptionDetails;
          const msg = d.exception?.description || d.text || '';
          // Edge's own components message their extension pages; that is not the app.
          if (/Receiving end does not exist/.test(msg)) return [];
          return ['exception: ' + msg];
        }
        if (e.method === 'Log.entryAdded' && e.params.entry.level === 'error') {
          const txt = e.params.entry.text + ' ' + (e.params.entry.url || '');
          if (/Failed to load resource/.test(txt)) return []; // refusals the test provokes (403, 404, 429)
          return ['log: ' + txt];
        }
        return [];
      });
    },
    async shot(path) { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(path, Buffer.from(r.result.data, 'base64')); },
    close() {
      try { ws.close(); } catch { /* gone */ }
      if (ctxId) { shared?.browser.send('Target.disposeBrowserContext', { browserContextId: ctxId }).catch(() => {}); return; }
      if (!own) return; // the shared browser's own profile: stopped with the run
      stopProc(host.proc);
      try { host.browser.ws.close(); } catch { /* gone */ }
      if (!keepDirs) try { rmSync(host.dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 }); } catch { /* removed again at exit */ }
    },
  };
}
