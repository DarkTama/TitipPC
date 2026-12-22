import { el, icon, iconButton } from '../dom.js';
import { t } from '../i18n.js';
import { imageUrl } from '../api.js';

// Full-size photo over the page. Esc, the backdrop and the close button leave.
export function openImage({ imageId, src, caption, gif = false }) {
  const prev = document.activeElement;
  // A GIF plays here too; with reduced motion it opens on its first frame with a play control.
  const still = gif && !src && imageId && typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const img = el('img', { class: 'viewer-img', alt: t('chat.image.alt'), src: src || imageUrl(imageId, !!still) });
  const play = still ? el('button', { type: 'button', class: 'gif-play viewer-play', 'aria-label': t('chat.r7.gif_play'), onclick: () => { img.src = imageUrl(imageId, false); play.remove(); } }, icon('play', 28)) : null;
  const badge = gif ? el('span', { class: 'gif-badge viewer-badge', 'aria-hidden': 'true', text: t('chat.r7.gif_badge') }) : null;
  const failed = el('p', { class: 'viewer-fail', hidden: true, text: t('chat.image.gone') });
  img.addEventListener('error', () => {
    img.hidden = true;
    failed.hidden = false;
  });
  const box = el('div', { class: 'viewer', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('chat.image.alt') }, iconButton('close', t('chat.close'), () => close(), { class: 'icon-btn viewer-close' }), el('div', { class: 'viewer-stage' }, img, badge, play), failed, caption ? el('p', { class: 'viewer-caption', text: caption }) : null);
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  box.addEventListener('pointerdown', (e) => {
    if (e.target === box) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.append(box);
  box.querySelector('button').focus();
  function close() {
    document.removeEventListener('keydown', onKey);
    box.remove();
    if (prev && prev.focus) prev.focus();
  }
  return { close };
}
