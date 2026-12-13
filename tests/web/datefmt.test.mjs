import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatDay, formatTime, formatHM, formatDateTime } from '../../server/internal/chat/ui/assets/js/datefmt.js';
import { peekKey } from '../../server/internal/web/assets/js/linkflow.js';

const now = new Date('2026-12-13T10:00:00Z');

test('a day is weekday + day + month, and the year only when it is not this year', () => {
  assert.equal(formatDay('2026-12-14', 'id', { now }), 'Sen, 14 Des');
  assert.match(formatDay('2026-12-14', 'en', { now }), /^Mon,? 14 Dec$/);
  assert.match(formatDay('2027-01-04', 'id', { now }), /2027/);
  assert.equal(formatDay('garbage', 'id', { now }), '');
});

test('a time is 24-hour in the language style, never ISO', () => {
  assert.equal(formatHM('15:00', 'id'), '15.00');
  assert.equal(formatHM('15:00', 'en'), '15:00');
  assert.equal(formatTime(1797069600, 'id', { tz: 'Asia/Jakarta' }), '17.00');
  assert.equal(formatTime(1797069600, 'en', { tz: 'Asia/Jakarta' }), '17:00');
  assert.ok(!/T\d\d:|\d{4}-\d\d-\d\d/.test(formatDateTime(1797069600, 'id', { now, tz: 'Asia/Jakarta' })));
});

test('the three copies of the helper are the same file', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const a = read('../../server/internal/chat/ui/assets/js/datefmt.js');
  assert.equal(read('../../server/internal/family/ui/assets/js/datefmt.js'), a);
  assert.equal(read('../../server/internal/web/assets/js/datefmt.js'), a);
});

test('the phone page says which mistake it was: format, expired or unknown (LK-03)', () => {
  assert.equal(peekKey({ status: 400, data: { code: 'code_format' } }), 'link.codeFormat');
  assert.equal(peekKey({ status: 404, data: { code: 'link_expired' } }), 'link.expired');
  assert.equal(peekKey({ status: 404, data: { code: 'link_invalid' } }), 'link.invalid');
  assert.equal(peekKey({ status: 404, data: null }), 'link.invalid');
  assert.equal(peekKey({ status: 429, data: {} }), 'link.tooMany');
});

test('the /v pages use the Ink & Gold files, not the old blue palette (X-01)', () => {
  for (const f of ['unlinked.html', 'link.html']) {
    const html = readFileSync(new URL('../../server/internal/web/' + f, import.meta.url), 'utf8');
    assert.ok(html.includes('/v/assets/css/tokens.css') && html.includes('/v/assets/css/vps.css'), f);
    assert.ok(!html.includes('link.css'), f);
  }
});

test('the unlinked page has a cancel button, a live error under the code field and the theme control (LK-01, LK-03, X-09)', () => {
  const dir = '../../server/internal/web/';
  const html = readFileSync(new URL(dir + 'unlinked.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="cancelReq"') && html.includes('link.status.cancel'));
  assert.match(html, /id="codeError"[^>]*aria-live="polite"/);
  const js = readFileSync(new URL(dir + 'unlinked.js', import.meta.url), 'utf8');
  assert.ok(js.includes('/api/vps/link/cancel') && js.includes('mountPrefs()'));
  assert.ok(readFileSync(new URL(dir + 'link.js', import.meta.url), 'utf8').includes('mountPrefs()'));
});
