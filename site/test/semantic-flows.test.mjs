import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { contributionAmount, checkoutDestination, releaseDestination, safeDestination } from '../assets/config.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const shipped = JSON.parse(await readFile(join(root, 'config.json'), 'utf8'));
// The unreleased state, independent of the release the committed config ships.
const defaults = { ...shipped, contributions: { ...shipped.contributions, checkoutURLs: {} }, release: { ...shipped.release, ready: false, notarized: false, version: null, macURL: null, sha256: null, size: null } };
const source = (await readFile(join(root, 'assets/site.mjs'), 'utf8')).replace(/^import[^\n]+\n/, '');

class Element {
  constructor(properties = {}) {
    this.listeners = {}; this.attributes = {}; this.children = []; this.dataset = {};
    this.disabled = true; this.textContent = ''; this.classes = new Set();
    this.classList = { add: (...values) => values.forEach(value => this.classes.add(value)), remove: (...values) => values.forEach(value => this.classes.delete(value)), contains: value => this.classes.has(value), toggle: (value, enabled) => enabled ? this.classes.add(value) : this.classes.delete(value) };
    Object.assign(this, properties);
  }
  addEventListener(type, callback) { this.listeners[type] = callback; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  contains(element) { return element === this || this.children.some(child => child.contains(element)); }
  focus() { this.ownerDocument.activeElement = this; this.focusCalls = (this.focusCalls || 0) + 1; }
  replaceChildren(...children) { this.children = children; this.textContent = children.map(child => child.textContent).join(''); }
  querySelectorAll() { return []; }
}

async function handlers() {
  const selectors = Object.fromEntries(['.header-inner', '.menu-button', '#site-nav', '.stage', '#layer-description', '.artboard', '[data-layer-action]', '#inspector-name', '#inspector-property', '#inspector-value', '#mobile-inspector-property', '#mobile-inspector-value'].map(selector => [selector, new Element()]));
  const menuButton = selectors['.menu-button'];
  const menu = selectors['#site-nav'];
  const links = [new Element({ pathname: '/', hash: '#suite' }), new Element({ pathname: '/install/', hash: '' })];
  const suite = new Element();
  menu.children = links; menu.querySelectorAll = () => links;
  selectors['.header-inner'].children = [menuButton, menu];
  const layers = ['title', 'motion', 'scenery'].map(layer => new Element({ dataset: { layer } }));
  const outside = new Element();
  const document = { documentElement: new Element(), activeElement: outside, getElementById: id => id === 'suite' ? suite : null, listeners: {}, querySelector: selector => selectors[selector] ?? null, querySelectorAll: selector => selector === '[data-layer]' ? layers : [], addEventListener(type, callback) { this.listeners[type] = callback; }, createTextNode: textContent => new Element({ textContent }), createElement: () => new Element() };
  for (const element of [...Object.values(selectors), ...links, ...layers, suite, outside]) element.ownerDocument = document;
  let mobileNavChange = null;
  const window = { matchMedia: query => ({ matches: true, addEventListener(type, cb) { if (query === '(max-width: 960px)' && type === 'change') mobileNavChange = cb; } }) };
  const context = { window, document, location: { pathname: '/' }, contributionAmount, checkoutDestination, releaseDestination, safeDestination, AbortController, fetch: async () => ({ ok: true, json: async () => defaults }), setTimeout: () => 1, clearTimeout() {} };
  vm.createContext(context);
  vm.runInContext(`${source}\nglobalThis.loaded = configLoad;`, context);
  await context.loaded;
  return { document, selectors, menu, menuButton, links, layers, suite, outside, header: selectors['.header-inner'], triggerDesktopBreakpoint: () => mobileNavChange?.({ matches: false }) };
}

test('the static illustration has disabled controls and a local script explanation', async () => {
  const html = await readFile(join(root, 'index.html'), 'utf8');
  const controls = [...html.matchAll(/<button\b[^>]*\bdata-layer(?:=|-action)[^>]*>/g)].map(match => match[0]);
  assert.equal(controls.length, 4);
  assert.ok(controls.every(control => /\bdisabled(?:\s|>)/.test(control)));
  assert.ok(controls.every(control => /\btype="button"/.test(control)));
  const study = html.slice(html.indexOf('<div class="layer-study-body">'), html.indexOf('<div class="wrap"><section class="closing">'));
  assert.match(study, /<noscript><p>Layer controls need JavaScript\./);
});

test('installed illustration handlers enable the controls and keep selection and action state together', async () => {
  const f = await handlers();
  assert.ok(f.layers.every(layer => layer.disabled === false));
  const action = f.selectors['[data-layer-action]'];
  assert.equal(action.disabled, false);
  const motion = f.layers[1];
  motion.listeners.click();
  assert.equal(motion.getAttribute('aria-pressed'), 'true');
  assert.equal(f.layers.filter(layer => layer.getAttribute('aria-pressed') === 'true').length, 1);
  assert.equal(f.selectors['#inspector-property'].textContent, 'Rotation');
  assert.equal(f.selectors['#inspector-value'].textContent, '0°');
  action.listeners.click();
  assert.equal(f.selectors['#inspector-value'].textContent, '30°');
  assert.ok(f.selectors['.artboard'].classes.has('demo-motion'));
  action.listeners.click();
  assert.equal(f.selectors['#inspector-value'].textContent, '0°');
  assert.ok(!f.selectors['.artboard'].classes.has('demo-motion'));
});

test('Escape inside the open navigation returns focus to Menu', async () => {
  const f = await handlers();
  f.menuButton.listeners.click();
  f.links[0].focus();
  f.document.listeners.keydown({ key: 'Escape' });
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'false');
  assert.ok(!f.menu.classes.has('is-open'));
  assert.equal(f.document.activeElement, f.menuButton);
});

