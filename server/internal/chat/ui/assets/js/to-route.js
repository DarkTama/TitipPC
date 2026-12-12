// '/chat#/to/<childSid>[?level=important]' opens the direct conversation with that child. The admin
// dashboard's Chat and Pesan buttons link here, so they need to know the child's SID and nothing else.
// The admin's conversation list carries each child member's SID as "ref".
// After the jump, '#/c/<id>' is the address; the wish "write as important" is handed over as the
// 'pc:chat-open' window event ({ conv, level }) and kept in window.pcChatOpen for a late reader.
import { registerFrameHook } from './registry.js';

const TO = /^#\/to\/([^/?#]+)(?:\?(.*))?$/;

// parseTo: the child SID and level a hash asks for, or null.
export function parseTo(hash) {
  const m = TO.exec(hash || '');
  if (!m) return null;
  let sid = '';
  try {
    sid = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  const level = new URLSearchParams(m[2] || '').get('level') === 'important' ? 'important' : '';
  return sid ? { sid, level } : null;
}

// directConvWith: the direct conversation that has this child (by SID) as a member, else 0.
export function directConvWith(convs, sid) {
  if (!sid) return 0;
  const c = (convs || []).find((x) => x && x.kind === 'direct' && (x.members || []).some((mem) => mem.role === 'child' && mem.ref === sid));
  return c ? c.id : 0;
}

let kctx = null;
let busy = '';

function openTarget() {
  const want = parseTo(location.hash);
  if (!want || !kctx || !kctx.store.me() || busy === location.hash) return;
  busy = location.hash;
  try {
    const conv = directConvWith(kctx.store.convList(), want.sid);
    if (!conv) {
      kctx.toast(kctx.t('chat.unavailable'), { kind: 'error' });
      location.hash = '#/chat';
      return;
    }
    window.pcChatOpen = { conv, level: want.level };
    window.dispatchEvent(new CustomEvent('pc:chat-open', { detail: window.pcChatOpen }));
    kctx.navigate('#/c/' + conv);
  } catch {
    kctx.toast(kctx.t('chat.unavailable'), { kind: 'error' });
  } finally {
    busy = '';
  }
}

if (typeof window !== 'undefined') {
  registerFrameHook('ready', (_f, k) => {
    kctx = k;
    openTarget();
  });
  window.addEventListener('hashchange', openTarget);
}
