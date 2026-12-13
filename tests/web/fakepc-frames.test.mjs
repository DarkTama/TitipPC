import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeFrame, encodeFrame, helloFrame, resFrame, replyOk, replyErr, parseReq, pickPage, DEFAULT_PAGES } from '../browser/fakepc.mjs';

test('hello carries version 1 and the children list', () => {
  const h = helloFrame([{ sid: 'S-1', name: 'Budi', extra: 1 }]);
  assert.deepEqual(h, { type: 'hello', v: 1, appVersion: 'fakepc', children: [{ sid: 'S-1', name: 'Budi' }] });
});
test('decodeFrame accepts typed objects only', () => {
  assert.equal(decodeFrame('nope'), null);
  assert.equal(decodeFrame('[1]'), null);
  assert.equal(decodeFrame('{"a":1}'), null);
  assert.equal(decodeFrame(encodeFrame({ type: 'pong' })).type, 'pong');
});
test('res bodies are base64 and req bodies decode back', () => {
  const r = resFrame('r-1', { status: 201, headers: { a: 'b' }, body: 'héllo' });
  assert.equal(r.type, 'res'); assert.equal(r.status, 201);
  assert.equal(Buffer.from(r.body, 'base64').toString('utf8'), 'héllo');
  const q = parseReq({ type: 'req', id: 'x', path: '/admin', body: r.body });
  assert.equal(q.bodyText, 'héllo'); assert.deepEqual(q.headers, {});
});
test('replies', () => {
  assert.deepEqual(replyOk('1'), { type: 'reply', id: '1', ok: true, data: null });
  assert.deepEqual(replyErr('1', 'unsupported_op'), { type: 'reply', id: '1', ok: false, error: 'unsupported_op' });
});
test('pickPage: longest prefix on a path boundary', () => {
  const pages = { ...DEFAULT_PAGES, '/admin/x': 'x' };
  assert.equal(pickPage(pages, '/admin'), pages['/admin']);
  assert.equal(pickPage(pages, '/admin/y'), pages['/admin']);
  assert.equal(pickPage(pages, '/admin/x/z'), 'x');
  assert.equal(pickPage(pages, '/adminx'), null);
  assert.equal(pickPage(pages, '/api/admin/q'), pages['/api/']);
});
