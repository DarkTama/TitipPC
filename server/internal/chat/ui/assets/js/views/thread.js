import { el, clear, icon, iconButton } from '../dom.js';
import { t, errorText } from '../i18n.js';
import { CHAT } from '../config.js';
import { imageUrl } from '../api.js';
import { buildItems } from '../grouping.js';
import { receipt } from '../ticks.js';
import { kindRenderer, nameBadge, presenceNote } from '../registry.js';
import { presenceLine, onlineCount } from '../presence.js';
import { avatar } from './avatar.js';
import { loadOlder } from '../store.js';
import { openSheet, toast } from './sheet.js';
import { openImage } from './image-viewer.js';
import { createComposer } from './composer.js';
import { alertOf, statusOf } from '../alerts.js';
import { formatDay, formatTime } from '../datefmt.js';

const currentLang = () => document.documentElement.lang || 'id';

// Who a viewer may see in a conversation. An observer (the admin reading a chat they are not in) is
// hidden from everyone else: a child never sees the admin listed in a sibling chat. The admin sees all.
export function visibleMembers(conv, me) {
  const all = conv.members || [];
  if (me && me.role === 'admin') return all;
  return all.filter((m) => m.mode !== 'observer' || (me && m.personId === me.personId));
}

// True when the viewer only reads this conversation (the admin in a chat between two children).
export function isObserved(conv, me) {
  const mem = me ? (conv.members || []).find((m) => m.personId === me.personId) : null;
  return !!mem && mem.mode === 'observer';
}

export function convTitle(conv, me) {
  if (conv.title) return conv.title;
  // Everyone is in the family group, so a child sees "Keluarga" instead of a list of names.
  if (conv.kind === 'group' && me && me.role !== 'admin') return t('chat.r6.family_title');
  const others = visibleMembers(conv, me).filter((m) => !me || m.personId !== me.personId);
  const names = others.map((m) => m.name).filter(Boolean);
  // The admin reading two children's private chat sees "Kakak ↔ Adik".
  if (conv.kind === 'direct' && isObserved(conv, me)) return names.join(' ↔ ') || t('chat.conv_untitled');
  return names.join(', ') || t('chat.conv_untitled');
}

// The other person of a direct chat (the one whose presence the header and the list show).
export function otherMember(conv, me) {
  return visibleMembers(conv, me).find((m) => !me || m.personId !== me.personId) || null;
}

export function memberName(conv, personId) {
  const m = (conv.members || []).find((x) => x.personId === personId);
  return m ? m.name : '';
}

// The badge label for one member (null when no layer registered one for them).
export function memberBadge(conv, personId) {
  return nameBadge((conv.members || []).find((x) => x.personId === personId));
}

// A direct chat is named after the other person, so it carries that person's badge too.
export function titleBadge(conv, me) {
  if (conv.title || conv.kind !== 'direct' || isObserved(conv, me)) return null;
  const other = visibleMembers(conv, me).find((m) => !me || m.personId !== me.personId);
  return other ? nameBadge(other) : null;
}

// A name with its badge, as DOM children.
export function nameNodes(name, label) {
  return label ? [name, el('span', { class: 'name-badge', text: label })] : [name];
}

function timeLabel(sec, tz) {
  return formatTime(sec, currentLang(), { tz });
}
function dayLabel(item, tz) {
  if (item.relative === 'today') return t('chat.today');
  if (item.relative === 'yesterday') return t('chat.yesterday');
  return formatDay(item.sec, currentLang(), { tz });
}

