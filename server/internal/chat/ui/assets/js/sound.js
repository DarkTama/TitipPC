// "Suara pesan": the soft chime of the chat page, the "seen" rule and the setting. No audio file: the chime is made
// with WebAudio (one sine oscillator, two notes, about 0.4 s, quiet), so there is nothing to download or cache.
// Everything here is defensive: a browser that blocks or lacks audio just stays silent, nothing throws.

export const SOUND_KEY = 'pc.msgSound';

// On unless the person switched it off on this device.
export function soundOn(storage) {
  try {
    return storage.getItem(SOUND_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setSoundOn(storage, on) {
  try {
    storage.setItem(SOUND_KEY, on ? '1' : '0');
  } catch {
    /* no storage: this visit only */
  }
}

// "Seen" = the page is shown AND has the focus. A window behind other apps still reports 'visible', so
// visibility alone would hide real messages from push and from the unread count.
export function isSeen(doc) {
  try {
    return doc.visibilityState === 'visible' && doc.hasFocus();
  } catch {
    return false;
  }
}

// A PC session gets the Agent's cards in the corner of the screen, and those sound by themselves. No card is made
// while one of its chat windows is focused (the server sees a visible socket), so that window has to sound itself.
// A window that is not focused stays silent: the card is on its way. One focused window, so never two sounds.
export function pageSounds(pcSession, seen) {
  return !pcSession || seen;
}

// One live message: should the page chime? `quiet` is the server's flag on the frame (same rule as push).
export function chimeForMessage({ own, deleted = false, convOpen, seen, quiet, enabled }) {
  if (!enabled || own || deleted || quiet) return false;
  return !(convOpen && seen); // the open conversation in a focused window already shows it
}

// A catch-up sync after a reconnect: at most one chime for the whole burst, never when the window is looking
// at the open conversation, and only when the last live frame said it is not quiet time.
export function chimeForSync({ foreign, convOpenOnly, seen, lastQuiet, enabled }) {
  if (!enabled || foreign <= 0 || lastQuiet !== false) return false;
  return !(convOpenOnly && seen);
}

// The chime. `win` supplies AudioContext (tests pass a fake). unlock() runs on the first user gesture, which is
// what lets browsers with autoplay rules make sound later.
export function createChime(win) {
  let ctx = null;
  const ctor = () => win.AudioContext || win.webkitAudioContext || null;
  function ensure() {
    if (ctx) return ctx;
    const C = ctor();
    if (!C) return null;
    try {
      ctx = new C();
    } catch {
      ctx = null;
    }
    return ctx;
  }
  function resume() {
    try {
      if (ctx && ctx.state === 'suspended') {
        const p = ctx.resume();
        if (p && p.catch) p.catch(() => {});
      }
    } catch {
      /* stays silent */
    }
  }
  return {
    unlock() {
      ensure();
      resume();
    },
    play() {
      try {
        const c = ensure();
        if (!c) return false;
        resume();
        const t = c.currentTime;
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, t);
        osc.frequency.setValueAtTime(1175, t + 0.14);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
        osc.connect(gain);
        gain.connect(c.destination);
        osc.start(t);
        osc.stop(t + 0.45);
        return true;
      } catch {
        return false;
      }
    },
  };
}

// First tap or key press unlocks audio; the listeners remove themselves.
export function unlockOnGesture(doc, chime) {
  const events = ['pointerdown', 'keydown', 'touchstart'];
  const once = () => {
    for (const e of events) doc.removeEventListener(e, once, true);
    chime.unlock();
  };
  for (const e of events) doc.addEventListener(e, once, true);
}
