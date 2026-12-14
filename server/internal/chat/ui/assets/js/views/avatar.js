// A round initial for a conversation, with the green "online" dot of the other person in a direct chat.
import { el } from '../dom.js';
import { t } from '../i18n.js';

// name: the title shown next to it; other: the member whose presence the dot shows (null: no dot).
export function avatar(name, other, { size = 'md' } = {}) {
  const letter = [...String(name || '').trim()][0] || '?';
  const node = el('span', { class: 'avatar avatar-' + size, 'aria-hidden': 'true' }, el('span', { class: 'avatar-letter', text: letter.toUpperCase() }));
  if (other && other.online) node.append(el('span', { class: 'pdot', role: 'img', 'aria-label': t('chat.r7.dot_online') }));
  return node;
}
