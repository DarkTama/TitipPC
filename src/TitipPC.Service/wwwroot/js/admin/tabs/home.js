// Beranda: "Perlu tindakan" (phone links, requests and escalated turns), whose turn it is, one card per child
// (with its phone line and Chat), other sessions and recent events.
// Contract: see js/admin/main.js.
import { t, tn, getLang } from '/assets/js/i18n.js';
import { el, icon } from '/assets/js/components/dom.js';
import { formatTime, formatDateTime } from '/assets/js/components/datetime.js';
import { createRequestCard } from '/assets/js/components/request-card.js';
import { openDeclineSheet } from '/assets/js/components/decline-sheet.js';
import { openMessageSheet } from '/assets/js/components/message-sheet.js';
import { openSheet } from '/assets/js/components/sheet.js';
import { api } from '/assets/js/admin/api.js';
import { store } from '/assets/js/admin/store.js';
import { applyOnline, isBusy, noChildren, runAction, skeleton } from '/assets/js/admin/ui.js';
import { revokeDevice } from '/assets/js/admin/tabs/device-actions.js';
import { openLockSheet } from '/assets/js/admin/tabs/lock-sheet.js';
import { openLinkSheet } from '/assets/js/admin/tabs/link-sheet.js';
import { actionRows, sessionIdOf, chatHref, chatTarget, pendingPhones, phoneLine } from '/assets/js/admin/tabs/home-model.js';

const STEPS = [-15, 15, 30, 60];
const LOW_MINUTES = 10;

export const EVENT_KEYS = {
  login: 'admin.event.login',
  logout: 'admin.event.logout',
  sleep: 'admin.event.sleep',
  wake: 'admin.event.wake',
  limit_reached: 'admin.event.limit_reached',
  forced_logout: 'admin.event.forced_logout',
  login_denied: 'admin.event.login_denied',
  clock_tamper: 'admin.event.clock_tamper',
  session_locked: 'admin.event.session_locked',
  session_unlocked: 'admin.event.session_unlocked',
  security_alert: 'admin.event.security_alert',
  prompt_sent: 'admin.event.prompt_sent',
  prompt_answered: 'admin.event.prompt_answered',
  prompt_timeout: 'admin.event.prompt_timeout',
  bonus_taken: 'admin.event.bonus_taken',
  granted: 'admin.event.granted',
  approved: 'admin.event.approved',
  declined: 'admin.event.declined',
  turn_requested: 'admin.event.turn_requested',
  turn_escalated: 'admin.event.turn_escalated',
  turn_passed: 'admin.event.turn_passed',
  vps_connected: 'admin.event.vps_connected',
  vps_disconnected: 'admin.event.vps_disconnected',
  device_linked: 'admin.event.device_linked',
  device_revoked: 'admin.event.device_revoked',
  admin_vps_session: 'admin.event.admin_vps_session',
  link_cap_started: 'admin.event.link_cap_started',
  link_cover: 'admin.event.link_cover',
  link_cover_logoff: 'admin.event.link_cover_logoff',
  link_skipped_vps_down: 'admin.event.link_skipped_vps_down',
  link_phone_approved: 'admin.event.link_phone_approved',
  vps_outage_alerted: 'admin.event.vps_outage_alerted',
  vps_recovered: 'admin.event.vps_recovered',
  legacy_data_removed: 'admin.r8.event.legacy_data_removed',
  chat_cleared: 'admin.r8.event.chat_cleared'
};

// The step last tapped per child, which shows "…" while the grant is in flight.
const tapped = new Map();

// ═══ ACTIONS ═══

function grant(child, minutes) {
  const key = `grant:${child.userId}`;
  if (isBusy(key)) return;
  tapped.set(child.userId, minutes);
  const user = child.username;
  runAction({
    key,
    run: () => api('/api/admin/grant', { body: { userId: child.userId, minutes } }),
    failMessage: t('admin.fail.grant', { user }),
    doneMessage: result => {
      if (minutes < 0) {
        const taken = result?.takenMinutes ?? 0;
        return taken > 0
          ? t('admin.home.taken', { user, minutes: taken })
          : t('admin.home.take_none', { user });
      }
      const time = result?.scheduleEndExtendedTo;
      return time
        ? t('admin.home.granted_until', { user, minutes, time })
        : t('admin.home.granted', { user, minutes });
    }
  });
}

