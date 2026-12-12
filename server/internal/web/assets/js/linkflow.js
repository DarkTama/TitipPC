// The shared link steps: peek (who is this for), redeem (make this browser the child's phone).
// A credential is { token } or { code }. Used by /link (token from the URL fragment) and by the
// unlinked page (token from an in-page QR scan, or a typed code). Nothing is spent until redeem.

export async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch (e) { /* empty body */ }
  return { status: res.status, data };
}

// peek -> { ok: true, childName, deviceName } or { ok: false, key } (an i18n key).
export async function peek(cred) {
  const r = await post('/api/vps/link/peek', cred);
  if (r.status === 200) return { ok: true, childName: r.data.childName, deviceName: r.data.deviceName || '' };
  return { ok: false, key: peekKey(r) };
}

// The server tells a mistyped code, a code that ran out and an unknown one apart (LK-03).
export function peekKey(r) {
  if (r.status === 429) return 'link.tooMany';
  const code = r.data && r.data.code;
  if (code === 'code_format') return 'link.codeFormat';
  if (code === 'link_expired') return 'link.expired';
  return 'link.invalid';
}

// redeem -> { ok: true, pending } or { ok: false, key }.
export async function redeem(cred, deviceName) {
  const r = await post('/api/vps/link/redeem', { ...cred, deviceName });
  if (r.status === 200) return { ok: true, pending: r.data.status === 'pending' };
  if (r.status === 409) return { ok: false, key: 'link.deviceCap' };
  if (r.status === 429) return { ok: false, key: 'link.tooMany' };
  return { ok: false, key: r.status === 400 ? 'link.gone' : 'link.failed' };
}

// After a good link the page waits a moment and opens the child portal.
export const REDIRECT_MS = 2000;
