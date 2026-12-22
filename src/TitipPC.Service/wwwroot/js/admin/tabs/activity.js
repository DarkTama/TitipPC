// Activity tab: screen time, hourly timeline and top apps for one child or all children.
// Reads its own dashboard request with user, date and range; it does not use store.data for the charts.
// Below the charts: every event of the selected day (the last day of the 7-day range).
import { t } from '/assets/js/i18n.js';
import { el } from '/assets/js/components/dom.js';
import { api } from '/assets/js/admin/api.js';
import { store } from '/assets/js/admin/store.js';
import { formatDuration, skeleton, noChildren, applyOnline } from '/assets/js/admin/ui.js';
import { formatTime } from '/assets/js/components/datetime.js';
import { dateLabel } from '/assets/js/components/date-label.js';
import { EVENT_KEYS } from '/assets/js/admin/tabs/home.js';
import { timelineCard } from '/assets/js/admin/tabs/activity-timeline.js';
import { loadSchedule } from '/assets/js/admin/tabs/schedule.js';
import { dayRule } from '/assets/js/admin/schedule-model.js';
import { shadeRange } from '/assets/js/admin/timeline-model.js';
import {
  TWO_PANEL_MIN, layoutFor, topRows, appLabel, processNote, groupApps, loginRemainingSeconds
} from '/assets/js/admin/activity-model.js';

const POLL_MS = 10000;
const EVENT_PAGE = 100;

