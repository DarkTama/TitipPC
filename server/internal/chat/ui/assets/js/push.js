// Web Push opt-in. The permission is asked from a button, never on load. The one exception is a PC
// session (the child is signed in on that PC): see startPcPush.

// 'unsupported' | 'ios-install' | 'denied' | 'enabled' | 'ask'
export function pushState({ supported, standalone, isIOS, permission, subscribed }) {
  if (isIOS && !standalone) return 'ios-install'; // no push in a Safari tab, only from the installed app
  if (!supported) return 'unsupported';
  if (permission === 'denied') return 'denied';
  if (permission === 'granted' && subscribed) return 'enabled';
  return 'ask';
}

export function urlBase64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export function pushSupported(win) {
  return Boolean(win.Notification && win.navigator && 'serviceWorker' in win.navigator && win.PushManager);
}

export async function currentSubscription(win) {
  if (!pushSupported(win)) return null;
  try {
    const reg = await win.navigator.serviceWorker.getRegistration();
    return reg ? await reg.pushManager.getSubscription() : null;
  } catch {
    return null;
  }
}

// Asks for permission, subscribes and tells the server. Throws ApiError / Error on failure.
export async function enablePush(win, api, { hidePreview }) {
  const perm = await win.Notification.requestPermission();
  if (perm !== 'granted') return perm;
  const reg = await workerRegistration(win);
  const { key } = await api.pushKey();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) });
  const j = sub.toJSON();
  await api.pushSubscribe({ endpoint: j.endpoint, keys: j.keys, hidePreview });
  return 'granted';
}

// The page's worker, registering it if the page has not yet. serviceWorker.ready never settles
// without one, which left the button spinning with the permission already granted.
export async function workerRegistration(win, { timeoutMs = 10_000 } = {}) {
  const sw = win.navigator.serviceWorker;
  if (!(await sw.getRegistration())) await sw.register('/sw.js', { type: 'module', scope: '/', updateViaCache: 'none' });
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('service worker not ready')), timeoutMs);
  });
  try {
    return await Promise.race([sw.ready, late]);
  } finally {
    clearTimeout(timer);
  }
}

// Sends a notification to this browser through the push service; resolves to the server's
// verdict: 'sent' | 'gone' | 'failed' | 'not_subscribed'.
export async function testPush(win, api, title, body) {
  const sub = await currentSubscription(win);
  if (!sub) return 'not_subscribed';
  const res = await api.pushTest(sub.endpoint, title, body);
  return (res && res.result) || 'failed';
}

export async function disablePush(win, api) {
  const sub = await currentSubscription(win);
  if (!sub) return;
  try {
    await api.pushUnsubscribe(sub.endpoint);
  } finally {
    await sub.unsubscribe();
  }
}

// ---- PC session: notifications on by default ----

export const ASKED_KEY = 'pc.pushAsked';

export function isPcSession(me) {
  return Boolean(me && (me.pcSession === true || me.method === 'pc_session'));
}

// What a PC session does about push when the app opens:
//   'none'         nothing (not a PC session, unsupported, denied, or already asked once)
//   'sync'         permission and subscription exist: tell the server again, silently. The
//                  session may be a new one, whose old push rows went with the old session
//   'subscribe'    permission is granted but there is no subscription yet: subscribe, no prompt
//   'wait-gesture' permission is still 'default': ask once, at the first user gesture
export function autoPushPlan({ pcSession, supported, standalone, isIOS, permission, subscribed, asked }) {
  if (!pcSession) return 'none';
  if (isIOS && !standalone) return 'none';
  if (!supported) return 'none';
  if (permission === 'denied') return 'none';
  if (permission === 'granted') return subscribed ? 'sync' : 'subscribe';
  return asked ? 'none' : 'wait-gesture';
}

function readFlag(win, key) {
  try {
    return win.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

// Runs the plan once per page load. Returns the plan it acted on. onChange fires after a
// subscription was made, so an open settings sheet can refresh. Never throws.
export async function startPcPush(win, api, me, { onChange, isIOS = false, standalone = false } = {}) {
  if (!isPcSession(me)) return 'none';
  const supported = pushSupported(win);
  const sub = supported ? await currentSubscription(win) : null;
  const plan = autoPushPlan({
    pcSession: true, supported, standalone, isIOS,
    permission: win.Notification ? win.Notification.permission : 'denied',
    subscribed: Boolean(sub), asked: readFlag(win, ASKED_KEY),
  });
  const hidePreview = readFlag(win, 'pc.hidePreview');
  const run = async () => {
    try {
      const res = await enablePush(win, api, { hidePreview });
      if (res === 'granted' && onChange) onChange();
    } catch {
      /* the settings sheet still has the button for a retry, unless it was denied */
    }
  };
  if (plan === 'sync' || plan === 'subscribe') {
    await run();
  } else if (plan === 'wait-gesture') {
    const go = () => {
      for (const ev of EVENTS) win.document.removeEventListener(ev, go, true);
      try {
        win.localStorage.setItem(ASKED_KEY, '1'); // asked once, whatever the answer
      } catch { /* optional */ }
      run(); // requestPermission starts inside the gesture
    };
    const EVENTS = ['pointerdown', 'keydown'];
    for (const ev of EVENTS) win.document.addEventListener(ev, go, true);
  }
  return plan;
}