function message(username) {
  openMessageSheet({
    username,
    onSubmit: payload => runAction({
      key: `message:${username}`,
      run: () => api('/api/admin/prompt/send', { body: { username, ...payload } }),
      failMessage: t('admin.fail.generic'),
      doneMessage: t('admin.home.message_sent', { user: username })
    })
  });
}

function resolve(request, body, doneMessage) {
  runAction({
    key: `request:${request.id}`,
    run: () => api('/api/admin/resolve-request', { body: { requestId: request.id, ...body } }),
    failMessage: t('admin.fail.generic'),
    doneMessage
  });
}

function approve(request, minutes) {
  const user = request.username;
  resolve(request, { action: 'approve', minutes }, request.requestType === 'schedule_change'
    ? t('admin.home.approved_schedule', { user })
    : t('admin.home.approved', { user, minutes }));
}

function decline(request) {
  openDeclineSheet({
    username: request.username,
    requestedMinutes: request.requestedMinutes,
    quote: request.reason,
    childLang: store.settings?.languagePreset ?? 'id',
    onSubmit: reason => resolve(request, { action: 'decline', reason },
      t('admin.home.declined', { user: request.username }))
  });
}

// ═══ TURNS ═══

function resolveTurn(turn, body, doneMessage) {
  runAction({
    key: `turn:${turn.id}`,
    run: () => api('/api/admin/turn/resolve', { body: { requestId: turn.id, ...body } }),
    failMessage: t('admin.fail.generic'),
    doneMessage
  });
}

function turnCard(turn, wrapUp) {
  const { requester: user, holder } = turn;
  return createRequestCard({
    request: {
      id: turn.id, requestType: 'turn', username: user, holder,
      escalationReason: turn.escalationReason, createdAt: turn.createdAt, requestedMinutes: wrapUp
    },
    busy: isBusy(`turn:${turn.id}`),
    onApprove: () => resolveTurn(turn, { action: 'approve' }, t('admin.turn.approved', { user })),
    onDecline: () => openDeclineSheet({
      username: user,
      childLang: store.settings?.languagePreset ?? 'id',
      onSubmit: reason => resolveTurn(turn, { action: 'decline', reason }, t('admin.turn.declined', { user }))
    })
  });
}

// A running countdown or a hold, each with the one thing the parent can do about it.
function turnRow(turn) {
  const { id, requester: user, holder } = turn;
  const counting = turn.status === 'COUNTDOWN';
  return el('li', { class: 'home-row turn-row' },
    el('span', { class: 'turn-text' }, counting
      ? t('admin.turn.locks_at', { holder, user, time: formatTime(turn.lockAt) })
      : t('admin.turn.waiting', { holder, user })),
    actionButton({
      focus: `turn:${id}`,
      className: 'btn btn-small',
      busy: isBusy(`turn:${id}`),
      onClick: () => counting
        ? resolveTurn(turn, { action: 'decline', cancelCountdown: true }, t('admin.turn.cancelled'))
        : resolveTurn(turn, { action: 'release' }, t('admin.turn.released', { holder }))
    }, counting ? t('admin.turn.cancel') : t('admin.turn.release')));
}

function turnStrip(board, rows) {
  let next = t('admin.turn.next_nobody');
  if (board.next) {
    next = board.nextAt
      ? t('admin.turn.next_at', { user: board.next, time: formatTime(board.nextAt) })
      : t('admin.turn.next', { user: board.next });
  }
  return el('section', { class: 'card home-list turn-strip', 'aria-label': t('admin.turn.board') },
    el('div', { class: 'turn-board-line' },
      el('strong', {}, board.now ? t('admin.turn.now', { user: board.now }) : t('admin.turn.now_nobody')),
      el('span', { class: 'turn-next-line' }, next)),
    rows.length ? el('ul', {}, rows.map(turnRow)) : null);
}

// ═══ PHONES ═══

// What the VPS knows: whether it is paired and its device list. The server decides; nothing is kept here
// beyond the last answer, which only shows until the next one.
const vps = { enabled: false, connected: false, devices: null, loadedAt: 0, loading: false };
const VPS_EVERY_MS = 8000;

