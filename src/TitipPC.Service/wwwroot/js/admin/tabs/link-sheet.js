// "Hubungkan HP" from a child's card on Beranda: a single-use QR and 6-digit code to show to the child's phone.
// The PC asks the VPS for it, so it works on the home network and through the VPS alike.
import { t } from '/assets/js/i18n.js';
import { el } from '/assets/js/components/dom.js';
import { openSheet } from '/assets/js/components/sheet.js';
import { api } from '/assets/js/admin/api.js';

const SVG = 'http://www.w3.org/2000/svg';
const POLL_MS = 3000;

const ERRORS = {
  'vps.offline': 'admin.r8.link.offline_vps',
  'vps.not_paired': 'admin.r8.link.offline_vps',
  'vps.device_cap': 'admin.r8.link.err_cap',
  'vps.link_rate': 'admin.r8.link.err_rate'
};

// Dark modules on white in both themes: a scanner needs that contrast.
export function qrSvg(rows, label) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${rows.length} ${rows.length}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('class', 'link-qr');
  const back = document.createElementNS(SVG, 'rect');
  back.setAttribute('width', rows.length);
  back.setAttribute('height', rows.length);
  back.setAttribute('fill', '#fff');
  const dark = document.createElementNS(SVG, 'path');
  dark.setAttribute('fill', '#000');
  dark.setAttribute('d', rows.flatMap((row, y) => [...row].map((c, x) => (c === '1' ? `M${x} ${y}h1v1h-1z` : ''))).join(''));
  svg.append(back, dark);
  return svg;
}

export function openLinkSheet(child, onLinked) {
  const name = child.username;
  let poll = null;
  let tick = null;
  let closed = false;
  const stop = () => { clearInterval(poll); clearInterval(tick); };

  const body = el('div', { class: 'link-sheet-body' });
  const status = el('p', { class: 'link-status', role: 'status' });
  const retry = el('button', { type: 'button', class: 'btn btn-primary btn-block', hidden: true, onClick: () => start() }, t('admin.r8.link.again'));
  const done = el('button', { type: 'button', class: 'btn btn-block', onClick: () => sheet.close() }, t('admin.r8.link.close'));
  const sheet = openSheet({
    title: t('admin.r8.link.title', { child: name }),
    content: el('div', { class: 'link-sheet' }, body, status, el('div', { class: 'sheet-actions' }, retry, done)),
    onClose: () => { closed = true; stop(); }
  });

  async function start() {
    stop();
    retry.hidden = true;
    status.textContent = t('admin.r8.link.making');
    body.replaceChildren();
    let made;
    try {
      made = await api('/api/admin/link/start', { body: { sid: child.sid }, timeoutMs: 20000 });
    } catch (e) {
      if (closed) return;
      status.textContent = t(ERRORS[e?.code] ?? 'admin.r8.link.err_other');
      retry.hidden = false;
      return;
    }
    if (closed) return;
    const digits = String(made.code ?? '');
    const left = el('p', { class: 'muted link-left' });
    const copy = el('button', { type: 'button', class: 'btn btn-block', onClick: async () => {
      try { await navigator.clipboard.writeText(made.url); status.textContent = t('admin.r8.link.copied'); }
      catch { status.textContent = made.url; } // no clipboard on plain http: the link is shown to copy by hand
    } }, t('admin.r8.link.copy'));
    body.replaceChildren(
      el('p', {}, t('admin.r8.link.hint', { child: name })),
      qrSvg(made.qr, t('admin.r8.link.qr', { child: name })),
      digits.length === 6 ? el('p', { class: 'link-code' }, `${digits.slice(0, 3)} ${digits.slice(3)}`) : '',
      digits.length === 6 && made.address ? el('p', { class: 'muted link-address' }, t('admin.r8.link.address', { address: made.address })) : '',
      left,
      copy);
    status.textContent = '';
    const until = Date.now() + made.secondsLeft * 1000;
    const show = () => {
      const s = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      left.textContent = t('admin.r8.link.left', { time: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` });
      if (s > 0) return;
      stop();
      body.replaceChildren();
      status.textContent = t('admin.r8.link.expired');
      retry.hidden = false;
    };
    show();
    tick = setInterval(show, 1000);
    poll = setInterval(async () => {
      let state;
      try { state = await api(`/api/admin/link/status?sid=${encodeURIComponent(child.sid)}`); } catch { return; }
      if (closed || state?.state !== 'linked') return;
      stop();
      body.replaceChildren();
      status.textContent = t('admin.r8.link.scanned', { device: state.deviceName ?? '' });
      onLinked?.();
    }, POLL_MS);
  }
  start();
  return sheet;
}