test('Escape outside the open navigation closes it without moving outside focus', async () => {
  const f = await handlers();
  f.menuButton.listeners.click();
  f.outside.focus();
  f.document.listeners.keydown({ key: 'Escape' });
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'false');
  assert.ok(!f.menu.classes.has('is-open'));
  assert.equal(f.document.activeElement, f.outside);
  assert.equal(f.menuButton.focusCalls || 0, 0);
});

test('leaving header navigation closes it while internal focus movement retains it', async () => {
  const f = await handlers();
  f.menuButton.listeners.click();
  f.header.listeners.focusout({ relatedTarget: f.links[0] });
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'true');
  f.header.listeners.focusout({ relatedTarget: f.menuButton });
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'true');
  f.outside.focus();
  f.header.listeners.focusout({ relatedTarget: f.outside });
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'false');
  assert.equal(f.document.activeElement, f.outside);
  f.menuButton.listeners.click();
  f.header.listeners.focusout({ relatedTarget: null });
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'false');
});

test('mobile navigation keeps focus on the selected section and preserves modified clicks', async () => {
  const f = await handlers();
  f.menuButton.listeners.click();
  f.links[0].focus();
  f.links[0].listeners.click({ metaKey: true });
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'true');
  assert.equal(f.document.activeElement, f.links[0]);
  f.links[0].listeners.click({});
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'false');
  assert.equal(f.document.activeElement, f.suite);
});

test('clicking outside the open mobile navigation closes it while internal clicks keep it open', async () => {
  const f = await handlers();
  f.menuButton.listeners.click();
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'true');
  f.document.listeners.click({ target: f.menu });
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'true');
  f.document.listeners.click({ target: f.outside });
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'false');
  assert.ok(!f.menu.classes.has('is-open'));
});

test('widening past the mobile breakpoint closes an open navigation menu even without focusout', async () => {
  const f = await handlers();
  f.menuButton.listeners.click();
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'true');
  assert.ok(f.menu.classes.has('is-open'));
  f.triggerDesktopBreakpoint();
  assert.equal(f.menuButton.getAttribute('aria-expanded'), 'false');
  assert.ok(!f.menu.classes.has('is-open'));
});

