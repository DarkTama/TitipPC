// A fake home PC for the real-browser tests: it plays the PC end of the VPS tunnel.
// Node >= 22, no dependencies (global WebSocket). Test tooling only.
//
//   import { connectFakePC } from './fakepc.mjs';
//   const fake = await connectFakePC({
//     origin: 'https://localhost:8443',            // the pcserver origin (https/http)
//     pcId: 'pc1', secret: 'secret',               // a row of the pcs table, secret = the plain bearer token
//     children: [{ sid: 'S-ADIK', name: 'Adik' }], // sent in the hello; replaces the VPS children of this PC
//     handlers: { 'device.linked': async (args) => ({}) },        // VPS -> PC calls: op -> async (args) => result
//     pages: { '/admin': (req) => ({ status: 200, headers: {}, body: '<h1>x</h1>' }) }, // forwarded HTTP: path prefix -> reply
//   });
//   await fake.waitFor('device.linked', (a) => a.childSid === 'S-ADIK', 5000); // resolves with the recorded call
//   fake.calls                                    // [{op, args, at}] every VPS -> PC call, in order
//   fake.requests                                 // [{method, path, query, headers, identity, ...}] every forwarded request
//   await fake.rpc('fam.settings.set', {...});    // PC -> VPS call; resolves with the data, rejects with the error text
//   fake.close();                                 // no reconnect, by design
//
// Defaults: pages '/admin' answers a tiny HTML page with <h1 id="fake-admin">Fake PC dashboard</h1>,
// '/api/' answers 404 JSON, anything else 404 text. The longest matching prefix wins. A page value may be
// a string/Buffer body or a function; body may be a string or Buffer. Unknown ops answer
// {ok:false,error:"unsupported_op"} like the real PC (TunnelWorker.cs). Wire format: one JSON text frame
// per message, {"type":...,"v":1 on hello}; bodies are base64. Frames: hello/welcome, ping/pong,
// req/res, call/reply, queue/ack (queue frames are recorded in fake.queue and acked "applied").
import { Buffer } from 'node:buffer';

export const PROTOCOL_VERSION = 1;

export const DEFAULT_PAGES = {
  '/admin': () => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
    body: '<!doctype html><meta charset="utf-8"><title>Fake PC</title><h1 id="fake-admin">Fake PC dashboard</h1>' }),
  '/api/': () => ({ status: 404, headers: { 'content-type': 'application/json' }, body: '{"error":"not_found"}' }),
};

// ---- frame helpers (unit tested in tests/web/fakepc-frames.test.mjs) ----
export const encodeFrame = (obj) => JSON.stringify(obj);

/** Parses one text frame; returns null for anything that is not a JSON object with a string "type". */
export function decodeFrame(text) {
  let m;
  try { m = JSON.parse(text); } catch { return null; }
  return m && typeof m === 'object' && typeof m.type === 'string' ? m : null;
}

export const helloFrame = (children, appVersion = 'fakepc') =>
  ({ type: 'hello', v: PROTOCOL_VERSION, appVersion, children: (children || []).map((c) => ({ sid: c.sid, name: c.name })) });

export function resFrame(id, { status = 200, headers = {}, body = '' } = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8');
  return { type: 'res', id, status, headers, body: buf.toString('base64') };
}

export const replyOk = (id, data) => ({ type: 'reply', id, ok: true, data: data === undefined ? null : data });
export const replyErr = (id, error) => ({ type: 'reply', id, ok: false, error: String(error) });

/** A req frame with its body decoded: body is a Buffer, bodyText its utf-8 string. */
export function parseReq(m) {
  const body = Buffer.from(m.body || '', 'base64');
  return { ...m, headers: m.headers || {}, body, bodyText: body.toString('utf8') };
}

/** Picks the page handler of the longest matching prefix; "/admin" matches /admin and /admin/..., "/api/" matches below. */
export function pickPage(pages, path) {
  let best = null;
  for (const k of Object.keys(pages)) {
    const ok = k.endsWith('/') ? path.startsWith(k) : (path === k || path.startsWith(k + '/'));
    if (ok && (best === null || k.length > best.length)) best = k;
  }
  return best === null ? null : pages[best];
}

