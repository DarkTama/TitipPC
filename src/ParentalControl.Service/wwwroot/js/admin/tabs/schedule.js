// Jadwal tab (#/jadwal): child pills, quick actions, a month calendar and the standard week. A date opens its exception sheet.
// The bits shared with the editor page are exported from here.
import { t } from '/assets/js/i18n.js';
import { el, icon } from '/assets/js/components/dom.js';
import { openSheet } from '/assets/js/components/sheet.js';
import { formatMonth, formatWeekday, formatTime } from '/assets/js/components/datetime.js';
import { dateLabel } from '/assets/js/components/date-label.js';
import { store } from '/assets/js/admin/store.js';
import { api } from '/assets/js/admin/api.js';
import { applyOnline, skeleton, noChildren } from '/assets/js/admin/ui.js';
import * as model from '/assets/js/admin/schedule-model.js';
import { openExceptionSheet, openRangeSheet, openUntilSheet, todayIso } from '/assets/js/admin/tabs/exception-sheet.js';

const DAY_KEYS = ['admin.day.sun', 'admin.day.mon', 'admin.day.tue', 'admin.day.wed', 'admin.day.thu', 'admin.day.fri', 'admin.day.sat'];

export const dayName = dayOfWeek => t(DAY_KEYS[dayOfWeek]);

export const summary = ({ dailyMinutes, scheduleStart, scheduleEnd }) =>
  t('admin.sched.summary', { m: dailyMinutes, start: scheduleStart, end: scheduleEnd });

// loadSchedule(userId): the standard week and the upcoming exceptions. loadSchedule(userId, { from, to }): also the
// exceptions of those dates (at most 42 days), past ones too, in `exceptions`.
export const loadSchedule = (userId, range) =>
  api(`/api/admin/schedule?userId=${encodeURIComponent(userId)}${range ? `&from=${range.from}&to=${range.to}` : ''}`);

export function loadError(onRetry) {
  return el('div', { class: 'card stack', role: 'alert' },
    el('p', { class: 'hint' }, t('admin.schedule.load_failed')),
    el('button', { type: 'button', class: 'btn', 'data-needs-pc': true, onClick: onRetry }, t('common.retry')));
}

// What the editor should do when it opens.
export const intent = { addException: false };

// Kept across visits, so returning from the editor shows the same child.
let selected = null;

const COMPACT = '(max-width: 599px)';

// "120 mnt", "Tidak ada PC", or '' when no limit is set at all.
function ruleText(rule) {
  if (rule.kind === 'none') return '';
  return rule.off ? t('admin.r7.cal.off') : t('admin.r7.cal.min', { m: rule.dailyMinutes });
}

// "08–17": the window of the day in the little room a cell has.
function windowText(rule) {
  if (rule.kind === 'none' || rule.off) return '';
  return `${model.shortClock(rule.scheduleStart, formatTime)}–${model.shortClock(rule.scheduleEnd, formatTime)}`;
}

