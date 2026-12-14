import { el, clear, iconButton } from '../dom.js';
import { t } from '../i18n.js';
import { BRAND } from '../brand.js';
import { headerActionList } from '../registry.js';
import { convTitle, titleBadge, nameNodes, isObserved, otherMember } from './thread.js';
import { avatar } from './avatar.js';

// The other person of a direct chat the viewer takes part in (null for groups and for chats only read).
const directOther = (c, me) => (c.kind === 'direct' && !isObserved(c, me) ? otherMember(c, me) : null);

function preview(conv, store) {
  const th = store.thread(conv.id);
  const last = th[th.length - 1];
  if (!last) return '';
  if (last.deleted) return t('chat.deleted');
  if (last.kind === 'image') return t(last.imageDeleted ? 'chat.image.deleted' : 'chat.image.label');
  if (last.kind === 'text') return last.body.slice(0, 80);
  return '';
}

export function createList(ctx) {
  const { store } = ctx;
  const title = el('h1', { class: 'list-title', text: BRAND.appName });
  const actions = el('div', { class: 'list-actions' });
  const strip = ctx.statusNode();
  const body = el('ul', { class: 'conv-list' });
  const root = el('nav', { class: 'list', 'aria-label': t('chat.conversations') }, el('header', { class: 'list-head' }, title, actions), strip, body);
  let activeId = 0;

  function renderActions() {
    clear(actions);
    for (const make of headerActionList()) {
      try {
        const n = make(ctx.kindCtx);
        if (n) actions.append(n);
      } catch {
        /* one broken action must not hide the rest */
      }
    }
    actions.append(iconButton('gear', t('chat.settings'), () => ctx.navigate('#/settings')));
  }

  function render() {
    const me = store.me();
    clear(body);
    // The admin's own chats first; the chats between children, which the admin only reads, in a section after them.
    const all = store.convList();
    const mine = all.filter((c) => !isObserved(c, me));
    const observed = all.filter((c) => isObserved(c, me));
    for (const c of [...mine, ...(observed.length ? [null] : []), ...observed]) {
      if (!c) {
        body.append(el('li', { class: 'conv-section', role: 'presentation', text: t('chat.r6.observed') }));
        continue;
      }
      const unread = c.unread;
      const a = el(
        'a',
        { class: 'conv' + (c.id === activeId ? ' active' : ''), href: '#/c/' + c.id, 'aria-current': c.id === activeId ? 'true' : undefined },
        avatar(convTitle(c, me), directOther(c, me)),
        el('span', { class: 'conv-main' }, el('span', { class: 'conv-name' }, ...nameNodes(convTitle(c, me), titleBadge(c, me))), el('span', { class: 'conv-prev muted', text: preview(c, store) })),
        unread > 0 ? el('span', { class: 'badge', 'aria-label': t('chat.unread', { n: unread }), text: unread > 99 ? '99+' : String(unread) }) : null,
      );
      body.append(el('li', null, a));
    }
    if (!body.firstChild) body.append(el('li', { class: 'empty muted', text: t('chat.no_convs') }));
  }

  store.subscribe(render);
  store.onPresence(render);
  renderActions();
  return {
    root,
    render,
    renderActions,
    setActive(id) {
      activeId = id;
      render();
    },
  };
}
