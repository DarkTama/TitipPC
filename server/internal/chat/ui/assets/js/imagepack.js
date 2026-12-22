// Client-side image preparation before upload: resize, re-encode, make a thumb.
// The pure helpers are tested in node; pack() needs a browser (createImageBitmap
// and canvas) and is exercised by hand.

export const LIMITS = Object.freeze({
  maxSide: 1600, // longest side of the uploaded image
  thumbSide: 320,
  targetBytes: 300 * 1024, // outbox limit per image
  startQuality: 0.78,
  floorQuality: 0.5,
  qualityStep: 0.07,
});

// Keeps the aspect ratio, never upscales, longest side capped at maxSide.
export function planSize(w, h, maxSide = LIMITS.maxSide) {
  const longest = Math.max(w, h);
  if (longest <= maxSide) return { w, h };
  const scale = maxSide / longest;
  return {
    w: Math.max(1, Math.round(w * scale)),
    h: Math.max(1, Math.round(h * scale)),
  };
}

// The next quality to try. Stops at the floor; the caller stops when the size fits.
export function qualityStep(sizeBytes, q) {
  if (sizeBytes <= LIMITS.targetBytes) return q;
  const next = Math.round((q - LIMITS.qualityStep) * 100) / 100;
  return Math.max(LIMITS.floorQuality, next);
}

// The mime type to store, given the type the canvas actually produced.
// Safari cannot encode WebP and hands back PNG, so anything but WebP becomes JPEG.
export function chooseMime(blobType) {
  return String(blobType).toLowerCase() === 'image/webp' ? 'image/webp' : 'image/jpeg';
}

async function encode(canvas, mime, quality) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: mime, quality });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('encode_failed'))),
      mime,
      quality,
    );
  });
}

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function drawScaled(bitmap, w, h) {
  const canvas = makeCanvas(w, h);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  return canvas;
}

// GIF limits the server enforces (images: gif.go); the longest side is checked here so a person
// is told at once, the frame count only by the server.
export const GIF_MAX_SIDE = 1024;

// An animated GIF is not redrawn: the original bytes go up (a canvas keeps only the first frame). Only the
// thumbnail is made, from the first frame, the same way as for any photo.
// Returns { file, thumb, w, h, mime: 'image/gif' }, or throws { code: 'gif_dims' } for a GIF that is too big in pixels.
export async function packGif(file, { thumb = LIMITS.thumbSide } = {}) {
  const bitmap = await createImageBitmap(file);
  try {
    const w = bitmap.width;
    const h = bitmap.height;
    if (Math.max(w, h) > GIF_MAX_SIDE) throw { code: 'gif_dims' };
    const t = planSize(w, h, thumb);
    const probe = await encode(drawScaled(bitmap, t.w, t.h), 'image/webp', 0.7);
    const mime = chooseMime(probe.type);
    const thumbBlob = mime === 'image/webp' ? probe : await encode(drawScaled(bitmap, t.w, t.h), mime, 0.7);
    return { file, thumb: thumbBlob, w, h, mime: 'image/gif' };
  } finally {
    bitmap.close?.();
  }
}

// Returns { file, thumb, w, h, mime }. `file` fits the outbox limit when quality
// allows; the outbox still checks the size before accepting the image.
export async function pack(file, { thumb = LIMITS.thumbSide } = {}) {
  const bitmap = await createImageBitmap(file);
  try {
    const { w, h } = planSize(bitmap.width, bitmap.height);
    const canvas = drawScaled(bitmap, w, h);

    let quality = LIMITS.startQuality;
    const probe = await encode(canvas, 'image/webp', quality);
    const mime = chooseMime(probe.type);
    let blob = mime === 'image/webp' ? probe : await encode(canvas, mime, quality);
    while (blob.size > LIMITS.targetBytes && quality > LIMITS.floorQuality) {
      quality = qualityStep(blob.size, quality);
      blob = await encode(canvas, mime, quality);
    }

    const t = planSize(bitmap.width, bitmap.height, thumb);
    const thumbBlob = await encode(drawScaled(bitmap, t.w, t.h), mime, 0.7);
    return { file: blob, thumb: thumbBlob, w, h, mime };
  } finally {
    bitmap.close?.();
  }
}
