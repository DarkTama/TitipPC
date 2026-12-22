// The TitipPC brand on the web: the PWA's identity (an installed app must stay the same app), the icon files, a
// favicon on every page, and the local copies of the masters in branding/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { BRAND } from '../../server/internal/chat/ui/assets/js/brand.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
const chat = 'server/internal/chat/ui/assets';
const manifest = JSON.parse(read(`${chat}/manifest.webmanifest`));

// Each tree: where its pages live, where its files are on disk, and the URL they are served at.
const trees = [
  { dir: 'src/TitipPC.Service/wwwroot', url: '/assets/', pages: ['src/TitipPC.Service/wwwroot/admin', 'src/TitipPC.Service/wwwroot/request'] },
  { dir: 'server/internal/web/assets', url: '/v/assets/', pages: ['server/internal/web/pages', 'server/internal/web'] },
  { dir: chat, url: '/v/assets/chat/', pages: ['server/internal/chat/ui', chat] },
];

test('nobody has to install the app or link a phone again: the identity is pinned', () => {
  assert.equal(manifest.id, '/');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  for (const file of ['app.js', 'push.js']) {
    assert.match(read(`${chat}/js/${file}`), /register\('\/sw\.js', \{ type: 'module', scope: '\/'/, file);
  }
  assert.match(read('server/internal/auth/sessions.go'), /AdminCookie = "__Host-pc_admin"/);
  assert.match(read('server/internal/devices/devices.go'), /CookieName = "__Host-pc_device"/);
  assert.match(read('server/internal/family/pin.go'), /UnlockCookie = "__Host-pc_unlock"/);
  assert.match(read(`${chat}/js/outbox.js`), /idbStorage\(idb, name = 'pcchat-outbox'\)/);
  const keys = read('server/internal/push/keys.go');
  assert.match(keys, /kvPrivate\s+= "vapid_private"/);
  assert.match(keys, /kvPublic\s+= "vapid_public"/);
  for (const [file, key] of [['app.js', 'pc.theme'], ['app.js', 'pc.lang'], ['app.js', 'pc.installSeen'], ['sound.js', 'pc.msgSound'], ['views/settings.js', 'pc.hidePreview']]) {
    assert.ok(read(`${chat}/js/${file}`).includes(`'${key}'`), `${key} in ${file}`);
  }
  assert.ok(read('server/internal/family/ui/assets/js/main.js').includes("'pc.role'"));
});

test('the manifest and brand.js name the app and its icons the same way', () => {
  assert.equal(manifest.name, 'TitipPC');
  assert.equal(manifest.short_name, 'TitipPC');
  assert.equal(BRAND.appName, manifest.short_name);
  assert.equal(BRAND.fullName, manifest.name);
  assert.deepEqual(manifest.icons.map((i) => i.src), [BRAND.icon192, BRAND.icon512, BRAND.iconMaskable]);
});

test('icons exist with the stated sizes, and the badge is one white shape', () => {
  const png = (url) => readFileSync(resolve(root, chat, url.slice('/v/assets/chat/'.length)));
  const size = (b) => [b.readUInt32BE(16), b.readUInt32BE(20)];
  for (const [url, px] of [[BRAND.icon192, 192], [BRAND.icon512, 512], [BRAND.iconMaskable, 512], [BRAND.appleTouchIcon, 180], [BRAND.badge, 96]]) {
    assert.deepEqual(size(png(url)), [px, px], url);
  }
  assert.equal(png(BRAND.badge)[25], 6, 'the badge has an alpha channel');
  assert.match(read(`${chat}/sw.js`), /badge: BRAND\.badge/);
  assert.match(read('server/internal/chat/ui/chat.html'), new RegExp(`rel="apple-touch-icon" href="${BRAND.appleTouchIcon}"`));
});

const htmlIn = (dir) => readdirSync(resolve(root, dir), { recursive: false }).filter((f) => f.endsWith('.html')).map((f) => join(dir, f));

test('every page has the svg, ico and png favicon, and the files are there', () => {
  let pages = 0;
  for (const tree of trees) {
    for (const page of tree.pages.flatMap(htmlIn)) {
      const html = read(page);
      pages++;
      for (const name of ['favicon.ico', 'favicon.svg', 'favicon-32.png']) {
        assert.ok(html.includes(`rel="icon" href="${tree.url}img/${name}"`), `${page}: ${name}`);
        assert.ok(existsSync(resolve(root, tree.dir, 'img', name)), `${tree.dir}/img/${name}`);
      }
    }
  }
  assert.equal(pages, 12, 'a new page needs the favicon and a place in this test');
});

test('the served marks are the masters in branding/', () => {
  const bytes = (p) => readFileSync(resolve(root, p));
  for (const tree of trees) {
    for (const [copy, master] of [['favicon.ico', 'dist/favicon.ico'], ['favicon.svg', 'dist/favicon.svg'], ['favicon-32.png', 'dist/favicon-32.png'], ['lockup-h-light.svg', 'lockup-h-light.svg']]) {
      assert.ok(bytes(`${tree.dir}/img/${copy}`).equals(bytes(`branding/${master}`)), `${tree.dir}/img/${copy}`);
    }
    // The dark master paints its own ink background; on screen it sits on a surface.
    assert.equal(read(`${tree.dir}/img/lockup-h-dark.svg`), read('branding/lockup-h-dark.svg').replace(/<rect[^>]*\/>/, ''), tree.dir);
  }
  assert.ok(bytes('icon.ico').equals(bytes('branding/dist/titippc.ico')), 'icon.ico (exe, installer, tray)');
});
