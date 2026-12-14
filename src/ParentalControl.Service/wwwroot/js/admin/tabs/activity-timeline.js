// The Aktivitas timeline card: stacked bars per hour (one part per child with "All", one per app for one child), a Y axis in
// minutes, the hours the schedule allows shaded behind the bars, a "now" line, and a session lane per child above the bars.
// The numbers come from timeline-model.js; this file only draws them.
import { t } from '/assets/js/i18n.js';
import { el } from '/assets/js/components/dom.js';
import { formatTime } from '/assets/js/components/datetime.js';
import { formatDuration } from '/assets/js/admin/ui.js';
import {
  stackHours, axisFor, sessionLane, nowFraction, describeHour, describeSpan
} from '/assets/js/admin/timeline-model.js';

const pad = n => String(n).padStart(2, '0');
const pct = value => `${Math.max(0, Math.min(100, value * 100))}%`;

const TEXT = () => ({
  time: formatTime,
  minutes: n => t('admin.r7.tl.minutes', { m: n }),
  none: t('admin.r7.tl.none'),
  in: x => t('admin.r7.tl.in', { time: x }),
  out: x => t('admin.r7.tl.out', { time: x }),
  open: x => t('admin.r7.tl.open', { time: x }),
  prev: t('admin.r7.tl.prev_day')
});

// One tooltip for the whole card: shown for a hovered, tapped or focused bar or span, above it, kept inside the card.
function tooltip(wrap) {
  const tip = el('div', { class: 'tl-tip', role: 'tooltip', hidden: true, 'aria-hidden': 'true' });
  let current = null;
  const show = (target, text) => {
    current = target;
    tip.textContent = text;
    tip.hidden = false;
    const box = wrap.getBoundingClientRect();
    const at = target.getBoundingClientRect();
    const half = tip.offsetWidth / 2;
    const center = at.left - box.left + at.width / 2;
    tip.style.left = `${Math.max(half, Math.min(box.width - half, center))}px`;
    tip.style.top = `${Math.max(0, at.top - box.top - 8)}px`;
  };
  const hide = target => { if (!target || target === current) { tip.hidden = true; current = null; } };
  const bind = (target, text) => {
    target.addEventListener('pointerenter', () => show(target, text));
    target.addEventListener('pointerleave', () => hide(target));
    target.addEventListener('focus', () => show(target, text));
    target.addEventListener('blur', () => hide(target));
    target.addEventListener('click', () => show(target, text)); // a tap
  };
  wrap.addEventListener('keydown', e => { if (e.key === 'Escape') hide(); });
  // A tap on empty space of the card closes it.
  wrap.addEventListener('click', e => { if (!e.target.closest('.tl-hit')) hide(); });
  return { tip, bind };
}

