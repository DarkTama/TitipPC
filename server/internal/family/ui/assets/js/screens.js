// Family screens and the card/system renderers. DOM code only in this file; the rules
// live in cards.js, timeleft.js and asks.js, which the node tests cover.
// Text is set with textContent only, never as markup; dialogs are inline sheets, not alert or confirm.
//
// Entry point: register(api) → api.registerKindRenderer('card' | 'system', fn). The chat
// shell calls fn({ message, payload, role, pcOnline, api }) and appends the returned element.
// mountChildTime / mountAdminChildren take a root element and a family api.

import { t, loadI18n } from './i18n.js';
import { makeApi } from './api.js';
import {
  cardButtons, cardDetail, cardTitleKey, formatLinkedAt, decideBody, partialError, reasonError, stateChip, isTime,
} from './cards.js';
import { remainingView, countdownParts, weekRows, localDate, dayPlanText } from './timeleft.js';
import { qrSvg } from './qr.js';
import {
  askMenuFor, buildAsk, errorKey, newClientId, queuedAnswer, stepMinutes, scheduleErrors, scheduleDefaults,
  changeSummary, sameAsPlan, pickableDays, MIN_SCHEDULE_MINUTES, MINUTES_STEP, MAX_ASK_MINUTES,
} from './asks.js';
import { historyItems } from './requests.js';
import { formatDay, formatHM } from './datefmt.js';

// h builds an element. props: className, attrs, on (listeners), value, checked, disabled, hidden.
// Children may be strings, nodes, arrays or null/false (skipped).
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  if (props.className) el.className = props.className;
  if (props.text !== undefined) el.textContent = String(props.text);
  if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) el.setAttribute(k, String(v));
  if (props.on) for (const [k, fn] of Object.entries(props.on)) el.addEventListener(k, fn);
  if (props.value !== undefined) el.value = props.value;
  if (props.checked !== undefined) el.checked = Boolean(props.checked);
  if (props.disabled !== undefined) el.disabled = Boolean(props.disabled);
  if (props.hidden !== undefined) el.hidden = Boolean(props.hidden);
  const flat = [];
  const push = (c) => {
    if (Array.isArray(c)) c.forEach(push);
    else if (c !== null && c !== undefined && c !== false) flat.push(c);
  };
  push(children);
  for (const c of flat) el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  return el;
}

function chip(state) {
  const { key, tone } = stateChip(state);
  return h('span', { className: 'chip chip-' + tone, text: t(key) });
}

