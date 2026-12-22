// Boot and wiring for chat.html. One page for every role.
//
// The family layer is optional: if /v/assets/fam/js/main.js exists it is
// imported and its init(ctx) may call the register* functions of registry.js
// (card and system renderers, '#/ask', snapshot frame hooks, header actions,
// settings sections, the ask sender). The chat works without it.

import { createApi, imageUrl } from './api.js';
import { createSocket } from './socket.js';
import { createStore, syncAfter } from './store.js';
import { createOutbox, idbStorage, OUTBOX_LIMITS } from './outbox.js';
import { el, clear, icon, iconButton } from './dom.js';
import { t, addStrings, setVars, loadStrings, pickLang, errorText } from './i18n.js';
import { CHAT } from './config.js';
import { BRAND } from './brand.js';
import { captureInstallPrompt, isStandalone, isIOSDevice } from './install.js';
import { fireFrameHooks, routeHandler, senderFor, tabList, onStatusChange } from './registry.js';
import { NET_GRACE_MS } from './statusstrip.js';
import { createStatusStrips } from './views/strip.js';
import { CHAT_TAB, visibleTabs, tabForHash, pushTarget, badgeText, createChatGate } from './tabs.js';
import { createList } from './views/list.js';
import { createThread } from './views/thread.js';
import { openSettings } from './views/settings.js';
import { dropPcPush, isPcSession } from './push.js';
import { isSeen, pageSounds, soundOn, chimeForMessage, chimeForSync, createChime, unlockOnGesture } from './sound.js';
import { createInstallUi } from './views/banner.js';
import { showLock } from './views/lock.js';
import { openSheet, askSheet, toast } from './views/sheet.js';
import * as registry from './registry.js';
import './to-route.js'; // '#/to/<childSid>' opens the chat with that child

const CHAT_I18N = '/v/assets/chat/i18n';
const FAM_I18N = '/v/assets/fam/i18n';
const FAM_MODULE = '/v/assets/fam/js/main.js';

const lang = pickLang(localStorage, document);
document.documentElement.lang = lang;
await loadStrings(lang, (...a) => fetch(...a), [CHAT_I18N, FAM_I18N]);
document.title = BRAND.appName;
applyTheme(readPref('pc.theme', 'system'));

function readPref(key, dflt) {
  try {
    return localStorage.getItem(key) || dflt;
  } catch {
    return dflt;
  }
}
function applyTheme(v) {
  if (v === 'dark' || v === 'light') document.documentElement.dataset.theme = v;
  else delete document.documentElement.dataset.theme;
}

// ---- core objects ----

const outbox = createOutbox(idbStorage(indexedDB));
const store = createStore({ outbox });
let socket = null;
let locked = false;
// The install offer is a single overlay on the first visit; once dismissed it stays away (the settings sheet keeps the button).
const INSTALL_SEEN = 'pc.installSeen';
let sessionDismissed = false;
try { sessionDismissed = localStorage.getItem(INSTALL_SEEN) === '1'; } catch { /* no storage: this visit only */ }
let redirected = false;
// Whether the admin has the chat switched on. Off: no Chat tab, no socket, no chat sends.
const gate = createChatGate({
  start: () => startSocket(),
  stop: () => {
    if (socket) socket.close();
    socket = null;
    netState('open'); // no socket on purpose (chat off): not a lost connection
  },
  onChange: () => {
    renderTabBar();
    route();
    if (gate.enabled()) {
      gate.ensureStarted();
      flush();
    }
  },
});

// ---- the status strip: the connection and the notes of the layer above (registry.registerStatusProvider) ----

let netDownSince = 0;
let netTimer = null;
const strips = createStatusStrips({
  net: () => ({ down: netDownSince > 0, downMs: netDownSince ? Date.now() - netDownSince : 0, navOnline: navigator.onLine }),
});
// The socket state: a connection that was lost shows after NET_GRACE_MS, so a quick reconnect never flashes it.
function netState(s) {
  if (s === 'open') {
    netDownSince = 0;
    clearTimeout(netTimer);
  } else if (!netDownSince) {
    netDownSince = Date.now();
    clearTimeout(netTimer);
    netTimer = setTimeout(() => strips.update(), NET_GRACE_MS + 50);
  }
  strips.update();
}

