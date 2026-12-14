// Settings cards for the family chat that live on the VPS: quiet hours, the PIN per child, how long
// history is kept, and storage. They moved here from the chat app's admin sheet. When the dashboard is
// opened through the VPS these calls are same-origin and carry the admin cookie, so they never pass
// through the PC (and work while the PC is off). On the LAN the page shows a line instead of the cards
// (see lanNotice).
//
// Every card loads on its own, shows loading / failed (with retry) / the form, and saves with its own
// button. Text is set with textContent only.
import { t } from '/assets/js/i18n.js';
import { el } from '/assets/js/components/dom.js';
import { openSheet } from '/assets/js/components/sheet.js';
import { isBusy, runAction, toast, saveWhenDirty } from '/assets/js/admin/ui.js';
import {
  VPS_PATHS, RETENTION_CHOICES, quietPayload, inQuietHours, storageLevel, usedBarPercent, storageVars, freePercent, formatBytes,
  previewVars, vpsHost, GIF_CHOICES, gifState, gifBody, PHOTO_CHOICES, photoChoicesFor, clampPhoto, previewPhotoVars, CLEAR_WHAT, CLEAR_RANGES, clearQuery, clearBody,
  clearVars, clearEmpty, convLabel, PHOTO_KEYS, CLEAR_WHAT_KEYS, CLEAR_RANGE_KEYS
} from '/assets/js/admin/tabs/settings-chat-model.js';

// { ok, status, body }; never throws. A network failure is status 0, code 'network'.
export function makeVpsCall(fetchImpl = (...a) => fetch(...a)) {
  return async function call(method, path, payload) {
    const init = { method, credentials: 'same-origin', headers: {} };
    if (payload !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(payload);
    }
    let res;
    try {
      res = await fetchImpl(path, init);
    } catch {
      return { ok: false, status: 0, body: { code: 'network' } };
    }
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    return { ok: res.status >= 200 && res.status < 300, status: res.status, body };
  };
}

// The text for a refused call: its own text when there is one, else a general one.
const FAIL_KEYS = {
  network: 'admin.chatset.err.network',
  forbidden: 'admin.chatset.err.forbidden'
};
function failText(res) {
  const code = res?.body?.code || res?.body?.error || (res?.status === 0 ? 'network' : '');
  return t(FAIL_KEYS[code] ?? 'admin.chatset.err.generic');
}

// post(path, body) -> true when saved. A refusal shows its own text and returns false (no retry toast).
function poster(call) {
  return async (path, body) => {
    const res = await call('POST', path, body);
    if (res.ok) return true;
    toast(failText(res), { kind: 'error' });
    return false;
  };
}

// What a VPS group shows instead of its cards when the dashboard is not opened through the VPS.
export function lanText(vpsUrl) {
  const host = vpsHost(vpsUrl);
  return host ? t('admin.chatset.lan', { host }) : t('admin.chatset.no_vps');
}

export function lanNotice(vpsUrl) {
  return el('p', { class: 'hint vps-lan', role: 'note' }, lanText(vpsUrl));
}

// One card with loading, failed and ready states. A card that is alone in its group has no heading of its
// own (the group has it): pass `label` instead of `title`.
function card({ id, title, hint, label, load, onShown }) {
  const body = el('div', { class: 'stack', 'aria-live': 'polite' }, el('p', { class: 'hint' }, t('admin.chatset.loading')));
  const root = el('section', { class: 'card stack', 'aria-labelledby': title ? `${id}-title` : null, 'aria-label': title ? null : label },
    title ? el('h3', { class: 'section-title', id: `${id}-title` }, title) : null,
    hint ? el('p', { class: 'hint' }, hint) : null,
    body);
  let serial = 0;
  async function refresh() {
    const mine = ++serial;
    const view = await load();
    if (mine !== serial) return;
    if (view.error) {
      body.replaceChildren(el('div', { class: 'banner banner-warning', role: 'status' }, view.error, ' ',
        el('button', { type: 'button', class: 'btn btn-small', onClick: refresh }, t('common.retry_action'))));
    } else {
      body.replaceChildren(view.node);
      onShown?.();
    }
  }
  return { root, refresh };
}

