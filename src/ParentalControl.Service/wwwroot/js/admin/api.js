// Every admin request goes through here.

// offlineRedirect decides whether a failed response means "the PC is off behind the VPS".
// Returns the offline page URL (with where to come back to) or null for every other failure.
export function offlineRedirect(status, code, pathname, hash) {
  const viaVps = (status === 503 && code === 'pc_offline') || (status === 504 && code === 'pc_timeout');
  if (!viaVps) return null;
  const p = typeof pathname === 'string' && /^\/admin(\/|$)/.test(pathname) ? pathname : '/admin';
  return '/v/offline.html?next=' + encodeURIComponent(p + (hash || ''));
}

// api(path, { method?, body?, timeoutMs? }) -> parsed JSON (null for an empty body).
// body is JSON-encoded and implies POST. 401 returns to the login page and never resolves.
// A 503 pc_offline or 504 pc_timeout can only come from the VPS (the PC itself never says it is off), so
// the page goes to the VPS offline page, which brings the visitor back here when the PC is on.
// Failures throw { status, serverMessage?, code?, args? }; status 0 is a network error or timeout.
// code is the server's error code, shown as the error.<code> text (see errorText in ui.js).
export async function api(path, { method, body, timeoutMs = 8000 } = {}) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  let res;
  let text;
  try {
    res = await fetch(path, {
      method: method || (body === undefined ? 'GET' : 'POST'),
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: abort.signal
    });
    if (res.status === 401) {
      location.href = '/admin';
      return new Promise(() => {}); // The page is navigating away.
    }
    text = await res.text();
  } catch (e) {
    throw { status: 0 };
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  let parsed = true;
  try {
    if (text) data = JSON.parse(text);
  } catch (e) {
    parsed = false;
  }
  if (!res.ok) {
    const to = offlineRedirect(res.status, data?.code, location.pathname, location.hash);
    if (to) {
      location.replace(to);
      return new Promise(() => {}); // The page is navigating away.
    }
  }
  if (!res.ok) throw { status: res.status, serverMessage: data?.error, code: data?.code, args: data?.args };
  if (!parsed) throw { status: 0 };
  return data;
}