const api = createApi({
  hooks: {
    onRevoked: () => lockDown('revoked'),
    onPinRequired: () => lockDown('pin'),
    onChatDisabled: () => gate.set(false),
    onUnauthorized: () => {
      const me = store.me();
      if (redirected) return;
      redirected = true;
      location.assign(me && me.role === 'admin' ? '/v/login.html?next=' + encodeURIComponent('/chat') : '/v/unlinked.html');
    },
  },
});

// Logout, device revoked and PIN lock: nothing unsent stays on the phone.
async function lockDown(reason) {
  if (locked) return;
  locked = true;
  await store.clearOutbox().catch(() => {});
  if (socket) socket.close();
  if (reason === 'pin') {
    showLock({ api }, { onUnlocked: () => location.reload() });
  } else {
    clear(document.body);
    document.body.append(el('main', { class: 'page' }, el('section', { class: 'panel' }, el('h1', { text: t('chat.revoked.title') }), el('p', { class: 'muted', text: t('chat.revoked.lead') }), el('a', { class: 'btn btn-primary', href: '/v/unlinked.html', text: t('chat.revoked.link') }))));
  }
}

const prompt = captureInstallPrompt(window, { onInstalled: () => renderInstall() });
// No install offer until we know who is signed in: a PC session (the Agent's own window) never gets one.
const installEnv = { standalone: isStandalone(window), isIOS: isIOSDevice(navigator), prompt, linked: true, hidden: () => !store.me() || isPcSession(store.me()) };
const installUi = createInstallUi(installEnv, { dismissed: () => sessionDismissed, dismiss: () => {
  sessionDismissed = true;
  try { localStorage.setItem(INSTALL_SEEN, '1'); } catch { /* this visit only */ }
}, rerender: () => renderInstall() });

// ---- context shared with the views and the family layer ----

const ctx = {
  store,
  api,
  tz: CHAT.tz,
  statusNode: () => strips.make(),
  // Where "back to where I was" goes: the open tab's hash.
  homeHash: () => (activeTab === CHAT_TAB ? '#/chat' : '#/' + activeTab),
  navigate: (hash) => {
    if (location.hash === hash) route();
    else location.hash = hash;
  },
  hasFinePointer: () => window.matchMedia('(pointer: fine)').matches,
  lang: () => lang,
  theme: () => readPref('pc.theme', 'system'),
  setLang(v) {
    try {
      localStorage.setItem('pc.lang', v);
    } catch { /* the page still reloads in the browser language */ }
    location.reload();
  },
  setTheme(v) {
    try {
      localStorage.setItem('pc.theme', v);
    } catch { /* applies for this visit only */ }
    applyTheme(v);
  },
  // "Pasang aplikasi" lives in the settings sheet only; the first-visit overlay is the banner.
  installNode: (inSettings) => (inSettings ? installUi.settingsNode() : null),
  send: (item) => store.send(item).then((i) => {
    flush();
    return i;
  }),
  // The admin's GIF setting, as the ready frame or /api/chat/me last said (live on the next reconnect or refresh).
  gifConfig: () => {
    const m = store.meta() || {};
    const mib = Number(m.gifMaxMiB);
    return { enabled: m.gifEnabled !== false, mib: mib > 0 ? mib : 5 };
  },
  // Is there room in the outbox for one more photo? Asked when a photo is attached, so a full outbox
  // shows before Send. Resolves to an outbox error code, or '' when there is room.
  imageRoom: async () => {
    const items = await outbox.list();
    if (items.length >= OUTBOX_LIMITS.items) return 'outbox_full';
    if (items.filter((i) => i.kind === 'image').length >= OUTBOX_LIMITS.images) return 'images_full';
    return '';
  },
  retryLocal: async (id) => {
    await store.retry(id);
    flush();
  },
  discardLocal: (id) => store.discard(id),
};
// What renderers and hooks of the layer above receive.
ctx.kindCtx = {
  store,
  api,
  t,
  el,
  icon,
  tz: CHAT.tz,
  imageUrl,
  toast,
  openSheet,
  askSheet,
  errorText,
  navigate: ctx.navigate,
  send: ctx.send,
  addStrings,
  setVars,
  socket: () => socket,
  registry,
  meta: () => store.meta(),
  me: () => store.me(),
};
ctx.registry = registry;