// ─ Quiet hours: one row per child, "dari – sampai" on one line.
export function quietCard(call = makeVpsCall(), report = () => {}) {
  const post = poster(call);
  const BUSY = 'set:quiet';
  let rows = [];
  let saver = null;
  const quietDirty = () => rows.some(r => r.from.value !== r.saved.from || r.to.value !== r.saved.to);
  const publish = () => report({ quiet: rows.map(r => ({ name: r.name, from: r.saved.from, to: r.saved.to })) });

  async function save() {
    if (isBusy(BUSY)) return;
    const built = quietPayload(rows.map(r => ({ personId: r.personId, from: r.from.value, to: r.to.value })));
    if (!built.ok) { toast(t(built.key), { kind: 'error' }); return; }
    await runAction({
      key: BUSY,
      failMessage: t('admin.settings.save_failed'),
      doneMessage: ok => (ok ? t('admin.set.saved') : null),
      run: async () => {
        if (!await post(VPS_PATHS.chatSettings, { quietDefaults: built.value })) return false;
        for (const r of rows) r.saved = { from: r.from.value, to: r.to.value };
        publish();
        return true;
      }
    });
    saver?.update();
  }

  function now() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  const c = card({
    id: 'set-quiet', label: t('admin.grp.quiet.title'),
    async load() {
      const res = await call('GET', VPS_PATHS.chatSettings);
      if (!res.ok) return { error: failText(res) };
      const list = Array.isArray(res.body?.quietDefaults) ? res.body.quietDefaults : [];
      if (!list.length) return { node: el('p', { class: 'hint' }, t('admin.chatset.no_children')) };
      rows = list.map(q => {
        const labelId = `set-quiet-name-${q.personId}`;
        const from = el('input', { class: 'field', type: 'time', 'aria-label': t('admin.chatset.quiet.from', { name: q.name }), value: q.from || '' });
        const to = el('input', { class: 'field', type: 'time', 'aria-label': t('admin.chatset.quiet.to', { name: q.name }), value: q.to || '' });
        const active = inQuietHours(now(), q.from, q.to);
        const node = el('div', { class: 'quiet-row', role: 'group', 'aria-labelledby': labelId },
          el('span', { class: 'field-label', id: labelId }, q.name),
          el('div', { class: 'quiet-times' }, from, el('span', { class: 'quiet-dash', 'aria-hidden': 'true' }, '–'), to),
          active ? el('p', { class: 'hint' }, t('admin.chatset.quiet.now')) : null);
        const row = { personId: q.personId, name: q.name, from, to, node, saved: { from: q.from || '', to: q.to || '' } };
        for (const input of [from, to]) input.addEventListener('input', () => saver?.update());
        return row;
      });
      saver = saveWhenDirty({ isDirty: quietDirty, onSave: save, needsPc: false, id: 'set-quiet-save' });
      saver.update();
      publish();
      return { node: el('div', { class: 'stack' }, rows.map(r => r.node), saver.button) };
    }
  });
  return c;
}

