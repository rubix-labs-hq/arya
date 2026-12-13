import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { mobileReleaseDestination, appStoreCampaignURL } from '../assets/config.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const shipped = JSON.parse(await readFile(join(root, 'config.json'), 'utf8'));
const pending = { ...shipped, mobileRelease: { ...shipped.mobileRelease, ready: false, appStoreURL: null } };

const validLiveConfig = {
  ...shipped,
  mobileRelease: {
    ready: true,
    version: '1.0.5',
    build: '1',
    appStoreURL: 'https://apps.apple.com/app/id6826357116',
    appId: '6826357116',
    allowedHosts: ['apps.apple.com']
  }
};

async function buildFixture(config) {
  const directory = await mkdtemp(join(tmpdir(), 'arya-site-mobile-'));
  try {
    await cp(root, directory, { recursive: true });
    await writeFile(join(directory, 'config.json'), JSON.stringify(config));
    const result = spawnSync(process.execPath, [join(directory, 'scripts/build.mjs')], { encoding: 'utf8' });
    const pages = result.status === 0
      ? Object.fromEntries(await Promise.all(['', 'download', 'install', 'support', 'privacy', 'project'].map(async route => [route || 'home', await readFile(join(directory, route, 'index.html'), 'utf8')])))
      : null;
    return { result, pages };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('mobile release destination helper enforces literal ready boolean, non-empty version, and verified App Store URL', () => {
  const live = validLiveConfig.mobileRelease;
  assert.equal(mobileReleaseDestination(validLiveConfig), 'https://apps.apple.com/app/id6826357116');

  // Literal ready boolean required
  for (const value of ['true', 'false', 1, 0, {}, [], null, undefined]) {
    assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, ready: value } }), null);
  }

  // Version required as non-empty string
  for (const version of ['', '   ', null, undefined, 1.0, {}]) {
    assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, version } }), null);
  }

  // Permitted ordinary official App Store destination paths for verified app 6826357116
  for (const url of [
    'https://apps.apple.com/app/id6826357116',
    'https://apps.apple.com/app/id6826357116/',
    'https://apps.apple.com/us/app/name/id6826357116',
    'https://apps.apple.com/app/arya/id6826357116',
    'https://apps.apple.com/us/app/arya/id6826357116'
  ]) {
    assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, appStoreURL: url } }), new URL(url).href);
  }

  // Rejection of non-default ports
  for (const port of [':8443', ':8080', ':3000', ':80']) {
    assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, appStoreURL: `https://apps.apple.com${port}/app/id6826357116` } }), null);
  }

  // Rejection of missing app paths or malformed paths
  for (const url of [
    'https://apps.apple.com/id6826357116',
    'https://apps.apple.com/store/id6826357116',
    'https://apps.apple.com/app/extra/extra/id6826357116',
    'https://apps.apple.com/123/app/id6826357116',
    'https://apps.apple.com/app/id1234567890',
    'https://apps.apple.com/app/id68263571160',
    'https://apps.apple.com/app/id6826357116abc',
    'https://apps.apple.com/app/id',
    'https://apps.apple.com/app/',
    'https://apps.apple.com/'
  ]) {
    assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, appStoreURL: url } }), null);
  }

  // Rejection of foreign hosts, evil subdomains, and unallowlisted hosts
  for (const url of [
    'https://example.com/app/id6826357116',
    'https://google.com/app/id6826357116',
    'https://apps.apple.com.attacker.com/app/id6826357116',
    'https://phishing-apple.com/app/id6826357116'
  ]) {
    assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, appStoreURL: url } }), null);
    assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, appStoreURL: url, allowedHosts: ['example.com', 'google.com', 'apps.apple.com.attacker.com', 'phishing-apple.com'] } }), null);
  }
  assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, allowedHosts: ['github.com'] } }), null);
  assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, allowedHosts: [] } }), null);
  assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, allowedHosts: null } }), null);

  // Rejection of non-matching appId config
  assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, appId: '1234567890' } }), null);

  // Rejection of credentials and non-HTTPS schemes
  assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, appStoreURL: 'https://user:pass@apps.apple.com/app/id6826357116' } }), null);
  assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, appStoreURL: 'http://apps.apple.com/app/id6826357116' } }), null);

  // The shipped config links the storefront-neutral public listing; pending config has no destination link
  assert.equal(mobileReleaseDestination(shipped), 'https://apps.apple.com/app/arya-video-editor/id6826357116');
  assert.equal(mobileReleaseDestination(pending), null);
  assert.equal(mobileReleaseDestination({ mobileRelease: { ...live, ready: false } }), null);
});