// The family layer registers its renderers, hooks and routes before any view draws.
try {
  const fam = await import(FAM_MODULE);
  if (fam && typeof fam.init === 'function') await fam.init(ctx.kindCtx);
} catch {
  /* no family layer on this build */
}

const list = createList(ctx);
const thread = createThread(ctx);
const bannerSlot = el('div', { class: 'banner-slot' });
list.root.querySelector('.list-head').after(bannerSlot);
const tabTitle = el('h1', { class: 'tab-title' });
const tabActions = el('div', { class: 'list-actions' });
const tabBody = el('div', { class: 'tab-body' });
const paneTab = el('section', { class: 'pane-tab' }, el('header', { class: 'list-head tab-head' }, tabTitle, tabActions), strips.make(), tabBody);
const shell = el('div', { class: 'shell', 'data-view': 'list', 'data-tab': CHAT_TAB }, el('div', { class: 'pane-list' }, list.root), el('main', { class: 'pane-thread' }, thread.root, el('div', { class: 'thread-placeholder muted', text: t('chat.pick') })), paneTab);
const tabbar = el('nav', { class: 'tabbar', role: 'tablist', 'aria-label': t('chat.tabs'), hidden: true });
const appRoot = el('div', { class: 'app' }, shell, tabbar);
document.getElementById('app').replaceWith(appRoot);
appRoot.id = 'app';
appRoot.dataset.view = 'list';
new MutationObserver(() => { appRoot.dataset.view = shell.dataset.view; }).observe(shell, { attributes: true, attributeFilter: ['data-view'] });

// ---- tabs: the family layer contributes them through registry.registerTab ----

let activeTab = CHAT_TAB;
let actionsRole = '';
const tabHosts = new Map();

function currentTabs() {
  return visibleTabs(tabList(), gate.enabled());
}

function tabHash(id) {
  return id === CHAT_TAB ? '#/chat' : '#/' + id;
}

function renderTabBar() {
  const tabs = currentTabs();
  tabbar.hidden = tabs.length === 0;
  appRoot.dataset.tabs = tabs.length ? 'on' : 'off';
  clear(tabbar);
  const buttons = [];
  for (const x of tabs) {
    const selected = x.id === activeTab;
    const n = x.id === CHAT_TAB ? store.totalUnread() : 0;
    const label = x.id === CHAT_TAB ? t('chat.tab.chat') : x.label;
    const b = el(
      'button',
      { type: 'button', class: 'tab' + (selected ? ' active' : ''), role: 'tab', id: 'tab-' + x.id, 'aria-selected': selected ? 'true' : 'false', tabindex: selected ? '0' : '-1', onclick: () => ctx.navigate(tabHash(x.id)) },
      el('span', { class: 'tab-icon' }, icon(x.id === CHAT_TAB ? 'chat' : x.icon || 'home', 22), n > 0 ? el('span', { class: 'badge tab-badge', 'aria-label': t('chat.unread', { n }), text: badgeText(n) }) : null),
      el('span', { class: 'tab-label', text: label }),
    );
    buttons.push(b);
    tabbar.append(b);
  }
  tabbar.onkeydown = (e) => {
    const i = buttons.indexOf(document.activeElement);
    if (i < 0) return;
    let j = i;
    if (e.key === 'ArrowRight') j = (i + 1) % buttons.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + buttons.length) % buttons.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = buttons.length - 1;
    else return;
    e.preventDefault();
    buttons[j].focus();
  };
}

function showExtTab(tab) {
  let host = tabHosts.get(tab.id);
  if (!host) {
    host = el('div', { class: 'tab-host', role: 'tabpanel', 'aria-labelledby': 'tab-' + tab.id });
    tabHosts.set(tab.id, host);
    tabBody.append(host);
    try {
      tab.spec.mount(host, ctx.kindCtx);
    } catch {
      /* a broken tab must not take the chat down */
    }
  }
  for (const [id, h] of tabHosts) h.hidden = id !== tab.id;
  tabTitle.textContent = tab.label;
  clear(tabActions);
  tabActions.append(iconButton('gear', t('chat.settings'), () => ctx.navigate('#/settings')));
  try {
    if (tab.spec.show) tab.spec.show();
  } catch {
    /* ignore */
  }
}