// sheet opens a real bottom sheet (a modal over the tab bar; a centred card on a wide screen) with a
// title, body nodes and buttons. It is the same .sheet-backdrop / .sheet the chat app uses, so a form
// is never hidden behind the tab bar (CH-01). It returns { close, showError, panel }; Esc, a tap on the
// backdrop and any route change (a tab, the Back button) close it. Buttons: [{label, primary, danger, onClick}]. `root` keeps the old call shape.
function sheet(root, title, body, buttons = []) {
  const prev = document.activeElement;
  const err = h('p', { className: 'sheet-error', hidden: true, attrs: { role: 'alert' } });
  const panel = h('section', { className: 'sheet', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': title } },
    h('div', { className: 'sheet-head' }, h('h2', { className: 'sheet-title', text: title })),
    h('div', { className: 'sheet-body' }, body, err),
    h('div', { className: 'sheet-actions' },
      buttons.map((b) => h('button', {
        className: b.primary ? 'btn btn-primary' : b.danger ? 'btn btn-danger' : 'btn',
        text: b.label,
        attrs: { type: 'button' },
        on: { click: () => b.onClick(showError) },
      }))));
  const backdrop = h('div', { className: 'sheet-backdrop' }, panel);
  function showError(key, vars) {
    err.textContent = t(key, vars);
    err.hidden = false;
  }
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  backdrop.addEventListener('pointerdown', (e) => { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', onKey);
  // The chat shell only closes the sheets a hash opened. These sheets open without one, so they would
  // stay over the next tab; any hash change (tab bar, Back) closes them.
  window.addEventListener('hashchange', close);
  function close() {
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('hashchange', close);
    backdrop.remove();
    if (prev && prev.isConnected && prev.focus) prev.focus();
  }
  // On the body, not inside the thread or the tab: no scroll container or transform can hide it.
  (document.body || root).append(backdrop);
  const first = panel.querySelector('input, textarea, select');
  if (first) first.focus();
  return { close, showError, panel };
}

function minutesInput(value, label) {
  return h('label', { className: 'field' }, label,
    h('input', { attrs: { type: 'number', inputmode: 'numeric', min: '1', max: '480', step: '1' }, value: value ?? '' }));
}

function timeInput(value, label) {
  return h('label', { className: 'field' }, label,
    h('input', { attrs: { type: 'time', step: '60' }, value: value || '' }));
}

// scheduleForm is the body of the "Minta ubah jadwal" sheet for one day: the day and its current plan,
// a Libur / Atur jam choice, the fields, inline errors and the one-line summary before Kirim.
// update() redraws the errors and the summary and says whether the ask may be sent.
function scheduleForm(day, template, { lang, fmt, onChange }) {
  const tmpl = template && template.minutes ? template : { minutes: 480, start: '07:00', end: '22:00' };
  const def = scheduleDefaults(day, tmpl);
  let mode = 'hours';

  const minutes = h('input', { className: 'minutes-input', attrs: { type: 'number', inputmode: 'numeric', min: String(MIN_SCHEDULE_MINUTES), max: String(MAX_ASK_MINUTES), step: '1', id: 'ask-minutes' }, value: String(def.minutes) });
  const start = h('input', { attrs: { type: 'time', step: '60', id: 'ask-start' }, value: def.start });
  const end = h('input', { attrs: { type: 'time', step: '60', id: 'ask-end' }, value: def.end });
  const errMinutes = h('p', { className: 'field-error', hidden: true, attrs: { id: 'ask-minutes-err', 'aria-live': 'polite' } });
  const errWindow = h('p', { className: 'field-error', hidden: true, attrs: { id: 'ask-window-err', 'aria-live': 'polite' } });
  minutes.setAttribute('aria-describedby', 'ask-minutes-err');
  start.setAttribute('aria-describedby', 'ask-window-err');
  end.setAttribute('aria-describedby', 'ask-window-err');

  const minus = h('button', { className: 'btn step-btn', text: '−', attrs: { type: 'button', 'aria-label': t('fam.r6.minus', { n: MINUTES_STEP }) },
    on: { click: () => { minutes.value = String(stepMinutes(minutes.value, -MINUTES_STEP)); changed(); } } });
  const plus = h('button', { className: 'btn step-btn', text: '+', attrs: { type: 'button', 'aria-label': t('fam.r6.plus', { n: MINUTES_STEP }) },
    on: { click: () => { minutes.value = String(stepMinutes(minutes.value, MINUTES_STEP)); changed(); } } });
  for (const el of [minutes, start, end]) el.addEventListener('input', () => changed());

  const hoursPanel = h('div', { className: 'stack' },
    h('div', { className: 'ask-group' },
      h('label', { attrs: { for: 'ask-minutes' }, text: t('fam.ask.minutesLabel') }),
      h('div', { className: 'stepper' }, minus, minutes, h('span', { className: 'muted', text: t('fam.r6.minutesUnit') }), plus),
      errMinutes),
    h('div', { className: 'ask-group' },
      h('div', { className: 'time-pair' },
        h('label', { className: 'field', attrs: { for: 'ask-start' } }, t('fam.card.startLabel'), start),
        h('label', { className: 'field', attrs: { for: 'ask-end' } }, t('fam.card.endLabel'), end)),
      errWindow));
  const dayoffPanel = h('p', { className: 'dayoff-note', hidden: true,
    text: t('fam.r6.dayoffGives', { minutes: tmpl.minutes, start: fmt(tmpl.start), end: fmt(tmpl.end) }) });

  const choices = [['dayoff', t('fam.r6.modeDayoff')], ['hours', t('fam.r6.modeHours')]];
  const seg = h('div', { className: 'seg', attrs: { role: 'radiogroup', 'aria-label': t('fam.r6.modeLabel') } });
  const segBtns = choices.map(([value, text]) => h('button', {
    className: 'seg-btn', text, attrs: { type: 'button', role: 'radio', 'data-mode': value },
    on: {
      click: () => setMode(value),
      keydown: (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        setMode(value === 'dayoff' ? 'hours' : 'dayoff');
        segBtns.find((b) => b.getAttribute('aria-checked') === 'true').focus();
      },
    },
  }));
  seg.append(...segBtns);

  const summary = h('p', { className: 'ask-summary', attrs: { 'aria-live': 'polite' } });
  const dayLine = h('p', { className: 'ask-day', text: t('fam.r6.dayNow', { day: formatDay(day.date, lang), plan: dayPlanText(day, t, fmt) }) });

  function setMode(m) {
    mode = m;
    changed();
    if (m === 'hours') minutes.focus();
  }

  function read() {
    return mode === 'dayoff'
      ? { minutes: tmpl.minutes, start: tmpl.start, end: tmpl.end }
      : { minutes: minutes.value, start: start.value, end: end.value };
  }

  function update() {
    for (const b of segBtns) b.setAttribute('aria-checked', String(b.dataset.mode === mode));
    for (const b of segBtns) b.tabIndex = b.dataset.mode === mode ? 0 : -1;
    hoursPanel.hidden = mode !== 'hours';
    dayoffPanel.hidden = mode !== 'dayoff';
    minus.disabled = !(Number(minutes.value) > MIN_SCHEDULE_MINUTES);
    plus.disabled = !(Number(minutes.value) < MAX_ASK_MINUTES);
    let ok = true;
    let next;
    if (mode === 'dayoff') {
      next = { minutes: tmpl.minutes, start: tmpl.start, end: tmpl.end };
      errMinutes.hidden = true;
      errWindow.hidden = true;
    } else {
      const errs = scheduleErrors({ minutes: minutes.value, start: start.value, end: end.value });
      for (const [p, el, inputs] of [[errs.minutes, errMinutes, [minutes]], [errs.window, errWindow, [start, end]]]) {
        el.hidden = !p;
        el.textContent = p ? t(p.key, p.vars) : '';
        for (const i of inputs) i.setAttribute('aria-invalid', String(Boolean(p)));
      }
      ok = !errs.minutes && !errs.window;
      next = { minutes: Number(minutes.value), start: start.value, end: end.value };
    }
    if (ok && sameAsPlan(day, next)) {
      summary.textContent = t('fam.r6.sumSame');
      ok = false;
    } else if (ok) {
      summary.textContent = changeSummary(day, next, t, fmt);
    } else {
      summary.textContent = '';
    }
    return { ok };
  }

  function changed() {
    onChange();
  }

  const node = h('div', { className: 'stack' }, dayLine, seg, hoursPanel, dayoffPanel, summary);
  return { node, read, update, mode: () => mode };
}

// renderCard shows one request, turn or link card with its buttons for the admin.
// card = { payload: { cardId, kind, state, ... } } as stored in the chat message.
export function renderCard({ payload, role, pcOnline, api, onChanged }) {
  const card = { kind: payload.kind, state: payload.state, payload };
  const cardId = payload.cardId;
  const detail = cardDetail(card);
  const state = { current: payload.state };
  const chipHolder = h('span', {}, chip(state.current));
  const buttonRow = h('div', { className: 'actions' });
  const body = h('div', { className: 'card-body' });

  const facts = [];
  const lang0 = document.documentElement.lang || 'id';
  if (detail.targetDate) facts.push(t('fam.card.date', { date: formatDay(detail.targetDate, lang0) }));
  if (detail.minutes !== null) facts.push(t('fam.card.asked', { minutes: detail.minutes }));
  if (detail.decidedMinutes !== null && state.current !== 'pending') {
    facts.push(t('fam.card.granted', { minutes: detail.decidedMinutes }));
  }
  if (detail.start && detail.end) facts.push(t('fam.card.window', { start: formatHM(detail.start, document.documentElement.lang || 'id'), end: formatHM(detail.end, document.documentElement.lang || 'id') }));
  if (detail.deviceName) facts.push(t('fam.card.device', { name: detail.deviceName }));
  if (detail.oldDeviceName) facts.push(t('fam.card.oldDevice', { name: detail.oldDeviceName }));
  if (detail.linkedAt) facts.push(t('fam.card.linkedAt', { when: formatLinkedAt(detail.linkedAt, document.documentElement.lang) }));
  if (detail.reason) facts.push(t('fam.card.reason', { reason: detail.reason }));
  if (detail.declineReason) facts.push(t('fam.card.declineReason', { reason: detail.declineReason }));
  const notice = h('p', { className: 'muted small', hidden: true });

  function applyState(newState) {
    state.current = newState;
    chipHolder.replaceChildren(chip(newState));
    buttonRow.replaceChildren();
    notice.hidden = true;
    if (onChanged) onChanged(newState);
  }

  function submit(action, form) {
    const body2 = decideBody(action, form);
    if (!body2) return Promise.resolve({ ok: false, body: { code: 'bad_action' } });
    return api.decideCard(cardId, body2);
  }

  function handleResult(res, close) {
    if (res.ok) {
      if (close) close();
      const next = res.body && res.body.card && res.body.card.state;
      applyState(next || 'approved');
      return;
    }
    if (res.body && res.body.code === 'already_resolved') {
      if (close) close();
      applyState((res.body.state) || (res.body.card && res.body.card.state) || state.current);
      notice.textContent = t('fam.card.alreadyResolved');
      notice.hidden = false;
      return;
    }
    if (close) close(); // the caller shows the error on its own sheet when it is still open
    notice.textContent = t(errorKey(res.body && res.body.code));
    notice.hidden = false;
  }

  function openPartial() {
    const minutes = minutesInput(detail.minutes ?? '', t('fam.card.minutesLabel'));
    const start = timeInput(detail.start || '', t('fam.card.startLabel'));
    const end = timeInput(detail.end || '', t('fam.card.endLabel'));
    const fields = [minutes.querySelector('input')];
    if (card.kind === 'schedule') fields.push(start.querySelector('input'), end.querySelector('input'));
    const isSchedule = card.kind === 'schedule';
    const sh = sheet(body, t('fam.card.partialTitle'),
      h('div', { className: 'stack' }, minutes, isSchedule ? [start, end] : null),
      [
        { label: t('fam.card.cancel'), onClick: () => sh.close() },
        {
          label: t('fam.card.partialSave'),
          primary: true,
          onClick: async (showError) => {
            const form = {
              kind: card.kind,
              minutes: fields[0].value,
              asked: detail.minutes,
              start: isSchedule ? start.querySelector('input').value : undefined,
              end: isSchedule ? end.querySelector('input').value : undefined,
            };
            const bad = partialError(card.kind, form);
            if (bad) return showError(bad);
            const res = await submit('partial', form);
            if (!res.ok && res.body && res.body.code !== 'already_resolved') return showError(errorKey(res.body.code));
            handleResult(res, () => sh.close());
          },
        },
      ]);
    return sh;
  }

  function openDecline() {
    const reasonInput = h('textarea', { attrs: { maxlength: '200', rows: '3' } });
    const sh = sheet(body, t('fam.card.declineTitle'),
      h('div', { className: 'stack' },
        h('label', { className: 'field' }, t('fam.card.reasonLabel'), reasonInput)),
      [
        { label: t('fam.card.cancel'), onClick: () => sh.close() },
        {
          label: t('fam.card.decline'),
          danger: true,
          onClick: async (showError) => {
            const bad = reasonError(reasonInput.value);
            if (bad) return showError(bad);
            const res = await submit('decline', { reason: reasonInput.value });
            if (!res.ok && res.body && res.body.code !== 'already_resolved') return showError(errorKey(res.body.code));
            handleResult(res, () => sh.close());
          },
        },
      ]);
    return sh;
  }

  async function press(action) {
    if (action === 'partial') return openPartial();
    if (action === 'decline') return openDecline();
    const res = await submit('approve', {});
    handleResult(res, null);
    return null;
  }

  if (role === 'admin' && state.current === 'pending') {
    for (const b of cardButtons(card, { role, pcOnline })) {
      buttonRow.appendChild(h('button', {
        className: b.action === 'approve' ? 'primary' : 'secondary',
        text: t(b.key),
        disabled: !b.enabled,
        attrs: b.reason ? { title: t(b.reason) } : {},
        on: { click: () => press(b.action) },
      }));
    }
    if (!pcOnline && card.kind !== 'link') {
      buttonRow.appendChild(h('p', { className: 'muted small', text: t('fam.card.pcOff') }));
    }
  }

  body.append(h('p', { className: 'card-title', text: t(cardTitleKey(card.kind)) }), chipHolder, h('ul', { className: 'facts' },
    facts.map((f) => h('li', { text: f }))), notice, buttonRow);
  return h('article', { className: 'card kind-' + card.kind, attrs: { 'data-card-id': String(cardId) } }, body);
}

// renderSystem shows a one-line note ("+15 menit untuk Kakak") in the thread.
export function renderSystem({ payload, message }) {
  const text = (payload && typeof payload.text === 'string' && payload.text) || (message && message.body) || '';
  return h('p', { className: 'system-line', text });
}

// register wires the renderers into the chat shell. api is { registerKindRenderer }.
export function register(api) {
  api.registerKindRenderer('card', (ctx) => renderCard({ ...ctx, api: ctx.api || makeApi() }));
  api.registerKindRenderer('system', (ctx) => renderSystem(ctx));
}

// ---- child: time and schedule, asks --------------------------------------------------

// mountChildTime renders "Waktu & jadwal" for the child. It counts down on the phone only
// while the PC is online and the snapshot is fresh; otherwise it shows "per HH:mm".
// send/convId (optional): the chat shell's outbox. With both, an ask goes through the outbox, so
// offline it shows one pending card in the chat that the real card replaces; without them it
// is posted directly.
export async function mountChildTime(root, { api = makeApi(), nowFn = () => new Date(), send: outboxSend, convId, me = () => null } = {}) {
  await loadI18n();
  const view = h('div', { className: 'time-view' });
  root.replaceChildren(view);
  let timer = null;
  const askHost = h('div', { className: 'ask-host' });

  // refresh(true) is the timer / frame / visibility refresh: it leaves an open ask form alone.
  async function refresh(auto = false) {
    if (auto && document.querySelector('.sheet-backdrop')) return;
    const [res, reqRes] = await Promise.all([api.snapshot(), api.requests ? api.requests() : Promise.resolve(null)]);
    if (!res.ok) {
      view.replaceChildren(h('p', { className: 'error', text: t(errorKey(res.body && res.body.code)) }));
      return;
    }
    const { children = [], asOf = 0, pcOnline = false } = res.body;
    const dayoffTemplate = res.body.dayoffTemplate || null;
    const mine = children[0];
    if (!mine) {
      view.replaceChildren(h('p', { className: 'muted', text: t('fam.time.none') }));
      return;
    }
    const lang = document.documentElement.lang || 'id';
    const fmt = (hm) => formatHM(hm, lang);
    const today = (mine.week || []).find((d) => d.date === mine.today?.date) || mine.today || {};
    // The big number is what the PC widget shows (the snapshot's remainingMin), with a name and a unit.
    const label = h('p', { className: 'time-label muted', text: t('fam.r6.remainingLabel') });
    const countdown = h('p', { className: 'big-number' });
    const staticLine = h('p', { className: 'muted' });
    const tick = () => {
      const now = nowFn();
      const v = remainingView({
        remainingMin: mine.remainingMin,
        asOf,
        nowSec: Math.floor(now.getTime() / 1000),
        pcOnline,
        snapshotDate: mine.today?.date,
        currentDate: localDate(now),
      });
      if (v.mode === 'countdown') {
        const p = countdownParts(v.seconds);
        countdown.textContent = t(p.key, p.vars);
        countdown.hidden = false;
        staticLine.hidden = true;
      } else if (v.mode === 'static') {
        const p = countdownParts(Math.max(0, Number(mine.remainingMin) || 0) * 60);
        countdown.textContent = t(p.key, p.vars);
        countdown.hidden = false;
        staticLine.hidden = false;
        staticLine.textContent = v.asOfHM ? t('fam.time.perHM', { time: fmt(v.asOfHM) }) : t('fam.time.unknown');
      } else {
        countdown.hidden = true;
        staticLine.hidden = false;
        staticLine.textContent = t('fam.time.unknown');
      }
    };
    tick();
    if (timer) clearInterval(timer);
    timer = setInterval(tick, 1000);

    const dayLabel = (d) => formatDay(d.date, lang, { now: nowFn() });
    // Every day row is a button: tap it to ask for a change of that day.
    const rows = weekRows(mine.week, mine.today?.date).map((d) => h('li', { className: d.isToday ? 'today' : '' },
      h('button', {
        className: 'week-btn',
        attrs: { type: 'button', 'aria-label': t('fam.r6.dayAria', { day: dayLabel(d), plan: dayPlanText(d, t, fmt) }) },
        on: { click: () => openAsk('schedule', d) },
      },
      h('span', { className: 'week-day', text: dayLabel(d), attrs: d.isToday ? { 'data-today': t('fam.time.today') } : {} }),
      h('span', { className: 'week-plan', text: dayPlanText(d, t, fmt) }))));

    const menu = askMenuFor(me());
    const askRow = h('div', { className: 'actions wrap' }, menu.map((k) => h('button', {
      className: 'btn',
      text: t('fam.ask.' + k),
      disabled: k === 'turn' && !pcOnline,
      attrs: { type: 'button', ...(k === 'turn' && !pcOnline ? { title: t('fam.card.pcOff') } : {}) },
      on: { click: () => (k === 'schedule' ? openDayPicker() : openAsk(k)) },
    })));

    const items = historyItems(reqRes && reqRes.ok && reqRes.body ? reqRes.body.requests : []);
    const history = h('div', { className: 'history' }, items.length
      ? items.map((it) => historyEntry(it, { pcOnline, api }))
      : h('p', { className: 'muted', text: t('fam.history.none') }));
    const windowLine = Number(today.minutes) === 0 && today.date
      ? t('fam.r6.noPcToday')
      : t('fam.time.window', { start: today.start ? fmt(today.start) : '--:--', end: today.end ? fmt(today.end) : '--:--' });
    view.replaceChildren(
      label,
      countdown,
      staticLine,
      h('p', { text: windowLine }),
      h('h3', { text: t('fam.time.week') }),
      h('p', { className: 'muted small', text: t('fam.r6.weekHint') }),
      h('ul', { className: 'week' }, rows),
      h('h3', { text: t('fam.ask.heading') }),
      askRow,
      askHost,
      h('h3', { text: t('fam.history.title') }),
      history,
    );

    // The day to ask about: today and the next six, each with its current plan.
    function openDayPicker() {
      const days = pickableDays(mine.week, mine.today?.date);
      let ps = null;
      const list = h('ul', { className: 'day-pick' }, days.map((d) => h('li', {},
        h('button', {
          className: 'week-btn',
          attrs: { type: 'button' },
          on: { click: () => { ps.close(); openAsk('schedule', d); } },
        },
        h('span', { className: 'week-day', text: dayLabel(d), attrs: d.isToday ? { 'data-today': t('fam.time.today') } : {} }),
        h('span', { className: 'week-plan', text: dayPlanText(d, t, fmt) })))));
      ps = sheet(askHost, t('fam.r6.pickDay'), list, [{ label: t('fam.card.cancel'), onClick: () => ps.close() }]);
    }

    // The ask sheet. kind 'schedule' is the merged flow (Libur or Atur jam for one day); `day` is that day's row.
    function openAsk(kind, day) {
      askHost.replaceChildren();
      const clientId = newClientId();
      const reason = h('input', { attrs: { maxlength: '200', type: 'text' } });
      const reasonField = h('label', { className: 'field' }, t('fam.ask.reasonLabel'), reason);
      const fields = [];
      let askKind = () => kind;
      let readForm = () => ({ reason: reason.value });
      let refreshForm = () => {};
      let sendBtn = null;
      const title = t('fam.ask.' + kind);

      if (kind === 'extra_time') {
        const minutes = h('input', { attrs: { type: 'number', inputmode: 'numeric', min: '1', max: '480' } });
        fields.push(h('label', { className: 'field' }, t('fam.ask.minutesLabel'), minutes), reasonField);
        readForm = () => ({ minutes: minutes.value, reason: reason.value });
      } else if (kind === 'turn') {
        fields.push(h('p', { className: 'muted', text: t('fam.ask.turnHint') }));
      } else {
        const form = scheduleForm(day, dayoffTemplate, { lang, fmt, onChange: () => refreshForm() });
        fields.push(form.node, reasonField);
        askKind = () => (form.mode() === 'dayoff' ? 'day_off' : 'schedule');
        readForm = () => ({ ...form.read(), targetDate: day.date, reason: reason.value });
        refreshForm = () => {
          const state = form.update();
          if (sendBtn) {
            sendBtn.disabled = !state.ok;
            sendBtn.title = '';
          }
        };
      }

      let sh = null;
      const send = async (showError) => {
        const built = buildAsk(askKind(), readForm(), clientId);
        if (!built.ok) return showError(built.key, built.vars);
        const conv = outboxSend && convId ? convId() : 0;
        if (conv) {
          const { clientId: _own, ...payload } = built.body; // the outbox assigns the id
          try {
            await outboxSend({ conv, kind: 'ask', payload });
          } catch (e) {
            return showError(errorKey(e && e.code));
          }
          sh.close();
          askHost.replaceChildren(h('p', { className: 'notice', text: t('fam.ask.sent') }));
          refresh(true);
          return;
        }
        const res = await api.ask(built.body);
        if (res.ok) {
          sh.close();
          const note = queuedAnswer(res.body) ? t('fam.ask.queued') : t('fam.ask.sent');
          askHost.replaceChildren(h('p', { className: 'notice', text: note }));
          refresh(true);
          return;
        }
        // a network error keeps the same clientId, so a second tap cannot create a second ask
        showError(errorKey(res.body && res.body.code));
      };
      sh = sheet(askHost, title, h('div', { className: 'stack' }, fields), [
        { label: t('fam.card.cancel'), onClick: () => sh.close() },
        { label: t('fam.ask.send'), primary: true, onClick: send },
      ]);
      sendBtn = sh.panel.querySelector('.btn-primary');
      refreshForm();
    }
  }

  await refresh();
  return {
    refresh,
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

// historyEntry: one request of the history, a card without buttons plus when it last changed.
// An ask that waits for the PC is a pending one; the note says why nobody answered yet.
function historyEntry(item, { pcOnline, api }) {
  const when = item.when ? formatLinkedAt(item.when, document.documentElement.lang) : '';
  return h('div', { className: 'history-item' },
    renderCard({ payload: item.payload, role: 'child', pcOnline, api }),
    item.queued ? h('p', { className: 'muted small', text: t('fam.history.waitingPc') }) : null,
    when ? h('p', { className: 'muted small', text: t('fam.history.when', { when }) }) : null);
}

// ---- admin: children panel ------------------------------------------------------------

export async function mountAdminChildren(root, { api = makeApi(), nowFn = () => new Date() } = {}) {
  await loadI18n();
  const list = h('div', { className: 'children' });
  const linkHost = h('div', { className: 'link-host' });
  const reqHost = h('div', { className: 'pending-requests' });
  const dash = h('a', { className: 'fam-dash-link', text: t('fam.kids.openDash'), attrs: { href: '/admin' } });
  root.replaceChildren(h('p', { className: 'muted small', text: t('fam.kids.dashHint') }), dash, reqHost, list, linkHost);
  let linkTimer = null;

  // refresh(true) is the timer / frame / visibility refresh: it leaves an open sheet alone.
  async function refresh(auto = false) {
    if (auto && document.querySelector('.sheet-backdrop')) return;
    const [res, reqRes] = await Promise.all([api.snapshot(), api.requests ? api.requests() : Promise.resolve(null)]);
    if (res.ok) renderPending(reqRes && reqRes.ok && reqRes.body ? reqRes.body.requests : [], Boolean(res.body && res.body.pcOnline));
    if (!res.ok) {
      list.replaceChildren(h('p', { className: 'error', text: t(errorKey(res.body && res.body.code)) }));
      return;
    }
    const { children = [], pcOnline = false, asOfLabel = '' } = res.body;
    if (!pcOnline) list.replaceChildren(h('p', { className: 'notice', text: t('fam.kids.pcOff', { when: asOfLabel }) }));
    else list.replaceChildren();
    if (children.length === 0) {
      list.append(h('p', { className: 'muted', text: t('fam.kids.none') }));
      return;
    }
    for (const c of children) list.append(childCard(c, pcOnline));
  }

  // What waits for a decision: the same card as in the chat, so the admin can answer here too.
  function renderPending(requests, pcOnline) {
    const items = historyItems(requests).filter((x) => x.payload.state === 'pending');
    reqHost.replaceChildren(h('h3', { text: t('fam.kids.pending') }));
    if (!items.length) {
      reqHost.append(h('p', { className: 'muted', text: t('fam.kids.noPending') }));
      return;
    }
    for (const it of items) {
      reqHost.append(h('div', { className: 'history-item' },
        h('p', { className: 'muted small', text: it.childName }),
        renderCard({ payload: it.payload, role: 'admin', pcOnline, api, onChanged: () => setTimeout(() => refresh(true), 1500) })));
    }
  }

  function childCard(c, pcOnline) {
    const status = [];
    status.push(h('span', { className: 'chip chip-' + (c.active ? 'ok' : 'neutral'),
      text: t(c.active ? 'fam.kids.onPc' : 'fam.kids.offPc') }));
    if (c.locked) status.push(h('span', { className: 'chip chip-bad', text: t('fam.kids.locked') }));
    if (c.capped) status.push(h('span', { className: 'chip chip-pending', text: t('fam.kids.capped') }));
    const quick = (label, action, minutes) => h('button', {
      className: 'secondary',
      text: label,
      disabled: !pcOnline,
      attrs: pcOnline ? {} : { title: t('fam.card.pcOff') },
      on: { click: () => quickAction(c, action, minutes, label) },
    });
    return h('article', { className: 'card child' },
      h('p', { className: 'card-title', text: c.name }),
      h('p', { text: t('fam.kids.remaining', { minutes: c.remainingMin }) }),
      h('div', { className: 'actions wrap' }, status),
      h('div', { className: 'actions wrap' },
        quick(t('fam.kids.plus15'), 'grant', 15),
        quick(t('fam.kids.minus15'), 'take', 15),
        quick(t('fam.kids.lock'), 'lock', 0),
        quick(t('fam.kids.message'), 'message', 0)),
      h('button', {
        className: 'secondary',
        text: t('fam.kids.linkPhone'),
        on: { click: () => makeLink(c) },
      }));
  }

  function quickAction(c, action, minutes, label) {
    if (action === 'message') {
      const input = h('textarea', { attrs: { maxlength: '200', rows: '3' } });
      const urgent = h('input', { attrs: { type: 'checkbox' } });
      const sh = sheet(list, t('fam.kids.messageTitle', { name: c.name }),
        h('div', { className: 'stack' }, h('label', { className: 'field' }, t('fam.kids.messageLabel'), input),
          h('label', { className: 'check' }, urgent, t('fam.kids.urgent'))),
        [
          { label: t('fam.card.cancel'), onClick: () => sh.close() },
          { label: t('fam.kids.send'), primary: true, onClick: async (showError) => {
            const text = input.value.trim();
            if (!text) return showError('fam.err.textEmpty');
            const res = await api.actions({ childSid: c.sid, action: 'message', text, urgent: urgent.checked });
            if (!res.ok) return showError(errorKey(res.body && res.body.code));
            sh.close();
            await refresh();
          } },
        ]);
      return;
    }
    const sh = sheet(list, label + ' · ' + c.name,
      h('p', { text: t('fam.kids.confirm.' + action, { name: c.name, minutes }) }),
      [
        { label: t('fam.card.cancel'), onClick: () => sh.close() },
        { label: label, primary: true, onClick: async (showError) => {
          const body = { childSid: c.sid, action };
          if (action === 'grant' || action === 'take') body.minutes = minutes;
          const res = await api.actions(body);
          if (!res.ok) return showError(errorKey(res.body && res.body.code));
          sh.close();
          await refresh();
        } },
      ]);
  }

  async function makeLink(c) {
    const res = await api.adminCreateLink(c.sid);
    linkHost.replaceChildren();
    if (!res.ok) {
      linkHost.append(h('p', { className: 'error', text: t(errorKey(res.body && res.body.code)) }));
      return;
    }
    const { url = '', code = '', expiresAt = 0 } = res.body;
    const timeLine = h('p', { className: 'muted' });
    const copy = h('button', {
      className: 'secondary',
      text: t('fam.link.copy'),
      on: { click: async () => {
        try { await navigator.clipboard.writeText(url); copy.textContent = t('fam.link.copied'); } catch (e) { /* no clipboard: the text is on screen */ }
      } },
    });
    linkHost.append(
      h('h3', { text: t('fam.link.title', { name: c.name }) }),
      h('p', { className: 'muted small', text: t('fam.link.hint') }),
      h('input', { className: 'mono', value: url, attrs: { readonly: 'readonly', 'aria-label': t('fam.link.title', { name: c.name }) } }),
      copy,
      h('div', { className: 'qr-box' }, [qrSvg(url, { label: t('fam.link.qr', { name: c.name }) })]),
      h('p', { className: 'code', text: formatCode(code) }),
      timeLine,
    );
    if (linkTimer) clearInterval(linkTimer);
    const tick = () => {
      const left = Math.max(0, Number(expiresAt) - Math.floor(nowFn().getTime() / 1000));
      if (left <= 0) {
        timeLine.textContent = t('fam.link.expired');
        clearInterval(linkTimer);
        linkTimer = null;
        return;
      }
      timeLine.textContent = t('fam.link.countdown', { time: Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') });
    };
    tick();
    linkTimer = setInterval(tick, 1000);
  }

  await refresh();
  return { refresh, stop: () => { if (linkTimer) clearInterval(linkTimer); linkTimer = null; } };
}

function formatCode(code) {
  const d = String(code || '');
  return d.length === 6 ? d.slice(0, 3) + ' ' + d.slice(3) : d;
}