export async function connectFakePC({ origin, pcId = 'pc1', secret, children = [], handlers = {}, pages = {}, timeoutMs = 8000 } = {}) {
  if (!origin || !secret) throw new Error('connectFakePC needs origin and secret');
  const allPages = { ...DEFAULT_PAGES, ...pages };
  const url = origin.replace(/^http/, 'ws').replace(/\/$/, '') + '/tunnel';
  const ws = new WebSocket(url, { headers: { Authorization: 'Bearer ' + secret } }); // undici extension: custom headers
  const calls = [], requests = [], queue = [], waiters = [], pending = new Map();
  let seq = 0, closed = false, welcome = null, onWelcome;
  const welcomed = new Promise((res) => { onWelcome = res; });
  const send = (o) => { if (ws.readyState === 1) ws.send(encodeFrame(o)); };

  const notify = () => { for (const w of [...waiters]) w.check(); };

  async function onCall(m) {
    const rec = { op: m.op, args: m.args ?? null, at: Date.now() };
    calls.push(rec); notify();
    const h = handlers[m.op];
    if (!h) { send(replyErr(m.id, 'unsupported_op')); return; }
    try { send(replyOk(m.id, await h(m.args ?? null))); } catch (e) { send(replyErr(m.id, e?.message || e)); }
  }
  async function onReq(m) {
    const req = parseReq(m);
    requests.push(req); notify();
    const page = pickPage(allPages, req.path);
    let out = { status: 404, headers: { 'content-type': 'text/plain' }, body: 'not found' };
    if (page) {
      try { const r = typeof page === 'function' ? await page(req) : page; out = typeof r === 'string' || Buffer.isBuffer(r) ? { body: r } : r; }
      catch (e) { out = { status: 500, headers: { 'content-type': 'text/plain' }, body: String(e?.message || e) }; }
    }
    send(resFrame(m.id, out));
  }

  ws.addEventListener('message', (ev) => {
    const m = decodeFrame(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
    if (!m) return;
    switch (m.type) {
      case 'welcome': welcome = m; onWelcome(m); break;
      case 'pong': break;
      case 'call': onCall(m); break;
      case 'req': onReq(m); break;
      case 'queue': queue.push(m); notify(); send({ type: 'ack', seq: m.seq, result: 'applied' }); break;
      case 'reply': { const p = pending.get(m.id); if (p) { pending.delete(m.id); m.ok ? p.res(m.data) : p.rej(new Error(m.error || 'error')); } break; }
    }
  });
  ws.addEventListener('close', () => { closed = true; for (const p of pending.values()) p.rej(new Error('tunnel closed')); pending.clear(); notify(); });

  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('fake PC: tunnel did not open in time')), timeoutMs);
    ws.addEventListener('open', () => { clearTimeout(t); res(); }, { once: true });
    ws.addEventListener('error', (e) => { clearTimeout(t); rej(new Error('fake PC: tunnel connect failed: ' + (e.message || 'error'))); }, { once: true });
  });
  send(helloFrame(children));
  await Promise.race([welcomed, new Promise((_, rej) => setTimeout(() => rej(new Error('fake PC: no welcome')), timeoutMs))]);
  const pinger = setInterval(() => send({ type: 'ping' }), 15000);
  pinger.unref?.();

  const fake = {
    calls, requests, queue,
    get welcome() { return welcome; },
    get closed() { return closed; },
    /** Resolves with the first recorded call of op whose args satisfy predicate (already recorded counts). */
    waitFor(op, predicate = () => true, ms = 5000) {
      return new Promise((res, rej) => {
        const w = {
          check() { const c = calls.find((x) => x.op === op && predicate(x.args)); if (c) { done(); res(c); } },
        };
        const done = () => { clearTimeout(t); const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); };
        const t = setTimeout(() => { done(); rej(new Error(`fake PC: no "${op}" call within ${ms} ms (saw: ${calls.map((c) => c.op).join(',') || 'none'})`)); }, ms);
        waiters.push(w); w.check();
      });
    },
    /** PC -> VPS call. */
    rpc(op, args = {}, ms = 10000) {
      return new Promise((res, rej) => {
        if (closed) return rej(new Error('tunnel closed'));
        const id = 'f-' + (++seq) + '-' + Math.random().toString(36).slice(2, 8);
        const t = setTimeout(() => { pending.delete(id); rej(new Error(`fake PC: rpc "${op}" timed out`)); }, ms);
        pending.set(id, { res: (d) => { clearTimeout(t); res(d); }, rej: (e) => { clearTimeout(t); rej(e); } });
        send({ type: 'call', id, op, args });
      });
    },
    close() { clearInterval(pinger); try { ws.close(1000, 'bye'); } catch { /* already closed */ } },
  };
  return fake;
}
