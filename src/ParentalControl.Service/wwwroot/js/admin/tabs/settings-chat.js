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
  VPS_PATHS, RETENTION_CHOICES, quietPayload, inQuietHours, storageLevel, usedBarPercent, freePercent, formatBytes, previewVars, vpsHost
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
    title ? el('h4', { class: 'section-title', id: `${id}-title` }, title) : null,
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

// ─ History kept ("Simpan riwayat chat selama") with a preview of what the choice would delete.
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
    report({ retentionMonths: Number(savedMonths) });
    const preview = el('p', { class: 'hint', role: 'status' });
    async function showPreview() {
      const r = await call('GET', `${VPS_PATHS.retentionPreview}?months=${encodeURIComponent(select.value)}`);
      preview.textContent = r.ok ? t('admin.chatset.retention.preview', previewVars(r.body || {})) : '';
    }
    showPreview();
    // A choice: saved the moment it is picked, with a toast. A refused save puts the old choice back.
    async function save() {
      if (isBusy(BUSY)) return;
      const months = select.value;
      showPreview();
      const ok = await runAction({
        key: BUSY, failMessage: t('admin.settings.save_failed'), doneMessage: done => (done ? t('admin.set.saved') : null),
        run: async () => {
          if (!await post(VPS_PATHS.chatSettings, { retentionMonths: Number(months) })) return false;
          savedMonths = months;
          report({ retentionMonths: Number(months) });
          return true;
        }
      });
      if (!ok || savedMonths !== months) { select.value = savedMonths; showPreview(); }
    }
    select.addEventListener('change', save);
    return {
      node: el('div', { class: 'stack' },
        el('div', { class: 'settings-group' }, el('label', { class: 'field-label', for: 'set-retention' }, t('admin.chatset.retention.label')), select, preview))
    };
  }
  return card({ id: 'set-retention', title: t('admin.chatset.retention.title'), hint: t('admin.chatset.retention.hint'), load });
}

// ─ Storage left on the VPS: a bar and the counts. Read only.
const LEVEL_KEYS = {
  ok: 'admin.chatset.storage.ok',
  amber: 'admin.chatset.storage.amber',
  red: 'admin.chatset.storage.red'
};
export function storageCard(call = makeVpsCall(), report = () => {}) {
  async function load() {
    const res = await call('GET', VPS_PATHS.storage);
    if (!res.ok) return { error: failText(res) };
    const s = res.body || {};
    report({ freePercent: freePercent(s) });
    const level = storageLevel(s);
    const used = usedBarPercent(s);
    const fill = el('span', {});
    fill.style.width = `${used}%`; // CSSOM, not a style attribute: the page's CSP blocks inline style
    return {
      node: el('div', { class: 'stack' },
        el('div', {
          class: `storage-bar storage-${level}`, role: 'meter', 'aria-label': t('admin.chatset.storage.title'),
          'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(used)
        }, fill),
        el('p', { class: level === 'ok' ? 'hint' : 'field-error' }, t(LEVEL_KEYS[level], { free: Math.round(freePercent(s)) })),
        el('p', { class: 'hint' }, t('admin.chatset.storage.detail', { images: s.imageCount ?? 0, messages: s.messageCount ?? 0, size: formatBytes(s.chatImageBytes) })))
    };
  }
  return card({ id: 'set-storage', title: t('admin.chatset.storage.title'), hint: t('admin.chatset.storage.hint'), load });
}
