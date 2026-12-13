import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'server/internal/chat/ui';
const ASSETS = path.join(ROOT, 'assets');

function walk(dir, ext, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, out);
    else if (ext.some((x) => p.endsWith(x))) out.push(p);
  }
  return out;
}
const read = (p) => fs.readFileSync(p, 'utf8');
const jsFiles = walk(ASSETS, ['.js']);
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('no innerHTML, outerHTML, insertAdjacentHTML, document.write, alert, confirm or prompt in the chat UI', () => {
  const bad = /\.(innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write|(^|[^.\w])(alert|confirm)\s*\(|window\.(alert|confirm|prompt)\s*\(/;
  for (const f of [...jsFiles, path.join(ROOT, 'chat.html'), path.join(ASSETS, 'offline.html')]) {
    const code = strip(read(f));
    assert.ok(!bad.test(code), `${f} uses a forbidden API`);
  }
});

test('i18n parity: id and en carry the same keys, none empty', () => {
  const id = JSON.parse(read(path.join(ASSETS, 'i18n/id.json')));
  const en = JSON.parse(read(path.join(ASSETS, 'i18n/en.json')));
  assert.deepEqual(Object.keys(id).sort(), Object.keys(en).sort());
  for (const [k, v] of [...Object.entries(id), ...Object.entries(en)]) assert.ok(v.trim(), `${k} is empty`);
});

test('every literal t() key in the chat UI exists, and no word the owner banned or emoji appears in UI text', () => {
  const id = JSON.parse(read(path.join(ASSETS, 'i18n/id.json')));
  const en = JSON.parse(read(path.join(ASSETS, 'i18n/en.json')));
  for (const f of jsFiles) {
    for (const m of read(f).matchAll(/\bt\('([a-z][\w.]*[a-z0-9_])'/g)) {
      assert.ok(m[1] in id, `${f}: missing key ${m[1]}`);
    }
  }
  for (const v of [...Object.values(id), ...Object.values(en)]) {
    assert.ok(!/\b(grace|bonus|extension)\b/i.test(v), `banned word in: ${v}`);
    assert.ok(!/\p{Extended_Pictographic}/u.test(v), `emoji in UI text: ${v}`);
  }
});

test('css: tokens only, no gradients, every control at least 44 px, type and spacing on the scale', () => {
  const raw = read(path.join(ASSETS, 'css/chat.css'));
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens = read(path.join(ASSETS, 'css/tokens.css'));
  assert.ok(!/gradient/i.test(css), 'gradient');
  assert.ok(!/#[0-9a-f]{3,8}/i.test(css), 'hard-coded colour');
  assert.ok(!/\brgba?\(|\bhsla?\(/i.test(css), 'colour function');
  const rule = (sel) => {
    const m = css.match(new RegExp('(^|\\n)' + sel.replace(/[.]/g, '\\.') + '\\s*\\{([^}]*)\\}'));
    assert.ok(m, `no rule for ${sel}`);
    return m[2];
  };
  const tap = Number((tokens.match(/--tap:\s*(\d+)px/) || [])[1]);
  assert.equal(tap, 44, '--tap');
  const px = (body, prop) => {
    const m = body.match(new RegExp(prop + ':\\s*(?:(\\d+)px|var\\(--tap\\))'));
    return m ? (m[1] ? Number(m[1]) : tap) : NaN;
  };
  for (const [sel, props] of [['.btn', ['min-height']], ['.icon-btn', ['min-height', 'min-width']], ['.field', ['min-height']], ['.check', ['min-height']],
    ['.seg-btn', ['min-height']], ['.toast-action', ['min-height']], ['.level-btn', ['min-height']], ['.alert-answer-link', ['min-height']]]) {
    for (const p of props) assert.ok(px(rule(sel), p) >= 44, `${sel} ${p}`);
  }
  assert.ok(!/min-height:\s*(?:[0-3]\d|4[0-3])px/.test(rule('.btn-small')), '.btn-small must not shrink the control');
  assert.ok(px(rule('.conv'), 'min-height') >= 44, '.conv');
  // nothing below 12 px, and only scale sizes
  for (const m of css.matchAll(/font-size:\s*([^;}]+)/g)) {
    const v = m[1].trim();
    assert.ok(/^var\(--fs-(xs|sm|md|lg|xl|2xl)\)$/.test(v) || v === 'inherit', `font-size ${v}`);
  }
  // spacing: no off-scale pixel values in padding, margin or gap
  for (const m of css.matchAll(/(?:padding|margin|gap)[a-z-]*:\s*([^;}]+)/g)) {
    for (const n of m[1].matchAll(/(?<![\d.])(\d+)px/g)) assert.ok([0, 1, 4, 8, 12, 16, 24, 32, 48].includes(Number(n[1])), `off-scale spacing ${m[0]}`);
  }
});

test('no hard-coded app name: names and icons come from brand.js', () => {
  for (const f of jsFiles) {
    if (f.endsWith('brand.js') || f.endsWith('sw.js')) continue;
    assert.ok(!/Keluarga/.test(strip(read(f))), `${f} names the app`);
  }
  // The one exception: the title of the family group is the common word "Keluarga" / "Family", not the product name.
  const ownWord = /^\s*"chat\.r6\.family_title":.*$/m;
  for (const f of walk(ASSETS, ['.json']).filter((p) => p.includes('i18n'))) assert.ok(!/Keluarga/.test(read(f).replace(ownWord, '')), `${f} names the app`);
  assert.ok(!/Keluarga/.test(read(path.join(ROOT, 'chat.html'))));
});

test('the shell references files that exist, and the offline page is there', () => {
  const html = read(path.join(ROOT, 'chat.html'));
  for (const m of html.matchAll(/(?:href|src)="\/v\/assets\/chat\/([^"]+)"/g)) {
    assert.ok(fs.existsSync(path.join(ASSETS, m[1])), `chat.html references missing ${m[1]}`);
  }
  const offline = read(path.join(ASSETS, 'offline.html'));
  for (const m of offline.matchAll(/(?:href|src)="\/v\/assets\/chat\/([^"]+)"/g)) {
    assert.ok(fs.existsSync(path.join(ASSETS, m[1])), `offline.html references missing ${m[1]}`);
  }
  const sw = read(path.join(ASSETS, 'sw.js'));
  const off = sw.match(/OFFLINE_PAGE = '\/v\/assets\/chat\/([^']+)'/)[1];
  assert.ok(fs.existsSync(path.join(ASSETS, off)));
});

test('the page reads ?conv=<id> as well as #/c/<id>', () => {
  const app = read(path.join(ASSETS, 'js/app.js'));
  const tabs = read(path.join(ASSETS, 'js/tabs.js'));
  assert.match(tabs, /searchParams\.get\('conv'\)/);
  assert.match(app, /pushTarget\(/);
  assert.match(app, /#\\\/c\\\/\(\\d\+\)/);
});

test('the chat core does not import the family layer statically', () => {
  for (const f of jsFiles) {
    assert.ok(!/from '\/v\/assets\/fam/.test(read(f)), `${f} imports the family layer statically`);
  }
});
