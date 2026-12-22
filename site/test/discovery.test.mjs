import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { structuredMetadata, writeDiscoveryFiles, pageLastModified } from '../scripts/discovery.mjs';
import { homeFaqEntries } from '../scripts/product-home.mjs';

const root = new URL('../', import.meta.url);
const config = JSON.parse(await readFile(new URL('config.json', root), 'utf8'));

test('llms.txt sends contact questions to Help, not to the tips page', async () => {
  for (const name of ['llms.txt', 'llms-full.txt']) {
    const text = await readFile(new URL(name, root), 'utf8');
    const support = text.split('\n').filter(line => line.includes('/support/'));
    assert.ok(support.length > 0, name);
    for (const line of support) assert.doesNotMatch(line, /contact/i, `${name}: ${line}`);
    assert.match(text, /\/help\/.*issue reporting/, name);
  }
});

test('generated share metadata and structured data identify the canonical page', async () => {
  const image = await readFile(new URL('assets/brand/link-preview.png', root));
  assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const dimensions = [image.readUInt32BE(16), image.readUInt32BE(20)];
  assert.deepEqual(dimensions, [1200, 630]);
  const sitemap = await readFile(new URL('sitemap.xml', root), 'utf8');
  const robots = await readFile(new URL('robots.txt', root), 'utf8');
  assert.ok(robots.includes(`Sitemap: ${config.siteURL}/sitemap.xml`));
  for (const route of ['', 'download/', 'install/', 'support/', 'privacy/', 'terms/', 'project/', 'help/', 'mac/', 'ios/', 'ai-editor/', 'compare/', 'shorts/', 'figma/']) {
    const html = await readFile(new URL(`${route}index.html`, root), 'utf8');
    const canonical = new URL(route, config.siteURL + '/').href;
    assert.ok(html.includes(`rel="canonical" href="${canonical}"`));
    assert.ok(html.includes(`property="og:url" content="${canonical}"`));
    assert.ok(sitemap.includes(`<loc>${canonical}</loc><lastmod>${pageLastModified[route.replace(/\/$/, '')]}</lastmod>`));
    assert.match(html, /name="twitter:image" content="https:\/\/editwitharya.app\/assets\/brand\/link-preview\.png"/);
    assert.match(html, /property="og:image:width" content="1200"/);
    assert.match(html, /property="og:image:height" content="630"/);
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    assert.equal(data['@context'], 'https://schema.org');
    const page = data['@graph'].find(item => item['@type'] === 'WebPage');
    const apps = data['@graph'].filter(item => item['@type'] === 'SoftwareApplication');
    assert.equal(page.url, canonical);
    assert.equal(page.primaryImageOfPage.url, `${config.siteURL}/assets/brand/link-preview.png`);
    assert.equal(page.primaryImageOfPage.contentUrl, `${config.siteURL}/assets/brand/link-preview.png`);
    assert.deepEqual([page.primaryImageOfPage.width, page.primaryImageOfPage.height], dimensions);
    const org = data['@graph'].find(item => item['@type'] === 'Organization');
    assert.equal(org.logo.url, `${config.siteURL}/assets/brand/icon.png`);
    assert.equal(org.logo.contentUrl, `${config.siteURL}/assets/brand/icon.png`);
    assert.deepEqual([org.logo.width, org.logo.height], [1024, 1024]);
    assert.deepEqual(org.contactPoint, { '@type': 'ContactPoint', contactType: 'technical support', url: `${config.siteURL}/help/` });
    assert.deepEqual(org.sameAs, [config.publicSourceURL]);
    const website = data['@graph'].find(item => item['@type'] === 'WebSite');
    assert.equal(website.inLanguage, 'en');
    if (route === 'privacy/') assert.equal(page.dateModified, '2026-12-21');
    if (route === 'terms/') assert.equal(page.dateModified, '2026-12-12');
    if (route === '' || route === 'download/') {
      assert.equal(apps.length, 3);
      assert.deepEqual(page.mainEntity, apps.map(app => ({ '@id': app['@id'] })));
      assert.deepEqual(apps.map(app => app.offers.url),
        [`${config.siteURL}/download/#mac`, config.mobileRelease.appStoreURL, `${config.siteURL}/editor/`]);
      assert.equal(apps[0].downloadUrl, config.release.macURL);
      assert.equal(apps[0].fileSize, config.release.size);
      assert.equal(apps[0].processorRequirements, config.release.architectures);
      assert.equal(apps[0].installUrl, `${config.siteURL}/install/`);
      assert.equal(apps[0].releaseNotes, `${config.publicSourceURL}/releases/tag/v${config.release.version}`);
      assert.equal(apps[0].sameAs, undefined, 'sameAs is omitted while direct Mac and Mac App Store versions diverge');
      assert.equal(apps[0].screenshot, `${config.siteURL}/assets/product/native-mac-motion-inspector.webp`);
      assert.match(apps[0].description, /Native macOS/);
      assert.equal(apps[1].downloadUrl, config.mobileRelease.appStoreURL);
      assert.equal(apps[1].screenshot, `${config.siteURL}/assets/product/native-iphone-edit-ask-arya.webp`);
      assert.match(apps[1].description, /1080p.*Arya Pro/);
      assert.equal(apps[2].screenshot, `${config.siteURL}/assets/product/edit-workspace.webp`);
      assert.match(apps[2].description, /five minutes.*No AI assistant/);
      for (const app of apps) {
        assert.equal(app.applicationSubCategory, 'Video Editing Software');
        assert.equal(app.offers.availability, 'https://schema.org/InStock');
        assert.equal(app.softwareHelp, `${config.siteURL}/help/`);
        assert.equal(app.license, 'https://opensource.org/licenses/MIT');
        assert.ok(Array.isArray(app.featureList) && app.featureList.length >= 3, `${app.name} featureList`);
      }
    } else if (route === 'mac/') {
      assert.equal(apps.length, 1);
      assert.equal(apps[0]['@id'], `${config.siteURL}/#mac`);
      assert.equal(apps[0].softwareVersion, config.release.version);
      assert.equal(apps[0].downloadUrl, config.release.macURL);
      assert.equal(apps[0].sameAs, undefined);
      assert.ok(Array.isArray(apps[0].featureList) && apps[0].featureList.length >= 5);
      assert.deepEqual(page.mainEntity, [{ '@id': `${config.siteURL}/#mac` }]);
    } else if (route === 'ios/') {
      assert.equal(apps.length, 1);
      assert.equal(apps[0]['@id'], `${config.siteURL}/#ios`);
      assert.equal(apps[0].softwareVersion, config.mobileRelease.version);
      assert.equal(apps[0].downloadUrl, config.mobileRelease.appStoreURL);
      assert.ok(Array.isArray(apps[0].featureList) && apps[0].featureList.length >= 5);
      assert.deepEqual(page.mainEntity, [{ '@id': `${config.siteURL}/#ios` }]);
    } else {
      assert.equal(apps.length, 0);
      assert.equal(page.mainEntity, undefined);
    }
    const faqs = data['@graph'].filter(item => item['@type'] === 'FAQPage');
    if (['', 'install/', 'mac/', 'ios/', 'ai-editor/', 'compare/', 'shorts/', 'figma/'].includes(route)) {
      assert.equal(faqs.length, 1, route);
      assert.equal(faqs[0]['@id'], `${canonical}#faq`);
      assert.deepEqual(faqs[0].isPartOf, { '@id': canonical });
      const visibleQuestions = [...html.matchAll(/<div class="faq-list">([\s\S]*?)<\/div>/g)]
        .flatMap(m => [...m[1].matchAll(/<summary>([^<]+)<\/summary>/g)].map(q => q[1]));
      assert.deepEqual(faqs[0].mainEntity.map(q => q.name), visibleQuestions, route);
      for (const q of faqs[0].mainEntity) {
        assert.equal(q['@type'], 'Question');
        assert.equal(q.acceptedAnswer['@type'], 'Answer');
        assert.ok(q.acceptedAnswer.text.length > 20 && !/<[^>]+>/.test(q.acceptedAnswer.text), `${route}: ${q.name}`);
      }
    } else {
      assert.equal(faqs.length, 0, route);
    }
    const howTos = data['@graph'].filter(item => item['@type'] === 'HowTo');
    if (route === 'install/') {
      assert.equal(howTos.length, 1, route);
      assert.equal(howTos[0]['@id'], `${canonical}#howto`);
      assert.equal(howTos[0].url, canonical);
      assert.equal(howTos[0].image, `${config.siteURL}/assets/brand/link-preview.png`);
      assert.deepEqual(howTos[0].publisher, { '@id': `${config.siteURL}/#publisher` });
      assert.deepEqual(howTos[0].isPartOf, { '@id': canonical });
      assert.equal(howTos[0].inLanguage, 'en');
      const stepList = html.match(/<ol class="step-list">([\s\S]*?)<\/ol>/)[1];
      const visibleSteps = [...stepList.matchAll(/<li id="(step-\d+)"><strong>([^<]+)<\/strong>\s*<p>([\s\S]*?)<\/p><\/li>/g)]
        .map(([, id, name, body]) => [id, name, body.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()]);
      assert.equal(visibleSteps.length, 5);
      assert.deepEqual(howTos[0].step.map(s => [s.url, s.name, s.text]), visibleSteps.map(([id, name, body]) => [`${canonical}#${id}`, name, body]));
      assert.deepEqual(howTos[0].step.map(s => s.position), [1, 2, 3, 4, 5]);
      for (const s of howTos[0].step) assert.equal(s['@type'], 'HowToStep');
    } else {
      assert.equal(howTos.length, 0, route);
    }
    const videos = data['@graph'].filter(item => item['@type'] === 'VideoObject');
    if (route === '') {
      assert.equal(videos.length, 1);
      assert.deepEqual(page.video, { '@id': `${config.siteURL}/#launch-film` });
      assert.equal(videos[0].contentUrl, `${config.siteURL}/assets/film/launch-film.mp4`);
      assert.equal(videos[0].thumbnailUrl, `${config.siteURL}/assets/film/launch-film-poster.webp`);
      assert.equal(videos[0].encodingFormat, 'video/mp4');
      assert.equal(videos[0].duration, 'PT1M15S');
      assert.equal(videos[0].uploadDate, '2026-11-11T08:33:59-08:00');
      assert.match(videos[0].uploadDate, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/);
      assert.deepEqual(videos[0].width, { '@type': 'QuantitativeValue', value: 1920, unitCode: 'E37' });
      assert.deepEqual(videos[0].height, { '@type': 'QuantitativeValue', value: 1080, unitCode: 'E37' });
    } else {
      assert.equal(videos.length, 0, route);
      assert.equal(page.video, undefined, route);
    }
    const crumbs = data['@graph'].filter(item => item['@type'] === 'BreadcrumbList');
    if (route === '') {
      assert.equal(crumbs.length, 0);
      assert.equal(page.breadcrumb, undefined);
    } else {
      assert.equal(crumbs.length, 1);
      assert.deepEqual(page.breadcrumb, { '@id': crumbs[0]['@id'] });
      const items = crumbs[0].itemListElement;
      assert.deepEqual(items.map(item => [item.position, item.item]), [[1, `${config.siteURL}/`], [2, canonical]]);
      assert.equal(items[0].name, 'Arya');
      // The last crumb uses a label visitors can see in this page's navigation (except unlisted /project/).
      if (route !== 'project/') assert.ok(html.includes(`>${items[1].name}</a>`), `${route}: ${items[1].name}`);
    }
    for (const app of apps) assert.equal(app.image, `${config.siteURL}/assets/brand/icon.png`);
    assert.ok(!JSON.stringify(data).includes('aggregateRating'));
  }
  const notFound = await readFile(new URL('404.html', root), 'utf8');
  assert.match(notFound, /name="robots" content="noindex"/);
  assert.doesNotMatch(notFound, /rel="canonical"|og:image|twitter:card|application\/ld\+json/);
  assert.doesNotMatch(sitemap, /404/);
});