function renderInstall() {
  clear(bannerSlot);
  const b = installUi.banner();
  if (b) bannerSlot.append(b);
  list.renderActions();
  if (activeTab !== CHAT_TAB) {
    clear(tabActions);
    tabActions.append(iconButton('gear', t('chat.settings'), () => ctx.navigate('#/settings')));
  }
}

// ---- sending: socket when open, else REST; both are idempotent on clientId ----

async function deliver(item) {
  if (item.kind === 'text' || item.kind === 'image') {
    if (!gate.enabled()) throw { network: true, code: 'chat_disabled' }; // held until the admin switches chat on
    return deliverMessage(item);
  }
  const sender = senderFor(item.kind);
  if (!sender) throw { code: 'unsupported' };
  return wrapSend(() => sender(item, ctx.kindCtx));
}

// Network trouble and "slow down" hold the line; anything else is final for that item.
async function wrapSend(fn) {
  try {
    return await fn();
  } catch (e) {
    if (gate.refused(e)) {
      gate.set(false);
      throw { network: true, code: 'chat_disabled' };
    }
    if (e && (e.network || e.status === 429 || e.status >= 500 || e.status === 408)) throw { network: true, code: e.code };
    throw { code: (e && e.code) || 'failed' };
  }
}

async function deliverMessage(item) {
  return wrapSend(async () => {
    let imageId = '';
    if (item.kind === 'image') {
      const up = await api.uploadImage(item.conv, item.clientId, item.blob, item.payload && item.payload.thumb);
      imageId = up.imageId;
    }
    const frame = { conv: item.conv, clientId: item.clientId, kind: item.kind, body: item.body, replyTo: item.replyTo || undefined, imageId: imageId || undefined };
    if (socket && socket.state() === 'open') {
      try {
        const ack = await socket.sendForAck({ t: 'send', ...frame }, CHAT.ackTimeoutMs);
        store.acked(item.clientId, item.conv, ack);
        return { acked: true };
      } catch (e) {
        if (!e || !e.network) throw e;
        // the socket died mid-send: the REST call below returns the stored message if it got through
      }
    }
    const res = await api.sendMsg(frame);
    store.delivered(item.clientId, item.conv, res && res.msg);
    return { msg: res && res.msg };
  });
}

async function flush() {
  if (locked) return;
  try {
    await outbox.flush(async (item) => {
      store.setLocalState(item.clientId, 'sending');
      const res = await deliver(item);
      if (!res || !res.acked) store.delivered(item.clientId, item.conv, res && res.msg);
    });
  } finally {
    await store.refreshLocals();
  }
}

// ---- socket and sync ----

async function syncAll() {
  if (!gate.enabled()) return;
  // What a catch-up brings in (messages no live frame delivered) makes at most one chime for the whole sync.
  const before = new Map(store.convList().map((c) => [c.id, c.lastMsgId]));
  for (const c of store.convList()) {
    try {
      if (c.loaded || c.id === thread.current()) await syncAfter(api, store, c.id);
    } catch {
      /* the next trigger tries again */
    }
  }
  chimeAfterSync(before);
  markRead();
}

function chimeAfterSync(before) {
  const me = store.me();
  if (!me) return;
  let foreign = 0;
  let other = false; // something arrived in a conversation that is not the open one
  for (const c of store.convList()) {
    const had = before.has(c.id) ? before.get(c.id) : c.lastMsgId; // a conversation that is new here stays quiet
    const n = c.msgs.filter((m) => m.id > had && m.sender !== me.personId && !m.deleted).length;
    foreign += n;
    if (n > 0 && c.id !== thread.current()) other = true;
  }
  maybeChime(chimeForSync({ foreign, convOpenOnly: !other, seen: isSeen(document), lastQuiet, enabled: true }));
}

// ---- the chime (sound.js): "Suara pesan" ----

