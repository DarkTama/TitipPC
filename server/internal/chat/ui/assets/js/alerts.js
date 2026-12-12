// Penting and Mendesak in the chat page, free of the DOM so node can test it.
// The server owns the payload ({level, options, alert:{status, answerId}});
// this file only reads it and keeps the composer's choice.

export const LEVELS = ['normal', 'important', 'urgent'];
export const MAX_OPTIONS = 6;
export const MAX_OPTION_CHARS = 60;

// {level, options, status, answerId} for a message that carries an alert, else null.
export function alertOf(msg) {
  const p = msg && !msg.deleted && msg.payload;
  if (!p || (p.level !== 'important' && p.level !== 'urgent')) return null;
  const a = p.alert || {};
  return { level: p.level, options: Array.isArray(p.options) ? p.options : [], status: a.status || 'sent', answerId: a.answerId || 0 };
}

// The dashboard's Pesan button opens '/chat#/to/<sid>?level=important'; to-route.js hands the wish over as
// window.pcChatOpen = { conv, level } (and the 'pc:chat-open' event) before it opens the conversation.
// Returns the level meant for conversation convId, once: the wish is cleared when it was for this conversation.
// A wish for another conversation stays for that one. '' when there is none.
export function takeChatOpen(win, convId) {
  const o = win && win.pcChatOpen;
  if (!o || !convId || o.conv !== convId) return '';
  win.pcChatOpen = null;
  return o.level === 'important' || o.level === 'urgent' ? o.level : '';
}

// What the admin sees under a Penting or Mendesak bubble: {key, read, answered}.
// key is the status words, read adds "Dibaca", answered adds the link to the reply.
export function statusOf(alert, { read = false } = {}) {
  if (!alert) return null;
  const keys = { sent: 'alert.status.sent', shown: 'alert.status.shown', away: 'alert.status.away', answered: 'alert.status.answered', expired: 'alert.status.expired' };
  const key = keys[alert.status] || keys.sent;
  return { key, read: !!read && alert.status !== 'answered', answered: alert.status === 'answered' && alert.answerId > 0 };
}

// Why an option cannot be added; '' when it can.
export function optionProblem(list, text) {
  const s = String(text || '').trim();
  if (!s) return 'empty';
  if (s.includes('|')) return 'pipe';
  if ([...s].length > MAX_OPTION_CHARS) return 'long';
  if (list.some((o) => o.toLowerCase() === s.toLowerCase())) return 'dup';
  if (list.length >= MAX_OPTIONS) return 'max';
  return '';
}

// The composer's choice: a level and, for Mendesak, the answer options. Biasa is the
// start and the state after every send.
export function createAlertState(presets = () => []) {
  let level = 'normal';
  let options = [];
  let touched = false; // the admin changed the options: stop following the presets
  const st = {
    get level() { return level; },
    get options() { return options.slice(); },
    get showOptions() { return level === 'urgent'; },
    setLevel(v) {
      level = LEVELS.includes(v) ? v : 'normal';
      if (level === 'urgent' && !touched) options = presets().slice(0, MAX_OPTIONS);
    },
    add(text) {
      const bad = optionProblem(options, text);
      if (bad) return bad;
      options = [...options, String(text).trim()];
      touched = true;
      return '';
    },
    remove(i) {
      options = options.filter((_, j) => j !== i);
      touched = true;
    },
    reset() {
      level = 'normal';
      options = [];
      touched = false;
    },
    // The payload to send; null for Biasa (nothing is added to the message).
    payload() {
      if (level === 'normal') return null;
      return level === 'urgent' ? { level, options: options.slice() } : { level };
    },
  };
  return st;
}