// ─ PIN per child: set, clear, unlock a locked child.
export function pinCard(call = makeVpsCall(), report = () => {}) {
  const post = poster(call);
  let host = null;

  async function act(key, path, body, doneKey, refresh) {
    if (isBusy(key)) return;
    await runAction({
      key, failMessage: t('admin.settings.save_failed'), doneMessage: ok => (ok ? t(doneKey) : null),
      run: () => post(path, body)
    });
    refresh();
  }

  function setPin(kid, refresh) {
    const input = el('input', {
      id: 'set-pin-input', class: 'field', type: 'password', inputmode: 'numeric', maxlength: 6, autocomplete: 'off',
      'aria-describedby': 'set-pin-error'
    });
    const error = el('p', { class: 'field-error', id: 'set-pin-error', hidden: true }, t('admin.chatset.pin.invalid'));
    let sheet = null;
    const save = el('button', {
      type: 'button', class: 'btn btn-primary btn-block',
      onClick: async () => {
        const ok = /^[0-9]{4,6}$/.test(input.value);
        error.hidden = ok;
        input.setAttribute('aria-invalid', String(!ok));
        if (!ok) { input.focus(); return; }
        const pin = input.value;
        sheet?.close();
        await act(`pin:${kid.personId}`, VPS_PATHS.pinSet, { personId: kid.personId, pin }, 'admin.chatset.pin.saved', refresh);
      }
    }, t('common.save'));
    sheet = openSheet({
      title: t('admin.chatset.pin.set_title', { name: kid.name }),
      content: el('div', { class: 'stack' },
        el('div', { class: 'settings-group' }, el('label', { class: 'field-label', for: 'set-pin-input' }, t('admin.chatset.pin.label')), input, error),
        save)
    });
    input.focus();
  }

  const c = card({
    id: 'set-pin', label: t('admin.grp.pin.title'),
    async load() {
      const res = await call('GET', VPS_PATHS.pinStatus);
      if (!res.ok) return { error: failText(res) };
      const kids = res.body?.children ?? [];
      report({ pinTotal: kids.length, pinned: kids.filter(k => k.hasPin).length });
      if (!kids.length) return { node: el('p', { class: 'hint' }, t('admin.chatset.no_children')) };
      const refresh = () => host.refresh();
      return {
        node: el('ul', { class: 'vps-list' }, kids.map(k => {
          const locked = Number(k.lockedUntil) > 0;
          return el('li', { class: 'vps-row' },
            el('div', { class: 'vps-main' },
              el('p', { class: 'vps-name' }, k.name),
              el('p', { class: 'vps-meta' }, k.hasPin ? t('admin.chatset.pin.has') : t('admin.chatset.pin.none'),
                locked ? ` · ${t('admin.chatset.pin.locked')}` : '')),
            el('div', { class: 'vps-actions' },
              el('button', { type: 'button', class: 'btn', 'aria-label': `${t(k.hasPin ? 'admin.chatset.pin.change' : 'admin.chatset.pin.set')}: ${k.name}`, onClick: () => setPin(k, refresh) },
                t(k.hasPin ? 'admin.chatset.pin.change' : 'admin.chatset.pin.set')),
              k.hasPin ? el('button', {
                type: 'button', class: 'btn', 'aria-label': `${t('admin.chatset.pin.clear')}: ${k.name}`,
                onClick: () => act(`pin:${k.personId}`, VPS_PATHS.pinClear, { personId: k.personId }, 'admin.chatset.pin.cleared', refresh)
              }, t('admin.chatset.pin.clear')) : null,
              locked ? el('button', {
                type: 'button', class: 'btn', 'aria-label': `${t('admin.chatset.pin.unlock')}: ${k.name}`,
                onClick: () => act(`pin:${k.personId}`, VPS_PATHS.pinResetLock, { personId: k.personId }, 'admin.chatset.pin.unlocked', refresh)
              }, t('admin.chatset.pin.unlock')) : null));
        }))
      };
    }
  });
  host = c;
  return c;
}

