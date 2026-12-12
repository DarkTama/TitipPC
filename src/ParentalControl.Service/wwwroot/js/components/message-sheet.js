// Message sheet: a text to the child's PC. Used when the chat is off or this PC has no VPS pairing; with the chat on, the
// Pesan button opens the chat instead. The popup always opens on the monitor where the child is working.
//
// openMessageSheet({ username, onSubmit({ message, level, urgency, customOptions }) }) -> { close() }
//   message: required, trimmed; Send stays disabled while blank (a line under the field says so) and turns on as soon as text is typed.
//   The level names and their order are the chat's: Penting, then Mendesak.
//   level: 'important' (Penting: Oke / Buka chat, closes after 60 s) | 'urgent' (Mendesak: stays until answered, answer options).
//   urgency: the same as the old word, 'NORMAL' | 'URGENT'.
//   customOptions: Mendesak only (max 6, 60 characters each): chips with "|" removed and blanks ignored, joined with "|"; null when none.
//   A non-empty answer typed in the new-answer field but not yet added counts as one more chip.
//   The sheet closes first, then onSubmit runs once. Send carries data-needs-pc.
// Depends on dom, icon, sheet and i18n only.
import { el, icon } from '/assets/js/components/dom.js';
import { openSheet } from '/assets/js/components/sheet.js';
import { t } from '/assets/js/i18n.js';

const MAX_OPTIONS = 6;
const MAX_OPTION_CHARS = 60;
let groupCount = 0;

export function openMessageSheet({ username, onSubmit }) {
  const options = [];
  let level = 'important';
  let submitted = false;

  const textarea = el('textarea', {
    class: 'field', rows: 3, 'aria-label': t('component.message.label'), onInput: refreshSend
  });

  const chipList = el('div', { class: 'option-chips' });

  function renderOptions() {
    chipList.replaceChildren(...options.map((option, index) => el('span', { class: 'chip chip-removable' },
      option,
      el('button', {
        type: 'button', class: 'chip-remove',
        'aria-label': t('component.message.option_remove', { option }),
        onClick: () => { options.splice(index, 1); renderOptions(); }
      }, icon('close', 16)))));
  }

  const addInput = el('input', {
    type: 'text', class: 'field', maxlength: 60, autocomplete: 'off',
    placeholder: t('component.message.option_new'), 'aria-label': t('component.message.option_new'),
    onKeydown: e => { if (e.key === 'Enter') { e.preventDefault(); addOption(); } }
  });

  function addOption() {
    const clean = addInput.value.replace(/\|/g, '').trim().slice(0, MAX_OPTION_CHARS);
    addInput.value = '';
    if (!clean || options.length >= MAX_OPTIONS || options.includes(clean)) return;
    options.push(clean);
    renderOptions();
  }

  // Penting or Mendesak: two choices, one always selected. Answer options exist only for a Mendesak.
  const levelLabelId = `message-level-${++groupCount}`;
  const levelButtons = ['important', 'urgent'].map(value => el('button', {
    type: 'button', role: 'radio', class: 'chip', 'data-level': value,
    onClick: () => { level = value; renderLevel(); }
  }, value === 'urgent' ? t('component.message.level_urgent') : t('component.message.level_important')));
  const levelGroup = el('div', { class: 'chip-row', role: 'radiogroup', 'aria-labelledby': levelLabelId }, ...levelButtons);
  const optionsGroup = el('div', { class: 'sheet-group' },
    el('span', { class: 'field-label' }, t('component.message.options')),
    chipList,
    el('p', { class: 'sheet-note' }, t('component.message.options_hint')),
    el('div', { class: 'option-add' }, addInput,
      el('button', { type: 'button', class: 'btn btn-raised btn-small', onClick: addOption },
        t('component.message.option_add'))));
  const note = el('p', { class: 'sheet-note' });

  function renderLevel() {
    for (const b of levelButtons) {
      const on = b.dataset.level === level;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    optionsGroup.hidden = level !== 'urgent';
    note.textContent = level === 'urgent'
      ? t('component.message.note_urgent', { user: username })
      : t('component.message.note_important', { user: username });
  }

  // Send turns on as soon as there is text; until then a line says why it is off.
  const sendHint = el('p', { class: 'sheet-note' }, t('component.message.send_hint'));
  function refreshSend() {
    const has = Boolean(textarea.value.trim());
    send.disabled = !has;
    sendHint.hidden = has;
  }

  function submitMessage() {
    const message = textarea.value.trim();
    if (!message || submitted) return;
    submitted = true;
    const pending = addInput.value.replace(/\|/g, '').trim().slice(0, MAX_OPTION_CHARS);
    const answers = level !== 'urgent' ? [] : pending && options.length < MAX_OPTIONS && !options.includes(pending) ? [...options, pending] : options;
    sheet.close();
    onSubmit({
      message,
      level,
      urgency: level === 'urgent' ? 'URGENT' : 'NORMAL',
      customOptions: answers.length ? answers.join('|') : null
    });
  }

  const send = el('button', {
    type: 'button', class: 'btn btn-primary btn-block', 'data-needs-pc': true, disabled: true,
    onClick: submitMessage
  }, t('component.message.send'));

  const sheet = openSheet({
    title: t('component.message.title', { user: username }),
    content: el('div', { class: 'sheet-stack' },
      textarea,
      sendHint,
      el('div', { class: 'sheet-group' },
        el('span', { class: 'field-label', id: levelLabelId }, t('component.message.level')),
        levelGroup),
      optionsGroup,
      send,
      note)
  });

  renderOptions();
  renderLevel();
  return { close: () => sheet.close() };
}
