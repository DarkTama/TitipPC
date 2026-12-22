import { el, icon, iconButton } from '../dom.js';
import { t, errorText } from '../i18n.js';
import { CHAT } from '../config.js';
import { pack, packGif } from '../imagepack.js';
import { OUTBOX_LIMITS } from '../outbox.js';
import { acceptAttr, isImageFile, pickImage, formatBytes, createTray, gifDecision } from '../attach.js';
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
  const tray = createTray();
  let trayUrl = '';
  const alertState = createAlertState(() => (ctx.store.meta().promptPresets || []));

  // ---- the level picker (admin only) and the answer options of a Mendesak ----
  const levelBtns = LEVELS.map((lv) =>
    el('button', { type: 'button', class: 'level-btn level-' + lv, role: 'radio', 'aria-checked': 'false', 'data-level': lv, text: t('alert.level.' + lv), onclick: () => composer.setLevel(lv) }),
  );
  const levelBar = el('div', { class: 'level-bar', role: 'radiogroup', 'aria-label': t('alert.level.label'), hidden: true }, levelBtns);
  const optionList = el('ul', { class: 'alert-chips', 'aria-label': t('alert.options.label') });
  const optionInput = el('input', { type: 'text', class: 'field alert-option-input', id: 'alert-option-input', maxlength: MAX_OPTION_CHARS, autocomplete: 'off', enterkeyhint: 'done', placeholder: t('alert.options.add'), 'aria-label': t('alert.options.add') });
  const optionAdd = el('button', { type: 'button', class: 'btn alert-option-add', text: t('alert.options.add_btn') });
  const optionNote = el('p', { class: 'alert-note muted', role: 'status' });
  const optionsRow = el(
    'div', { class: 'alert-options', hidden: true },
    el('span', { class: 'alert-options-title', text: t('alert.options.label') }),
    optionList,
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
  const fileInput = el('input', { type: 'file', accept: acceptAttr(), hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
  const status = el('div', { class: 'composer-status muted', role: 'status', hidden: true });
  // The admin's GIF setting reaches this page with the ready frame and /api/chat/me, so the picker is set up when it opens.
  const gifCfg = () => (ctx.gifConfig ? ctx.gifConfig() : { enabled: true, mib: 5 });
  const attachBtn = iconButton('attach', t('chat.attach'), () => { fileInput.accept = acceptAttr({ gif: gifCfg().enabled }); fileInput.click(); }, { class: 'icon-btn composer-attach' });
  const sendBtn = el('button', { type: 'button', class: 'btn btn-primary composer-send', 'aria-label': t('chat.send') }, icon('send'));
  const trayBar = el('div', { class: 'photo-tray', role: 'group', 'aria-label': t('chat.r7.tray_label'), hidden: true });
  const root = el('div', { class: 'composer' }, levelBar, optionsRow, replyBar, trayBar, status, el('div', { class: 'composer-row' }, attachBtn, el('div', { class: 'composer-field' }, area, counter), sendBtn), fileInput);

  function grow() {
    area.style.height = 'auto';
    // The box is sized with its border (box-sizing), scrollHeight is not: without it the content is 2 px short and scrolls.
    const css = getComputedStyle(area);
    const border = parseFloat(css.borderTopWidth) + parseFloat(css.borderBottomWidth);
    area.style.height = Math.min(Math.ceil(area.scrollHeight + border), 160) + 'px';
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

  // Send button and Enter: a photo in the tray goes with the text as its caption, otherwise plain text.
  function submit() {
    return tray.has() ? sendTray() : sendText();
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

  // ---- the photo tray: one packed photo waits above the input until Send ----
  const outboxCode = (e) => (e && e.code && ['outbox_full', 'images_full', 'image_too_large'].includes(e.code) ? e.code : '');

  function renderTray() {
    while (trayBar.firstChild) trayBar.removeChild(trayBar.firstChild);
    if (trayUrl) URL.revokeObjectURL(trayUrl);
    trayUrl = '';
    const it = tray.item();
    trayBar.hidden = !it;
    root.classList.toggle('has-photo', !!it);
    const ph = it ? t('chat.r7.caption') : t('chat.placeholder');
    area.placeholder = ph;
    area.setAttribute('aria-label', ph);
    if (!it) return;
    trayUrl = URL.createObjectURL(it.packed.file);
    trayBar.append(
      el('img', { class: 'photo-tray-thumb', src: trayUrl, alt: t('chat.r7.tray_thumb'), width: 56, height: 56 }),
      el('span', { class: 'photo-tray-size muted', text: formatBytes(it.packed.file.size) }),
      iconButton('close', t('chat.r7.tray_remove'), () => { composer.clearTray(); area.focus(); }, { class: 'icon-btn photo-tray-x' }),
    );
  }

  // Pick, paste or drop: the photo is packed now (so Send is quick and its errors show now) and waits in the tray.
  async function attachFile(file) {
    if (!file || !convId) return;
    if (!isImageFile(file)) {
      toast(t('chat.r7.photo_only'), { kind: 'error' });
      return;
    }
    const cid = convId;
    const tok = tray.begin();
    busy = true;
    status.hidden = false;
    status.textContent = t('chat.image.preparing');
    try {
      // An animated GIF goes up as it is (a canvas would keep only its first frame); with GIF off it is a still like any photo.
      const cfg = gifCfg();
      const gd = gifDecision(file, cfg);
      if (gd.mode === 'too_big') {
        toast(t('chat.r7.gif_too_big', { n: gd.mib }), { kind: 'error' });
        return;
      }
      let packed;
      try {
        packed = gd.mode === 'animated' ? await packGif(file) : await pack(file);
      } catch (e) {
        toast(e && e.code === 'gif_dims' ? t('chat.r7.gif_dims') : t('chat.r7.photo_only'), { kind: 'error' }); // too big in pixels, or the browser could not decode it
        return;
      }
      if (tray.token() !== tok || convId !== cid) return; // a newer pick, a removal or another conversation took over
      if (packed.mime !== 'image/gif' && packed.file.size > OUTBOX_LIMITS.imageBytes) {
        toast(t('chat.outbox.image_too_large'), { kind: 'error' });
        return;
      }
      const full = ctx.imageRoom ? await ctx.imageRoom() : '';
      if (full) {
        toast(t('chat.outbox.' + full), { kind: 'error' });
        return;
      }
      if (tray.token() !== tok || convId !== cid) return;
      tray.attach({ packed, name: file.name || '' });
      renderTray();
    } finally {
      busy = false;
      status.hidden = true;
      fileInput.value = '';
    }
  }

  async function sendTray() {
    const it = tray.item();
    if (!it || !convId || busy) return;
    busy = true;
    const caption = area.value.trim();
    const replyTo = reply ? reply.id : 0;
    const p = it.packed;
    try {
      await ctx.send({ conv: convId, kind: 'image', body: caption, replyTo, blob: p.file, payload: { thumb: p.thumb, w: p.w, h: p.h, mime: p.mime } });
      tray.take();
      renderTray();
      area.value = '';
      drafts.delete(convId);
      composer.setReply(null);
      grow();
    } catch (e) {
      const code = outboxCode(e); // the photo stays in the tray so the person can retry or remove it
      toast(code ? t('chat.outbox.' + code) : t('chat.image.failed'), { kind: 'error' });
    } finally {
      busy = false;
    }
  }

  // Several files at once: the first photo wins (one photo per message); only non-photos get the toast.
  function takeFiles(files) {
    const { image, refused } = pickImage(files);
    if (image) return attachFile(image);
    if (refused) toast(t('chat.r7.photo_only'), { kind: 'error' });
    return null;
  }

  sendBtn.addEventListener('click', submit);
  area.addEventListener('input', () => {
    if (convId) drafts.set(convId, area.value);
    grow();
  });
  area.addEventListener('keydown', (e) => {
    // Enter sends with a hardware keyboard; on a phone the key makes a new line.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && ctx.hasFinePointer()) {
      e.preventDefault();
      submit();
    }
  });
  fileInput.addEventListener('change', () => takeFiles(fileInput.files));
  // Ctrl+V of an image (a screenshot) attaches it; a text paste is left alone.
  area.addEventListener('paste', (e) => {
    const items = Array.from((e.clipboardData && e.clipboardData.items) || []);
    const files = items.filter((i) => i.kind === 'file' && /^image\//i.test(i.type)).map((i) => i.getAsFile()).filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    takeFiles(files);
  });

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
      composer.clearTray();
      area.value = drafts.get(id) || '';
      reply = null;
      renderReply();
      fileInput.accept = acceptAttr({ gif: gifCfg().enabled });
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
    clearTray() {
      tray.remove();
      renderTray();
    },
    // Dragging a photo file over the conversation shows a drop target; dropping attaches it.
    bindDrop(host) {
      const veil = el('div', { class: 'drop-veil', 'aria-hidden': 'true', hidden: true }, el('span', { text: t('chat.r7.drop_here') }));
      host.append(veil);
      let depth = 0;
      const hasFiles = (e) => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
      const show = (on) => { veil.hidden = !on; host.classList.toggle('drop-on', on); };
      host.addEventListener('dragenter', (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth++;
        if (!root.hidden) show(true);
      });
      host.addEventListener('dragover', (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault(); // allows the drop, and keeps the browser from opening the file
        e.dataTransfer.dropEffect = root.hidden ? 'none' : 'copy';
      });
      host.addEventListener('dragleave', (e) => {
        if (!hasFiles(e)) return;
        depth = Math.max(0, depth - 1);
        if (!depth) show(false);
      });
      host.addEventListener('drop', (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth = 0;
        show(false);
        if (!root.hidden) takeFiles(e.dataTransfer.files);
      });
    },
  };
  return composer;
}