export function createThread(ctx) {
  const { store, tz } = ctx;
  const composer = createComposer(ctx);
  const title = el('h1', { class: 'thread-title' });
  const sub = el('p', { class: 'thread-sub muted' });
  const back = iconButton('back', t('chat.back'), () => ctx.navigate('#/chat'), { class: 'icon-btn thread-back' });
  const avatarSlot = el('span', { class: 'thread-avatar' });
  const head = el('header', { class: 'thread-head' }, back, avatarSlot, el('div', { class: 'thread-heading' }, title, sub));
  const strip = ctx.statusNode();
  const scroller = el('div', { class: 'thread-scroll', tabindex: '0', role: 'log', 'aria-live': 'polite' });
  const empty = el('p', { class: 'thread-empty muted', hidden: true, text: t('chat.empty') });
  const root = el('section', { class: 'thread', hidden: true }, head, strip, scroller, empty, composer.root);
  composer.bindDrop(root);

  let convId = 0;
  let stick = true;
  let loadingOlder = false;
  const blobUrls = new Map();
  const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function blobUrl(item) {
    if (!item.blob) return '';
    let u = blobUrls.get(item.clientId);
    if (!u) {
      u = URL.createObjectURL(item.blob);
      blobUrls.set(item.clientId, u);
    }
    return u;
  }

  function stateIcon(m, conv, me) {
    if (m.local) {
      if (m.state === 'failed' || m.state === 'needs-confirm') return el('span', { class: 'tick tick-warn', title: t('chat.outbox.failed') }, icon('warn', 14));
      if (m.state === 'acked') return el('span', { class: 'tick', title: t('chat.sent') }, icon('check', 14));
      return el('span', { class: 'tick tick-wait', title: t('chat.outbox.pending') }, icon('clock', 14));
    }
    if (m.deleted || m.sender !== me.personId) return null;
    const r = receipt({ msg: m, members: conv.members, reads: conv.reads, meId: me.personId });
    if (r.state === 'read') return el('span', { class: 'tick tick-read', title: t(r.key, { n: r.n, m: r.m }) }, icon('checks', 14), el('span', { class: 'tick-text', text: t(r.key, { n: r.n, m: r.m }) }));
    return el('span', { class: 'tick', title: t('chat.sent') }, icon('check', 14));
  }

  function replyQuote(m, conv) {
    if (!m.replyTo) return null;
    const q = store.find(conv.id, m.replyTo);
    if (!q || q.deleted) {
      return el('div', { class: 'quote quote-gone' }, el('span', { class: 'muted', text: t('chat.unavailable') }));
    }
    const text = q.kind === 'image' ? t(q.imageDeleted ? 'chat.image.deleted' : 'chat.image.label') : q.body || t('chat.unavailable');
    return el('button', { type: 'button', class: 'quote', onclick: () => scrollToMsg(q.id) }, el('strong', {}, ...nameNodes(memberName(conv, q.sender) || t('chat.system'), memberBadge(conv, q.sender))), el('span', { text: text.slice(0, 120) }));
  }

  function scrollToMsg(id) {
    const node = scroller.querySelector(`[data-id="${id}"]`);
    if (node) {
      stick = false;
      node.scrollIntoView({ block: 'center' });
      node.classList.add('flash');
      setTimeout(() => node.classList.remove('flash'), 1200);
    }
  }

  function bodyOf(m, conv, me, mine) {
    if (m.deleted) {
      const kids = [el('span', { class: 'muted', text: t('chat.deleted') })];
      if (m.original) kids.push(el('span', { class: 'original', text: t('chat.deleted_original', { text: m.original }) }));
      return el('div', { class: 'bubble-body tomb' }, kids);
    }
    if (m.kind === 'text') {
      const al = alertOf(m);
      if (!al) return el('div', { class: 'bubble-body', text: m.body });
      // Everyone sees the tag; only the admin sees the status line (bubble() adds it).
      return el('div', { class: 'bubble-body bubble-alert' }, el('span', { class: 'level-tag level-' + al.level, text: t('alert.tag.' + al.level) }), el('p', { class: 'alert-text', text: m.body }));
    }
    if (m.kind === 'image' && m.imageDeleted) {
      const gone = el('div', { class: 'bubble-body' }, el('p', { class: 'img-gone img-deleted muted', 'data-photo-deleted': '1' }, icon('imageoff', 20), el('span', { text: t('chat.image.deleted') })));
      if (m.body) gone.append(el('p', { class: 'caption', text: m.body }));
      return gone;
    }
    if (m.kind === 'image') {
      // A GIF plays in the bubble (its own file, not the still thumbnail). With reduced motion it shows the
      // first frame with a play control; the tap on the control plays it.
      const gif = !!(m.payload && m.payload.mime === 'image/gif');
      const still = gif && !m.local && reducedMotion();
      const src = m.local ? blobUrl(m) : m.imageId ? imageUrl(m.imageId, !gif || still) : '';
      const wrap = el('div', { class: 'bubble-body' });
      if (src) {
        const img = el('img', { class: 'chat-img', src, alt: t('chat.image.alt'), loading: 'lazy', decoding: 'async' });
        const btn = el('button', { type: 'button', class: 'img-btn', 'aria-label': t('chat.image.open'), onclick: () => (m.imageId ? openImage({ imageId: m.imageId, caption: m.body, gif }) : openImage({ src, caption: m.body, gif })) }, img);
        img.addEventListener('error', () => btn.replaceWith(el('p', { class: 'img-gone muted', text: t('chat.image.gone') })));
        if (gif) {
          const box = el('div', { class: 'gif-box' }, btn, el('span', { class: 'gif-badge', 'aria-hidden': 'true', text: t('chat.r7.gif_badge') }));
          if (still) {
            const play = el('button', { type: 'button', class: 'gif-play', 'aria-label': t('chat.r7.gif_play'), onclick: () => { img.src = imageUrl(m.imageId, false); play.remove(); } }, icon('play', 24));
            box.append(play);
          }
          wrap.append(box);
        } else {
          wrap.append(btn);
        }
      } else {
        wrap.append(el('p', { class: 'img-gone muted', text: t('chat.image.gone') }));
      }
      if (m.body) wrap.append(el('p', { class: 'caption', text: m.body }));
      return wrap;
    }
    const render = kindRenderer(m.kind);
    if (render) {
      const node = render({ msg: m, mine, me, conv, members: conv.members, ...ctx.kindCtx });
      if (node) return el('div', { class: 'bubble-body bubble-kind' }, node);
    }
    if (m.local) return el('div', { class: 'bubble-body bubble-kind' }, el('p', { class: 'pending-card', text: t('chat.outbox.ask_pending') }));
    return el('div', { class: 'bubble-body' }, el('span', { class: 'muted', text: t('chat.unavailable') }));
  }

  // Under a Penting or Mendesak the admin sent: where it got to, whether it was read, the answer.
  function alertStatus(m, conv, me) {
    const al = alertOf(m);
    if (!al || m.local || m.sender !== me.personId || me.role !== 'admin') return null;
    const read = receipt({ msg: m, members: conv.members, reads: conv.reads, meId: me.personId }).state === 'read';
    const st = statusOf(al, { read });
    const line = el('div', { class: 'alert-status status-' + al.status, role: 'status' }, el('span', { text: t(st.key) }));
    if (st.read) line.append(el('span', { class: 'alert-read', text: t('alert.status.read') }));
    if (st.answered) line.append(el('button', { type: 'button', class: 'alert-answer-link', text: t('alert.status.view_answer'), onclick: () => scrollToMsg(al.answerId) }));
    return line;
  }

  function localActions(m) {
    if (m.state === 'failed') {
      return el('div', { class: 'local-actions' }, el('span', { class: 'local-err', text: t('chat.outbox.failed') }), el('button', { type: 'button', class: 'btn btn-small', text: t('chat.outbox.retry'), onclick: () => ctx.retryLocal(m.clientId) }), el('button', { type: 'button', class: 'btn btn-small btn-danger', text: t('chat.outbox.delete'), onclick: () => ctx.discardLocal(m.clientId) }));
    }
    if (m.state === 'needs-confirm') {
      return el('div', { class: 'local-actions' }, el('span', { class: 'local-err', text: t('chat.outbox.resend_q') }), el('button', { type: 'button', class: 'btn btn-small', text: t('chat.outbox.resend'), onclick: () => ctx.retryLocal(m.clientId) }), el('button', { type: 'button', class: 'btn btn-small btn-danger', text: t('chat.outbox.delete'), onclick: () => ctx.discardLocal(m.clientId) }));
    }
    return null;
  }

  function menu(m, conv, me, mine) {
    const items = [];
    if (!m.local && !m.deleted && conv.canPost !== false) {
      items.push({ label: t('chat.reply'), icon: 'reply', run: () => composer.setReply({ id: m.id, name: mine ? t('chat.you') : memberName(conv, m.sender), preview: (m.kind === 'image' ? t(m.imageDeleted ? 'chat.image.deleted' : 'chat.image.label') : m.body || '').slice(0, 80) }) });
    }
    const withinWindow = Date.now() / 1000 - m.createdAt <= CHAT.deleteWindowSec;
    if (!m.local && !m.deleted && ((mine && withinWindow) || me.role === 'admin')) {
      items.push({ label: t('chat.delete'), icon: 'trash', danger: true, run: () => deleteMsg(m) });
    }
    if (!items.length) return;
    const body = el('div', { class: 'menu' }, items.map((it) => el('button', { type: 'button', class: 'menu-item' + (it.danger ? ' danger' : ''), onclick: () => { sheet.close(); it.run(); } }, icon(it.icon), el('span', { text: it.label }))));
    const sheet = openSheet({ title: t('chat.message'), body });
  }

  async function deleteMsg(m) {
    try {
      await ctx.api.deleteMsg(m.id);
    } catch (e) {
      toast(errorText(e && e.code), { kind: 'error' });
    }
  }

  function bubble(entry, conv, me) {
    const m = entry.msg;
    const mine = m.local ? true : m.sender === me.personId;
    const cls = ['msg', mine ? 'mine' : 'theirs', entry.first ? 'first' : '', entry.last ? 'last' : '', m.local ? 'local' : '', m.deleted ? 'deleted' : '', 'kind-' + (m.kind || 'text')].filter(Boolean).join(' ');
    const row = el('div', { class: cls, 'data-id': m.local ? undefined : m.id, 'data-client': m.local ? m.clientId : undefined });
    const showName = !mine && entry.first && conv.kind !== 'direct' && m.sender !== 0;
    const inner = el('div', { class: 'bubble' });
    if (showName) inner.append(el('div', { class: 'sender' }, ...nameNodes(memberName(conv, m.sender) || t('chat.system'), memberBadge(conv, m.sender))));
    const q = replyQuote(m, conv);
    if (q) inner.append(q);
    inner.append(bodyOf(m, conv, me, mine));
    const as = alertStatus(m, conv, me);
    if (as) inner.append(as);
    const meta = el('div', { class: 'meta' });
    if (entry.last || m.local) meta.append(el('time', { text: timeLabel(entry.sec, tz) }));
    const st = stateIcon(m, conv, me);
    if (st && (entry.last || m.local)) meta.append(st);
    if (meta.childNodes.length) inner.append(meta);
    row.append(inner);
    const la = m.local ? localActions(m) : null;
    if (la) row.append(la);
    if (!m.local && !m.deleted) {
      row.append(iconButton('more', t('chat.message_menu'), () => menu(m, conv, me, mine), { class: 'icon-btn msg-more' }));
      let timer = null;
      const cancel = () => clearTimeout(timer);
      inner.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse') return;
        timer = setTimeout(() => menu(m, conv, me, mine), 450);
      });
      for (const ev of ['pointerup', 'pointermove', 'pointercancel', 'pointerleave']) inner.addEventListener(ev, cancel);
      inner.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        menu(m, conv, me, mine);
      });
    }
    return row;
  }

  function systemLine(entry) {
    const m = entry.msg;
    const render = m.kind !== 'text' ? kindRenderer(m.kind) : null;
    const node = render && render({ msg: m, mine: false, me: store.me(), conv: store.conv(convId), members: store.conv(convId).members, ...ctx.kindCtx });
    return el('div', { class: 'msg system', 'data-id': m.id }, node || el('p', { class: 'system-line muted', text: m.body }));
  }

  function render() {
    const conv = store.conv(convId);
    const me = store.me();
    if (!conv || !me) return;
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    const fromBottom = scroller.scrollHeight - scroller.scrollTop;
    const items = buildItems(store.thread(convId), { tz, gapSec: CHAT.groupGapSec, nowSec: Date.now() / 1000 });
    clear(scroller);
    if (conv.more) {
      scroller.append(el('button', { type: 'button', class: 'btn btn-small older', text: t('chat.older'), onclick: () => older() }));
    }
    const keep = new Set();
    for (const it of items) {
      if (it.type === 'sep') {
        scroller.append(el('div', { class: 'day-sep', role: 'separator' }, el('span', { text: dayLabel(it, tz) })));
        continue;
      }
      if (it.msg.local) keep.add(it.msg.clientId);
      scroller.append(it.system ? systemLine(it) : bubble(it, conv, me));
    }
    for (const [id, url] of blobUrls) {
      if (!keep.has(id)) {
        URL.revokeObjectURL(url);
        blobUrls.delete(id);
      }
    }
    empty.hidden = items.length > 0 || conv.more !== false || !conv.loaded;
    title.replaceChildren(...nameNodes(convTitle(conv, me), titleBadge(conv, me)));
    renderHeaderSub(conv, me);
    const last = items[items.length - 1];
    if (stick || nearBottom || (last && last.msg && last.msg.local)) scroller.scrollTop = scroller.scrollHeight;
    else scroller.scrollTop = scroller.scrollHeight - fromBottom;
  }

  // The line under the title: who is in the chat and who is online. Only this element is redrawn when
  // presence changes or a minute passes, never the thread.
  function renderHeaderSub(conv, me) {
    const nowSec = Math.floor(Date.now() / 1000);
    const opts = { t, lang: currentLang(), tz };
    sub.replaceChildren();
    sub.classList.remove('has-members');
    if (isObserved(conv, me)) {
      sub.textContent = t('chat.r6.read_only');
      avatarSlot.replaceChildren(avatar(convTitle(conv, me), null, { size: 'sm' }));
      return;
    }
    if (conv.kind === 'direct') {
      const other = otherMember(conv, me);
      avatarSlot.replaceChildren(avatar(convTitle(conv, me), other, { size: 'sm' }));
      const line = presenceLine(other, nowSec, opts);
      // "di PC" (the family layer, admin only): after "online", or instead of the last-seen line.
      const note = other ? presenceNote(other) : null;
      const text = note ? (line.online ? line.text + ' · ' + note : note) : line.text;
      sub.append(el('span', { class: 'presence' + (line.online ? ' is-online' : ''), text }));
      return;
    }
    avatarSlot.replaceChildren(avatar(convTitle(conv, me), null, { size: 'sm' }));
    const members = visibleMembers(conv, me).filter((m) => m.mode !== 'observer');
    sub.classList.add('has-members');
    sub.append(el('span', { class: 'presence-count' + (onlineCount(members, me.personId) > 0 ? ' is-online' : ''), text: t('chat.r7.online_n', { n: onlineCount(members, me.personId) }) }));
    for (const m of members) {
      const b = nameBadge(m);
      const on = m.personId === me.personId || m.online;
      const note = on ? presenceNote(m) : null;
      sub.append(el('span', { class: 'member' }, el('span', { class: 'pdot pdot-inline' + (on ? '' : ' off'), role: 'img', 'aria-label': on ? t('chat.r7.dot_online') : undefined, 'aria-hidden': on ? undefined : 'true' }), b ? `${m.name} (${b})` : m.name, note ? el('span', { class: 'member-note', text: note }) : null));
    }
  }

  function refreshHeader() {
    const conv = store.conv(convId);
    const me = store.me();
    if (convId && conv && me && !root.hidden) renderHeaderSub(conv, me);
  }
  store.onPresence(refreshHeader);
  setInterval(refreshHeader, 60000); // "terakhir dilihat 10 menit lalu" ages without a new frame

  async function older() {
    if (loadingOlder) return;
    loadingOlder = true;
    stick = false;
    try {
      await loadOlder(ctx.api, store, convId);
    } catch (e) {
      toast(t('chat.error.generic'), { kind: 'error' });
    } finally {
      loadingOlder = false;
    }
  }

  scroller.addEventListener('scroll', () => {
    stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    const conv = store.conv(convId);
    if (scroller.scrollTop < 60 && conv && conv.more) older();
  });

  store.subscribe(() => {
    if (convId && !root.hidden) render();
  });

  return {
    root,
    open(id) {
      convId = id;
      stick = true;
      const conv = store.conv(id);
      const me = store.me();
      const mem = conv && me ? (conv.members || []).find((m) => m.personId === me.personId) : null;
      const canPost = !mem || mem.mode !== 'observer';
      if (conv) conv.canPost = canPost;
      root.hidden = false;
      composer.open(id, { canPost });
      render();
    },
    close() {
      convId = 0;
      root.hidden = true;
    },
    current: () => convId,
    composer,
  };
}