test('unavailable native releases are not represented as downloadable structured offers', () => {
  const metadata = structuredMetadata({ ...config, publicSourceURL: null, release: { ...config.release, ready: false },
    mobileRelease: { ...config.mobileRelease, ready: false } },
  { canonical: config.siteURL + '/', route: '', title: 'Arya', description: 'Editor' });
  const org = metadata['@graph'].find(item => item['@type'] === 'Organization');
  assert.equal(org.sameAs, undefined);
  const apps = metadata['@graph'].filter(item => item['@type'] === 'SoftwareApplication');
  assert.deepEqual(apps.map(app => app.operatingSystem), ['Web']);
  assert.equal(apps[0].license, undefined);
  assert.equal(metadata['@graph'].some(item => item['@type'] === 'VideoObject'), false);
  const nonProMobile = structuredMetadata({ ...config, mobileRelease: { ...config.mobileRelease, version: '1.2.0', pro: false } },
    { canonical: config.siteURL + '/', route: '', title: 'Arya', description: 'Editor',
      screenshots: { ios: '/assets/product/native-iphone-edit.webp?v=1234567890ab' } });
  const iosNonPro = nonProMobile['@graph'].find(item => item['@id'] === `${config.siteURL}/#ios`);
  assert.match(iosNonPro.description, /Free to edit and export/);
  assert.doesNotMatch(iosNonPro.description, /Arya Pro/);
  assert.equal(iosNonPro.screenshot, `${config.siteURL}/assets/product/native-iphone-edit.webp`);
  const macWithoutShot = nonProMobile['@graph'].find(item => item['@id'] === `${config.siteURL}/#mac`);
  assert.equal(macWithoutShot.screenshot, undefined);
  const noBrowserFaq = homeFaqEntries({ releaseReady: true, version: config.release.version, browserEditor: null });
  assert.doesNotMatch(noBrowserFaq.map(([, answer]) => answer).join(' '), /\/editor\//);
  const howToNoImage = structuredMetadata(config, {
    canonical: `${config.siteURL}/install/`, route: 'install', title: 'Install', description: 'Guide', image: null,
    howTo: { name: 'Install Arya', steps: [['step-1', 'Download', 'Verify checksum.']] },
  });
  const howToNode = howToNoImage['@graph'].find(item => item['@type'] === 'HowTo');
  assert.equal(howToNode.url, `${config.siteURL}/install/`);
  assert.equal(howToNode.image, undefined);
  assert.deepEqual(howToNode.publisher, { '@id': `${config.siteURL}/#publisher` });
  const noHowTo = structuredMetadata(config, { canonical: `${config.siteURL}/install/`, route: 'install', title: 'Install', description: 'Guide', howTo: null });
  assert.equal(noHowTo['@graph'].some(item => item['@type'] === 'HowTo'), false);
  assert.equal(structuredMetadata({ ...config, siteURL: 'http://unsafe.example' }, { canonical: '/'}), null);
});

test('machine-readable discovery contains the real release and explicit edition limits', async () => {
  const summary = await readFile(new URL('llms.txt', root), 'utf8');
  const full = await readFile(new URL('llms-full.txt', root), 'utf8');
  assert.match(summary, /^# Arya/);
  assert.ok(summary.includes(`${config.siteURL}/privacy/`));
  assert.ok(full.includes(`version ${config.release.version}`));
  assert.ok(full.includes(config.release.sha256));
  assert.ok(full.includes('Hosted browser limits'));
  assert.ok(full.includes('public Figma OAuth is not configured'));
  assert.ok(full.includes('Tips are voluntary one-time payments and unlock no features'));
});

test('discovery files link the source only while a public repository is configured', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'arya-site-discovery-'));
  try {
    for (const publicSourceURL of [null, undefined, 'https://private.example/arya', 'http://github.com/rubix-labs-hq/arya']) {
      await writeDiscoveryFiles(directory, { ...config, publicSourceURL });
      for (const name of ['llms.txt', 'llms-full.txt']) {
        const file = await readFile(join(directory, name), 'utf8');
        assert.doesNotMatch(file, /\bnull\b|\bundefined\b|Source code|private\.example/, `${name} with ${publicSourceURL}`);
        assert.ok(file.includes('License: MIT.') || name === 'llms.txt');
      }
    }
    await writeDiscoveryFiles(directory, config);
    for (const name of ['llms.txt', 'llms-full.txt']) assert.equal(await readFile(join(directory, name), 'utf8'), await readFile(new URL(name, root), 'utf8'), `${name} matches the committed file`);
    assert.ok((await readFile(join(directory, 'llms.txt'), 'utf8')).includes(`- [Source code](${config.publicSourceURL}): MIT-licensed repository and issue tracker.`));
    assert.ok((await readFile(join(directory, 'llms-full.txt'), 'utf8')).includes(`Source code: ${config.publicSourceURL}\nLicense: MIT.`));
  } finally { await rm(directory, { recursive: true, force: true }); }
});
