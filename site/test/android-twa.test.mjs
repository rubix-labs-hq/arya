import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { contributionAmount, checkoutDestination, releaseDestination, safeDestination } from '../assets/config.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const config = JSON.parse(await readFile(join(root, 'config.json'), 'utf8'));
const siteScript = (await readFile(join(root, 'assets/site.mjs'), 'utf8')).replace(/^import[^\n]+\n/, '');

class Node {
  constructor(tag, attrs = {}, text = '') {
    this.tagName = tag ? tag.toUpperCase() : '#TEXT';
    this.attributes = { ...attrs };
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.dataset = {};
    this.disabled = 'disabled' in attrs;
    this.value = attrs.value ?? '';
    this._text = text;
    this.classes = new Set(String(attrs.class || '').split(/\s+/).filter(Boolean));
    this.classList = {
      add: (...names) => names.forEach(n => this.classes.add(n)),
      remove: (...names) => names.forEach(n => this.classes.delete(n)),
      contains: name => this.classes.has(name),
      toggle: (name, on) => (on ? this.classes.add(name) : this.classes.delete(name)),
    };
  }
  get id() { return this.attributes.id || ''; }
  set id(v) { this.attributes.id = v; }
  get className() { return [...this.classes].join(' '); }
  set className(v) { this.classes = new Set(String(v).split(/\s+/).filter(Boolean)); this.attributes.class = v; }
  get href() { return this.attributes.href || ''; }
  set href(v) { this.attributes.href = v; }
  get textContent() { return this.children.length ? this.children.map(c => c.textContent).join('') : this._text; }
  set textContent(v) { this.children = []; this._text = String(v); }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children.filter(c => c.tagName !== '#TEXT');
    const idx = siblings.indexOf(this);
    return idx >= 0 ? (siblings[idx + 1] ?? null) : null;
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    for (const child of [...this.children]) child.parentNode = null;
    this.children = [];
    this._text = '';
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  getAttribute(name) { return name === 'class' ? this.className : (this.attributes[name] ?? null); }
  setAttribute(name, value) {
    if (name === 'class') this.className = value;
    else this.attributes[name] = String(value);
  }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  contains(other) { return other === this || this.children.some(c => c.contains(other)); }
  focus() {}
  matchesSimple(sel) {
    if (this.tagName === '#TEXT') return false;
    let rest = sel.trim();
    const tagMatch = rest.match(/^([a-z0-9]+)/i);
    if (tagMatch) {
      if (this.tagName !== tagMatch[1].toUpperCase()) return false;
      rest = rest.slice(tagMatch[1].length);
    }
    for (const m of rest.matchAll(/#([A-Za-z0-9_-]+)/g)) {
      if (this.id !== m[1]) return false;
    }
    for (const m of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
      if (!this.classes.has(m[1])) return false;
    }
    for (const m of rest.matchAll(/\[([A-Za-z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)) {
      const attr = m[1], expected = m[2] ?? m[3] ?? m[4];
      const actual = this.getAttribute(attr);
      if (actual === null) return false;
      if (expected !== undefined && actual !== expected) return false;
    }
    return true;
  }
  matches(selector) {
    return selector.split(',').some(branch => {
      const parts = branch.trim().split(/\s+/);
      if (!this.matchesSimple(parts.at(-1))) return false;
      let cursor = this.parentNode;
      for (let i = parts.length - 2; i >= 0; i--) {
        while (cursor && !cursor.matchesSimple(parts[i])) cursor = cursor.parentNode;
        if (!cursor) return false;
        cursor = cursor.parentNode;
      }
      return true;
    });
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = node => {
      for (const child of node.children) {
        if (child.tagName !== '#TEXT') {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

function parseHTML(html) {
  const docRoot = new Node('html');
  const voidTags = new Set(['meta', 'link', 'img', 'input', 'br', 'hr', 'source']);
  const stack = [docRoot];
  const tokenRe = /<script\b[^>]*>[\s\S]*?<\/script>|<noscript\b[^>]*>[\s\S]*?<\/noscript>|<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>|([^<]+)/g;
  for (const match of html.matchAll(tokenRe)) {
    const [full, tag, rawAttrs, text] = match;
    if (full.startsWith('<script') || full.startsWith('<noscript')) continue;
    if (text !== undefined) {
      if (text) stack.at(-1).append(new Node(null, {}, text));
      continue;
    }
    const lower = tag.toLowerCase();
    if (full.startsWith('</')) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === lower.toUpperCase()) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    if (lower === 'html') continue;
    const attrs = {};
    for (const a of rawAttrs.matchAll(/([a-zA-Z0-9_-]+)(?:="([^"]*)"|='([^']*)')?/g)) {
      attrs[a[1]] = a[2] ?? a[3] ?? '';
    }
    const el = new Node(lower, attrs);
    stack.at(-1).append(el);
    if (!voidTags.has(lower) && !rawAttrs.trim().endsWith('/')) stack.push(el);
  }
  return docRoot;
}

async function runPageInVM(route, search = '') {
  const html = await readFile(join(root, route, 'index.html'), 'utf8');
  const docRoot = parseHTML(html);
  const fetchCalls = [];
  const document = {
    documentElement: docRoot,
    activeElement: null,
    listeners: {},
    querySelector: sel => docRoot.querySelector(sel),
    querySelectorAll: sel => docRoot.querySelectorAll(sel),
    getElementById: id => docRoot.querySelector(`#${id}`),
    addEventListener(type, fn) { this.listeners[type] = fn; },
    createElement: tag => new Node(tag),
    createTextNode: text => new Node(null, {}, text),
  };
  const window = { matchMedia: () => ({ matches: false, addEventListener() {} }) };
  const location = { pathname: `/${route}/`, search };
  const context = {
    window,
    document,
    location,
    contributionAmount,
    checkoutDestination,
    releaseDestination,
    safeDestination,
    AbortController,
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      if (url === '/api/feedback') return { ok: true, json: async () => ({ received: true, id: 'fb_test1' }) };
      return { ok: true, json: async () => config };
    },
    setTimeout: () => 1,
    clearTimeout() {},
  };
  vm.createContext(context);
  vm.runInContext(`${siteScript}\nglobalThis.loaded = configLoad;`, context);
  await context.loaded;
  return { docRoot, document, fetchCalls };
}

test('navBootstrap sets data-app="android" from query, referrer or sessionStorage and sets visitorPlatform before first paint', async () => {
  const helpHtml = await readFile(join(root, 'help/index.html'), 'utf8');
  const bootstrapMatch = helpHtml.match(/<script>(document\.documentElement\.classList\.add\('has-navigation'\)[\s\S]*?)<\/script>/);
  assert.ok(bootstrapMatch, 'help page must carry the navBootstrap script');
  const runBootstrap = ({ search = '', referrer = '', userAgent = '', platform = '', maxTouchPoints = 0, storage = {} } = {}) => {
    const docEl = { classList: { add() {}, remove() {} }, dataset: {} };
    const sessionStorage = {
      getItem: k => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
    };
    const ctx = {
      document: { documentElement: docEl, referrer },
      location: { search },
      ...(userAgent || platform ? { navigator: { userAgent, platform, maxTouchPoints } } : {}),
      sessionStorage,
      addEventListener() {},
    };
    vm.createContext(ctx);
    vm.runInContext(bootstrapMatch[1], ctx);
    return { dataset: docEl.dataset, storage };
  };
  assert.equal(runBootstrap({ search: '?app=android' }).dataset.app, 'android');
  assert.equal(runBootstrap({ search: '?foo=1&app=android' }).dataset.app, 'android');
  const fromRef = runBootstrap({ referrer: 'android-app://app.editwitharya/' });
  assert.equal(fromRef.dataset.app, 'android');
  assert.equal(fromRef.storage.arya_app, 'android');
  assert.equal(runBootstrap({ storage: { arya_app: 'android' } }).dataset.app, 'android');
  assert.equal(runBootstrap({}).dataset.app, undefined);
  assert.equal(runBootstrap({ search: '?app=ios' }).dataset.app, undefined);
  assert.equal(runBootstrap({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }).dataset.visitorPlatform, 'ios');
  assert.equal(runBootstrap({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 }).dataset.visitorPlatform, 'ios');
  assert.equal(runBootstrap({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 }).dataset.visitorPlatform, 'mac');
  assert.equal(runBootstrap({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)', platform: 'Linux armv8l' }).dataset.visitorPlatform, 'other');
});

test('site.css hides cross-platform store, Mac download, install and tip surfaces under html[data-app=android]', async () => {
  const css = await readFile(join(root, 'assets/site.css'), 'utf8');
  for (const selector of [
    'html[data-app=android] .header-download',
    'html[data-app=android] .site-footer .footer-grid',
    'html[data-app=android] a[href*="apps.apple.com"]',
    'html[data-app=android] a[href*="/download/"]',
    'html[data-app=android] a[href*="/install/"]',
    'html[data-app=android] a[href*="/support/"]',
    'html[data-app=android] a[href$=".dmg"]',
  ]) {
    assert.ok(css.includes(selector), `missing CSS guard ${selector}`);
  }
});

test('/help/?app=android exposes zero App Store, Mac download, /download/, /install/, or tip links and keeps Android feedback working', async () => {
  const { docRoot, fetchCalls } = await runPageInVM('help', '?app=android');
  assert.equal(docRoot.dataset.app, 'android');

  const hrefs = docRoot.querySelectorAll('a[href]').map(a => a.getAttribute('href'));
  assert.ok(hrefs.length > 0, 'help page retains Android-safe navigation and contact links');
  for (const href of hrefs) {
    assert.doesNotMatch(href, /apps\.apple\.com|\.dmg|\/download\/|\/install\/|\/support\/|\/mac\/|\/ios\/|buy\.stripe\.com|github\.com/i, `forbidden Android TWA link: ${href}`);
    if (href.startsWith('/')) {
      assert.match(href, /^\/(?:editor|help|privacy|terms)\/\?app=android(?:#.*)?$/, `internal Android link must propagate ?app=android: ${href}`);
    }
  }
  assert.ok(hrefs.includes('/editor/?app=android'), 'header provides a way back to the Android editor');
  assert.ok(hrefs.includes('/privacy/?app=android'), 'Privacy policy link propagates ?app=android');
  assert.ok(hrefs.includes('/terms/?app=android'), 'Terms of use link propagates ?app=android');
  assert.ok(hrefs.includes('mailto:support@editwitharya.app'), 'direct support email is available');
  assert.equal(docRoot.querySelector('#purchases'), null, 'Apple App Store purchases section is removed in Android TWA mode');
  assert.doesNotMatch(docRoot.textContent, /Arya 1\.4\.\d+ for Mac/);

  const platform = docRoot.querySelector('#feedback-platform');
  assert.equal(platform.value, 'android');
  const exportOption = docRoot.querySelector('#feedback-category option[value="export"]');
  assert.equal(exportOption.textContent, 'Export');

  const form = docRoot.querySelector('#feedback-form');
  const message = docRoot.querySelector('#feedback-message');
  message.value = 'Android TWA feedback submission works cleanly.';
  await form.listeners.submit({ preventDefault() {} });
  const feedbackCall = fetchCalls.find(call => call.url === '/api/feedback');
  assert.ok(feedbackCall, 'feedback form submits to /api/feedback');
  assert.equal(JSON.parse(feedbackCall.init.body).platform, 'android');
});

test('/privacy/?app=android and /download/?app=android stay completely free of App Store, Mac download and tip links', async () => {
  for (const route of ['privacy', 'terms', 'download']) {
    const { docRoot } = await runPageInVM(route, '?app=android');
    assert.equal(docRoot.dataset.app, 'android');
    const hrefs = docRoot.querySelectorAll('a[href]').map(a => a.getAttribute('href'));
    for (const href of hrefs) {
      assert.doesNotMatch(href, /apps\.apple\.com|\.dmg|\/download\/|\/install\/|\/support\/|\/mac\/|\/ios\/|buy\.stripe\.com|github\.com/i, `${route} leaked forbidden link: ${href}`);
    }
  }
});

test('normal web pages without ?app=android retain independent Mac and iOS releases', async () => {
  const { docRoot, fetchCalls } = await runPageInVM('help', '');
  assert.equal(docRoot.dataset.app, undefined);
  assert.equal(fetchCalls.length, 0, '/help/ does not unnecessarily fetch /config.json');
  const { fetchCalls: privacyFetches } = await runPageInVM('privacy', '');
  assert.equal(privacyFetches.length, 0, '/privacy/ does not unnecessarily fetch /config.json');
  const { fetchCalls: termsFetches } = await runPageInVM('terms', '');
  assert.equal(termsFetches.length, 0, '/terms/ does not unnecessarily fetch /config.json');
  const hrefs = docRoot.querySelectorAll('a[href]').map(a => a.getAttribute('href'));
  assert.ok(hrefs.includes('/download/'), 'normal /help/ keeps Downloads link');
  assert.ok(hrefs.includes('/install/'), 'normal /help/ keeps Install link');
  assert.ok(hrefs.includes('https://github.com/rubix-labs-hq/arya/issues'), 'normal /help/ keeps GitHub issues link');
  assert.ok(hrefs.includes('mailto:support@editwitharya.app'), 'normal /help/ includes direct support email');

  const downloadHtml = await readFile(join(root, 'download/index.html'), 'utf8');
  const iosHtml = await readFile(join(root, 'ios/index.html'), 'utf8');
  const macHtml = await readFile(join(root, 'mac/index.html'), 'utf8');
  const mac = config.release, mobile = config.mobileRelease, macStore = config.macAppStoreRelease;
  assert.equal(downloadHtml.match(/id="release-state"[^>]*>Version ([^<]+)</)?.[1], mac.version);
  const expectedAppStoreLabel = macStore?.pro === true && macStore?.version === mobile.version
    ? `iPhone, iPad and Mac · Version ${mobile.version}`
    : `iPhone and iPad · Version ${mobile.version}`;
  assert.ok(downloadHtml.includes(expectedAppStoreLabel));
  assert.ok(iosHtml.includes(mobile.version));
  assert.ok(macHtml.includes(mac.version));
  for (const page of [downloadHtml, macHtml]) assert.ok(page.includes(`href="${mac.macURL}"`));
});