// ─ History kept ("Simpan riwayat chat selama") and photos kept ("Simpan foto selama"), each with a preview
// of what the choice would delete. Photos are never kept longer than messages: the options that are too
// long are not offered, and the server clamps too.
export function retentionCard(call = makeVpsCall(), report = () => {}) {
  const post = poster(call);
  const BUSY = 'set:retention';
  async function load() {
    const res = await call('GET', VPS_PATHS.chatSettings);
    if (!res.ok) return { error: failText(res) };
    const select = el('select', { id: 'set-retention', class: 'field' },
      RETENTION_CHOICES.map(m => el('option', { value: String(m) }, t('admin.chatset.months', { n: m }))));
    select.value = String(res.body?.retentionMonths || 3);
    let savedMonths = select.value;
    const photoSelect = el('select', { id: 'set-photo-retention', class: 'field' });
    let savedPhoto = clampPhoto(res.body?.photoRetention ?? 'same', Number(savedMonths));
    // Rebuilds the photo options for the months chosen: the ones that are too long are left out.
    function fillPhoto(months, want) {
      photoSelect.replaceChildren(...photoChoicesFor(months).map(id => el('option', { value: id }, t(PHOTO_KEYS[id]))));
      photoSelect.value = clampPhoto(want, months);
    }
    fillPhoto(Number(savedMonths), savedPhoto);
    const publish = () => report({ retentionMonths: Number(savedMonths), photoRetention: savedPhoto });
    publish();
    const preview = el('p', { class: 'hint', role: 'status' });
    const photoPreview = el('p', { class: 'hint', role: 'status' });
    let serial = 0;
    async function showPreview() {
      const mine = ++serial;
      const r = await call('GET', `${VPS_PATHS.retentionPreview}?months=${encodeURIComponent(select.value)}&photo=${encodeURIComponent(photoSelect.value)}`);
      if (mine !== serial) return;
      preview.textContent = r.ok ? t('admin.chatset.retention.preview', previewVars(r.body || {})) : '';
      photoPreview.textContent = r.ok && photoSelect.value !== 'same' ? t('admin.hist.photo.preview', previewPhotoVars(r.body || {})) : '';
    }
    showPreview();
    // A choice: saved the moment it is picked, with a toast. A refused save puts the old choice back.
    async function save(body, apply) {
      if (isBusy(BUSY)) return false;
      showPreview();
      const ok = await runAction({
        key: BUSY, failMessage: t('admin.settings.save_failed'), doneMessage: done => (done ? t('admin.set.saved') : null),
        run: async () => {
          if (!await post(VPS_PATHS.chatSettings, body)) return false;
          apply();
          publish();
          return true;
        }
      });
      return ok;
    }
    select.addEventListener('change', async () => {
      const months = select.value;
      // Photos that would now be longer than messages follow the messages.
      fillPhoto(Number(months), photoSelect.value);
      const photo = photoSelect.value;
      const ok = await save({ retentionMonths: Number(months), photoRetention: photo }, () => { savedMonths = months; savedPhoto = photo; });
      if (!ok || savedMonths !== months) { select.value = savedMonths; fillPhoto(Number(savedMonths), savedPhoto); showPreview(); }
    });
    photoSelect.addEventListener('change', async () => {
      const photo = photoSelect.value;
      const ok = await save({ photoRetention: photo }, () => { savedPhoto = photo; });
      if (!ok || savedPhoto !== photo) { photoSelect.value = savedPhoto; showPreview(); }
    });
    // Animated GIFs: a switch and a size limit, each saved the moment it changes. A refused save puts the old value back.
    let gif = gifState(res.body);
    const gifSwitch = el('button', { type: 'button', role: 'switch', class: 'switch', id: 'set-gif-enabled', 'aria-labelledby': 'set-gif-enabled-label', 'aria-checked': String(gif.enabled) });
    const gifMax = el('select', { id: 'set-gif-max', class: 'field', disabled: !gif.enabled },
      GIF_CHOICES.map(m => el('option', { value: String(m) }, t('admin.r7.gif.mib', { n: m }))));
    gifMax.value = String(gif.mib);
    const paintGif = () => {
      gifSwitch.setAttribute('aria-checked', String(gif.enabled));
      gifMax.value = String(gif.mib);
      gifMax.disabled = !gif.enabled;
    };
    async function saveGif(change) {
      const body = gifBody(change);
      if (!body) return;
      const next = { ...gif, ...change };
      await save(body, () => { gif = next; });
      paintGif();
    }
    gifSwitch.addEventListener('click', () => saveGif({ enabled: !gif.enabled }));
    gifMax.addEventListener('change', () => saveGif({ mib: Number(gifMax.value) }));
    return {
      node: el('div', { class: 'stack' },
        el('div', { class: 'settings-group' }, el('label', { class: 'field-label', for: 'set-retention' }, t('admin.chatset.retention.label')), select, preview),
        el('div', { class: 'settings-group' }, el('label', { class: 'field-label', for: 'set-photo-retention' }, t('admin.hist.photo.label')), photoSelect,
          el('p', { class: 'hint' }, t('admin.hist.photo.hint')), photoPreview),
        el('div', { class: 'settings-group' },
          el('div', { class: 'setting-row' }, el('span', { class: 'setting-label', id: 'set-gif-enabled-label' }, t('admin.r7.gif.label')), gifSwitch),
          el('label', { class: 'field-label', for: 'set-gif-max' }, t('admin.r7.gif.max')), gifMax,
          el('p', { class: 'hint' }, t('admin.r7.gif.hint'))))
    };
  }
  return card({ id: 'set-retention', title: t('admin.chatset.retention.title'), hint: t('admin.chatset.retention.hint'), load });
}

