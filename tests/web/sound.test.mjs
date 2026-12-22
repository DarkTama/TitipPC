import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageSounds, soundOn, setSoundOn, isSeen, chimeForMessage, chimeForSync, createChime, unlockOnGesture, SOUND_KEY } from '../../server/internal/chat/ui/assets/js/sound.js';

const mem = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
};
const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };

test('the setting is on by default, remembered, and never throws', () => {
  const s = mem();
  assert.equal(soundOn(s), true);
  setSoundOn(s, false);
  assert.equal(s.m.get(SOUND_KEY), '0');
  assert.equal(soundOn(s), false);
  setSoundOn(s, true);
  assert.equal(soundOn(s), true);
  assert.equal(soundOn(broken), true);
  assert.doesNotThrow(() => setSoundOn(broken, false));
});

test('seen = visible AND focused', () => {
  assert.equal(isSeen({ visibilityState: 'visible', hasFocus: () => true }), true);
  assert.equal(isSeen({ visibilityState: 'visible', hasFocus: () => false }), false); // a window behind other apps
  assert.equal(isSeen({ visibilityState: 'hidden', hasFocus: () => true }), false);
  assert.equal(isSeen({ visibilityState: 'visible', hasFocus() { throw new Error('x'); } }), false);
});

test('on a PC session only the focused window sounds: behind it the Agent card does', () => {
  assert.equal(pageSounds(true, true), true);
  assert.equal(pageSounds(true, false), false);
  assert.equal(pageSounds(false, true), true);
  assert.equal(pageSounds(false, false), true);
});

test('chime decision for one live message', () => {
  const base = { own: false, convOpen: false, seen: true, quiet: false, enabled: true };
  assert.equal(chimeForMessage(base), true, 'another conversation');
  assert.equal(chimeForMessage({ ...base, convOpen: true, seen: false }), true, 'open conversation, window not focused');
  assert.equal(chimeForMessage({ ...base, convOpen: true }), false, 'open conversation in the focused window');
  assert.equal(chimeForMessage({ ...base, own: true }), false, 'own message');
  assert.equal(chimeForMessage({ ...base, quiet: true }), false, 'quiet hours');
  assert.equal(chimeForMessage({ ...base, enabled: false }), false, 'setting off');
  assert.equal(chimeForMessage({ ...base, deleted: true }), false, 'a deleted message');
});

test('a sync burst chimes at most once and only outside quiet time', () => {
  const base = { foreign: 7, convOpenOnly: false, seen: true, lastQuiet: false, enabled: true };
  assert.equal(chimeForSync(base), true); // a boolean: one chime, not seven
  assert.equal(chimeForSync({ ...base, foreign: 0 }), false);
  assert.equal(chimeForSync({ ...base, lastQuiet: true }), false);
  assert.equal(chimeForSync({ ...base, lastQuiet: null }), false, 'quiet state unknown: stay silent');
  assert.equal(chimeForSync({ ...base, enabled: false }), false);
  assert.equal(chimeForSync({ ...base, convOpenOnly: true }), false, 'only the open conversation, focused');
  assert.equal(chimeForSync({ ...base, convOpenOnly: true, seen: false }), true);
});

function fakeAudio({ state = 'running', throwOnNew = false } = {}) {
  const log = { created: 0, oscillators: 0, resumed: 0 };
  class Ctx {
    constructor() {
      if (throwOnNew) throw new Error('no audio');
      log.created++;
      this.state = state;
      this.currentTime = 0;
      this.destination = {};
    }
    resume() { log.resumed++; this.state = 'running'; return Promise.resolve(); }
    createOscillator() { log.oscillators++; return { type: '', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
  }
  return { win: { AudioContext: Ctx }, log };
}

test('the chime plays one oscillator and survives missing or blocked audio', () => {
  const { win, log } = fakeAudio({ state: 'suspended' });
  const chime = createChime(win);
  assert.equal(chime.play(), true);
  assert.equal(log.oscillators, 1);
  assert.equal(log.resumed, 1);
  assert.equal(createChime({}).play(), false);
  assert.equal(createChime(fakeAudio({ throwOnNew: true }).win).play(), false);
});

test('the first gesture unlocks audio, once', () => {
  const { win, log } = fakeAudio({ state: 'suspended' });
  const chime = createChime(win);
  const handlers = {};
  const doc = {
    addEventListener: (e, f) => { handlers[e] = f; },
    removeEventListener: (e) => { delete handlers[e]; },
  };
  unlockOnGesture(doc, chime);
  assert.deepEqual(Object.keys(handlers).sort(), ['keydown', 'pointerdown', 'touchstart']);
  handlers.pointerdown();
  assert.equal(log.created, 1);
  assert.equal(log.resumed, 1);
  assert.deepEqual(Object.keys(handlers), []);
});