const chime = createChime(window);
unlockOnGesture(document, chime);
let lastQuiet = null; // the server's quiet-hours flag on the last live message (null: none seen yet)
const pcSession = () => isPcSession(store.me());
// On a PC session only the focused window sounds (sound.js, pageSounds).
function maybeChime(on) {
  if (on && pageSounds(pcSession(), isSeen(document)) && soundOn(localStorage)) chime.play();
}

// Read markers and the "seen" report use one rule: the page is shown and has the focus.
function markRead() {
  const id = thread.current();
  if (!id || !isSeen(document)) return;
  const upTo = store.markRead(id);
  if (upTo) {
    if (!(socket && socket.send({ t: 'read', conv: id, upTo }))) api.read(id, upTo).catch(() => {});
  }
}

function sendFocus() {
  if (socket) socket.send({ t: 'focus', visible: isSeen(document) });
}

async function refreshMe() {
  try {
    const me = await api.me();
    gate.set(me.chatEnabled !== false);
    store.applyMe(me);
  } catch {
    /* the api hooks already reacted to 401/423 */
  }
}

function onFrame(f) {
  switch (f.t) {
    case 'ready':
      store.applyReady(f);
      sendFocus();
      fireFrameHooks('ready', f, ctx.kindCtx);
      syncAll().then(flush);
      route();
      break;
    case 'msg': {
      const c = store.conv(f.conv);
      const me = store.me();
      if (f.m && !(c && c.msgs.some((m) => m.id === f.m.id))) {
        lastQuiet = Boolean(f.quiet);
        maybeChime(chimeForMessage({ own: Boolean(me) && f.m.sender === me.personId, deleted: Boolean(f.m.deleted), convOpen: thread.current() === f.conv, seen: isSeen(document), quiet: lastQuiet, enabled: true }));
      }
      store.applyMsg(f.conv, f.m);
      markRead();
      break;
    }
    case 'read':
      store.applyRead(f);
      break;
    case 'card':
      store.applyCard(f);
      break;
    case 'person':
      store.applyPerson(f);
      break;
    case 'presence':
      store.applyPresence(f);
      break;
    case 'purge':
      store.applyPurge(f);
      break;
    case 'ack':
    case 'ping':
    case 'pong':
      break;
    default:
      break;
  }
  if (f.t !== 'ready') fireFrameHooks(f.t, f, ctx.kindCtx);
}

function startSocket() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = createSocket({
    url: `${proto}//${location.host}/ws/chat`,
    WebSocketCtor: WebSocket,
    onFrame,
    onState: (s) => {
      netState(s);
    },
    onPoll: () => {
      if (document.visibilityState === 'visible') refreshMe().then(syncAll).then(flush);
    },
    pollMs: CHAT.pollMs,
    deadAfterMs: CHAT.deadAfterMs,
    failuresBeforePolling: CHAT.failedUpgradesBeforePolling,
    backoff: { base: CHAT.backoffBaseMs, max: CHAT.backoffMaxMs },
  });
  socket.start();
}

// ---- routing: #/ , #/c/<id>, #/settings, #/<hook>; ?conv=<id> from a push ----

function parseTarget(url) {
  return pushTarget(url, location.origin);
}

function route() {
  const hash = location.hash || '#/';
  const tabs = currentTabs();
  activeTab = tabForHash(hash, tabs, activeTab);
  shell.dataset.tab = activeTab;
  renderTabBar();
  const m = /^#\/c\/(\d+)$/.exec(hash);
  if (activeTab !== CHAT_TAB) {
    thread.close();
    list.setActive(0);
    shell.dataset.view = 'list';
    const tab = tabs.find((x) => x.id === activeTab);
    if (tab) showExtTab(tab);
    if (hash === '#/settings') openRouteSheet(hash, () => openSettings(ctx));
    return;
  }
  if (m) {
    const id = Number(m[1]);
    if (!store.conv(id)) {
      if (!store.me()) return; // ready has not arrived; it calls route() again
      toast(t('chat.unavailable'), { kind: 'error' });
      location.hash = '#/chat';
      return;
    }
    shell.dataset.view = 'thread';
    list.setActive(id);
    if (thread.current() !== id) {
      thread.open(id);
      syncAfter(api, store, id).then(markRead).catch(() => {});
    }
    markRead();
    return;
  }
  thread.close();
  list.setActive(0);
  shell.dataset.view = 'list';
  openRouteSheet(hash, () => {
    if (hash === '#/settings') {
      openSettings(ctx);
    } else {
      const name = hash.slice(2).split('/')[0];
      const handler = name && routeHandler(name);
      if (handler) handler({ args: hash.slice(2).split('/').slice(1), ctx: ctx.kindCtx });
    }
  });
}

