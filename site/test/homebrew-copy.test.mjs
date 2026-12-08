import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { contributionAmount, checkoutDestination, releaseDestination, safeDestination } from '../assets/config.mjs';
import { funnelEvent } from '../assets/insights.mjs';
import { brewCommand } from '../scripts/product-home.mjs';

const root = new URL('../', import.meta.url);
const config = JSON.parse(await readFile(new URL('config.json', root), 'utf8'));
const source = (await readFile(new URL('assets/site.mjs', root), 'utf8')).replace(/^import[^\n]+\n/, '');

class Element {
  constructor(properties = {}) { this.listeners = {}; this.attributes = {}; this.dataset = {}; this.dispatched = []; Object.assign(this, properties); }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  dispatchEvent(event) { this.dispatched.push(event); return true; }
  querySelector(selector) { return this.children?.[selector] ?? null; }
}

function fixture(writeText) {
  const label = new Element({ textContent: 'Copy' });
  const elements = {
    '#copy-brew': new Element({ children: { '[data-copy-label]': label } }),
    '#brew-command': new Element({ textContent: brewCommand }),
    '#copy-brew-status': new Element({ textContent: '' }),
  };
  const written = [];
  const document = { documentElement: new Element(), querySelector: selector => elements[selector] ?? null, querySelectorAll: () => [], addEventListener() {}, createTextNode: textContent => ({ textContent }), createElement: () => new Element() };
  const navigator = { clipboard: { writeText: async value => { written.push(value); return writeText(value); } } };
  const context = { document, navigator, contributionAmount, checkoutDestination, releaseDestination, safeDestination, AbortController, Event: class { constructor(type, init = {}) { this.type = type; this.bubbles = Boolean(init.bubbles); } }, setTimeout: () => 0, clearTimeout() {}, fetch: async () => ({ ok: true, json: async () => config }) };
  vm.createContext(context);
  vm.runInContext(source, context);
  return { ...elements, label, written };
}

test('Home, Downloads, Mac and Install offer the copyable Homebrew one-liner beside the ready Mac release', async () => {
  const home = await readFile(new URL('index.html', root), 'utf8');
  if (config.release.ready !== true || !config.publicSourceURL) return assert.doesNotMatch(home, /id="hero-brew"/);
  const row = home.match(/<div class="hero-brew" id="hero-brew"[^>]*>[\s\S]*?<\/div>/)?.[0];
  assert.ok(row, 'the Homebrew row is in the hero');
  // The analytics copy listener matches text that starts with "brew install", so nothing precedes the command.
  const code = row.match(/<code class="hero-brew-command" id="brew-command"[^>]*>([\s\S]*?)<\/code>/)[1].replace(/<[^>]+>/g, '');
  assert.equal(code, brewCommand);
  assert.match(row, /<button type="button" class="hero-brew-copy" id="copy-brew"[^>]*><span data-copy-label>Copy<\/span><span class="sr-only"> Homebrew command<\/span><\/button>/);
  assert.match(row, /id="copy-brew-status"[^>]*role="status" aria-live="polite"/);
  assert.ok(home.includes(`<span id="hero-release">Free Mac download · Version ${config.release.version} ·`));
  for (const [route, placement] of [['download', 'site-download'], ['mac', 'site-mac-hero'], ['install', 'site-install']]) {
    const html = await readFile(new URL(`${route}/index.html`, root), 'utf8');
    const pageRow = html.match(/<div class="hero-brew" data-brew-row[^>]*>[\s\S]*?<\/div>/)?.[0];
    assert.ok(pageRow, `${route} has a copyable Homebrew row`);
    assert.ok(pageRow.includes(`data-placement="${placement}"`), `${route} placement`);
    assert.equal(pageRow.match(/<code class="hero-brew-command"[^>]*>([\s\S]*?)<\/code>/)[1].replace(/<[^>]+>/g, ''), brewCommand);
  }
  const css = await readFile(new URL('assets/site.css', root), 'utf8');
  assert.ok(css.includes('.hero-brew-copy:not([data-ready]){visibility:hidden}'), 'the button keeps its box until its handler is installed');
});

test('copying the Homebrew command confirms in place and raises the copy event analytics counts', async () => {
  const f = fixture(async () => {});
  assert.equal(f['#copy-brew'].dataset.ready, '', 'the handler marks the button ready');
  await f['#copy-brew'].listeners.click();
  assert.deepEqual(f.written, [brewCommand]);
  assert.equal(f.label.textContent, 'Copied');
  assert.equal(f['#copy-brew'].dataset.state, 'copied');
  assert.match(f['#copy-brew-status'].textContent, /copied/);
  assert.equal(f['#brew-command'].dispatched.length, 1);
  assert.equal(f['#brew-command'].dispatched[0].type, 'copy');
  assert.equal(f['#brew-command'].dispatched[0].bubbles, true);
  // The command is not a link, so the click classifier ignores it and only the copy event counts it.
  assert.equal(funnelEvent(brewCommand), null);
});

test('a refused clipboard write says so and counts nothing', async () => {
  const f = fixture(async () => { throw new Error('denied'); });
  await f['#copy-brew'].listeners.click();
  assert.equal(f.label.textContent, 'Copy failed');
  assert.match(f['#copy-brew-status'].textContent, /Could not copy/);
  assert.equal(f['#brew-command'].dispatched.length, 0);
});
