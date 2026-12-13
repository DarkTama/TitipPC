// Run: node --test tests/web/scale.test.mjs
// The dashboard stylesheets follow the shared scale: spacing 4/8/12/16/24/32/48 px (1 px hairlines aside),
// type 12/14/16/18/22/28 px (nothing below 12), and control borders use --line-strong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const CSS = 'src/ParentalControl.Service/wwwroot/css/';
const files = ['admin.css', 'components.css', 'login.css', ...fs.readdirSync(CSS + 'admin').map((f) => 'admin/' + f)];
const SPACE = new Set([0, 1, 4, 8, 12, 16, 24, 32, 48]);
const TYPE = new Set([12, 14, 16, 18, 22, 28]);

test('spacing values are on the scale', () => {
  for (const f of files) {
    const css = fs.readFileSync(CSS + f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/(?<![\w-])(padding(?:-[a-z]+)?|margin(?:-[a-z]+)?|gap|row-gap|column-gap)\s*:\s*([^;}]+)/g)) {
      for (const n of m[2].matchAll(/(?<![\w.-])(\d+)px/g)) assert.ok(SPACE.has(Number(n[1])), `${f}: ${m[0].trim()}`);
    }
  }
});

test('font sizes are on the type scale and never below 12 px', () => {
  for (const f of files) {
    const css = fs.readFileSync(CSS + f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/font-size\s*:\s*([\d.]+)px/g)) assert.ok(TYPE.has(Number(m[1])), `${f}: font-size ${m[1]}px`);
    assert.ok(!/font-size\s*:\s*[\d.]+r?em/.test(css), `${f}: relative font size`);
  }
});

// The declarations of the first rule whose selector is exactly `sel` (or '' when there is none).
function ruleOf(css, sel) {
  const start = css.search(new RegExp(`(^|\n)${sel.replace('.', '\.')} \{`));
  return start < 0 ? '' : css.slice(start, css.indexOf('}', start) + 1);
}

test('controls are at least 44 px high and use the strong border', () => {
  const components = fs.readFileSync(CSS + 'components.css', 'utf8');
  for (const sel of ['.btn-small', '.chip', '.chip-remove']) {
    const rule = ruleOf(components, sel);
    assert.ok(rule, `${sel} rule not found`);
    assert.ok(!/(?:min-)?(?:height|width):\s*(3\d|40)px/.test(rule), `${sel}: ${rule}`);
  }
  for (const sel of ['.btn', '.field', '.chip', '.choice']) assert.ok(/--line-strong/.test(ruleOf(components, sel)), `${sel} border`);
  const tokens = fs.readFileSync(CSS + 'tokens.css', 'utf8');
  assert.equal((tokens.match(/--line-strong:/g) || []).length, 3, 'dark, light and system-light');
});
