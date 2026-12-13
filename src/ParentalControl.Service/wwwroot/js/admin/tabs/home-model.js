// Beranda's pure model: what goes into "Perlu tindakan" and which phone line a child shows.
// No DOM and no imports, so node tests cover it (tests/web/home-model.test.mjs).

// pendingPhones: phones waiting for the admin's yes or no, oldest scan first.
export function pendingPhones(devices) {
  return (Array.isArray(devices) ? devices : [])
    .filter(d => d && d.kind === 'phone' && d.status === 'pending')
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

// actionRows: one list for everything that waits for the admin. Phones first (they expire), then
// time requests, then escalated turns. An empty list means the box is not shown.
export function actionRows({ phones = [], requests = [], turns = [] }) {
  return [
    ...phones.map(device => ({ type: 'phone', key: `phone:${device.id}`, device })),
    ...requests.map(request => ({ type: 'request', key: `request:${request.id}`, request })),
    ...turns.filter(turn => turn.status === 'ESCALATED').map(turn => ({ type: 'turn', key: `turn:${turn.id}`, turn }))
  ];
}

// sessionIdOf: the Windows session id the Kunci button needs, from a child's (or session row's) session
// object. /api/admin/dashboard always sends sessionId as a number, but a missing or odd value must not
// turn into a click that posts `undefined`: null means the button is disabled and says why.
export function sessionIdOf(session) {
  const id = session?.sessionId;
  return Number.isInteger(id) && id >= 0 ? id : null;
}

// activePhones: every active phone of a child, newest first, as { id, name, kind, childName } (what Revoke needs).
export function activePhones(phones) {
  return phones.filter(d => d.status === 'active').sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .map(d => ({ id: d.id, name: d.name, kind: 'phone', childName: d.childName }));
}

// phoneLine: the line on a child card. 'hidden' while the VPS is not paired or the list is unknown.
// pending wins over active, because the admin has something to do.
export function phoneLine(child, devices, vpsEnabled) {
  if (!vpsEnabled || !Array.isArray(devices)) return { state: 'hidden' };
  const mine = devices.filter(d => d && d.kind === 'phone' && child.sid && d.childSid === child.sid);
  const pending = pendingPhones(mine).at(-1);
  if (pending) return { state: 'pending', deviceId: pending.id, device: pending.name };
  const active = mine.filter(d => d.status === 'active').sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0];
  if (active) return { state: 'active', device: active.name, devices: activePhones(mine) };
  return { state: 'none' };
}

// chatTarget: where Chat and Pesan go. 'vps' opens the chat app, 'lan' the explanation sheet,
// 'off' says the chat is switched off. Pesan only uses the chat on 'vps'.
export function chatTarget(settings) {
  if (!settings?.viaVps) return 'lan';
  return settings.chatEnabled === false ? 'off' : 'vps';
}

export function chatHref(sid, important = false) {
  return `/chat#/to/${encodeURIComponent(sid)}${important ? '?level=important' : ''}`;
}