export function mount(root) {
  let userId = null;
  let data = null;
  let dataKey = '';
  let failed = false;
  let request = 0;
  let shown = '';
  const today0 = todayIso();
  let month = { year: Number(today0.slice(0, 4)), month: Number(today0.slice(5, 7)) };
  let pick = today0; // the date whose details the mobile panel shows
  const compact = window.matchMedia ? window.matchMedia(COMPACT) : { matches: false };

  const editorHref = child => `#/jadwal/${encodeURIComponent(child.username)}`;
  const gridOf = () => model.monthGrid(month.year, month.month, todayIso());
  const keyOf = grid => `${userId}|${grid.from}|${grid.to}`;

  async function load() {
    const mine = ++request;
    const grid = gridOf();
    const key = keyOf(grid);
    failed = false;
    try {
      const answer = await loadSchedule(userId, { from: grid.from, to: grid.to });
      if (mine === request) { data = answer; dataKey = key; }
    } catch (e) {
      if (mine === request) failed = true;
    }
    if (mine === request) render();
  }

  function openDate(date) {
    if (date < todayIso()) { openPastSheet(date); return; }
    const { exceptionId, ...values } = model.effectiveFor(data, date);
    openExceptionSheet({ userId, date, values, existingId: exceptionId, onSaved: load });
  }

  // A date that has passed shows its rule, but the editor only takes today and later.
  function openPastSheet(date) {
    const rule = model.dayRule(data, date);
    openSheet({
      title: dateLabel(date),
      content: el('div', { class: 'stack' },
        el('p', {}, rule.kind === 'none' ? t('admin.home.no_limit') : rule.off ? t('admin.r7.cal.off') : summary(rule)),
        rule.kind === 'exception' ? el('p', { class: 'sched-week-tag' }, t('admin.sched.exception_tag')) : null,
        el('p', { class: 'hint' }, t('admin.r7.cal.past_note')))
    });
  }

  function presets() {
    const preset = (key, label, onClick) => el('button', {
      type: 'button', class: 'btn btn-small', 'data-key': key, 'data-needs-pc': true, onClick
    }, label);
    return el('div', { class: 'sched-quick' },
      el('h3', { class: 'field-label' }, t('admin.sched.presets')),
      el('div', { class: 'sched-quick-buttons' },
        preset('until', t('admin.sched.preset_until'), () => openUntilSheet({ userId, schedule: data, onSaved: load })),
        preset('tomorrow', t('admin.sched.preset_tomorrow'), () => {
          const date = model.addDays(todayIso(), 1);
          openExceptionSheet({
            userId, date, values: model.holidayValues(data),
            existingId: model.effectiveFor(data, date).exceptionId, onSaved: load
          });
        }),
        preset('range', t('admin.sched.preset_range'), () =>
          openRangeSheet({ userId, values: model.holidayValues(data), onSaved: load }))));
  }

  function noLimit() {
    if (data.hasLimit || data.days.some(day => day.isCustom)) return null;
    return el('section', { class: 'card stack' },
      el('h3', { class: 'sched-heading' }, t('admin.home.no_limit')),
      el('p', { class: 'hint' }, t('admin.sched.no_limit_hint')));
  }

  function cell(c) {
    const rule = c.rule;
    const exception = rule.kind === 'exception';
    const mark = exception || rule.off;
    const text = [ruleText(rule), windowText(rule)].filter(Boolean).join(', ');
    const label = [dateLabel(c.date), text || t('admin.home.no_limit'), c.isToday && t('admin.sched.today'), exception && t('admin.sched.exception_tag')]
      .filter(Boolean).join(' · ');
    const cls = ['cal-cell',
      !c.inMonth && 'is-out', c.isPast && 'is-past', c.isToday && 'is-today', exception && 'is-exception', rule.off && 'is-off',
      c.band && 'is-band', c.bandStart && 'band-start', c.bandEnd && 'band-end', c.date === pick && 'is-picked'].filter(Boolean).join(' ');
    return el('button', {
      type: 'button', class: cls, 'data-key': c.date, 'data-needs-pc': c.isPast ? null : true,
      'aria-label': label, 'aria-current': c.isToday ? 'date' : null, 'aria-pressed': compact.matches ? String(c.date === pick) : null,
      onClick: () => {
        pick = c.date;
        if (compact.matches) render(); else openDate(c.date);
      }
    },
      el('span', { class: 'cal-num' }, c.day),
      el('span', { class: 'cal-rule', 'aria-hidden': 'true' },
        el('span', { class: 'cal-min' }, ruleText(rule)),
        el('span', { class: 'cal-win' }, windowText(rule))),
      mark ? el('span', { class: 'cal-dot', 'aria-hidden': 'true' }) : null);
  }

  function detail(grid) {
    const c = model.monthCells(grid, data).flat().find(x => x.date === pick);
    if (!c) return null;
    const rule = c.rule;
    const body = rule.kind === 'none' ? t('admin.home.no_limit') : rule.off ? t('admin.r7.cal.off') : summary(rule);
    return el('section', { class: 'card stack cal-detail', 'aria-live': 'polite', 'aria-label': t('admin.r7.cal.details') },
      el('h3', { class: 'sched-heading' }, dateLabel(c.date)),
      el('p', { class: 'cal-detail-rule' }, body),
      rule.kind === 'exception' ? el('p', { class: 'sched-week-tag' }, t('admin.sched.exception_tag')) : null,
      c.isPast
        ? el('p', { class: 'hint' }, t('admin.r7.cal.past_note'))
        : el('button', { type: 'button', class: 'btn', 'data-needs-pc': true, onClick: () => openDate(c.date) }, t('admin.r7.cal.edit_day')));
  }

  function calendar(child) {
    const grid = gridOf();
    const ready = data && dataKey === keyOf(grid);
    const step = delta => () => {
      month = model.shiftMonth(month, delta);
      pick = `${month.year}-${String(month.month).padStart(2, '0')}-01`;
      if (pick.slice(0, 7) === todayIso().slice(0, 7)) pick = todayIso();
      load();
      render();
    };
    const nav = (key, label, onClick, content) => el('button', {
      type: 'button', class: 'btn btn-small cal-nav', 'data-key': key, 'aria-label': label, onClick
    }, content);
    const head = el('div', { class: 'cal-head' },
      nav('prev-month', t('admin.r7.cal.prev'), step(-1), icon('back', 18)),
      el('h3', { class: 'cal-title', 'aria-live': 'polite' }, formatMonth(month)),
      nav('next-month', t('admin.r7.cal.next'), step(1), el('span', { class: 'cal-next' }, icon('back', 18))),
      el('button', {
        type: 'button', class: 'btn btn-small cal-today', 'data-key': 'this-month',
        onClick: () => {
          month = { year: Number(todayIso().slice(0, 4)), month: Number(todayIso().slice(5, 7)) };
          pick = todayIso();
          load();
          render();
        }
      }, t('admin.r7.cal.today')));
    const weekdays = el('div', { class: 'cal-weekdays', 'aria-hidden': 'true' },
      grid.weeks[0].map(c => el('span', {}, formatWeekday(c.date))));
    const body = !ready
      ? el('div', { class: 'cal-loading' }, skeleton(1))
      : el('div', { class: 'cal-grid', role: 'group', 'aria-label': formatMonth(month) },
        model.monthCells(grid, data).map(week => el('div', { class: 'cal-week' }, week.map(cell))));
    return [
      el('section', { class: 'card cal', 'aria-label': t('admin.sched.week') },
        head, weekdays, body,
        el('div', { class: 'cal-foot' },
          el('a', {
            class: 'btn btn-small', href: editorHref(child), 'data-needs-pc': true,
            // Not after a click that the offline gate has already stopped.
            onClick: e => { if (!e.defaultPrevented) intent.addException = true; }
          }, t('admin.sched.add_exception')))),
      ready ? detail(grid) : null
    ];
  }

  // Under the calendar: the standard week as seven short rows, with the way to change it.
  function weekSummary(child) {
    const limited = data.hasLimit || data.days.some(d => d.isCustom);
    return el('section', { class: 'card stack sched-overview', 'aria-labelledby': 'sched-overview-title' },
      el('h3', { class: 'sched-heading', id: 'sched-overview-title' }, t('admin.sched.overview')),
      el('ul', { class: 'sched-list sched-overview-list' }, data.days.map(d =>
        el('li', { class: 'sched-overview-row' },
          el('span', { class: 'sched-week-name' }, dayName(d.dayOfWeek)),
          el('span', { class: 'sched-week-value' }, limited && (data.hasLimit || d.isCustom) ? summary(d) : t('admin.home.no_limit'))))),
      el('p', { class: 'hint' }, t('admin.sched.overview_hint')),
      el('a', { class: 'btn btn-primary', href: editorHref(child), 'data-needs-pc': true }, t('admin.sched.edit')));
  }

  function render() {
    const children = store.data?.children;
    const child = children?.find(c => c.userId === selected) || children?.[0] || null;
    if (child && child.userId !== userId) {
      userId = selected = child.userId;
      data = null;
      dataKey = '';
      load();
    }
    // The store notifies on every poll; rebuilding then would drop focus.
    const signature = JSON.stringify([!!store.data, children?.map(c => [c.userId, c.username]), userId, data, dataKey, failed, month, pick, compact.matches, todayIso()]);
    if (signature === shown) return;
    shown = signature;

    const active = root.contains(document.activeElement) ? document.activeElement.dataset : {};
    const focused = active.user ? `[data-user="${active.user}"]` : active.key ? `[data-key="${active.key}"]` : null;
    root.replaceChildren(...[
      el('h2', { class: 'view-title' }, t('admin.nav.schedule')),
      el('div', { class: 'sched-main' }, !store.data ? skeleton() : !child ? noChildren() : [
        el('div', { class: 'sched-pills' }, children.map(c => el('button', {
          type: 'button', class: 'chip sched-pill', 'aria-pressed': String(c.userId === userId),
          'data-user': c.userId, 'data-needs-pc': true,
          onClick: () => { selected = c.userId; render(); }
        }, el('span', {}, c.username)))),
        failed ? loadError(() => { load(); render(); })
          : data ? [noLimit(), presets(), calendar(child), weekSummary(child)]
            : skeleton(1)
      ])
    ].flat(Infinity).filter(Boolean));
    if (focused) root.querySelector(focused)?.focus();
    applyOnline(root);
  }

  intent.addException = false;
  root.classList.add('sched-view', 'sched-tab');
  render();
  const onSize = () => render();
  compact.addEventListener?.('change', onSize);
  const unsubscribe = store.subscribe(() => {
    if (failed && store.online) load();
    render();
  });
  return { unmount: () => { request++; unsubscribe(); compact.removeEventListener?.('change', onSize); } };
}
