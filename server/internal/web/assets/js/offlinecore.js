// Decisions of the offline page that need no DOM, so node tests load them.

// nextPath: where the visitor goes back to when the PC is on. Only the dashboard and the request page
// (and below) are kept, with their query and hash; anything else goes to "/", which the VPS routes.
export function nextPath(search) {
  const n = new URLSearchParams(search || '').get('next') || '';
  return /^\/(admin|request)(\/|\?|#|$)/.test(n) ? n : '/';
}

// offlineView: what the page shows. The "Buka Chat" button and the new lead text only when chat is on;
// with chat off the old text stays and there is no button.
export function offlineView(data) {
  const chat = Boolean(data) && data.chatEnabled === true;
  return { chat, leadKey: chat ? 'vps.r7.offline_lead_chat' : 'offline.lead' };
}