function localDate(d) {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

// 'yyyy-MM-dd' shifted by whole days, using local calendar dates.
function shiftDays(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return localDate(new Date(y, m - 1, d + days));
}

function presetFor(preset) {
  const today = localDate(new Date());
  if (preset === 'yesterday') return { date: shiftDays(today, -1), range: 'day' };
  if (preset === 'week') return { date: today, range: 'week' };
  return { date: today, range: 'day' };
}

const pad = n => String(n).padStart(2, '0');

// "Show all (N)" under a list that was cut to the top rows.
function showAllButton(total, onClick) {
  return el('div', { class: 'act-events-foot' },
    el('button', { type: 'button', class: 'btn btn-small', 'data-needs-pc': true, onClick },
      t('admin.apps.show_all', { n: total })));
}

// Today's apps (or the chosen range): grouped by display name, top rows first, the rest behind "Tampilkan semua".
function appsCard(apps, showUser, expanded, onExpand) {
  const rows = groupApps(apps, { showUser, chatName: t('admin.r6g.family_chat') });
  const { shown, canExpand } = topRows(rows, expanded);
  // The bars share one scale: the largest row.
  const max = Math.max(1, ...rows.map(r => r.minutes));
  return el('section', { class: 'card' },
    el('h3', { class: 'act-card-title' }, t('admin.act.top_apps')),
    el('ol', { class: 'act-apps' }, shown.map(r => {
      const fill = el('span', { class: 'act-app-fill' });
      fill.style.width = `${(r.minutes / max) * 100}%`;
      return el('li', { class: 'act-app' },
        el('div', { class: 'act-app-head' },
          el('span', { class: 'act-app-name' }, r.name),
          el('span', { class: 'act-app-min' }, formatDuration(r.minutes))),
        r.process ? el('span', { class: 'act-app-proc' }, r.process) : null,
        r.meta ? el('span', { class: 'act-app-meta' }, r.meta) : null,
        el('span', { class: 'act-app-track' }, fill));
    })),
    canExpand ? showAllButton(rows.length, onExpand) : null);
}

// Ranked rows of one app under two process names become one row (the server already merges; this keeps older answers right).
function mergeRanked(rows, chatName, minutesOf) {
  const by = new Map();
  for (const a of rows) {
    const label = appLabel(a, chatName);
    const key = label.toLowerCase();
    const prev = by.get(key);
    if (!prev) { by.set(key, { ...a, label }); continue; }
    prev.minutes7 += a.minutes7;
    prev.minutes30 += a.minutes30;
    if (a.lastUsed > prev.lastUsed) prev.lastUsed = a.lastUsed;
  }
  return [...by.values()];
}

// Frequently used apps of one child. `data` is null when no single child is picked; the card then only says so.
// Rows with no minutes in the chosen period are left out; the period chips re-sort without a request.
function frequentAppsCard({ data, period, expanded, onPeriod, onExpand, quietWhenEmpty = false }) {
  const minutesOf = a => (period === 7 ? a.minutes7 : a.minutes30);
  // On an empty day the one empty-state card speaks; a "pick a child" or "no apps" card next to it would contradict it (DB-08).
  if (quietWhenEmpty && (!data || !data.some(a => minutesOf(a) > 0))) return null;
  const title = el('h3', { class: 'act-card-title' }, t('admin.apps.title'));
  const note = el('p', { class: 'hint act-apps-note' }, t('admin.apps.note'));
  if (!data) {
    return el('section', { class: 'card' }, title, el('p', { class: 'muted' }, t('admin.apps.pick_child')));
  }
  const chatName = t('admin.r6g.family_chat');
  const rows = mergeRanked(data.filter(a => minutesOf(a) > 0), chatName, minutesOf).sort((x, y) => minutesOf(y) - minutesOf(x));
  const { shown, canExpand } = topRows(rows, expanded);
  const chips = [[7, 'admin.apps.chip7'], [30, 'admin.apps.chip30']].map(([days, key]) => {
    const btn = el('button', {
      type: 'button', class: 'chip', 'data-needs-pc': true,
      onClick: () => { if (period !== days) onPeriod(days); }
    }, t(key));
    btn.setAttribute('aria-pressed', String(period === days));
    return btn;
  });
  const appRow = a => el('li', { class: 'act-app' },
    el('div', { class: 'act-app-head' },
      el('span', { class: 'act-app-name' }, a.label),
      el('span', { class: 'act-app-min' }, formatDuration(minutesOf(a)))),
    processNote(a, a.label) ? el('span', { class: 'act-app-proc' }, processNote(a, a.label)) : null,
    a.windowTitle ? el('span', { class: 'act-app-meta' }, a.windowTitle) : null,
    el('span', { class: 'act-app-foot' },
      t('admin.apps.totals', { week: formatDuration(a.minutes7), month: formatDuration(a.minutes30) }),
      ' · ',
      t('admin.apps.last_used', { date: dateLabel(a.lastUsed) })));
  return el('section', { class: 'card' },
    title,
    el('div', { class: 'act-row act-apps-period' }, chips),
    rows.length
      ? el('ol', { class: 'act-apps' }, shown.map(appRow))
      : el('p', { class: 'muted' }, t('admin.apps.none')),
    canExpand ? showAllButton(rows.length, onExpand) : null,
    note);
}

const CLEAR_RANGE = { all: 'admin.r8.cleared.range_all', '1w': 'admin.r8.cleared.range_1w', '1m': 'admin.r8.cleared.range_1m', '3m': 'admin.r8.cleared.range_3m' };

// What a history clear removed, from the event's data (never any message content).
export function clearedDetail(details) {
  let c;
  try { c = JSON.parse(details); } catch { return null; }
  if (!c || typeof c !== 'object') return null;
  const chat = c.all ? t('admin.r8.cleared.all_chats')
    : c.group ? t('admin.r8.cleared.group')
      : c.chat ? t('admin.r8.cleared.chat', { names: c.chat }) : t('admin.r8.cleared.one_chat');
  const parts = [
    t(c.what === 'photos' ? 'admin.r8.cleared.photos' : 'admin.r8.cleared.messages_photos'),
    chat,
    t(CLEAR_RANGE[c.range] ?? CLEAR_RANGE.all),
    c.what === 'photos' ? t('admin.r8.cleared.count_photos', { imgs: c.imgs }) : t('admin.r8.cleared.count', { msgs: c.msgs, imgs: c.imgs }),
  ];
  return c.by ? `${parts.join(' · ')} · ${t('admin.r8.cleared.by', { name: c.by })}` : parts.join(' · ');
}

// The detail line of an event. A sign-in carries the time left, written here in the dashboard's language.
function eventDetail(event) {
  if (event.kind === 'login') {
    const seconds = loginRemainingSeconds(event.details);
    if (seconds !== null) return t('admin.r6g.signin_left', { time: formatDuration(Math.floor(seconds / 60)) });
  }
  if (event.kind === 'chat_cleared') return clearedDetail(event.details);
  return event.details || null;
}

function eventRow(event) {
  const user = event.username ?? (event.isSystem ? t('admin.event.system_user') : t('admin.act.other_account'));
  const key = EVENT_KEYS[event.kind];
  const detail = eventDetail(event);
  return el('li', { class: 'act-event' },
    el('span', { class: 'act-event-time' }, formatTime(event.time)),
    el('div', { class: 'act-event-main' },
      el('span', { class: 'act-event-text' }, key ? t(key, { user }) : event.kind),
      detail ? el('span', { class: 'act-event-detail' }, detail) : null));
}

// The scroll area is a focusable, labelled region only while it can scroll (two panels); below that it is plain content.
function setScrollable(node, on) {
  if (on) {
    node.setAttribute('tabindex', '0');
    node.setAttribute('role', 'region');
    node.setAttribute('aria-label', node.dataset.label || '');
  } else {
    node.removeAttribute('tabindex');
    node.removeAttribute('role');
    node.removeAttribute('aria-label');
  }
}

function eventsCard(data, onMore, quietWhenEmpty = false) {
  const events = data.events ?? [];
  if (quietWhenEmpty && !events.length) return null;
  const total = data.total ?? events.length;
  // From 1200 px the card is as tall as the viewport: the title stays on top, the list scrolls, "show more" sits at the bottom.
  const body = events.length
    ? el('ol', { class: 'act-events' }, events.map(eventRow))
    : el('p', { class: 'muted' }, t('admin.act.events_none'));
  const scroll = el('div', { class: 'act-events-scroll', 'data-label': t('admin.r6g.events_scroll') }, body);
  setScrollable(scroll, layoutFor(window.innerWidth) === 'two');
  return el('section', { class: 'card act-events-card' },
    el('h3', { class: 'act-card-title' }, t('admin.act.events', { date: dateLabel(data.date) })),
    scroll,
    total > events.length
      ? el('div', { class: 'act-events-foot' },
        el('span', { class: 'hint' }, t('admin.act.events_count', { shown: events.length, total })),
        el('button', { type: 'button', class: 'btn btn-small', 'data-needs-pc': true, onClick: onMore }, t('admin.r6g.events_more')))
      : null);
}

export function mount(root) {
  const state = { user: 'all', preset: 'today', ...presetFor('today') };
  let alive = true;
  let names = '';
  let shown = '';
  let polling = false;
  const chipUsers = new Map();
  const chipPresets = new Map();
  let dateInput = null;

  const filters = el('div', { class: 'stack act-filters' });
  const results = el('div', { class: 'stack' }, skeleton(1));
  // Left panel: today's apps, then the frequently used apps. Right panel: the events. Left comes first in the DOM, so
  // keyboard focus and screen readers meet the apps before the events.
  const todaySlot = el('div', { class: 'stack' });
  const appsSlot = el('div', {});
  const eventsSlot = el('div', { class: 'act-events-slot' });
  const appsPane = el('div', { class: 'act-pane act-pane-apps stack' },
    el('h3', { class: 'act-pane-title' }, t('admin.r6g.panel_apps')), todaySlot, appsSlot);
  const eventsPane = el('div', { class: 'act-pane act-pane-events' },
    el('h3', { class: 'act-pane-title' }, t('admin.r6g.panel_events')), eventsSlot);
  const panes = el('div', { class: 'act-panes' }, appsPane, eventsPane);
  let todayApps = [];
  let todayExpanded = false;
  let eventLimit = EVENT_PAGE;
  let eventsShown = '';
  let lastEvents = null;
  let resultsEmpty = false;
  // The timeline's extras: the session lane of the shown day, and the hours the schedule allows (one child, one day).
  let lastData = null;
  let lanes = null;
  let laneKey = '';
  let shade = null;
  let shadeKey = '';
  let timelineNode = null;
  // Children from the last dashboard answer, and the frequently used apps card state.
  let kids = [];
  let appsKey = null;
  let appsData = null;
  let appsJson = '';
  let appsPeriod = 30;
  let appsExpanded = false;
  root.classList.add('act-view');
  root.replaceChildren(el('h2', { class: 'view-title' }, t('admin.nav.activity')), filters, results, panes);

  // A pane with nothing in it (an empty day, no children) is not drawn at all.
  function syncPanes() {
    todaySlot.hidden = !todaySlot.hasChildNodes();
    appsPane.hidden = !todaySlot.hasChildNodes() && !appsSlot.hasChildNodes();
    eventsPane.hidden = !eventsSlot.hasChildNodes();
    panes.hidden = appsPane.hidden && eventsPane.hidden;
  }
  const wide = window.matchMedia ? window.matchMedia(`(min-width: ${TWO_PANEL_MIN}px)`) : null;
  const onWide = () => eventsSlot.querySelectorAll('.act-events-scroll').forEach(n => setScrollable(n, wide.matches));
  wide?.addEventListener?.('change', onWide);

  const currentKey = () => new URLSearchParams({ user: state.user, date: state.date, range: state.range }).toString();
  const todayKey = () => localDate(new Date());

  function syncFilters() {
    for (const [user, btn] of chipUsers) btn.setAttribute('aria-pressed', String(state.user === user));
    for (const [preset, btn] of chipPresets) btn.setAttribute('aria-pressed', String(state.preset === preset));
    if (dateInput) dateInput.value = state.date;
  }

  function change(patch) {
    Object.assign(state, patch);
    shown = '';
    syncFilters();
    results.replaceChildren(skeleton(1));
    eventLimit = EVENT_PAGE;
    eventsShown = '';
    lastEvents = null;
    eventsSlot.replaceChildren();
    todaySlot.replaceChildren();
    todayExpanded = false;
    lanes = null; laneKey = ''; shade = null; shadeKey = '';
    syncPanes();
    load();
    loadEvents();
    loadApps();
    loadLanes();
    loadShade();
  }

  // The child whose apps the card shows: the chosen one, or the only child. Null with several children and "all".
  function appsChild() {
    if (state.user !== 'all') return kids.find(c => c.username === state.user) ?? null;
    return kids.length === 1 ? kids[0] : null;
  }

  function renderApps() {
    const hadFocus = appsSlot.contains(document.activeElement);
    const card = frequentAppsCard({
      quietWhenEmpty: resultsEmpty,
      data: appsData,
      period: appsPeriod,
      expanded: appsExpanded,
      onPeriod: days => { appsPeriod = days; renderApps(); },
      onExpand: () => { appsExpanded = true; renderApps(); }
    });
    appsSlot.replaceChildren(...(card ? [card] : []));
    applyOnline(appsSlot);
    syncPanes();
    if (hadFocus) appsSlot.querySelector('.chip[aria-pressed="true"]')?.focus({ preventScroll: true });
  }

  // Its own request for the chosen child. The 10 s poll calls it too, but the card is redrawn only when the answer changed.
  async function loadApps() {
    if (!kids.length) return;
    const child = appsChild();
    if (!child) {
      appsKey = null;
      appsData = null;
      appsJson = '';
      renderApps();
      return;
    }
    const want = child.userId;
    const switched = want !== appsKey;
    if (switched) {
      appsKey = want;
      appsData = null;
      appsJson = '';
      appsExpanded = false;
      appsSlot.replaceChildren(skeleton(1));
      syncPanes();
    }
    try {
      const data = await api(`/api/admin/apps?userId=${want}`);
      if (!alive || appsKey !== want) return; // The chosen child changed while this request was out.
      const apps = data.apps ?? [];
      const json = JSON.stringify(apps);
      if (!switched && json === appsJson) return;
      appsJson = json;
      appsData = apps;
      renderApps();
    } catch (e) {
      if (alive && appsKey === want && !appsData) {
        appsSlot.replaceChildren(el('section', { class: 'card' },
          el('h3', { class: 'act-card-title' }, t('admin.apps.title')),
          el('p', { class: 'muted' }, t('admin.apps.fail')),
          el('button', { type: 'button', class: 'btn btn-small', 'data-needs-pc': true, onClick: () => loadApps() }, t('common.retry'))));
        syncPanes();
      }
    }
  }

  const eventsQuery = () => new URLSearchParams({ user: state.user, date: state.date, limit: eventLimit }).toString();

  function showMore() {
    eventLimit += EVENT_PAGE;
    loadEvents();
  }

  async function loadEvents() {
    const want = eventsQuery();
    try {
      const data = await api(`/api/admin/events?${want}`);
      if (!alive || want !== eventsQuery() || !names) return;
      const json = JSON.stringify(data);
      if (json === eventsShown) return;
      eventsShown = json;
      const hadFocus = eventsSlot.contains(document.activeElement);
      lastEvents = data;
      paintEvents(hadFocus);
    } catch (e) {
      // The list on screen stays; the next poll or filter change tries again.
    }
  }

  function paintEvents(hadFocus = eventsSlot.contains(document.activeElement)) {
    if (!lastEvents) return;
    const card = eventsCard(lastEvents, showMore, resultsEmpty);
    eventsSlot.replaceChildren(...(card ? [card] : []));
    applyOnline(eventsSlot);
    syncPanes();
    if (hadFocus) eventsSlot.querySelector('button')?.focus({ preventScroll: true });
  }

  function buildFilters(children) {
    chipUsers.clear();
    chipPresets.clear();
    const users = ['all', ...children.map(c => c.username)];
    const userRow = el('div', { class: 'act-row' }, users.map(u => {
      const btn = el('button', {
        type: 'button', class: 'chip', title: u === 'all' ? null : u, 'data-needs-pc': true,
        onClick: () => { if (state.user !== u) change({ user: u }); }
      }, u === 'all' ? t('admin.act.all') : u);
      chipUsers.set(u, btn);
      return btn;
    }));
    const presetRow = el('div', { class: 'act-row' }, [
      ['today', 'admin.act.today'], ['yesterday', 'admin.act.yesterday'], ['week', 'admin.act.week']
    ].map(([p, key]) => {
      const btn = el('button', {
        type: 'button', class: 'chip', 'data-needs-pc': true,
        onClick: () => change({ preset: p, ...presetFor(p) })
      }, t(key));
      chipPresets.set(p, btn);
      return btn;
    }));
    dateInput = el('input', {
      type: 'date', class: 'field', max: todayKey(), value: state.date, 'data-needs-pc': true,
      onChange: () => {
        if (dateInput.value) change({ preset: 'date', date: dateInput.value, range: 'day' });
      }
    });
    filters.replaceChildren(
      userRow,
      presetRow,
      el('div', {}, el('label', { class: 'field-label' }, t('admin.act.date')), dateInput));
    syncFilters();
  }

  // One empty-state card with one way forward, instead of a zero total, a "no activity" note and a "pick a child" note.
  function emptyCard() {
    const week = state.range === 'week';
    return el('section', { class: 'card stack act-empty' },
      el('p', { class: 'muted' }, t(state.preset === 'today' ? 'admin.act.empty_today' : 'admin.act.empty_period')),
      week ? null : el('button', {
        type: 'button', class: 'btn btn-small act-empty-action', 'data-needs-pc': true,
        onClick: () => change({ preset: 'week', ...presetFor('week') })
      }, t('admin.act.see_week')));
  }

  function renderResults(data) {
    const total = data.totalMinutes ?? 0;
    lastData = data;
    const apps = data.appUsage ?? [];
    const wasEmpty = resultsEmpty;
    resultsEmpty = total === 0 && apps.length === 0;
    const parts = resultsEmpty ? [emptyCard()] : [
      el('section', { class: 'card act-total' },
        el('p', { class: 'muted act-label' }, t('admin.act.screen_time')),
        el('p', { class: 'act-total-value' }, formatDuration(total))),
      drawTimeline()
    ];
    results.replaceChildren(...parts);
    applyOnline(results);
    todayApps = apps;
    renderToday();
    if (wasEmpty !== resultsEmpty) { renderApps(); paintEvents(); }
  }

  // The timeline card, built from the last dashboard answer and whatever lane and shading have arrived.
  function drawTimeline() {
    const oneDay = state.range !== 'week';
    timelineNode = timelineCard({
      breakdown: lastData?.hourlyBreakdown ?? [],
      days: oneDay ? 1 : 7,
      single: state.user === 'all' ? '' : state.user,
      lanes: oneDay ? lanes : null,
      shade: oneDay && state.user !== 'all' ? shade : null,
      isToday: state.date === todayKey()
    });
    return timelineNode;
  }

  // Returns false when it left the card alone: a tooltip is open or a bar has focus (the next poll tries again).
  function redrawTimeline() {
    if (!timelineNode?.isConnected || !lastData) return true;
    if (timelineNode.contains(document.activeElement) || timelineNode.querySelector('.tl-tip:not([hidden])')) return false;
    const old = timelineNode;
    old.replaceWith(drawTimeline());
    return true;
  }

  // The sign-in / sign-out events of the shown day, for the lanes. A week shows no lanes (the bars add the days up).
  async function loadLanes() {
    if (state.range === 'week') { lanes = null; laneKey = ''; return; }
    const want = new URLSearchParams({ user: state.user, date: state.date }).toString();
    try {
      const answer = await api(`/api/admin/session-lane?${want}`);
      if (!alive || want !== new URLSearchParams({ user: state.user, date: state.date }).toString()) return;
      // The minute is part of the key: an open session and the "now" line move on.
      const json = JSON.stringify([answer.children, answer.now?.slice(0, 16)]);
      if (json === laneKey) return;
      lanes = answer;
      if (redrawTimeline()) laneKey = json;
    } catch (e) {
      // The bars stay without a lane; the next poll tries again.
    }
  }

  // The allowed hours of the shown day: the effective rule (exceptions included) of the one child chosen.
  async function loadShade() {
    const child = state.user === 'all' ? null : kids.find(c => c.username === state.user);
    if (!child || state.range === 'week') { shade = null; shadeKey = ''; return; }
    const want = `${child.userId}|${state.date}`;
    if (want === shadeKey) return;
    try {
      const schedule = await loadSchedule(child.userId, { from: state.date, to: state.date });
      if (!alive || want !== `${child.userId}|${state.date}`) return;
      shadeKey = want;
      shade = shadeRange(dayRule(schedule, state.date));
      redrawTimeline();
    } catch (e) {
      shade = null; // no shading rather than a wrong one
    }
  }

  function renderToday() {
    const hadFocus = todaySlot.contains(document.activeElement);
    const card = !resultsEmpty && todayApps.length
      ? appsCard(todayApps, state.user === 'all', todayExpanded, () => { todayExpanded = true; renderToday(); })
      : null;
    todaySlot.replaceChildren(...(card ? [card] : []));
    applyOnline(todaySlot);
    syncPanes();
    if (hadFocus) todaySlot.querySelector('button')?.focus({ preventScroll: true });
  }

  function renderFailure() {
    results.replaceChildren(el('div', { class: 'card' },
      el('p', { class: 'muted' }, t('admin.fail.generic')),
      el('button', { type: 'button', class: 'btn btn-small', 'data-needs-pc': true, onClick: () => load() }, t('common.retry'))));
  }

  async function load({ quiet = false } = {}) {
    if (quiet && polling) return;
    const want = currentKey();
    if (quiet) polling = true;
    try {
      const data = await api(`/api/admin/dashboard?${want}`);
      if (!alive || want !== currentKey()) return; // A later filter owns the view now.
      const children = data.children ?? [];
      kids = children.map(c => ({ userId: c.userId, username: c.username }));
      if (!children.length) {
        filters.replaceChildren();
        names = '';
        results.replaceChildren(noChildren());
        todaySlot.replaceChildren();
        appsSlot.replaceChildren();
        appsKey = null;
        eventsSlot.replaceChildren();
        eventsShown = '';
        syncPanes();
        return;
      }
      const sig = children.map(c => c.username).join('\n');
      if (sig !== names) {
        const first = !names;
        names = sig;
        buildFilters(children);
        if (first) loadEvents();
        loadApps();
        loadShade();
      }
      const json = JSON.stringify([data.totalMinutes, data.hourlyBreakdown, data.appUsage]);
      if (!quiet || json !== shown) {
        shown = json;
        renderResults(data);
      }
    } catch (e) {
      if (alive && !quiet && want === currentKey()) renderFailure();
    } finally {
      if (quiet) polling = false;
    }
  }

  // Seeds the filters from the shared store when it already has children.
  const seeded = store.data?.children ?? [];
  if (seeded.length) {
    names = seeded.map(c => c.username).join('\n');
    kids = seeded.map(c => ({ userId: c.userId, username: c.username }));
    buildFilters(seeded);
  }

  // Refresh only while the selected day includes today.
  const timer = setInterval(() => {
    loadApps();
    if (state.date !== todayKey()) return;
    load({ quiet: true });
    if (names) loadEvents();
    loadLanes();
  }, POLL_MS);

  load();
  if (names) loadEvents();
  loadApps();
  loadLanes();
  loadShade();

  return {
    unmount() {
      alive = false;
      clearInterval(timer);
      wide?.removeEventListener?.('change', onWide);
    }
  };
}