async function loadVps(onChange) {
  if (vps.loading) return;
  vps.loading = true;
  try {
    const status = await api('/api/admin/vps/status');
    const enabled = !!status?.enabled;
    let devices = enabled ? vps.devices : null;
    if (enabled && status.connected) devices = await api('/api/admin/devices');
    vps.enabled = enabled;
    vps.connected = enabled && !!status.connected;
    vps.devices = Array.isArray(devices) ? devices : null;
  } catch (e) {
    // Offline or failed: the last list stays until a load works again.
  } finally {
    vps.loading = false;
    vps.loadedAt = Date.now();
    onChange();
  }
}

function decidePhone(device, path, body, doneMessage, onDone) {
  runAction({
    key: `phone:${device.id}`,
    run: async () => { await api(path, { body }); await onDone(); },
    failMessage: t('admin.fail.generic'),
    doneMessage
  });
}

function approvePhone(device, onDone) {
  decidePhone(device, '/api/admin/devices/approve', { id: device.id }, t('admin.devices.approved'), onDone);
}

// "Tolak" asks for an optional reason (200 characters at most) that the phone's status screen shows.
function declinePhone(device, onDone) {
  const child = device.childName || t('admin.devices.unknown_child');
  const reason = el('textarea', {
    class: 'field', id: 'phone-decline-reason', rows: 3, maxlength: 200, autocomplete: 'off',
    placeholder: t('admin.action.decline_placeholder')
  });
  let sent = false;
  const sheet = openSheet({
    title: t('admin.action.decline_title', { device: device.name }),
    subtitle: t('admin.action.decline_hint', { child }),
    content: el('div', { class: 'sheet-stack' },
      el('label', { class: 'field-label', for: 'phone-decline-reason' }, t('admin.action.decline_label')),
      reason,
      el('button', {
        type: 'button', class: 'btn btn-danger-solid btn-block', 'data-needs-pc': true,
        onClick: () => {
          if (sent) return;
          sent = true;
          const text = reason.value.trim();
          sheet.close();
          decidePhone(device, '/api/admin/devices/decline', { id: device.id, reason: text }, t('admin.action.declined'), onDone);
        }
      }, t('admin.action.decline_submit')))
  });
  applyOnline(sheet.root);
  reason.focus();
}

function scanTime(seconds) {
  if (!seconds) return '';
  const when = new Date(seconds * 1000);
  const sameDay = when.toDateString() === new Date().toDateString();
  return sameDay ? formatTime(when) : formatDateTime(when);
}

function phoneRow(device, onDone) {
  const child = device.childName || t('admin.devices.unknown_child');
  const busy = isBusy(`phone:${device.id}`);
  return el('div', { class: 'card action-row phone-action', id: `phone-${device.id}` },
    el('div', { class: 'action-text' },
      el('strong', {}, t('admin.action.phone_text', { child, device: device.name })),
      el('span', { class: 'action-meta' }, t('admin.action.phone_scanned', { time: scanTime(device.pendingSince ?? device.createdAt) }))),
    el('div', { class: 'action-buttons' },
      actionButton({
        focus: `phone:${device.id}:approve`, className: 'btn btn-primary', busy,
        label: `${t('admin.action.approve')}: ${device.name}`, onClick: () => approvePhone(device, onDone)
      }, t('admin.action.approve')),
      actionButton({
        focus: `phone:${device.id}:decline`, className: 'btn btn-raised', busy,
        label: `${t('admin.action.decline')}: ${device.name}`, onClick: () => declinePhone(device, onDone)
      }, t('admin.action.decline'))));
}

// "Cabut" for one active phone: the same confirm sheet and endpoint as Settings. It needs the PC (the
// call goes through it) and the VPS link (the phone lives there); the reason shows as the tooltip and the
// accessible description while it is disabled.
function revokeButton(device) {
  const reason = !store.online ? t('admin.r5a.revoke_offline_pc') : !vps.connected ? t('admin.r5a.revoke_offline_vps') : null;
  return el('button', {
    type: 'button', class: 'btn btn-small btn-danger-outline', 'data-needs-pc': true, 'data-focus': `revoke:${device.id}`,
    'data-revoke': device.id, disabled: !!reason, title: reason, 'aria-label': `${t('admin.devices.revoke')}: ${device.name}`,
    onClick: async () => { if (await revokeDevice(device)) await refreshPhones(); }
  }, t('admin.devices.revoke'));
}