// ─ Storage left on the VPS: a bar of the USED share and the counts. Read only.
const LEVEL_KEYS = { amber: 'admin.hist.storage.amber', red: 'admin.hist.storage.red' };
export function storageCard(call = makeVpsCall(), report = () => {}) {
  async function load() {
    const res = await call('GET', VPS_PATHS.storage);
    if (!res.ok) return { error: failText(res) };
    const s = res.body || {};
    report({ freePercent: freePercent(s) });
    const level = storageLevel(s);
    const used = usedBarPercent(s);
    const line = t('admin.hist.storage.line', storageVars(s));
    const fill = el('span', {});
    fill.style.width = `${used}%`; // CSSOM, not a style attribute: the page's CSP blocks inline style
    return {
      node: el('div', { class: 'stack' },
        el('div', {
          class: `storage-bar storage-${level}`, role: 'meter', 'aria-label': t('admin.chatset.storage.title'),
          'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(used), 'aria-valuetext': line
        }, fill),
        el('p', { class: 'storage-line' }, line),
        level === 'ok' ? null : el('p', { class: level === 'red' ? 'field-error' : 'hint hint-warning' }, t(LEVEL_KEYS[level])),
        s.red ? el('p', { class: 'field-error' }, t('admin.hist.storage.stopped')) : null,
        el('p', { class: 'hint' }, t('admin.chatset.storage.detail', { images: s.imageCount ?? 0, messages: s.messageCount ?? 0, size: formatBytes(s.chatImageBytes) })))
    };
  }
  return card({ id: 'set-storage', title: t('admin.chatset.storage.title'), hint: t('admin.chatset.storage.hint'), load });
}

