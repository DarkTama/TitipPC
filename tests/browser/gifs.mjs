// Tiny GIF writer and reader for the browser checks: animated GIFs with real LZW data (a clear code before
// every pixel keeps the encoder trivial), optional metadata blocks, and a block walker that counts frames.

function lzw(indices) {
  // minimum code size 2 (4 colours): clear = 4, end = 5, codes are 3 bits wide while the table stays small.
  // A clear before every pixel keeps the table at its start size, so the width never grows.
  const bits = [];
  const put = (code) => { for (let i = 0; i < 3; i++) bits.push((code >> i) & 1); };
  for (const px of indices) { put(4); put(px); }
  put(5);
  const bytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8 && i + j < bits.length; j++) b |= bits[i + j] << j;
    bytes.push(b);
  }
  return bytes;
}

function subBlocks(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length; i += 255) {
    const chunk = bytes.slice(i, i + 255);
    out.push(chunk.length, ...chunk);
  }
  out.push(0);
  return out;
}

// makeGif({ frames, w, h, loop, comment, xmp }) -> Uint8Array. loop: -1 none, 0 forever, n times.
export function makeGif({ frames = 3, w = 8, h = 8, loop = 0, comment = '', commentBytes = 0, xmp = '' } = {}) {
  let out = [...Buffer.from('GIF89a')];
  const add = (...bytes) => { for (const b of bytes) out.push(b); };
  const addAll = (arr) => { for (let i = 0; i < arr.length; i++) out.push(arr[i]); };
  out.push(w & 255, w >> 8, h & 255, h >> 8, 0x80 | 0x01, 0, 0); // global colour table of 4 entries
  out.push(0, 0, 0, 220, 40, 40, 40, 90, 220, 250, 250, 250);
  if (loop >= 0) out.push(0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0'), 3, 1, loop & 255, loop >> 8, 0);
  if (comment) { add(0x21, 0xfe); addAll(subBlocks([...Buffer.from(comment)])); }
  if (xmp) { add(0x21, 0xff, 11); addAll(Buffer.from('XMP DataXMP')); addAll(subBlocks([...Buffer.from(xmp)])); }
  if (commentBytes) { add(0x21, 0xfe); addAll(subBlocks(new Array(commentBytes).fill(0x61))); }
  for (let f = 0; f < frames; f++) {
    out.push(0x21, 0xf9, 4, 0x04, 10, 0, 0, 0); // 100 ms, leave in place
    out.push(0x2c, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0);
    const px = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.push(((x + y + f) % 4));
    add(2); addAll(subBlocks(lzw(px)));
  }
  out.push(0x3b);
  return Uint8Array.from(out);
}

// inspectGif(bytes) -> { frames, loop, hasComment, hasXmp, text } by walking the blocks.
export function inspectGif(bytes) {
  const b = Buffer.from(bytes);
  let i = 13;
  if (b[10] & 0x80) i += 3 << ((b[10] & 7) + 1);
  const skip = (j) => { while (b[j] !== 0) j += b[j] + 1; return j + 1; };
  let frames = 0, loop = null, hasComment = false, hasXmp = false;
  while (i < b.length && b[i] !== 0x3b) {
    if (b[i] === 0x21) {
      const label = b[i + 1];
      if (label === 0xfe) hasComment = true;
      if (label === 0xff) {
        const id = b.toString('latin1', i + 3, i + 14);
        if (id === 'NETSCAPE2.0') loop = b[i + 16] | (b[i + 17] << 8);
        else hasXmp = true;
      }
      i = skip(i + 2);
    } else if (b[i] === 0x2c) {
      frames++;
      let j = i + 10;
      if (b[i + 9] & 0x80) j += 3 << ((b[i + 9] & 7) + 1);
      i = skip(j + 1);
    } else break;
  }
  return { frames, loop, hasComment, hasXmp, text: b.toString('latin1') };
}
