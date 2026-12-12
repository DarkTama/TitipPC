import { el, icon, iconButton } from '../dom.js';
import { t, errorText } from '../i18n.js';
import { CHAT } from '../config.js';
import { pack } from '../imagepack.js';
import { toast } from './sheet.js';
import { createAlertState, takeChatOpen, LEVELS, MAX_OPTION_CHARS } from '../alerts.js';

// A client id for a message sent straight over REST (a Penting or Mendesak is never queued offline:
// a popup that arrives hours late is worse than an error the admin sees now).
const newClientId = () => 'a' + Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

// The message box. Drafts are kept per conversation while the page is open.
export function createComposer(ctx) {
  const drafts = new Map();
  let convId = 0;
  let reply = null;
  let busy = false;
  let canAlert = false;
  const alertState = createAlertState(() => (ctx.store.meta().promptPresets || []));

  // ---- the level picker (admin only) and the answer options of a Mendesak ----
  const levelBtns = LEVELS.map((lv) =>
    el('button', { type: 'button', class: 'level-btn level-' + lv, role: 'radio', 'aria-checked': 'false', 'data-level': lv, text: t('alert.level.' + lv), onclick: () => composer.setLevel(lv) }),
  );
  const levelBar = el('div', { class: 'level-bar', role: 'radiogroup', 'aria-label': t('alert.level.label'), hidden: true }, levelBtns);
  const optionList = el('ul', { class: 'alert-chips', 'aria-label': t('alert.options.label') });
  const optionInput = el('input', { type: 'text', class: 'field alert-option-input', id: 'alert-option-input', maxlength: MAX_OPTION_CHARS, autocomplete: 'off', enterkeyhint: 'done' });
  const optionAdd = el('button', { type: 'button', class: 'btn alert-option-add', text: t('alert.options.add_btn') });
  const optionNote = el('p', { class: 'alert-note muted', role: 'status' });
  const optionsRow = el(
    'div', { class: 'alert-options', hidden: true },
    el('span', { class: 'alert-options-title', text: t('alert.options.label') }),
    optionList,
    el('label', { class: 'alert-option-label', for: 'alert-option-input', text: t('alert.options.add') }),
    el('div', { class: 'alert-option-add-row' }, optionInput, optionAdd),
    optionNote,
  );

  function renderAlert() {
    levelBar.hidden = !canAlert;
    for (const b of levelBtns) {
      const on = b.dataset.level === alertState.level;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.classList.toggle('on', on);
    }
    optionsRow.hidden = !canAlert || !alertState.showOptions;
    while (optionList.firstChild) optionList.removeChild(optionList.firstChild);
    alertState.options.forEach((o, i) => {
      optionList.append(
        el('li', { class: 'alert-chip' }, el('span', { text: o }), el('button', { type: 'button', class: 'alert-chip-x', 'aria-label': t('alert.options.remove', { text: o }), onclick: () => { alertState.remove(i); optionNote.textContent = ''; renderAlert(); } }, icon('close', 16))),
      );
    });
  }

  function addOption() {
    const bad = alertState.add(optionInput.value);
    optionNote.textContent = bad && bad !== 'empty' ? t('alert.options.' + bad) : '';
    if (!bad) optionInput.value = '';
    renderAlert();
    optionInput.focus();
  }
  optionAdd.addEventListener('click', addOption);
  optionInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      addOption();
    }
  });

  const area = el('textarea', {
    class: 'field composer-input',
    rows: 1,
    maxlength: CHAT.messageChars,
    placeholder: t('chat.placeholder'),
    'aria-label': t('chat.placeholder'),
    enterkeyhint: 'send',
  });
  const counter = el('span', { class: 'composer-count muted', hidden: true });
  const replyBar = el('div', { class: 'reply-bar', hidden: true });
  const fileInput = el('input', { type: 'file', accept: 'image/*', hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
  const status = el('div', { class: 'composer-status muted', role: 'status', hidden: true });
  const attachBtn = iconButton('attach', t('chat.attach'), () => fileInput.click(), { class: 'icon-btn composer-attach' });
  const sendBtn = el('button', { type: 'button', class: 'btn btn-primary composer-send', 'aria-label': t('chat.send') }, icon('send'));
  const root = el('div', { class: 'composer' }, levelBar, optionsRow, replyBar, status, el('div', { class: 'composer-row' }, attachBtn, el('div', { class: 'composer-field' }, area, counter), sendBtn), fileInput);

  function grow() {
    area.style.height = 'auto';
    area.style.height = Math.min(area.scrollHeight, 160) + 'px';
    const left = CHAT.messageChars - area.value.length;
    counter.hidden = left > 200;
    counter.textContent = String(left);
  }

  function renderReply() {
    while (replyBar.firstChild) replyBar.removeChild(replyBar.firstChild);
    replyBar.hidden = !reply;
    if (!reply) return;
    replyBar.append(
      el('div', { class: 'reply-text' }, el('strong', { text: reply.name }), el('span', { text: reply.preview })),
      iconButton('close', t('chat.reply_cancel'), () => composer.setReply(null)),
    );
  }

  async function sendText() {
    const body = area.value.trim();
    if (!body || !convId || busy) return;
    area.value = '';
    drafts.delete(convId);
    grow();
    const replyTo = reply ? reply.id : 0;
    composer.setReply(null);
    const alertPayload = canAlert ? alertState.payload() : null;
    try {
      if (alertPayload) {
        // Straight to the server, not the offline outbox; the message shows when the server answers.
        const res = await ctx.api.sendMsg({ conv: convId, clientId: newClientId(), kind: 'text', body, replyTo: replyTo || undefined, payload: alertPayload });
        if (res && res.msg) ctx.store.applyMsg(convId, res.msg);
        alertState.reset();
        renderAlert();
      } else {
        await ctx.send({ conv: convId, kind: 'text', body, replyTo });
      }
    } catch (e) {
      area.value = body; // keep what was typed
      grow();
      toast(e && e.code && ['outbox_full', 'images_full', 'image_too_large'].includes(e.code) ? t('chat.outbox.' + e.code) : errorText(e && e.code), { kind: 'error' });
    }
  }

  async function sendImage(file) {
    if (!file || !convId) return;
    busy = true;
    status.hidden = false;
    status.textContent = t('chat.image.preparing');
    try {
      const packed = await pack(file);
      const caption = area.value.trim();
      const replyTo = reply ? reply.id : 0;
      await ctx.send({ conv: convId, kind: 'image', body: caption, replyTo, blob: packed.file, payload: { thumb: packed.thumb, w: packed.w, h: packed.h, mime: packed.mime } });
      area.value = '';
      drafts.delete(convId);
      composer.setReply(null);
      grow();
    } catch (e) {
      toast(e && e.code && ['outbox_full', 'images_full', 'image_too_large'].includes(e.code) ? t('chat.outbox.' + e.code) : t('chat.image.failed'), { kind: 'error' });
    } finally {
      busy = false;
      status.hidden = true;
      fileInput.value = '';
    }
  }

  sendBtn.addEventListener('click', sendText);
  area.addEventListener('input', () => {
    if (convId) drafts.set(convId, area.value);
    grow();
  });
  area.addEventListener('keydown', (e) => {
    // Enter sends with a hardware keyboard; on a phone the key makes a new line.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && ctx.hasFinePointer()) {
      e.preventDefault();
      sendText();
    }
  });
  fileInput.addEventListener('change', () => sendImage(fileInput.files && fileInput.files[0]));

  // The dashboard's Pesan button ('#/to/<sid>?level=important', see to-route.js) opens the chat with that level
  // already chosen: read it when this conversation opens, or at once when it is the one that is open.
  function applyRouteLevel() {
    const lv = takeChatOpen(typeof window !== 'undefined' ? window : null, convId);
    if (lv && canAlert) alertState.setLevel(lv);
  }
  if (typeof window !== 'undefined') window.addEventListener('pc:chat-open', () => { if (convId) { applyRouteLevel(); renderAlert(); } });

  const composer = {
    root,
    open(id, { canPost }) {
      if (convId) drafts.set(convId, area.value);
      convId = id;
      area.value = drafts.get(id) || '';
      reply = null;
      renderReply();
      root.hidden = !canPost;
      const me = ctx.store.me();
      canAlert = !!canPost && !!me && me.role === 'admin';
      applyRouteLevel();
      renderAlert();
      grow();
    },
    // The admin picks Biasa, Penting or Mendesak; anyone else stays on Biasa.
    setLevel(lv) {
      if (!canAlert) return;
      alertState.setLevel(lv);
      renderAlert();
    },
    level: () => alertState.level,
    setReply(r) {
      reply = r;
      renderReply();
      if (r) area.focus();
    },
    focus: () => area.focus(),
  };
  return composer;
}
