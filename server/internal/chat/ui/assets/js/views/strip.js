// The status strip's DOM: one state, drawn in several places (list, thread, tabs, settings).
// What it says is decided by statusstrip.js; the layer above adds notes through registry.js.
import { el, clear, iconButton } from '../dom.js';
import { t } from '../i18n.js';
import { stripNote, settleDismissed } from '../statusstrip.js';
import { statusNotes } from '../registry.js';

// net() answers { down, downMs, navOnline } for the connection note.
export function createStatusStrips({ net }) {
  const dismissed = new Set();
  const nodes = new Set();
  let note = null;

  function paint(node) {
    const sig = note ? note.id + '|' + (note.key || note.text) + '|' + note.tone : '';
    if (node._sig === sig) return;
    node._sig = sig;
    node.hidden = !note;
    clear(node);
    if (!note) return;
    node.dataset.tone = note.tone;
    if (note.spinner) node.append(el('span', { class: 'strip-spin', 'aria-hidden': 'true' }));
    node.append(el('span', { class: 'strip-text', text: note.key ? t(note.key) : note.text }));
    if (note.dismissible) {
      const id = note.id;
      node.append(
        iconButton('close', t('chat.r7.dismiss'), () => {
          dismissed.add(id);
          update();
        }, { class: 'icon-btn strip-close' }),
      );
    }
  }

  function update() {
    const notes = statusNotes();
    settleDismissed(dismissed, notes);
    note = stripNote({ net: net(), providerNotes: notes, dismissed });
    for (const n of [...nodes]) {
      if (n.isConnected) n._was = true;
      else if (n._was) {
        nodes.delete(n); // a closed sheet's copy
        continue;
      }
      paint(n);
    }
  }

  return {
    update,
    // A new strip element for one place; it follows the shared state from now on.
    make() {
      const node = el('div', { class: 'status-strip', role: 'status', hidden: true });
      nodes.add(node);
      paint(node);
      return node;
    },
    current: () => note,
  };
}
