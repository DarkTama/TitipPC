// Which files the composer takes as a photo, and the one-photo tray. Pure: no DOM, so node tests load it.
//
// The server only stores what pack() produces (JPEG or WebP), so the picker lists what a browser can
// decode and pack(): JPEG, PNG, WebP and GIF (first frame). HEIC/HEIF is left out on purpose: Edge and
// Chrome cannot decode it, and iOS converts a HEIC pick to JPEG by itself when it is not listed.

export const IMAGE_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
export const IMAGE_EXTS = Object.freeze(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
// What goes into <input accept>: types and extensions, so the Windows dialog filters on both.
export const ACCEPT_ATTR = IMAGE_TYPES.concat(IMAGE_EXTS).join(',');

// A picked, pasted or dropped file is a photo when its type is listed; a file without a type
// (some drops) is judged by its extension.
export function isImageFile(file) {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  if (type) return IMAGE_TYPES.includes(type);
  const name = String(file.name || '').toLowerCase();
  return IMAGE_EXTS.some((e) => name.endsWith(e));
}

// The first photo among files (a FileList or array), plus whether something else was refused.
export function pickImage(files) {
  const list = Array.from(files || []);
  const image = list.find(isImageFile) || null;
  return { image, refused: !image && list.length > 0 };
}

// "84 KB", "1.2 MB".
export function formatBytes(n) {
  const b = Math.max(0, Number(n) || 0);
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return Math.max(1, Math.round(b / 1024)) + ' KB';
  return (b / (1024 * 1024)).toFixed(1) + ' MB';
}

// The tray holds at most one packed photo. attach() replaces, remove() and take() empty it.
// token() lets a slow pack() find out it was overtaken (a newer pick, a removal, a conversation switch).
export function createTray() {
  let item = null;
  let n = 0;
  return {
    item: () => item,
    has: () => !!item,
    token: () => n,
    begin: () => ++n,
    // Returns the item that was replaced (or null), so the caller can release its preview URL.
    attach(next) {
      const old = item;
      item = next;
      n++;
      return old;
    },
    remove() {
      const old = item;
      item = null;
      n++;
      return old;
    },
    take() {
      const old = item;
      item = null;
      return old;
    },
  };
}
