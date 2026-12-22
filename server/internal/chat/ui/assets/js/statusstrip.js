// The status strip's decisions, pure (no DOM), so the node test drives every branch.
//
// One strip, three places (list, thread, settings), one message at a time, by priority:
//   1. the server connection: "Tidak ada koneksi internet" when the browser is offline, else
//      "Menghubungkan ke server…" with a spinner. Only after the socket was down for NET_GRACE_MS,
//      so a quick reconnect never flashes it. Not dismissible: it is the reason nothing moves.
//   2. a note from the layer above (registerStatusProvider): the family layer says "PC mati".
//      Neutral, dismissible for the session; it comes back when its state changes.
//   3. nothing.

export const NET_GRACE_MS = 2000;

// netNote: what the connection says, or null. down = the socket is not open; downMs = for how long.
export function netNote({ down, downMs, navOnline }) {
  if (!down || downMs < NET_GRACE_MS) return null;
  return navOnline === false
    ? { id: 'net', key: 'chat.r7.net_offline', tone: 'warning', spinner: false, dismissible: false }
    : { id: 'net', key: 'chat.r7.net_connecting', tone: 'warning', spinner: true, dismissible: false };
}

// stripNote picks what the strip shows.
//   providerNotes: [{ id, text, tone?, dismissible? }] from the registered providers (null entries skipped)
//   dismissed:     a Set of ids the user closed this session (see settleDismissed)
export function stripNote({ net, providerNotes = [], dismissed = new Set() }) {
  const n = netNote(net || {});
  if (n) return n;
  for (const p of providerNotes) {
    if (!p || !p.id || !p.text) continue;
    if (p.dismissible !== false && dismissed.has(p.id)) continue;
    return { id: p.id, text: p.text, tone: p.tone || 'neutral', spinner: false, dismissible: p.dismissible !== false };
  }
  return null;
}

// settleDismissed forgets a dismissal once its note is gone, so the note comes back the next time its
// state turns on again ("PC mati" closed, the PC starts, the PC stops: shown again).
export function settleDismissed(dismissed, providerNotes) {
  const live = new Set((providerNotes || []).filter((p) => p && p.id && p.text).map((p) => p.id));
  for (const id of [...dismissed]) if (!live.has(id)) dismissed.delete(id);
  return dismissed;
}