// "Hubungkan HP": the code and QR for this child's phone. Like Cabut it needs the PC and the VPS link; the reason
// shows as the tooltip and the accessible description while it is disabled.
function linkButton(child) {
  const reason = !store.online ? t('admin.r8.link.offline_pc') : !vps.connected ? t('admin.r8.link.offline_vps') : null;
  return el('button', {
    type: 'button', class: 'btn btn-small', 'data-needs-pc': true, 'data-focus': `link:${child.sid}`,
    disabled: !!reason, title: reason, 'aria-label': t('admin.r8.link.button_for', { child: child.username }),
    onClick: () => openLinkSheet(child, refreshPhones)
  }, t('admin.r8.link.button'));
}

// The phone line of a child card: its phone, a request waiting (jumps to that row) or nothing yet.
function phoneLineNode(child) {
  const line = phoneLine(child, vps.devices, vps.enabled);
  if (line.state === 'hidden') return null;
  if (line.state === 'active') {
    return el('div', { class: 'child-phone is-active' },
      el('span', { class: 'child-phone-text' }, t('admin.home.phone_active', { device: line.device })),
      line.devices.map(revokeButton));
  }
  if (line.state === 'pending') {
    return el('div', { class: 'child-phone is-pending' },
      // Plain text: the box above ("Perlu tindakan") has the action; a second look-alike link only confused.
      t('admin.home.phone_pending'));
  }
  return el('div', { class: 'child-phone is-none' },
    el('span', { class: 'child-phone-text' }, t('admin.home.phone_none')),
    linkButton(child));
}

// ═══ RENDER ═══

// data-focus names a control, so focus can follow it across re-renders.
function actionButton({ focus, busy, className, onClick, label, title, needsPc = true }, ...content) {
  return el('button', {
    type: 'button', class: className, disabled: busy, onClick, title,
    'data-focus': focus, 'data-needs-pc': needsPc, 'aria-label': label
  }, ...content);
}

function actionLink(focus, href, className, ...content) {
  return el('a', { href, class: `button ${className}`, 'data-focus': focus }, ...content);
}

function lockButton(username, sessionId, focus, className) {
  return actionButton({
    focus,
    className,
    busy: sessionId === null || isBusy(`lock:${sessionId}`) || isBusy(`logoff:${sessionId}`),
    title: sessionId === null ? t('admin.home.lock_unavailable') : null,
    onClick: () => openLockSheet({ username, sessionId })
  }, icon('lock', 18), t('admin.home.lock'));
}

// With the chat on and the page served through the VPS, a message goes into the chat as an important
// message; on the LAN, or with the chat off, it is the old message sheet.
function messageButton(username, focus, className, sid = '') {
  const viaChat = !!sid && chatTarget(store.settings) === 'vps';
  return actionButton({
    focus,
    className,
    busy: isBusy(`message:${username}`),
    needsPc: !viaChat,
    onClick: () => (viaChat ? location.assign(chatHref(sid, true)) : message(username))
  }, icon('message', 18), t('admin.home.message'));
}

// Chat: the conversation with this child through the VPS, or the same explanation the Obrolan tab gives.
function chatButton(sid, focus) {
  return actionButton({
    focus, className: 'btn btn-quiet', needsPc: false,
    onClick: () => {
      const target = chatTarget(store.settings);
      if (target === 'vps' && sid) {
        location.assign(chatHref(sid));
        return;
      }
      openSheet({
        title: t('admin.nav.chat'),
        subtitle: t(target === 'off' ? 'admin.home.chat_off_title' : 'admin.chat.lan_title'),
        content: el('p', { class: 'hint' }, t(target === 'off' ? 'admin.home.chat_off_body' : 'admin.chat.lan_body'))
      });
    }
  }, icon('message', 18), t('admin.home.chat'));
}

function statusLine(child) {
  const session = child.session;
  let state = 'offline';
  let text = child.lastSeen ? t('admin.home.offline_since', { time: formatTime(child.lastSeen) }) : t('admin.home.offline');
  if (session?.isLocked) {
    state = 'locked';
    text = t('admin.home.locked');
  } else if (session) {
    state = 'online';
    text = session.isAppLive && session.currentApp
      ? t('admin.home.online_app', { app: session.currentApp })
      : t('admin.home.online');
  }
  return el('div', { class: 'child-status' },
    el('span', { class: `child-dot is-${state}`, 'aria-hidden': 'true' }),
    // Only a window title is cut; "last seen" times wrap on narrow phones.
    el('span', { class: state === 'online' ? 'ellipsis' : null, title: text }, text));
}