// opts: {
//   breakdown   data.hourlyBreakdown        days    1 or 7 (the shown range)
//   single      the name of the one child shown, or '' for "All"
//   lanes       the session-lane answer for the shown day, or null (several days, or not loaded yet)
//   shade       { from, to } hours the schedule allows (one child, one day), or null
//   isToday     the shown day is today
// }
export function timelineCard({ breakdown, days = 1, single = '', lanes = null, shade = null, isToday = false }) {
  const stacked = stackHours(breakdown, { otherLabel: t('admin.r7.tl.other') });
  const axis = axisFor({ days, max: stacked.max });
  const text = TEXT();
  const wrap = el('div', { class: 'tl-wrap' });
  const { tip, bind } = tooltip(wrap);
  const oneDay = days <= 1;

  // Which colour a child's lane takes: the same as its part in the bars, so the legend serves both.
  const colorOfChild = userId => stacked.series.find(s => s.key === `u${userId}`)?.color ?? 0;

  // ─ Session lanes
  const laneRows = [];
  if (oneDay && lanes) {
    for (const child of lanes.children ?? []) {
      const lane = sessionLane({
        carry: child.carry, carryLock: child.carryLock, events: child.events, now: lanes.now, isToday
      });
      const color = single ? 0 : colorOfChild(child.userId);
      const track = el('div', { class: 'tl-track' });
      for (const span of lane.spans) {
        const label = describeSpan(span, text);
        const bar = el('button', {
          type: 'button', class: `tl-span tl-hit${color ? ` viz-${color}` : ''}`, 'aria-label': `${child.username}: ${label}`
        });
        bar.style.left = pct(span.start / 86400);
        bar.style.width = `max(4px, ${pct((span.end - span.start) / 86400)})`;
        bind(bar, `${child.username} · ${label}`);
        track.append(bar);
      }
      for (const gap of lane.gaps) {
        const hole = el('span', { class: 'tl-gap', 'aria-hidden': 'true' });
        hole.style.left = pct(gap.start / 86400);
        hole.style.width = pct((gap.end - gap.start) / 86400);
        track.append(hole);
      }
      laneRows.push(el('div', { class: 'tl-lane' },
        el('span', { class: 'tl-lane-name' }, child.username),
        lane.spans.length ? track : el('div', { class: 'tl-track tl-track-empty' }, el('span', { class: 'tl-lane-none' }, t('admin.r7.tl.no_session')))));
    }
  }

  // ─ Bars
  const plot = el('div', { class: 'tl-plot' });
  if (shade) {
    const band = el('div', { class: 'tl-shade', 'aria-hidden': 'true' });
    band.style.left = pct(shade.from / 24);
    band.style.width = pct((shade.to - shade.from) / 24);
    plot.append(band);
  }
  const yLabels = [];
  for (const tick of [0, ...axis.ticks]) {
    const at = tick / axis.top;
    if (tick > 0) {
      const line = el('div', { class: 'tl-grid', 'aria-hidden': 'true' });
      line.style.bottom = pct(at);
      plot.append(line);
    }
    const label = el('span', { class: 'tl-ylabel' }, tick);
    label.style.bottom = pct(at);
    yLabels.push(label);
  }
  const cols = el('div', { class: 'tl-cols' }, stacked.hours.map(hour => {
    const label = describeHour(hour, text);
    const stack = el('span', { class: 'tl-stack' });
    for (const part of hour.parts) {
      const seg = el('span', { class: `tl-seg viz-${part.color}` });
      seg.style.height = pct(part.minutes / axis.top);
      stack.append(seg);
    }
    const col = el('button', { type: 'button', class: 'tl-col tl-hit', 'aria-label': label, 'data-hour': hour.hour }, stack);
    bind(col, label);
    return col;
  }));
  plot.append(cols);
  const now = nowFraction(lanes?.now ?? clientNow(), { isToday: isToday && oneDay });
  if (now !== null) {
    const line = el('div', { class: 'tl-now', 'aria-hidden': 'true' });
    line.style.left = pct(now);
    plot.append(line);
  }
  const xLabels = el('div', { class: 'tl-x', 'aria-hidden': 'true' },
    Array.from({ length: 8 }, (_, i) => {
      const label = el('span', {}, pad(i * 3));
      label.style.left = pct((i * 3) / 24);
      return label;
    }));

  // ─ Legend and the text alternative
  const legend = [];
  for (const s of stacked.series) {
    legend.push(el('li', { class: 'tl-key' }, el('span', { class: `tl-sw viz-${s.color}`, 'aria-hidden': 'true' }),
      el('span', {}, `${s.label} · ${formatDuration(s.minutes)}`)));
  }
  if (shade) legend.push(el('li', { class: 'tl-key' }, el('span', { class: 'tl-sw tl-sw-shade', 'aria-hidden': 'true' }), el('span', {}, t('admin.r7.tl.allowed'))));
  if (now !== null) legend.push(el('li', { class: 'tl-key' }, el('span', { class: 'tl-sw tl-sw-now', 'aria-hidden': 'true' }), el('span', {}, t('admin.r7.tl.now'))));
  if (laneRows.length) legend.push(el('li', { class: 'tl-key' }, el('span', { class: 'tl-sw tl-sw-lane', 'aria-hidden': 'true' }), el('span', {}, t('admin.r7.tl.sessions'))));
  const total = stacked.hours.reduce((n, h) => n + h.total, 0);
  const peak = stacked.hours.reduce((best, h) => (h.total > best.total ? h : best), stacked.hours[0]);
  const summaryId = `tl-summary-${Math.random().toString(36).slice(2, 8)}`;
  const summary = el('p', { class: 'sr-only', id: summaryId },
    t('admin.r7.tl.summary', { total: formatDuration(total), peak: `${formatTime(`${pad(peak.hour)}:00`)}–${formatTime(`${pad((peak.hour + 1) % 24)}:00`)}`, m: Math.round(peak.total) }));

  wrap.append(
    ...(laneRows.length ? [el('div', { class: 'tl-lanes' }, laneRows)] : []),
    el('div', { class: 'tl-body' },
      el('div', { class: 'tl-y', 'aria-hidden': 'true' }, yLabels, el('span', { class: 'tl-yunit' }, t('admin.r7.tl.y_unit'))),
      plot, xLabels),
    tip);
  return el('section', { class: 'card tl', 'aria-labelledby': 'tl-title', 'aria-describedby': summaryId },
    el('h3', { class: 'act-card-title', id: 'tl-title' }, t('admin.act.timeline')),
    summary, wrap,
    el('ul', { class: 'tl-legend' }, legend),
    !oneDay ? el('p', { class: 'hint tl-note' }, t('admin.r7.tl.sessions_week')) : null);
}

// "Now" for a day that has no lane answer yet: the browser's clock.
function clientNow() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