// route() runs again at start-up and on every ready frame. A sheet this hash already
// opened stays the only one: stacked copies kept showing a stale state underneath
// (the notification button still said "turn on" after it worked).
function openRouteSheet(hash, open) {
  if (hash !== '#/' && [...document.querySelectorAll('.sheet-backdrop')].some((b) => b.dataset.route === hash)) return;
  const before = new Set(document.querySelectorAll('.sheet-backdrop'));
  open();
  for (const b of document.querySelectorAll('.sheet-backdrop')) if (!before.has(b)) b.dataset.route = hash;
}

window.addEventListener('hashchange', route);
navigator.serviceWorker && navigator.serviceWorker.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'NAVIGATE') {
    const target = parseTarget(e.data.url);
    if (target) ctx.navigate(target);
  }
});

// A push opens /?conv=<id> (T17 serves this page for "/"): move it into the hash.
{
  const target = parseTarget(location.href);
  const q = new URLSearchParams(location.search);
  if (target && !location.hash.startsWith('#/c/') && (q.has('conv') || q.has('tab') || !location.hash)) {
    history.replaceState(null, '', '/chat' + target);
  } else if (q.has('conv') || q.has('tab')) {
    history.replaceState(null, '', '/chat' + location.hash);
  }
}

// ---- badge, visibility, connectivity ----

store.subscribe(() => {
  const n = store.totalUnread();
  if (navigator.setAppBadge) {
    (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
  }
  document.title = n > 0 ? `(${n}) ${BRAND.appName}` : BRAND.appName;
  renderTabBar();
  // The header actions depend on who is signed in ("Dasbor" is for the admin): draw them again when the role arrives.
  const role = (store.me() || {}).role || '';
  if (role !== actionsRole) {
    actionsRole = role;
    list.renderActions();
  }
});

// Focus changes alone (another window comes in front) must be reported too, and reading resumes at once.
window.addEventListener('focus', () => {
  sendFocus();
  markRead();
});
window.addEventListener('blur', sendFocus);
document.addEventListener('visibilitychange', () => {
  sendFocus();
  if (document.visibilityState === 'visible') {
    if (workerReg) workerReg.update().catch(() => {});
    if (socket) socket.reconnectNow();
    syncAll().then(flush);
    refreshMe(); // learn whether the admin switched chat back on, and the GIF setting
  }
});
window.addEventListener('offline', () => strips.update());
onStatusChange(() => {
  strips.update();
  list.renderActions(); // the header action of the layer above may depend on the same state ("Dasbor (PC mati)")
});
window.addEventListener('online', () => {
  strips.update();
  if (socket) socket.reconnectNow();
  flush();
});
setInterval(() => {
  if (document.visibilityState === 'visible') flush();
}, CHAT.flushMs);

// ---- service worker ----

let workerReg = null;

async function startWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    // Only a page that already had a worker reloads when a new one takes over; the first install
    // (clients.claim) must not reload a page the user just opened.
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      location.reload();
    });
    workerReg = await navigator.serviceWorker.register('/sw.js', { type: 'module', scope: '/', updateViaCache: 'none' });
  } catch {
    /* no worker: the chat works, just without the offline page and push */
  }
}

// ---- go ----

renderInstall();
if (tabList().length === 0) route(); // with tabs, wait for the role: it names them
await refreshMe(); // conversations are visible before the socket is up
renderInstall(); // now that we know whether this is a PC session
route();
dropPcPush(window, store.me()); // a PC session has no web push: the Agent shows new messages in the corner of the screen
await store.refreshLocals();
gate.ensureStarted();
startWorker();
flush();