// Through the VPS a page may not carry style attributes (CSP), so the width is set on the element, not in markup.
function fillBar(percent) {
  const bar = el('div', { class: 'child-fill' });
  bar.style.width = `${percent}%`;
  return bar;
}

function childCard(child) {
  const { userId, username } = child;
  const remaining = child.remainingMinutes;
  const low = child.hasLimit && remaining <= LOW_MINUTES;
  const percent = Math.min(100, Math.max(0, remaining / Math.max(child.totalAllowed, 1) * 100));
  const busy = isBusy(`grant:${userId}`);
  const user = encodeURIComponent(username);

  return el('article', { class: `card child-card${low ? ' is-low' : ''}`, 'aria-label': username },
    el('div', { class: 'child-head' },
      el('div', { class: 'child-avatar', 'aria-hidden': 'true' }, Array.from(username)[0]?.toUpperCase()),
      el('div', { class: 'child-who' },
        el('h3', { class: 'child-name ellipsis', title: username }, username),
        statusLine(child)),
      child.hasLimit ? el('div', { class: 'child-remaining' },
        el('div', { class: 'child-minutes' }, remaining),
        el('div', { class: 'child-unit' }, tn(remaining, 'admin.home.min_left_one', 'admin.home.min_left'))) : null),
    phoneLineNode(child),
    child.hasLimit
      ? el('div', {},
        el('div', { class: 'child-track', 'aria-hidden': 'true' },
          fillBar(percent)),
        el('div', { class: 'child-usage' },
          el('span', {}, t('admin.home.used', { used: child.usedMinutes, total: child.totalAllowed })),
          child.windowEnd ? el('span', {}, t('admin.home.until', { time: formatTime(child.windowEnd) })) : null))
      : el('div', { class: 'child-no-limit' }, t('admin.home.no_limit')),
    el('div', { class: 'child-steps' }, STEPS.map(minutes => {
      const text = minutes < 0 ? `−${-minutes}` : `+${minutes}`;
      return actionButton({
        focus: `grant:${userId}:${minutes}`,
        className: 'btn btn-raised btn-small',
        busy,
        onClick: () => grant(child, minutes)
      }, busy && tapped.get(userId) === minutes ? '…' : text);
    })),
    el('div', { class: 'child-actions' },
      lockButton(username, sessionIdOf(child.session), `lock:${userId}`, 'btn btn-quiet'),
      messageButton(username, `message:${userId}`, 'btn btn-quiet', child.sid),
      chatButton(child.sid, `chat:${userId}`),
      actionLink(`screen:${userId}`, `#/layar/${user}`, 'btn btn-quiet', icon('screen', 18), t('admin.home.screen')),
      actionLink(`schedule:${userId}`, `#/jadwal/${user}`, 'btn btn-quiet child-schedule', icon('calendar', 18), t('admin.nav.schedule'))));
}

function sessionRow(session) {
  const { username } = session;
  const sessionId = sessionIdOf(session);
  const detail = session.isLocked ? t('admin.home.locked')
    : session.isAppLive && session.currentApp ? session.currentApp
      : t('admin.home.online');
  return el('li', { class: 'home-row session-row' },
    el('div', { class: 'session-who' },
      el('strong', { class: 'ellipsis', title: username }, username),
      el('span', { class: 'session-app ellipsis', title: detail }, detail)),
    messageButton(username, `session-message:${sessionId}`, 'btn btn-small'),
    lockButton(username, sessionId, `session-lock:${sessionId}`, 'btn btn-small'));
}

function eventRow(event) {
  const key = EVENT_KEYS[event.kind];
  if (!key) return null;
  return el('li', { class: 'home-row event-row' },
    el('span', { class: 'event-time' }, event.time),
    el('span', { class: 'event-text' }, t(key, { user: event.username ?? t('admin.event.system_user') })));
}

function listCard(title, rows) {
  return el('section', { class: 'card home-list' },
    el('h3', {}, title),
    rows);
}

function vpsOutageStrip(outage) {
  const raw = String(outage?.since ?? '');
  const time = raw.length >= 16 && raw[10] === 'T' ? raw.slice(11, 16) : raw;
  return el('div', { class: 'banner banner-warning', role: 'status' }, t('admin.home.vps_outage', { time }));
}

const refreshPhones = () => loadVps(() => store.notify());