// ─ Clear now ("Hapus sekarang"): what, where and how old, a preview of the counts, then a confirm step
// that repeats them. The server does the deleting in batches and tells open chat clients.
export function clearCard(call = makeVpsCall(), report = () => {}) {
  const BUSY = 'set:clear';
  async function load() {
    const res = await call('GET', VPS_PATHS.me);
    if (!res.ok) return { error: failText(res) };
    const meId = res.body?.personId;
    const convs = (Array.isArray(res.body?.convs) ? res.body.convs : [])
      .map(c => ({ id: c.id, label: convLabel(c, meId, t('admin.hist.clear.conv_unnamed')) }));
    const what = el('select', { id: 'set-clear-what', class: 'field' }, CLEAR_WHAT.map(v => el('option', { value: v }, t(CLEAR_WHAT_KEYS[v]))));
    const where = el('select', { id: 'set-clear-where', class: 'field' },
      el('option', { value: '0' }, t('admin.hist.clear.where.all')), convs.map(c => el('option', { value: String(c.id) }, c.label)));
    const range = el('select', { id: 'set-clear-range', class: 'field' }, CLEAR_RANGES.map(v => el('option', { value: v }, t(CLEAR_RANGE_KEYS[v]))));
    const preview = el('p', { class: 'hint clear-preview', role: 'status', id: 'set-clear-preview' });
    const button = el('button', { type: 'button', class: 'btn btn-danger-outline btn-block', id: 'set-clear-go', disabled: true }, t('admin.hist.clear.button'));
    let counts = null;
    let serial = 0;
    const choice = () => ({ what: what.value, conv: Number(where.value), range: range.value });
    const line = c => t(what.value === 'photos' ? 'admin.hist.clear.preview.photos' : 'admin.hist.clear.preview.all', clearVars(c));

    async function refresh() {
      const mine = ++serial;
      counts = null;
      button.disabled = true;
      const q = clearQuery(choice());
      const r = q ? await call('GET', `${VPS_PATHS.clearPreview}${q}`) : { ok: false };
      if (mine !== serial) return null;
      if (!r.ok) { preview.textContent = failText(r); return null; }
      counts = r.body || {};
      preview.textContent = clearEmpty(counts) ? t('admin.hist.clear.preview.none') : line(counts);
      button.disabled = clearEmpty(counts);
      return counts;
    }
    for (const x of [what, where, range]) x.addEventListener('change', refresh);

    function askToClear(now) {
      return new Promise(resolve => {
        let answer = false;
        const yes = el('button', { type: 'button', class: 'btn btn-danger-outline btn-block', id: 'set-clear-confirm', onClick: () => { answer = true; sheet.close(); } }, t('admin.hist.clear.confirm.yes'));
        const no = el('button', { type: 'button', class: 'btn btn-block', onClick: () => sheet.close() }, t('common.cancel'));
        const sheet = openSheet({
          title: t('admin.hist.clear.confirm.title'),
          content: el('div', { class: 'stack' },
            el('p', { class: 'clear-confirm-counts', id: 'set-clear-confirm-counts' }, line(now)),
            el('p', { class: 'hint' },
              `${t('admin.hist.clear.where')}: ${where.selectedOptions[0].textContent} · ${t('admin.hist.clear.range')}: ${range.selectedOptions[0].textContent}`),
            el('p', { class: 'hint' }, t('admin.hist.clear.confirm.warn')),
            el('div', { class: 'sheet-actions' }, yes, no)),
          onClose: () => resolve(answer)
        });
        no.focus();
      });
    }

    button.addEventListener('click', async () => {
      if (isBusy(BUSY)) return;
      const now = await refresh(); // the counts the confirm step repeats are fresh
      if (!now || clearEmpty(now)) return;
      const body = clearBody(choice());
      if (!body || !await askToClear(now)) return;
      let result = null;
      await runAction({
        key: BUSY, failMessage: t('admin.hist.clear.failed'),
        doneMessage: ok => (ok && result ? t(body.what === 'photos' ? 'admin.hist.clear.done.photos' : 'admin.hist.clear.done.all', clearVars(result)) : null),
        run: async () => {
          const r = await call('POST', VPS_PATHS.clear, body);
          if (!r.ok) {
            toast(failText(r), { kind: 'error' });
            return false;
          }
          result = r.body || {};
          return true;
        }
      });
      refresh();
    });
    refresh();
    return {
      node: el('div', { class: 'stack' },
        el('div', { class: 'settings-group' }, el('label', { class: 'field-label', for: 'set-clear-what' }, t('admin.hist.clear.what')), what),
        el('div', { class: 'settings-group' }, el('label', { class: 'field-label', for: 'set-clear-where' }, t('admin.hist.clear.where')), where),
        el('div', { class: 'settings-group' }, el('label', { class: 'field-label', for: 'set-clear-range' }, t('admin.hist.clear.range')), range),
        preview, button)
    };
  }
  return card({ id: 'set-clear', title: t('admin.hist.clear.title'), hint: t('admin.hist.clear.hint'), load });
}
