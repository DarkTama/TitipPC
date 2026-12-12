// Run: node --test tests/web/csp.test.mjs
// The VPS answers every forwarded page with CSP default-src 'self'. So the pages the PC serves (the
// dashboard, its sign-in and the request page) must carry no inline script or style, and the scripts
// must not write style attributes as markup. Scripts and styles come from /assets/ files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const WWW = 'src/ParentalControl.Service/wwwroot';
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const files = walk(WWW);

test('no HTML page has an inline script, an inline style tag, a style attribute or an on* handler', () => {
  const pages = files.filter((f) => f.endsWith('.html'));
  assert.ok(pages.length >= 3);
  for (const f of pages) {
    const html = fs.readFileSync(f, 'utf8');
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      assert.ok(/\bsrc=/.test(m[1]) && m[2].trim() === '', `${f}: inline script`);
    }
    assert.ok(!/<style\b/i.test(html), `${f}: <style> tag`);
    assert.ok(!/\sstyle=/i.test(html), `${f}: style attribute`);
    assert.ok(!/\son[a-z]+=/i.test(html), `${f}: inline event handler`);
  }
});

test('the theme is applied by a synchronous script in <head> before any stylesheet', () => {
  for (const page of ['admin/index.html', 'admin/login.html', 'request/index.html']) {
    const html = fs.readFileSync(path.join(WWW, page), 'utf8');
    const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'));
    const boot = head.indexOf('<script src="/assets/js/theme-boot.js"></script>');
    assert.ok(boot > 0, `${page}: theme-boot.js missing`);
    assert.ok(boot < head.indexOf('<link rel="stylesheet"'), `${page}: theme-boot.js must come before the stylesheets`);
  }
  assert.ok(fs.existsSync(path.join(WWW, 'css/login.css')));
});

test('scripts never write style attributes as markup (element.style and classes only)', () => {
  for (const f of files.filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!/setAttribute\(\s*['"]style['"]/.test(src), `${f}: setAttribute('style')`);
    assert.ok(!/\bstyle\s*:\s*['"`]/.test(src.replace(/\/\/.*$/gm, '')), `${f}: style: '...' attribute through el()`);
    assert.ok(!/cssText/.test(src.replace(/\/\/.*$/gm, '')), `${f}: cssText`);
    assert.ok(!/style=/.test(src.replace(/\/\/.*$/gm, '')), `${f}: style= in markup`);
  }
});