// One box for everything that waits for the admin; absent when there is nothing.
function actionBox({ phones, requests, turns, wrapUp }) {
  const rows = actionRows({ phones, requests, turns });
  if (!rows.length) return null;
  return el('section', { class: 'action-box', 'aria-labelledby': 'action-title' },
    el('h3', { class: 'action-title', id: 'action-title' },
      t('admin.action.title'), ' ', el('span', { class: 'action-count' }, rows.length)),
    rows.map(row => {
      if (row.type === 'phone') return phoneRow(row.device, refreshPhones);
      if (row.type === 'turn') return turnCard(row.turn, wrapUp);
      return createRequestCard({
        request: row.request,
        busy: isBusy(`request:${row.request.id}`),
        onApprove: minutes => approve(row.request, minutes),
        onDecline: () => decline(row.request)
      });
    }));
}

function view(model) {
  const { children, requests, others, events, board, turns, wrapUp, phones, vpsOutage } = model;
  const eventRows = events.map(eventRow).filter(Boolean);
  return [
    el('h2', { class: 'view-title home-title' }, t('admin.nav.home')),
    vpsOutage?.since ? vpsOutageStrip(vpsOutage) : null,
    actionBox({ phones, requests, turns, wrapUp }),
    board && children.length > 1
      ? turnStrip(board, turns.filter(turn => turn.status === 'COUNTDOWN' || turn.status === 'HANDOVER'))
      : null,
    children.length ? el('div', { class: 'home-grid' }, children.map(childCard)) : noChildren(),
    others.length ? listCard(t('admin.home.other_sessions'), el('ul', {}, others.map(sessionRow))) : null,
    listCard(t('admin.home.events'), eventRows.length
      ? el('ul', {}, eventRows)
      : el('p', { class: 'hint home-empty' }, t('admin.home.no_events')))
  ].filter(Boolean);
}

function readModel(data) {
  return {
    children: data.children ?? [],
    requests: (data.requests ?? []).filter(r => r.status === 'PENDING'),
    others: (data.sessions ?? []).filter(s => !s.isRestricted),
    events: data.events ?? [],
    board: data.turn ?? null,
    turns: data.turns ?? [],
    wrapUp: store.settings?.turnWrapUpMinutes ?? 0,
    phones: pendingPhones(vps.devices),
    phoneDevices: vps.devices,
    vpsEnabled: vps.enabled,
    vpsOutage: data.vpsOutage ?? null
  };
}

// Everything on screen, including which controls are busy.
function signatureOf({ children, requests, others, events, board, turns, wrapUp, phones, phoneDevices, vpsEnabled, vpsOutage }) {
  const keys = [
    ...phones.flatMap(d => [`phone:${d.id}`]),
    ...children.flatMap(c => [`grant:${c.userId}`, `message:${c.username}`,
      `lock:${c.session?.sessionId}`, `logoff:${c.session?.sessionId}`]),
    ...requests.map(r => `request:${r.id}`),
    ...turns.map(turn => `turn:${turn.id}`),
    ...others.flatMap(s => [`message:${s.username}`, `lock:${s.sessionId}`, `logoff:${s.sessionId}`])
  ];
  return JSON.stringify([children, requests, others, events, board, turns, wrapUp, phones, phoneDevices, vpsEnabled, store.online, vps.connected,
    store.settings?.viaVps, store.settings?.chatEnabled, vpsOutage, keys.filter(isBusy)]);
}

export function mount(root) {
  let signature = null;
  // The control to focus again once it exists and is enabled.
  let focusKey = null;

  function render() {
    if (!store.data) {
      if (signature === null) root.replaceChildren(skeleton());
      return;
    }
    const model = readModel(store.data);
    const next = signatureOf(model);
    if (next === signature) return;
    signature = next;

    const active = document.activeElement;
    if (root.contains(active)) focusKey = active.dataset.focus ?? null;
    else if (active !== document.body) focusKey = null;

    root.replaceChildren(...view(model));
    applyOnline(root);

    if (!focusKey) return;
    const target = [...root.querySelectorAll('[data-focus]')].find(node => node.dataset.focus === focusKey);
    target?.focus({ preventScroll: true });
    if (document.activeElement === target) focusKey = null;
  }

  // The device list is the VPS's, not the dashboard's: ask again about as often as the dashboard polls.
  const unsubscribe = store.subscribe(() => {
    if (Date.now() - vps.loadedAt > VPS_EVERY_MS) refreshPhones();
    render();
  });
  refreshPhones();
  render();
  return { unmount: unsubscribe };
}
