// Vercel Web Analytics: which clicks become funnel events, where the collector loads, and that the
// marketing CSP stays same-origin.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile, mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { funnelEvent } from '../assets/insights.mjs';
import { preparePublicOutput } from '../scripts/prepare-public.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const config = JSON.parse(await readFile(join(root, 'config.json'), 'utf8'));
const pages = JSON.parse(await readFile(join(root, 'public-files.json'), 'utf8')).filter(name => name.endsWith('.html'));

test('funnel clicks are classified from the link address', () => {
  assert.deepEqual(funnelEvent(config.release.macURL, '/download/'), { name: 'Mac DMG download', data: { page: '/download/' } });
  assert.deepEqual(funnelEvent(config.release.macURL, '/', 'site-home-hero'), { name: 'Mac DMG download', data: { page: '/', placement: 'site-home-hero' } });
  assert.deepEqual(funnelEvent('https://apps.apple.com/us/app/arya-video-editor/id6826357116?pt=127784283&ct=site-home-hero&mt=8', '/'), { name: 'App Store click', data: { page: '/', placement: 'site-home-hero' } });
  assert.deepEqual(funnelEvent('https://apps.apple.com/us/app/arya-video-editor/id6826357116', '/'), { name: 'App Store click', data: { page: '/', placement: 'unlabeled' } });
  assert.deepEqual(funnelEvent('/editor/', '/'), { name: 'Web editor open', data: { page: '/' } });
  assert.deepEqual(funnelEvent('/editor/', '/', 'site-home-hero'), { name: 'Web editor open', data: { page: '/', placement: 'site-home-hero' } });
  assert.deepEqual(funnelEvent('https://editwitharya.app/editor/', '/mac/'), { name: 'Web editor open', data: { page: '/mac/' } });
  for (const other of ['/download/', '/download/#mac', 'https://github.com/rubix-labs-hq/arya/releases', 'https://github.com/rubix-labs-hq/arya', 'https://buy.stripe.com/x', 'mailto:support@editwitharya.app', '#main', 'http://[bad']) {
    assert.equal(funnelEvent(other, '/'), null, other);
  }
});

test('the event queue and listeners never block or change a click', async () => {
  const listeners = {};
  const sent = [];
  const document = { addEventListener: (type, handler, options) => { listeners[type] = { handler, options }; }, getSelection: () => '' };
  const context = vm.createContext({ window: {}, document, location: { pathname: '/download/' }, URL });
  context.window = context;
  const source = (await readFile(join(root, 'assets/insights.mjs'), 'utf8')).replace(/^export /gm, '');
  vm.runInContext(source, context);
  assert.equal(typeof context.va, 'function');
  context.va = (...args) => sent.push(args);
  assert.equal(listeners.click.options.passive, true);
  const anchor = { getAttribute: name => name === 'href' ? config.release.macURL : name === 'data-placement' ? 'site-download' : null };
  let prevented = false;
  listeners.click.handler({ target: { closest: () => anchor }, preventDefault: () => { prevented = true; } });
  listeners.click.handler({ target: { closest: () => null } });
  listeners.copy.handler({ target: { closest: () => ({ textContent: 'brew install --cask rubix-labs-hq/tap/arya', getAttribute: name => name === 'data-placement' ? 'site-download' : null }) } });
  assert.equal(prevented, false);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [['event', { name: 'Mac DMG download', data: { page: '/download/', placement: 'site-download' } }], ['event', { name: 'Homebrew copy', data: { page: '/download/', placement: 'site-download' } }]]);
  context.va = () => { throw new Error('collector failed'); };
  assert.doesNotThrow(() => listeners.click.handler({ target: { closest: () => anchor } }));
});

test('every marketing page loads the queue before the same-origin collector', async () => {
  for (const name of pages) {
    const html = await readFile(join(root, name), 'utf8');
    const queue = html.search(/<script type="module" src="\/assets\/insights\.mjs\?v=[a-f0-9]{12}"><\/script>/);
    const collector = html.indexOf('<script defer src="/_vercel/insights/script.js"></script>');
    assert.ok(queue > 0 && collector > queue, name);
    assert.ok(!/<script[^>]+src="https?:/.test(html), `${name} loads a third-party script`);
  }
  const editor = await readFile(join(root, '../editor/web/browser-local.html'), 'utf8');
  assert.ok(!editor.includes('_vercel/insights'), 'the editor must not load analytics');
});

test('the deploy keeps a same-origin CSP and refuses the collector anywhere but marketing pages', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'arya-analytics-package-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = join(dir, 'repo');
  const put = async (name, value) => { const path = join(repo, name); await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, value); };
  await put('LICENSE', 'MIT'); await put('THIRD_PARTY_NOTICES.md', 'notices');
  await put('site/public-files.json', JSON.stringify(['index.html']));
  await put('site/index.html', '<script defer src="/_vercel/insights/script.js"></script>');
  await put('editor/browser-public-files.json', JSON.stringify([{ source: 'web/browser-local.html', target: 'editor/index.html' }, { source: 'web/browser-local/bootstrap.js', target: 'editor/browser-local/bootstrap.js' }]));
  await put('editor/web/browser-local.html', '<script type="module" src="./browser-local/bootstrap.js"></script>');
  await put('editor/web/browser-local/bootstrap.js', 'export {}');
  await preparePublicOutput({ repoRoot: repo, outputRoot: join(dir, 'output') });
  const routes = JSON.parse(await readFile(join(dir, 'output/.vercel/output/config.json'), 'utf8')).routes;
  const csp = routes[1].headers['Content-Security-Policy'];
  assert.match(csp, /script-src 'self'/); assert.match(csp, /connect-src 'self';/);
  assert.doesNotMatch(csp, /https?:/);
  await put('editor/web/browser-local.html', '<script type="module" src="./browser-local/bootstrap.js"></script><script defer src="/_vercel/insights/script.js"></script>');
  await assert.rejects(preparePublicOutput({ repoRoot: repo, outputRoot: join(dir, 'output-2') }), /Unmapped asset/);
});