test('copying the SHA-256 checksum announces success and failure through the live status region', async () => {
  const button = new Element({ hidden: true, textContent: 'Copy SHA-256' });
  const status = new Element({ textContent: '' });
  const checksum = new Element({ textContent: 'a'.repeat(64) });
  const selectors = { '#copy-checksum': button, '#copy-checksum-status': status, '#release-checksum': checksum };
  const document = { documentElement: new Element(), querySelector: s => selectors[s] ?? null, querySelectorAll: () => [], addEventListener() {}, createTextNode: textContent => new Element({ textContent }), createElement: () => new Element() };
  let shouldFail = false;
  let copied = '';
  const timers = new Map();
  let nextTimer = 1;
  const context = {
    document,
    navigator: { clipboard: { writeText: async value => { if (shouldFail) throw new Error('denied'); copied = value; } } },
    contributionAmount, checkoutDestination, releaseDestination, safeDestination, AbortController,
    fetch: async () => ({ ok: true, json: async () => defaults }),
    setTimeout: fn => { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout: id => { timers.delete(id); },
  };
  vm.createContext(context);
  vm.runInContext(`${source}\nglobalThis.loaded = configLoad;`, context);
  await context.loaded;
  assert.equal(button.hidden, false);
  await button.listeners.click();
  assert.equal(copied, 'a'.repeat(64));
  assert.equal(button.textContent, 'Copied');
  assert.equal(status.textContent, 'SHA-256 checksum copied to clipboard.');
  // A failure during the reset window cancels the pending success reset timer.
  shouldFail = true;
  await button.listeners.click();
  assert.equal(button.textContent, 'Copy failed');
  assert.equal(status.textContent, 'Could not copy SHA-256 checksum.');
  for (const fn of [...timers.values()]) fn();
  assert.equal(button.textContent, 'Copy failed');
  assert.equal(status.textContent, 'Could not copy SHA-256 checksum.');
  // A subsequent success restores the reset timer cleanly.
  shouldFail = false;
  await button.listeners.click();
  assert.equal(button.textContent, 'Copied');
  for (const fn of [...timers.values()]) fn();
  assert.equal(button.textContent, 'Copy SHA-256');
  assert.equal(status.textContent, '');
});

test('editing a feedback field clears stale validation error text from the shared status region', async () => {
  const message = new Element({ value: 'hi' });
  const email = new Element({ value: '' });
  const state = new Element({ textContent: '' });
  const submit = new Element();
  const children = { '#feedback-message': message, '#feedback-email': email, '#feedback-state': state, '[type=submit]': submit };
  const form = new Element({ querySelector: s => children[s] ?? null, querySelectorAll: () => [message, email, submit] });
  const document = { documentElement: new Element(), activeElement: null, querySelector: s => s === '#feedback-form' ? form : null, querySelectorAll: () => [], addEventListener() {}, createTextNode: textContent => new Element({ textContent }), createElement: () => new Element() };
  for (const el of [form, message, email, state, submit]) el.ownerDocument = document;
  const context = { document, contributionAmount, checkoutDestination, releaseDestination, safeDestination, AbortController, fetch: async () => ({ ok: true, json: async () => defaults }), setTimeout: () => 1, clearTimeout() {} };
  vm.createContext(context);
  vm.runInContext(`${source}\nglobalThis.loaded = configLoad;`, context);
  await context.loaded;
  await form.listeners.submit({ preventDefault() {} });
  assert.equal(message.getAttribute('aria-invalid'), 'true');
  assert.ok(state.classes.has('error'));
  assert.match(state.textContent, /at least 5 characters/);
  message.value = 'Please add AV1 export';
  message.listeners.input();
  assert.equal(message.getAttribute('aria-invalid'), null);
  assert.ok(!state.classes.has('error'));
  assert.equal(state.textContent, '');
  // Invalid email sets aria-invalid on email; a subsequent message error clears stale aria-invalid on email.
  email.value = 'not-an-email';
  await form.listeners.submit({ preventDefault() {} });
  assert.equal(email.getAttribute('aria-invalid'), 'true');
  assert.equal(message.getAttribute('aria-invalid'), null);
  message.value = 'no';
  await form.listeners.submit({ preventDefault() {} });
  assert.equal(message.getAttribute('aria-invalid'), 'true');
  assert.equal(email.getAttribute('aria-invalid'), null);
});

test('submitting feedback toggles aria-busy around the network request', async () => {
  const message = new Element({ value: 'Please add AV1 export' });
  const email = new Element({ value: '' });
  const state = new Element({ textContent: '' });
  const submit = new Element();
  const children = { '#feedback-message': message, '#feedback-email': email, '#feedback-state': state, '[type=submit]': submit };
  const form = new Element({ querySelector: s => children[s] ?? null, querySelectorAll: () => [message, email, submit] });
  const document = { documentElement: new Element(), activeElement: null, querySelector: s => s === '#feedback-form' ? form : null, querySelectorAll: () => [], addEventListener() {}, createTextNode: textContent => new Element({ textContent }), createElement: () => new Element() };
  for (const el of [form, message, email, state, submit]) el.ownerDocument = document;
  let resolvePost;
  const fetch = url => url === '/api/feedback'
    ? new Promise(resolve => { resolvePost = () => resolve({ ok: true, json: async () => ({ received: true, id: 'fb_test' }) }); })
    : Promise.resolve({ ok: true, json: async () => defaults });
  const context = { document, contributionAmount, checkoutDestination, releaseDestination, safeDestination, AbortController, fetch, setTimeout: () => 1, clearTimeout() {} };
  vm.createContext(context);
  vm.runInContext(`${source}\nglobalThis.loaded = configLoad;`, context);
  await context.loaded;
  const pending = form.listeners.submit({ preventDefault() {} });
  assert.equal(submit.getAttribute('aria-busy'), 'true');
  assert.equal(form.getAttribute('aria-busy'), null, 'form must not silence its nested live status region');
  assert.equal(submit.disabled, true);
  resolvePost();
  await pending;
  assert.equal(submit.getAttribute('aria-busy'), null);
  assert.equal(submit.disabled, false);
  assert.match(state.textContent, /fb_test/);
});

async function generated(config) {
  const directory = await mkdtemp(join(tmpdir(), 'arya-site-semantics-'));
  try {
    await cp(root, directory, { recursive: true });
    await writeFile(join(directory, 'config.json'), JSON.stringify(config));
    const result = spawnSync(process.execPath, [join(directory, 'scripts/build.mjs')], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return Object.fromEntries(await Promise.all(['', 'download', 'install', 'support', 'privacy', 'project'].map(async route => [route || 'home', await readFile(join(directory, route, 'index.html'), 'utf8')])));
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('page copy, metadata and guide artwork follow release and public-source configuration independently', async () => {
  const ready = { ...defaults.release, ready: true, notarized: true, version: '0.3.0', sha256: 'a'.repeat(64), macURL: 'https://example.com/Arya.dmg', allowedHosts: ['example.com'] };
  for (const releaseReady of [false, true]) {
    for (const sourcePublic of [false, true]) {
      const config = { ...defaults, mobileRelease: null, release: releaseReady ? ready : defaults.release, publicSourceURL: sourcePublic ? 'https://github.com/example/arya' : null, externalHosts: ['github.com'] };
      const pages = await generated(config);
      assert.equal(pages.download.includes('The public installer is not ready.'), !releaseReady);
      assert.equal(pages.home.includes('data-direct-download'), releaseReady);
      assert.doesNotMatch(pages.home, /Mac app \(v(?:null|undefined)\)/);
      assert.equal(pages.support.includes('Private beta by invitation'), !releaseReady);
      assert.equal(pages.support.includes('Mac release available'), releaseReady);
      assert.equal(pages.project.includes('Public source to follow'), !sourcePublic);
      assert.equal(pages.project.includes('Public source available'), sourcePublic);
      assert.equal(pages.home.includes('Not yet. Arya is in a private beta by invitation.'), !releaseReady);
      assert.equal(pages.home.includes('Yes. Arya 0.3.0 for Mac is on the <a href="/download/">download page</a>'), releaseReady);
      // No checkout is configured. No page may quote a contribution amount.
      for (const [name, html] of Object.entries(pages)) {
        const text = html.replace(/<[^>]+>/g, ' ');
        assert.ok(!/\$\s?\d/.test(text), `${name} states a price`);
        assert.ok(!/free download|pay what you can/i.test(text), `${name} makes a pricing promise`);
      }
      assert.ok(pages.install.includes('Public hosted sign-in is deferred.'));
      assert.ok(!pages.install.includes('Public hosted sign-in remains in setup.'));
      for (const name of ['download', 'install', 'project']) {
        const description = pages[name].match(/<meta name="description" content="([^"]+)"/)[1];
        const socialDescription = pages[name].match(/<meta property="og:description" content="([^"]+)"/)[1];
        assert.equal(description, socialDescription);
        if (name === 'download') assert.equal(description.includes('planned Mac requirements'), !releaseReady);
        if (name === 'install') assert.equal(description.includes('before the public release'), !releaseReady);
        if (name === 'project') assert.equal(description.includes('the plan to publish'), !sourcePublic);
      }
    }
  }
});

test('install page emits HowTo JSON-LD only when a Mac release is ready', async () => {
  const ready = { ...defaults.release, ready: true, notarized: true, version: '0.3.0', sha256: 'a'.repeat(64), macURL: 'https://example.com/Arya.dmg', allowedHosts: ['example.com'] };
  const unreleasedPages = await generated({ ...defaults, release: defaults.release });
  const unreleasedData = JSON.parse(unreleasedPages.install.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(unreleasedData['@graph'].some(item => item['@type'] === 'HowTo'), false);
  const releasedPages = await generated({ ...defaults, release: ready });
  const releasedData = JSON.parse(releasedPages.install.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const howTo = releasedData['@graph'].find(item => item['@type'] === 'HowTo');
  assert.ok(howTo);
  assert.equal(howTo.step.length, 5);
});

test('iOS hero release line swaps to App Store version and bottom download clicks show notice in-section', async () => {
  const heroRelease = new Element({ textContent: 'Free Mac download · Version 1.4.11 · macOS 14 or later.' });
  const heroMeta = new Element({ dataset: { iosRelease: 'Free on App Store · Version 1.4.10 · iOS 17+' } });
  const inserted = [];
  const actions = new Element({ after: node => inserted.push(node) });
  const section = new Element({ querySelector: () => null });
  const bottomButton = new Element({
    href: 'https://github.com/rubix-labs-hq/arya/releases/download/v1.4.11/Arya-1.4.11.dmg',
    closest: sel => (sel === '.actions' ? actions : section),
  });
  const topNotice = new Element({ hidden: true });
  const selectors = { '#hero-release': heroRelease, '.hero-meta': heroMeta, '#download-next': topNotice };
  const docEl = new Element();
  const document = {
    documentElement: docEl,
    querySelector: s => selectors[s] ?? null,
    querySelectorAll: s => (s === '[data-direct-download]' ? [bottomButton] : []),
    addEventListener() {},
    createTextNode: textContent => new Element({ textContent }),
    createElement: tag => new Element({ tagName: tag.toUpperCase() }),
  };
  const context = {
    document,
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 },
    contributionAmount, checkoutDestination, releaseDestination, safeDestination, AbortController,
    fetch: async () => ({ ok: true, json: async () => shipped }),
    setTimeout: () => 1, clearTimeout() {},
  };
  vm.createContext(context);
  vm.runInContext(`${source}\nglobalThis.loaded = configLoad;`, context);
  await context.loaded;
  assert.equal(docEl.dataset.visitorPlatform, 'ios');
  assert.equal(heroRelease.textContent, `Free on App Store · Version ${shipped.mobileRelease.version} · iOS 17+`);
  bottomButton.listeners.click();
  assert.equal(topNotice.hidden, true, 'off-screen top notice is not used when clicking a lower section button');
  assert.equal(inserted.length, 1, 'a local .download-next notice is inserted beside the clicked actions');
  assert.equal(inserted[0].className, 'download-next');
  assert.match(inserted[0].textContent, /Download started\./);
});