test('pending mobile release renders plain review status and provides no active download link', async () => {
  const { result, pages } = await buildFixture(pending);
  assert.equal(result.status, 0, result.stderr);

  const download = pages.download;
  assert.ok(download.includes(`Version ${pending.mobileRelease.version} (build ${pending.mobileRelease.build}) is waiting for App Review. It will be free to download once approved.`));
  assert.ok(download.includes('waiting for App Review'));

  // Pending config must have no active App Store link
  assert.ok(!download.includes('https://apps.apple.com'));
  assert.ok(!download.includes('Download on the App Store'));
  assert.ok(download.includes('<div id="mobile-action"></div>'));

  // Plain user-facing copy without internal release mechanism identifiers
  assert.ok(!download.includes('WAITING_FOR_REVIEW'));
  assert.ok(!download.includes('AFTER_APPROVAL'));

  // /project/ page preserves pending roadmap state
  assert.ok(pages.project.includes('Shared project format is in testing on devices. Public iPhone and iPad builds are coming later.'));
  assert.ok(pages.project.includes('iPhone and iPad coming later'));
  assert.ok(pages.home.includes('iPhone and iPad builds are coming later.'));

  // Mac release config and links remain intact
  assert.ok(download.includes('Download Arya for Mac'));
  assert.ok(download.includes(`Version ${shipped.release.version}`));
});

test('validated live mobile release enables the conditional App Store CTA and updates /project/', async () => {
  const { result, pages } = await buildFixture(validLiveConfig);
  assert.equal(result.status, 0, result.stderr);

  assert.ok(pages.home.includes('Download on the App Store'));
  assert.ok(!pages.home.includes('iPhone and iPad builds are coming later.'));
  const download = pages.download;
  assert.match(download, /App Store<\/h2><\/div>\s*<p class="edition-meta">iPhone and iPad · Version 1\.0\.5<\/p>\s*<p>Free to edit and export/);
  assert.ok(download.includes('<div id="mobile-action"><a class="button secondary" href="https://apps.apple.com/app/id6826357116?ct=site-download">Download on the App Store</a></div>'));
  assert.ok(!download.includes('is waiting for App Review'));
  // Each App Store button carries its own campaign token; no provider token is set yet.
  for (const token of ['site-home-hero', 'site-home-platforms', 'site-home-closing']) {
    assert.ok(pages.home.includes(`href="https://apps.apple.com/app/id6826357116?ct=${token}"`), token);
  }
  assert.doesNotMatch(pages.home + download, /[?&]pt=/);
  // The Smart App Banner keeps the plain app ID.
  assert.ok(download.includes('<meta name="apple-itunes-app" content="app-id=6826357116">'));

  // /project/ iPhone and iPad row reflects availability and does not claim builds are coming later
  assert.ok(pages.project.includes('Arya 1.0.5 is available on the App Store as a free download.'));
  assert.ok(!pages.project.includes('Public iPhone and iPad builds are coming later.'));
  assert.ok(pages.project.includes('iPhone and iPad on the App Store'));
  assert.ok(!pages.project.includes('iPhone and iPad coming later'));
  assert.ok(pages.home.includes('Arya 1.0.5 is also available on the App Store for iPhone and iPad.'));
  assert.ok(!pages.home.includes('iPhone and iPad builds are coming later'));

  // Mac release still preserved
  assert.ok(download.includes('Download Arya for Mac'));
});

test('an unversioned App Store configuration does not invent a release or offer a download', async () => {
  const { result, pages } = await buildFixture({ ...pending, mobileRelease: { ...pending.mobileRelease, version: null } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(pages.download, /Public downloads are coming later\./);
  assert.doesNotMatch(pages.download, /waiting for App Review|Download on the App Store/);
});

test('invalid mobile release readiness or malformed App Store URL fails build closed', async () => {
  // ready is true, but URL is invalid or malformed
  for (const badURL of [
    null,
    'https://example.com/app/id6826357116',
    'https://apps.apple.com/id6826357116',
    'https://apps.apple.com/app/id12345',
    'https://apps.apple.com/app/id68263571160',
    'https://apps.apple.com:8443/app/id6826357116',
    'http://apps.apple.com/app/id6826357116'
  ]) {
    const config = {
      ...shipped,
      mobileRelease: {
        ...validLiveConfig.mobileRelease,
        ready: true,
        appStoreURL: badURL
      }
    };
    const { result } = await buildFixture(config);
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes('A ready mobile release requires'));
  }
});

test('App Store campaign links add ct (and pt/mt when providerToken is set) and reject unsafe tokens', () => {
  const base = 'https://apps.apple.com/us/app/arya-video-editor/id6826357116';
  assert.equal(appStoreCampaignURL(base, 'site-home-hero'), `${base}?ct=site-home-hero`);
  assert.equal(appStoreCampaignURL(`${base}?ct=old`, 'site-download'), `${base}?ct=site-download`);
  assert.equal(appStoreCampaignURL(base, 'site-download', '127784283'), `${base}?pt=127784283&ct=site-download&mt=8`);
  assert.equal(appStoreCampaignURL(null, 'site-download'), null);
  for (const bad of ['', 'Site', 'a&pt=1', 'x'.repeat(41)]) assert.throws(() => appStoreCampaignURL(base, bad));
  for (const badPt of ['abc', '123&x=1', '1'.repeat(17)]) assert.throws(() => appStoreCampaignURL(base, 'site-download', badPt));
});
