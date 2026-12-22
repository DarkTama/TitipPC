// Family layer entry point. The chat shell (chat/ui/assets/js/app.js) imports this
// module dynamically and calls init(ctx) with its kindCtx before any view draws.
// Here the family screens from screens.js are plugged into the shell's registry:
// card and system renderers, the PC online state from socket frames,
// the bottom tab "Waktu" (child only) and, for an admin, the "Dasbor" link to the PC dashboard.
// The admin's family settings live in the dashboard (Pengaturan), not in the chat settings sheet.

import { loadI18n, setVars, t } from './i18n.js';
import { makeApi } from './api.js';
import { makeAskSender, directConvId } from './asks.js';
import { renderCard, renderSystem, mountChildTime } from './screens.js';
import { pollDue } from './requests.js';

const STYLE = '/v/assets/fam/css/family.css';
const POLL_MS = 30000;

// payloadOf reads a message payload that may arrive as an object or a JSON string.
export function payloadOf(msg) {
  const p = msg && msg.payload;
  if (!p) return {};
  if (typeof p === 'object') return p;
  try {
    const v = JSON.parse(p);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

export async function init(ctx) {
  if (globalThis.document && !document.querySelector(`link[href="${STYLE}"]`)) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = STYLE;
    document.head.append(link);
  }
  await loadI18n();
  // The admin's name comes from the server once the page is signed in (ready frame or /api/chat/me).
  let seenAdmin = '';
  const applyAdmin = () => {
    const name = ((ctx.meta && ctx.meta()) || {}).adminName;
    if (typeof name !== 'string' || !name || name === seenAdmin) return;
    seenAdmin = name;
    setVars({ admin: name });
    if (ctx.setVars) ctx.setVars({ admin: name });
  };
  applyAdmin();
  if (ctx.store && ctx.store.subscribe) ctx.store.subscribe(applyAdmin);
  const api = makeApi();
  const reg = ctx.registry;
  const role = () => ((ctx.me && ctx.me()) || {}).role;

  // null until the server said so: nothing claims "PC mati" before it is known.
  let pcOnline = null;
  const m = ctx.meta && ctx.meta();
  if (m && typeof m.pcOnline === 'boolean') pcOnline = m.pcOnline;
  const known = () => typeof pcOnline === 'boolean';
  // Who is at the PC now ("di PC"), told to the admin only: the ready meta and the 'atpc' frame.
  let atPc = new Set(Array.isArray(m && m.atPc) ? m.atPc : []);
  const setPcOnline = (on) => {
    if (on === pcOnline) return;
    pcOnline = on;
    if (reg.notifyStatus) reg.notifyStatus(); // the strip and the "Dasbor" link follow the PC
  };
  reg.registerFrameHook('ready', (f) => {
    if (typeof f.pcOnline === 'boolean') setPcOnline(f.pcOnline);
    atPc = new Set(Array.isArray(f.atPc) ? f.atPc : []);
    if (ctx.store && ctx.store.touchPresence) ctx.store.touchPresence();
  });
  reg.registerFrameHook('snapshot', (f) => {
    setPcOnline(Boolean(f.pcOnline));
  });
  // A poll (no socket) brings the same facts through /api/chat/me.
  if (ctx.store && ctx.store.subscribe) {
    // Only a meta object the store replaced since the last look counts: the ready frame's copy goes stale
    // while snapshot and atpc frames keep the live state.
    let lastMeta = m;
    ctx.store.subscribe(() => {
      const mm = ctx.meta && ctx.meta();
      if (!mm || mm === lastMeta) return;
      lastMeta = mm;
      if (typeof mm.pcOnline === 'boolean') setPcOnline(mm.pcOnline);
      if (Array.isArray(mm.atPc)) {
        atPc = new Set(mm.atPc);
        if (ctx.store.touchPresence) ctx.store.touchPresence();
      }
    });
  }
  reg.registerFrameHook('atpc', (f) => {
    atPc = new Set(Array.isArray(f.persons) ? f.persons : []);
    if (ctx.store && ctx.store.touchPresence) ctx.store.touchPresence();
  });
  // The status strip: "PC mati" once it is known the PC is off. Neutral, closable, comes back when the state changes.
  if (reg.registerStatusProvider) {
    reg.registerStatusProvider(() => {
      if (pcOnline !== false || !known()) return null;
      const r = role();
      if (r !== 'admin' && r !== 'child') return null;
      return { id: 'pc-off', text: t(r === 'admin' ? 'fam.r7.pc_off_admin' : 'fam.r7.pc_off_child'), tone: 'neutral', dismissible: true };
    });
  }
  // "di PC" next to a child's presence (admin only; the server never sends it to anyone else).
  if (reg.registerPresenceNote) {
    reg.registerPresenceNote((person) => (role() === 'admin' && person && person.role === 'child' && atPc.has(person.personId) ? t('fam.r7.at_pc') : null));
  }

  // The admin's name carries a small badge wherever the chat shows it.
  reg.registerNameBadge((p) => (p.role === 'admin' ? t('fam.adminBadge') : null));

  reg.registerKindRenderer('card', (k) =>
    renderCard({ payload: payloadOf(k.msg), message: k.msg, role: role(), pcOnline: pcOnline === true, api }),
  );
  reg.registerKindRenderer('system', (k) => renderSystem({ payload: payloadOf(k.msg), message: k.msg }));

  // Asks go through the shell's outbox: offline one pending card shows in the child's chat.
  reg.registerSender('ask', makeAskSender(api));
  const askConv = () => (ctx.store && ctx.store.convList ? directConvId(ctx.store.convList()) : 0);

  // The family tab: "Waktu" for a child (time left, schedule, asks, request history). An admin has
  // no tab: the PC dashboard is the admin's home, so the chat app shows only the chat for them.
  // "#/fam" and "#/ask" select it.
  const ROLE_KEY = 'pc.role';
  const knownRole = () => {
    const r = role();
    if (r === 'admin' || r === 'child') {
      try {
        localStorage.setItem(ROLE_KEY, r);
      } catch { /* the label just waits for /api/chat/me next time */ }
      return r;
    }
    try {
      const c = localStorage.getItem(ROLE_KEY);
      return c === 'admin' || c === 'child' ? c : '';
    } catch {
      return '';
    }
  };
  let handle = null;
  let host = null;
  let lastAt = 0;
  const refreshTab = (auto = true) => {
    if (!handle) return;
    lastAt = Date.now();
    handle.refresh(auto);
  };
  const shown = () => Boolean(host) && !host.hidden;
  // With the chat off there is no socket, so nothing pushes snapshots: poll while the tab is shown.
  const poll = () => {
    if (pollDue({ shown: shown(), visible: document.visibilityState === 'visible', lastAt, now: Date.now(), everyMs: POLL_MS })) refreshTab(true);
  };
  if (globalThis.document && typeof setInterval === 'function') {
    setInterval(poll, POLL_MS / 3);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && shown()) refreshTab(true);
    });
  }
  const kick = () => {
    if (shown() && Date.now() - lastAt > 1500) refreshTab(true);
  };
  reg.registerFrameHook('snapshot', kick);
  reg.registerFrameHook('ready', kick);
  reg.registerFrameHook('card', kick);

  reg.registerTab({
    id: 'fam',
    default: true,
    routes: ['ask'],
    visible: () => knownRole() === 'child',
    label: () => t('fam.tab.time'),
    icon: () => 'clock',
    mount(root, k) {
      host = root;
      const box = document.createElement('div');
      box.className = 'fam-panel';
      root.append(box);
      mountChildTime(box, { api, send: k.send, convId: askConv, me: () => (ctx.me && ctx.me()) || null }).then((hd) => {
        handle = hd;
        lastAt = Date.now();
      });
    },
    show() {
      if (handle && Date.now() - lastAt > 5000) refreshTab(true);
    },
  });

  // "Dasbor": the way from the chat to the PC dashboard (/admin). Only an admin sees it. The chat app
  // is served by the VPS only, so being here already means "through the VPS".
  reg.registerHeaderAction((k) => {
    if (role() !== 'admin' || !k || typeof k.icon !== 'function') return null;
    const off = pcOnline === false;
    // With the PC off the dashboard cannot open (the VPS would send the admin to its offline page, which
    // links back here), so the link says so and is not a link.
    const a = document.createElement(off ? 'span' : 'a');
    a.className = 'dash-link' + (off ? ' dash-off' : '');
    if (off) a.setAttribute('aria-disabled', 'true');
    else a.href = '/admin';
    a.append(k.icon('home', 20));
    const label = document.createElement('span');
    label.textContent = t(off ? 'fam.r7.dash_off' : 'fam.dash.link');
    a.append(label);
    return a;
  });
}
