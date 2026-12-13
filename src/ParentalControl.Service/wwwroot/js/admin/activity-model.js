// Pure rules of the Activity tab (no imports, so node can load it): layout breakpoint, top-8 lists, app names and
// the sign-in detail. The tab itself is activity.js.

// From this viewport width the tab shows two panels (apps on the left, events on the right). activity.css uses the same number.
export const TWO_PANEL_MIN = 1200;
export const TOP_APPS = 8;
export const FAMILY_CHAT_PROCESS = 'family-chat';

export function layoutFor(width) {
  return width >= TWO_PANEL_MIN ? 'two' : 'one';
}

// The first TOP_APPS rows, or all of them once expanded; `hidden` is how many "Tampilkan semua (N)" would reveal.
export function topRows(rows, expanded, limit = TOP_APPS) {
  const shown = expanded ? rows : rows.slice(0, limit);
  return { shown, total: rows.length, canExpand: !expanded && rows.length > limit };
}

// The name shown for an app: the family chat in the dashboard's language, else the server's display name, else the process name.
export function appLabel(app, chatName) {
  if (String(app.processName ?? '').toLowerCase() === FAMILY_CHAT_PROCESS) return chatName;
  return String(app.displayName || '').trim() || String(app.processName || '');
}

// The process name as small secondary text, unless it only repeats the name or is our own chat marker.
export function processNote(app, label) {
  const p = String(app.processName ?? '');
  if (!p || p.toLowerCase() === FAMILY_CHAT_PROCESS || p.toLowerCase() === String(label).toLowerCase()) return null;
  return p;
}

// Rows of the same app (same display name, any process name) become one; sorted by minutes, largest first.
export function groupApps(apps, { showUser = false, chatName = 'Chat' } = {}) {
  const groups = new Map();
  for (const a of apps) {
    const label = appLabel(a, chatName);
    const key = label.toLowerCase();
    let g = groups.get(key);
    if (!g) {
      g = { name: label, minutes: 0, titles: new Map(), users: new Map(), procs: new Map() };
      groups.set(key, g);
    }
    g.minutes += a.minutes;
    if (a.windowTitle) g.titles.set(a.windowTitle, (g.titles.get(a.windowTitle) ?? 0) + a.minutes);
    g.users.set(a.username, (g.users.get(a.username) ?? 0) + a.minutes);
    g.procs.set(a.processName, (g.procs.get(a.processName) ?? 0) + a.minutes);
  }
  const best = map => [...map.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
  return [...groups.values()].sort((x, y) => y.minutes - x.minutes).map(g => ({
    name: g.name,
    minutes: g.minutes,
    process: processNote({ processName: best(g.procs) }, g.name),
    meta: [showUser ? best(g.users) : null, best(g.titles)].filter(Boolean).join(' · ') || null
  }));
}

// Seconds left from a sign-in event's detail: "remaining:1740" (new) or "Remaining: 4h 26m" (older events); else null.
export function loginRemainingSeconds(details) {
  const d = String(details ?? '').trim();
  let m = /^remaining:(\d+)$/.exec(d);
  if (m) return Number(m[1]);
  m = /^Remaining:\s*(\d+)h\s*(\d+)m$/.exec(d);
  return m ? (Number(m[1]) * 60 + Number(m[2])) * 60 : null;
}
