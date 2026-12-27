import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { safeDestination, releaseDestination, mobileReleaseDestination, appStoreCampaignURL } from '../assets/config.mjs';
import { sceneArtwork, orbitArtwork, pageVignette } from './visuals.mjs';
import { productHome, homeFaqEntries, atLeastMinor, primaryAction, proCopy, storeScope, brewRowMarkup } from './product-home.mjs';
import { structuredMetadata, writeDiscoveryFiles, pageLastModified } from './discovery.mjs';
import { landingPages, landingRoutes } from './landing-pages.mjs';
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const config = JSON.parse(await readFile(join(root, 'config.json'), 'utf8'));
if (!['optional-support', 'paid-download'].includes(config.contributions.policy)) throw new Error('Unknown contribution policy');
if (config.contributions.currency !== 'USD' || config.contributions.minimum !== 5 || config.contributions.suggested !== 15) throw new Error('Review pricing copy before changing currency or amounts');

if (config.release.ready && !releaseDestination(config)) throw new Error('A ready release requires notarization, version, checksum and an allowlisted HTTPS destination');
if (config.contributions.policy === 'paid-download' && config.release.ready) throw new Error('Paid distribution needs a reviewed server checkout and authorized download flow before release');
if (config.mobileRelease?.ready && !mobileReleaseDestination(config)) throw new Error('A ready mobile release requires version, valid App Store destination and allowlisted host');
const esc = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const version = async path => createHash('sha256').update(await readFile(join(root, path.slice(1)))).digest('hex').slice(0, 12);
const paid = config.contributions.policy === 'paid-download';
const releaseURL = releaseDestination(config);
const releaseReady = Boolean(releaseURL);
const releaseStatus = releaseReady ? `Version ${esc(config.release.version)}` : 'Release validation in progress';
const releaseDescription = releaseReady
  ? 'Free to edit and export in every format the Mac app supports.'
  : 'The public installer is not ready. Check the beta access options below.';
const contributionsConfigured = Object.values(config.contributions.checkoutURLs).some(value => safeDestination(value, config.contributions.allowedHosts));
const supportDescription = paid ? 'Official downloads will need a payment through the configured provider.' : 'Make an optional one-time contribution to Arya development.';
const contributionState = contributionsConfigured ? 'Choose an amount to check the configured provider options. No payment has been made.' : 'Contributions are not open yet. No payment will be taken here.';
const accessURL = safeDestination(config.requestAccessURL, config.externalHosts);
const browserEditor = config.browserEditor === true ? '/editor/' : null;
const action = primaryAction(releaseReady, accessURL);
const mark = '<img src="/assets/brand/wordmark.svg" alt="" width="104" height="48">';
const button = (href, label, style = '') => `<a class="button${style ? ` ${style}` : ''}" href="${href}">${label}</a>`;
const mobileURL = mobileReleaseDestination(config);
const mobileReady = Boolean(mobileURL);
const mobile = config.mobileRelease;
const mobileVersion = mobile?.version;
const mobileBuild = mobile?.build ? ` (build ${esc(mobile.build)})` : '';
const mobileProviderToken = mobile?.providerToken || null;
// Arya Pro copy appears only once the App Store release that sells it is live and the owner sets
// mobileRelease.pro to the JSON boolean true. Until then every page describes the tip-era release.
const pro = mobileReady && mobile?.pro === true;
// Each App Store channel is stated by itself. The version line names the Mac only when the Mac
// App Store edition sells Arya Pro at the same version; otherwise that edition gets its own line.
const scope = storeScope(config, pro);
const macStoreSame = scope.macPro && scope.macVersion === mobileVersion;
const mobilePlatforms = macStoreSame ? 'iPhone, iPad and Mac' : 'iPhone and iPad';
// Sign in with ChatGPT reaches the Mac App Store edition with version 1.2.0. The privacy page says
// it is there only once macAppStoreRelease records that version or a later one.
const macStoreChatGPT = (([major, minor]) => major > 1 || (major === 1 && minor >= 2))(String(scope.macVersion ?? '0.0').split('.').map(Number));
const macStoreLine = scope.macStore && !macStoreSame ? `<p class="edition-meta" id="mac-app-store">${esc(scope.macStore)}</p>` : '';
const storeDetails = pro
  ? `<details class="download-details"><summary>Export formats and purchase options</summary><p>${proCopy.free} ${proCopy.adds}</p><p>${[scope.universal, proCopy.plans].filter(Boolean).join(' ')}</p><p>Open <strong>Arya Pro</strong> in Settings for purchase options or choose <strong>Restore Purchases</strong>.</p><p>${proCopy.early}</p></details>`
  : '';
// Each edition card has four shared rows (name, version, summary, button). Everything after the
// button goes in .edition-more, so opening a disclosure in one card moves nothing in the others.
const mobileSection = `<section class="edition" aria-labelledby="mobile">
<div class="edition-head"><h2 id="mobile" data-edition="ios">App Store</h2></div>
<p class="edition-meta">${mobilePlatforms}${mobileReady ? ` · Version ${esc(mobileVersion)}` : ''}</p>
<p>${mobileReady ? (pro ? `${scope.store} ${proCopy.direct}` : 'Free to edit and export. Optional tips support development.') : (mobileVersion ? `Version ${esc(mobileVersion)}${mobileBuild} is waiting for App Review. It will be free to download once approved.` : 'Public downloads are coming later.')}</p>
<div id="mobile-action">${mobileReady ? button(esc(appStoreCampaignURL(mobileURL, 'site-download', mobileProviderToken)), 'Download on the App Store', 'secondary') : ''}</div>
${storeDetails || macStoreLine ? `<div class="edition-more">${storeDetails}
${macStoreLine}</div>` : ''}
</section>`;
const mobileRoadmapStatus = mobileReady
  ? `Arya ${esc(mobileVersion)} is available on the App Store as a free download.${pro ? ` ${scope.store}` : ''}`
  : 'Shared project format is in testing on devices. Public iPhone and iPad builds are coming later.';
const link = (href, label) => `<a class="text-link" href="${href}">${label}<span aria-hidden="true"> →</span></a>`;
const faq = entries => `<div class="faq-list">${entries.map(([title, text]) => `<details><summary>${title}</summary><p>${text}</p></details>`).join('')}</div>`;
const pageHero = (eyebrow, title, description, kind, actions = '') => `<section class="page-hero"><div class="wrap${kind ? ' page-hero-grid' : ''}"><div><p class="eyebrow">${eyebrow}</p><h1>${title}</h1><p class="lead">${description}</p>${actions}</div>${kind ? pageVignette(kind, { releaseReady, version: config.release.version, mobileReady, publicSource: Boolean(publicSource), contributionsConfigured }) : ''}</div></section>`;
// The index starts open so it works without scripts. On a narrow screen it must close before first paint, not when
// site.mjs runs, or the whole article jumps up (CLS). prepare-public.mjs hashes this exact text into the policy.
const articleIndexBootstrap = `<script>if(matchMedia('(max-width:960px)').matches)document.currentScript.previousElementSibling.open=false</script>`;
const article = (nav, content) => `<div class="reading-surface"><div class="wrap article-layout"><nav class="article-aside" aria-label="On this page"><details open class="article-index"><summary class="contents-label">On this page</summary>${nav.map(([id, label]) => `<a href="#${id}">${label}</a>`).join('')}</details>${articleIndexBootstrap}</nav><article class="article">${content}</article></div></div>`;
const publicSource = safeDestination(config.publicSourceURL, config.externalHosts);
const publicContact = safeDestination(config.contactURL, config.externalHosts);
const contactLink = publicContact ? `<a href="${esc(publicContact)}" rel="noopener noreferrer">Contact and support <span aria-hidden="true">↗</span></a>` : '';
const sourceLink = publicSource ? `<a href="${esc(publicSource)}" rel="noopener noreferrer">Public source <span aria-hidden="true">↗</span></a>` : '<a href="/project/">Source plans</a>';
const stage = `<figure class="stage selection-title" aria-label="Interactive illustration of an editable composition">
  <div class="stage-bar"><strong>Motion study 001</strong><span class="stage-status">Original artwork · Interactive illustration</span></div>
  <div class="stage-interior"><div class="layer-list" role="group" aria-label="Illustration layers"><button type="button" class="layer" disabled aria-pressed="true" data-layer="title"><span class="layer-icon" aria-hidden="true">T</span><span>Title<small>Editable text</small></span></button><button type="button" class="layer" disabled aria-pressed="false" data-layer="motion"><span class="layer-icon" aria-hidden="true">◯</span><span>Motion<small>Independent paths</small></span></button><button type="button" class="layer" disabled aria-pressed="false" data-layer="scenery"><span class="layer-icon" aria-hidden="true">▱</span><span>Scenery<small>Original shape layers</small></span></button><div class="layer-inspector"><span class="inspector-label">Selected layer</span><strong id="inspector-name">Afterlight</strong><div><span>Property</span><b id="inspector-property">Position Y</b></div><div><span>Value</span><b id="inspector-value">0 px</b></div></div></div>
  <div class="artboard">${sceneArtwork}${orbitArtwork}<div class="art-title"><div class="mini">An independent motion study</div><div class="main">Afterlight</div></div></div></div>
  <figcaption class="stage-actions"><div class="mobile-property"><span id="mobile-inspector-property">Afterlight · Position Y</span><strong id="mobile-inspector-value">0 px</strong></div><p id="layer-description" aria-live="polite">Title selected. Text stays separate from the composition.</p><button type="button" disabled data-layer-action>Move the title</button></figcaption>
</figure>`;
const shots = JSON.parse(await readFile(join(root, 'assets/product/captures.json'), 'utf8'));
for (const shot of shots) {
  if (!/^\/assets\/product\/[a-z-]+\.(?:jpg|webp)$/.test(shot.src)) throw new Error('A workspace capture must be a local reviewed JPEG or WebP image');
  shot.src += `?v=${await version(shot.src)}`;
}
const figures = JSON.parse(await readFile(join(root, 'assets/product/figures.json'), 'utf8'));
for (const item of Object.values(figures)) {
  if (!/^\/assets\/product\/[a-z-]+\.(?:jpg|webp)$/.test(item.src)) throw new Error('A chapter figure must be a local reviewed JPEG or WebP image');
  item.src += `?v=${await version(item.src)}`;
}
const native = JSON.parse(await readFile(join(root, 'assets/product/native.json'), 'utf8'));
if (!/^\d+\.\d+(?:\.\d+)?$/.test(native.version)) throw new Error('Native captures must name the app version they were taken from');
for (const item of Object.values(native.images)) {
  if (!/^\/assets\/product\/native-[a-z-]+\.webp$/.test(item.src)) throw new Error('A native capture must be a local reviewed WebP image');
  if (!(item.project in native.projects)) throw new Error('A native capture must name its sample project');
}
// Screens of the next App Store release wait in native.next. They replace the matching images, and
// their edition note joins the capture note, only once the App Store release is live at that
// version or later. Until then no page uses them.
if (native.next) {
  const next = native.next;
  if (!/^\d+\.\d+$/.test(next.version) || typeof next.edition !== 'string' || !next.edition) throw new Error('Next-release captures must name their version and say where they come from');
  for (const item of Object.values(next.images)) {
    if (!/^\/assets\/product\/native-[a-z-]+\.webp$/.test(item.src)) throw new Error('A native capture must be a local reviewed WebP image');
    if (!(item.project in native.projects)) throw new Error('A native capture must name its sample project');
  }
  if (mobileReady && atLeastMinor(mobileVersion, next.version)) {
    native.editions = { ...native.editions, Next: next.edition };
    for (const [id, item] of Object.entries(next.images)) native.images[id] = { ...item, edition: 'Next' };
  }
  delete native.next;
}
// Smaller copies of a capture, named <capture>-<width>w.webp, let the browser pick the file that fits the
// slot it draws (srcset with width descriptors). Each must exist and keep the capture's aspect ratio.
const webpSize = bytes => {
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = bytes.toString('ascii', 12, 16);
  if (chunk === 'VP8X') return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
  if (chunk === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L') { const bits = bytes.readUInt32LE(21); return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }; }
  return null;
};
for (const item of Object.values(native.images)) {
  const candidates = [];
  for (const width of item.variants ?? []) {
    if (!Number.isInteger(width) || width <= 0 || width >= item.width) throw new Error(`${item.src} variants must be narrower than the capture`);
    const src = item.src.replace(/\.webp$/, `-${width}w.webp`);
    const size = webpSize(await readFile(join(root, src.slice(1))));
    if (!size || size.width !== width || Math.abs(size.height - item.height * width / item.width) > 1) throw new Error(`${src} must be a ${width} pixel wide WebP copy of ${item.src}`);
    candidates.push(`${src}?v=${await version(src)} ${width}w`);
  }
  item.src += `?v=${await version(item.src)}`;
  if (candidates.length) item.srcset = [...candidates, `${item.src} ${item.width}w`].join(', ');
}
for (const clip of Object.values(native.clips ?? {})) {
  if (!/^\/assets\/product\/[a-z-]+\.mp4$/.test(clip.src) || !/^\/assets\/product\/[a-z-]+\.webp$/.test(clip.poster)) throw new Error('A native clip must be a local reviewed MP4 file with a WebP poster');
  if (!(clip.project in native.projects)) throw new Error('A native clip must name its sample project');
  clip.src += `?v=${await version(clip.src)}`;
  clip.poster += `?v=${await version(clip.poster)}`;
}
// The launch film, a reviewed local MP4 with a WebP poster. Its copy and disclosures are in product-home.mjs.
const film = { src: `/assets/film/launch-film.mp4?v=${await version('/assets/film/launch-film.mp4')}`, poster: `/assets/film/launch-film-poster.webp?v=${await version('/assets/film/launch-film-poster.webp')}` };
const accessBlock = accessURL
  ? `<div class="access-card" id="access-form-area"><h2 id="access">Request beta access</h2><p>Requests go to the form below, hosted by a separate service with its own privacy terms.</p>${button(esc(accessURL), 'Open the request form <span aria-hidden="true">↗</span>')}</div>`
  : `<form class="access-card" id="access-form" novalidate aria-labelledby="access" aria-describedby="access-placeholder"><h2 id="access">Beta access</h2><p class="placeholder-flag" id="access-placeholder"><strong>Placeholder.</strong> This form is not connected yet. Nothing you type is sent or stored.</p><noscript><p>This form needs JavaScript and is not connected yet.</p></noscript><label for="access-email">Email</label><input disabled id="access-email" name="email" type="email" autocomplete="email" inputmode="email" maxlength="254" required aria-describedby="access-state"><label for="access-tools">What do you edit with today?</label><select disabled id="access-tools" name="tools"><option value="">Choose one</option><option>Final Cut Pro</option><option>Premiere Pro</option><option>DaVinci Resolve</option><option>After Effects</option><option>Opus Clip</option><option>Something else</option></select><label for="access-project">What would you make first? <span class="optional">Optional</span></label><textarea disabled id="access-project" name="project" rows="3" maxlength="600"></textarea><button class="button" type="submit" disabled>Request access</button><p class="form-state" id="access-state" role="status"></p></form>`;
const homeFaq = homeFaqEntries({ releaseReady, version: config.release.version, mobileURL, mobileVersion, pro, scope, publicSource, accessURL, browserEditor });
const home = productHome({ esc, button, link, faq, stage, shots, figures, native, film, releaseURL: releaseURL && esc(releaseURL), releaseReady, publicSource, accessURL, browserEditor, mobileURL, mobileVersion, mobileProviderToken, pro, scope, contributionsConfigured, version: config.release.version, size: config.release.size, minimumOS: config.release.minimumOS, architectures: config.release.architectures });
const download = `<section class="page-hero download-hero"><div class="wrap">
<h1>${releaseReady ? 'Download Arya' : 'Arya editions and beta access'}</h1><p class="lead">${[
  releaseReady ? `Download the free Mac installer for ${esc(config.release.minimumOS)} or later.` : '',
  mobileReady ? 'Get Arya for iPhone and iPad on the App Store.' : '',
  browserEditor ? 'Edit in Chrome or Edge without installing.' : '',
].filter(Boolean).join(' ') || 'See which editions are available.'}</p>
</div></section>
<div class="reading-surface"><div class="wrap download-layout">
<div class="edition-grid">
<section class="edition" aria-labelledby="mac">
<div class="edition-head"><h2 id="mac" data-edition="mac">Mac download</h2></div>
<p class="edition-meta" id="release-state" role="status">${releaseStatus}</p>
<p id="release-description">${releaseDescription}</p>
<div id="release-action">${releaseReady ? `<a class="button" data-placement="site-download" href="${esc(releaseURL)}">Download Arya for Mac</a>` : ''}</div>
<div class="edition-more"><p class="download-next" id="download-next" role="status" aria-live="polite" hidden></p>
${releaseReady && publicSource ? brewRowMarkup({ placement: 'site-download' }) : ''}
${releaseReady ? '<p><a href="/install/">Mac installation guide</a></p>' : ''}<p class="edition-meta" id="requirements">${esc(config.release.minimumOS)} or later · ${esc(config.release.architectures)}</p>
${releaseReady && mobileReady && scope.macVersion ? '<p class="edition-meta">Direct download: every format free and local CLI assistants. Mac App Store: sandboxed with automatic Apple updates.</p>' : ''}
${releaseReady && config.release.whatsNew?.highlights?.length ? `<details class="download-details" id="release-whats-new">
<summary>What’s new in ${esc(config.release.version)}</summary>
${config.release.whatsNew.headline ? `<p><strong>${esc(config.release.whatsNew.headline)}</strong></p>` : ''}
<ul>${config.release.whatsNew.highlights.map(item => `<li>${esc(item)}</li>`).join('')}</ul>
</details>` : ''}
<details class="download-details" id="release-details"${releaseReady ? '' : ' hidden'}>
<summary>Download details and checksum</summary>
<p>Signed and notarized DMG<span id="release-size">${config.release.size ? ` · ${esc(config.release.size)}` : ''}</span>.</p>
<p>SHA-256 <code class="hash" id="release-checksum">${releaseReady ? esc(config.release.sha256) : ''}</code> <button type="button" class="text-link" id="copy-checksum" hidden>Copy SHA-256</button><span class="sr-only" id="copy-checksum-status" role="status" aria-live="polite"></span></p>
${releaseReady ? `<p>Verify in Terminal: <code class="hash" id="release-verify">shasum -a 256 Arya-${esc(config.release.version)}.dmg</code></p>` : ''}
${releaseReady && publicSource ? `<p><a href="${esc(publicSource)}/releases/tag/v${esc(config.release.version)}" rel="noopener noreferrer">Release notes for v${esc(config.release.version)}</a></p>` : ''}
</details></div>
</section>
${mobileSection}
${browserEditor ? `<section class="edition" aria-labelledby="browser">
<div class="edition-head"><h2 id="browser" data-edition="browser">Browser editor</h2></div>
<p class="edition-meta">Chrome and Edge · No install</p>
<p>Free editing and export. Supports H.264, HEVC, WAV and AAC exports up to five minutes. No assistant, Figma import or transcription.</p>
<a class="button secondary" data-placement="site-download" href="${browserEditor}">Open browser editor</a>
<div class="edition-more">
${config.editorWhatsNew?.highlights?.length && config.editorVersion ? `<details class="download-details" id="editor-whats-new">
<summary>What’s new in the browser editor · ${esc(config.editorVersion)}</summary>
<p><strong>${esc(config.editorWhatsNew.headline)}</strong></p>
<ul>${config.editorWhatsNew.highlights.map(item => `<li>${esc(item)}</li>`).join('')}</ul>
<p>The browser editor and Android app load the latest editor when you open them online. If you’re already editing, finish your work before reloading.</p>
</details>` : ''}
<details class="download-details"><summary>Browser storage and limits</summary>
<p>Projects stay in this browser profile. Export a <code>.arya</code> backup before clearing site data or switching browsers.</p>
<p>The hosted editor does not include the AI assistant, Figma import, transcription, shorts tools or audio cleanup.</p>
</details></div></section>` : ''}
</div>
${releaseReady ? '' : accessBlock}
<div class="download-help" id="installation"><div><h2>Install and get started</h2><p>Verify the Mac download, set up a project or connect an assistant.</p></div>${button('/install/', 'Read the installation guide', 'secondary')}</div>
</div></div>`;
const installFaq = [
  ['macOS warns about the app', 'On first launch, macOS shows a standard Gatekeeper prompt for apps downloaded from the internet. Confirm that it names Arya and click Open. If macOS warns that the app is damaged or cannot be verified, stop and check the download URL and SHA-256 checksum on the download page. Do not disable Gatekeeper.'],
  ['My assistant says it is signed in but cannot edit', 'Refresh status in Assistant settings and check your remaining provider usage. For a CLI connection, check that the CLI is installed and the companion is connected.'],
  ['I moved footage and now it is missing', 'Restore the project folder and media layout from your backup. Keep original media available and do not delete it merely because a preview proxy exists.'],
  ['How do I update?', `${releaseReady ? 'Starting with 1.6.1, the direct Mac edition can download verified updates and install them when you quit. Keep Arya in Applications and manage automatic updates in Settings. You can also use Arya > Check for Updates or Homebrew. To install manually, download the new DMG from the download page or GitHub Releases' : 'When a public installer ships, download the new DMG from the download page'}, verify its SHA-256 checksum, quit Arya and drag the new app into Applications to replace the previous copy.`],
];
const installSteps = [
  ['step-1', 'Download the official release', releaseReady ? 'Download the DMG and verify its SHA-256 checksum before opening it.' : 'The download page will name its version, system requirements and checksum. This guide uses manual replacement in Applications.'],
  ['step-2', 'Open the DMG and drag Arya to Applications', 'Quit any running copy of Arya. Open the DMG, drag Arya to Applications, then eject the disk image. Open Arya from Applications. If Gatekeeper asks for confirmation, check that the prompt names Arya and click Open.'],
  ['step-3', 'Choose a project folder', 'Keep the project file, imported media and generated outputs together in a dedicated local folder. Keep a separate backup of your original footage before major edits.'],
  ['step-4', 'Edit by hand or connect an assistant', 'Import footage and use the timeline. To edit with your AI account, open <a href="#accounts">Assistant settings</a>.'],
  ['step-5', 'Review your first edit', 'Inspect the clips, titles, audio and layers. Check the change receipt and use Undo when you need to. Preview the marked export range before delivery.'],
];
const installHowTo = releaseReady ? { name: 'Install Arya on Mac', description: `Install Arya ${config.release.version} for Mac, choose your project folder and connect an assistant when you need one.`, steps: installSteps } : null;
const install = pageHero('Setup guide', 'Install Arya', releaseReady ? `Install Arya ${esc(config.release.version)} for Mac, choose your project folder and connect an assistant when you need one.` : 'The public installer has not shipped. This guide describes the intended release process and the account and media choices you will make.', 'install') + article([['before', 'Before installing'], ['steps', 'Install on Mac'], ['updates', 'Updates and rollback'], ['accounts', 'Connect your assistant'], ['permissions', 'Permissions'], ['help', 'Troubleshooting']], `
<h2 id="before">Before installing</h2>
<p>The direct Mac app requires macOS 14 or later. ${releaseReady ? 'The <a href="/download/#mac">Mac download</a> lists the current version and SHA-256 checksum. The signed, notarized DMG works on Apple silicon and Intel Macs.' : 'The download page will list the version and SHA-256 checksum when the installer ships. The DMG is planned for Apple silicon and Intel Macs.'}</p>
${releaseReady && publicSource ? `<p>Prefer Homebrew? Install the signed, notarized DMG from the official tap:</p>${brewRowMarkup({ placement: 'site-install' })}` : ''}
<h2 id="steps">Install on Mac</h2><ol class="step-list">${installSteps.map(([id, name, text]) => `<li id="${id}"><strong>${name}</strong>\n<p>${text}</p></li>`).join('')}</ol>
<h2 id="updates">Updates and rollback</h2>
<p>Before updating, save projects and finish or stop assistant runs. Back up complete project folders with their media, and keep the previous installer and its published checksum. If Arya's companion is running in Terminal, press Control-C in that companion's window and wait for it to exit. Quit Arya before replacing its Applications copy. Start the companion again from the installed app's Assistant settings if needed.</p>
<p>To return to a previous version, save work, stop the companion if running and quit Arya. Verify the previous installer's checksum against its release page, replace the Applications copy, eject the image and check the installed version in Get Info. Open a separate copy of the backup made before the update. A project saved by a newer app may not open in an older version. Replacing the app does not undo project edits or convert the project to an older format. Keep preferences, account connections and folder permissions in place.</p>
<h2 id="accounts">Connect your assistant</h2>
<p>Open <strong>Assistant settings</strong> from the composer or Settings. You can edit and export without connecting an account.</p><ul><li><strong>ChatGPT</strong>. Where offered, choose <strong>Continue with ChatGPT</strong> and sign in on OpenAI’s page. If Arya does not switch to ChatGPT by itself, choose <strong>Use ChatGPT</strong>.</li><li><strong>Direct Mac download and local browser editor</strong>. Follow the setup for Claude Code, Codex or Google Antigravity and refresh status after signing in. Antigravity needs CLI 1.4.6 or newer and a model chosen in Manual mode. The direct Mac download also accepts an Anthropic API key under Advanced (billed separately by Anthropic).</li><li><strong>iPhone, iPad and Mac App Store</strong>. Use ChatGPT where offered, an Anthropic API key, or a trusted Mac companion paired over HTTPS for CLI assistants. The Mac App Store build does not launch local CLIs directly.</li></ul>
<p>Arya includes no AI credits. Your provider sets model access, usage limits and billing.</p>
<p>Arya leaves CLI credentials with the provider and stores supported API keys in your device’s Keychain.</p>
<p>Assistant connections are available in supported native apps and the local browser editor run from source. The hosted browser editor does not connect to an assistant.</p>
<h2 id="permissions">Permissions</h2><div class="table-wrap" tabindex="0" role="region" aria-label="Permission explanations"><table><thead><tr><th scope="col">Permission or connection</th><th scope="col">What it is for</th></tr></thead><tbody><tr><td>Project folder access</td><td>Read your selected media and write the project, generated previews and exports locally.</td></tr><tr><td>Speech recognition</td><td>Transcribe speech on device using Apple Speech where the Mac and language support it.</td></tr><tr><td>Assistant account</td><td>Send your prompt and relevant project context to the selected provider through its supported adapter.</td></tr><tr><td>Figma account</td><td>Read selected designs for import using your personal access token. Public hosted sign-in is deferred.</td></tr></tbody></table></div>
<h2 id="help">Troubleshooting</h2>${faq(installFaq)}
<p class="after-faq"><a href="/help/">More help with imports, playback and exports</a></p>`);
const supportNote = `<div class="support-copy"><h2>Support Arya development</h2><p>Arya is built so anyone can edit video, keep every layer editable and finish work by hand. Optional contributions fund ongoing development, testing and maintenance by Rubix Labs, Inc.</p>${contributionsConfigured ? '<p>A one-time contribution does not include an AI provider subscription, credits or priority service.</p>' : '<p>Arya is free and open source under the MIT license. Optional contribution links are not configured yet, so this site takes no payments.</p>'}${pro ? `<p>Arya Pro ${scope.macPro ? 'in the App Store edition' : 'on iPhone and iPad'} is separate. You buy it in the app through Apple, and a contribution here does not unlock it. ${proCopy.direct}</p>${scope.macVersion && !scope.macPro ? `<p>The Mac App Store edition is at version ${esc(scope.macVersion)}, which has no Arya Pro. Its optional tips are bought in the app through Apple and unlock no features.</p>` : ''}` : ''}${link('/download/', 'See available editions')}</div>`;
// Amounts appear only after the owner configures a checkout. Until then the site states no price.
const contributionForm = contributionsConfigured ? `<form class="contribution" id="contribution-form" novalidate aria-labelledby="support-heading"><h2 id="support-heading">Support development</h2><noscript><p>Contribution controls require JavaScript. No payment can be made through this page without it.</p></noscript><p>Choose an amount in US dollars.</p><div class="amounts" role="group" aria-label="Suggested contribution amounts"><button type="button" disabled data-amount="5" aria-pressed="false">$5</button><button type="button" disabled data-amount="15" aria-pressed="true">$15</button><button type="button" disabled data-amount="30" aria-pressed="false">$30</button></div><label for="custom-amount">Or choose your amount, starting at $5</label><div class="amount-input"><span aria-hidden="true">$</span><input disabled id="custom-amount" name="amount" inputmode="decimal" autocomplete="off" value="15" aria-describedby="payment-note contribution-state" maxlength="12" required></div><button class="button" type="submit" disabled>Check contribution options</button><p class="form-state" id="contribution-state" role="status">${contributionState}</p><p class="disclosure" id="payment-note">Payments are processed by Stripe under Stripe's privacy policy. Arya does not collect card details. Choosing an amount does not make a payment.</p><p class="disclosure">${paid ? 'Official paid downloads require a secure release checkout that is still in setup.' : releaseReady ? 'A contribution is voluntary and separate from any download.' : 'A contribution is separate from beta access and from any download.'} ${link('/download/', releaseReady ? 'See available downloads' : 'Check release status')}</p></form>` : '';
const support = pageHero('Optional support', 'Support Arya development.', contributionsConfigured ? supportDescription : contributionState, 'support') + `<div class="reading-surface"><div class="wrap support-layout${contributionsConfigured ? '' : ' support-single'}">${supportNote}${contributionForm}</div></div>`;
const help = pageHero('Troubleshooting', 'Arya Help', 'Import, playback, saving and export help for Arya on Mac, iPhone and iPad.', null) + article([['feedback', 'Send feedback'], ['import', 'Import media'], ['playback', 'Playback problems'], ['save', 'Save and back up'], ['export', 'Export'], ['purchases', pro ? 'Arya Pro &amp; restore' : 'App Store purchases'], ['contact', 'Email &amp; issue tracker']], `
<h2 id="feedback">Send feedback or request a feature</h2>
<p>Tell us what would make Arya better for your edits, or report something that broke. No account needed.</p>
<form class="feedback-form" id="feedback-form" novalidate aria-labelledby="feedback">
<noscript><p>Sending feedback directly from this page requires JavaScript. You can also email <a href="mailto:support@editwitharya.app">support@editwitharya.app</a> or use the GitHub issue tracker below.</p></noscript>
<div class="feedback-row">
<div><label for="feedback-category">Topic</label><select disabled id="feedback-category" name="category"><option value="feature">Feature idea</option><option value="bug">Bug report</option><option value="export">${pro ? 'Export or Arya Pro' : 'Export'}</option><option value="other">Something else</option></select></div>
<div><label for="feedback-platform">Where you use Arya</label><select disabled id="feedback-platform" name="platform"><option value="ios">iPhone</option><option value="ipados">iPad</option><option value="mac-app-store">Mac App Store</option><option value="mac-direct">Mac direct download</option><option value="web-hosted">Browser editor</option><option value="web-local">Local browser editor</option><option value="site">Website / other</option></select></div>
</div>
<label for="feedback-message">Your message</label>
<textarea disabled id="feedback-message" name="message" rows="5" maxlength="4000" required aria-describedby="feedback-state" placeholder="What tool, format, or fix would help your workflow?"></textarea>
<label for="feedback-email">Email for a reply <span class="optional">Optional</span></label>
<input disabled id="feedback-email" name="email" type="email" autocomplete="email" inputmode="email" maxlength="254" aria-describedby="feedback-state" placeholder="you@example.com">
<div class="hp-field" aria-hidden="true"><label for="feedback-website">Website</label><input id="feedback-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<button class="button" type="submit" disabled>Send feedback</button>
<p class="form-state" id="feedback-state" role="status"></p>
<p class="disclosure">Your note goes straight to the Arya team. No project files, media, or account data are attached.</p>
</form>
<h2 id="import">Import media</h2>
<p>On iPhone and iPad, add media from Files or Photos. On Mac, use Import Media or drag files into Arya. Keep the original files available until importing finishes. Cloud-only files may need to download first.</p>
<p><strong>If a file is missing</strong>, open it in your device’s video player and try importing it into a new project. Record its file type, codec and any error message for your report.</p>
<h2 id="playback">Playback problems</h2><ul><li><strong>Blank viewer</strong>. Move the playhead over a clip and check that its track is visible.</li><li><strong>Frozen playback</strong>. Save the project, reopen it and try again.</li></ul>
<h2 id="save">Save and back up</h2>
<p><strong>Native apps</strong>. Back up the project folder and its media together.</p>
<p><strong>Browser editor</strong>. Export a <code>.arya</code> backup before clearing site data, switching browsers or changing domains.</p>
<h2 id="export">Export your work</h2>
<p>Open <strong>Deliver</strong>, choose a format and destination, and check the available space. Exports check every media file used on the timeline or in compositions, while unused files in Media do not block an export. Wait for export to finish before closing Arya or moving the file. On iPhone and iPad, keep Arya active if the device cannot export in the background.</p>
<h2 id="purchases">${pro ? 'Arya Pro, restore and subscriptions' : 'App Store purchases and restore'}</h2>
<p>${pro ? `To restore an existing Arya Pro purchase on ${scope.macPro ? 'iPhone, iPad or the Mac App Store build' : 'iPhone or iPad'}, open <strong>Settings</strong>, open <strong>Arya Pro</strong> and choose <strong>Restore Purchases</strong> while signed in to the same Apple Account.` : 'To restore existing App Store purchases, open <strong>Settings</strong> in Arya and choose <strong>Restore Purchases</strong> while signed in to the same Apple Account.'}</p>
<p>Manage or cancel auto-renewing subscriptions in your Apple Account settings at <a href="https://apps.apple.com/account/subscriptions" rel="noopener noreferrer">apps.apple.com/account/subscriptions <span aria-hidden="true">↗</span></a>. Request App Store refunds through Apple at <a href="https://reportaproblem.apple.com" rel="noopener noreferrer">reportaproblem.apple.com <span aria-hidden="true">↗</span></a>.</p>
<h2 id="contact">Email support and public issue tracker</h2>
<p>Need direct help? Email <a href="mailto:support@editwitharya.app">support@editwitharya.app</a> with the steps to reproduce the problem, the Arya version and your device or operating system. ${publicSource ? `Prefer public tracking? <a href="${esc(publicSource)}/issues" rel="noopener noreferrer">Open the Arya issue tracker</a>.` : 'The public issue tracker is not available yet.'} Remove private media, account details and access tokens from attachments.</p><div class="actions">${link('/install/', 'Installation guide')}${link('/privacy/', 'Privacy policy')}${link('/terms/', 'Terms of use')}</div>`);
const privacy = pageHero('Effective 2026-12-21', 'Privacy policy', 'How Rubix Labs, Inc. handles information across the Arya apps, browser editors and website.', 'privacy') + article([['local', 'Local projects and media'], ['telemetry', 'Analytics and tracking'], ['feedback', 'Optional feedback'], ['website', 'Hosting and payments'], ['browser', 'Hosted browser editor'], ['agents', 'AI assistant accounts'], ['figma', 'Figma tokens'], ['updates', 'Updates and contact']], `
<p class="notice"><strong>Effective date: 2026-12-21.</strong> This privacy policy applies to the Arya native apps for Mac, iPhone and iPad, the Android Play app (<code>app.editwitharya</code>), the local and hosted browser editors, and this website operated by Rubix Labs, Inc.</p>
<h2 id="local">Local projects and media</h2>
<p>The Arya native apps store project files, imported footage, proxy media, transcripts and exported renders in local project folders on your device. On iPhone and iPad, new projects are saved in Arya's Projects folder in Files, or in project folders you choose. The local browser editor uses folders on your Mac. Editing, grading, motion graphics, audio mixing and exporting run locally without uploading your project media to Rubix Labs, Inc.</p>
<p>Transcription uses Apple speech recognition in the native apps, running on device where supported and otherwise through Apple. The local browser editor uses local speech models on your Mac.</p>
<h2 id="telemetry">Analytics and tracking</h2>
<p>The Arya native apps and browser editors have no automatic usage reporting, advertising scripts, tracking cookies or user accounts. Starting with version 1.5, the native app remembers five yes or no answers on this device. They cover media import, timeline edits, video export, editing again after relaunch, and viewing the plan options. You can review and include these answers when sending feedback. Sharing is off by default.</p>
<p>This website uses Vercel Web Analytics to count page views and clicks on the Mac download, App Store, browser editor and Homebrew install links. It sets no cookies and stores nothing in your browser. Vercel records the page, referrer, country, browser, operating system and device type, and counts visitors with a hash that resets every day instead of an identifier that follows you. Vercel processes this data under its own privacy policy. Website fonts and media are self-hosted.</p>
<h2 id="feedback">Optional feedback</h2>
<p>Submitting feedback from the app or Help page is optional. When you submit a note, Arya sends the topic, your message, any reply email you choose to enter, and optional app and device details to Rubix Labs, Inc. through Resend, our email delivery provider, so we can review and respond. Project files, media, transcripts and account credentials are not attached to feedback submissions. To request deletion of a feedback email you sent, contact <a href="mailto:support@editwitharya.app">support@editwitharya.app</a>.</p>
<h2 id="website">Hosting and payments</h2>
<p>This website, the hosted browser editor and installer downloads are served by third-party cloud hosting and software distribution providers, which process standard request metadata such as IP address and browser user agent under their own privacy policies.</p>
<p>${contributionsConfigured ? 'Optional website contributions are processed by Stripe under Stripe\'s privacy policy. Rubix Labs, Inc. does not receive or store your payment card details and retains only basic payment status records.' + (scope.macPro ? '' : ' Apple processes optional in-app purchases in App Store builds under its own privacy terms.') : 'Contributions are not open yet, and this site takes no payments.'}${pro ? ' Apple processes Arya Pro subscriptions and purchases in App Store builds under its own privacy terms.' : ''} In App Store builds, Arya checks active entitlements on your device through Apple StoreKit 2 without sending receipts, purchase history or account identifiers to Rubix Labs, Inc. servers.</p>
<h2 id="browser">Hosted browser editor and Android app</h2>
<p>The hosted browser editor at <code>/editor/</code>, including when opened through the Android Play app (<code>app.editwitharya</code>), runs in your browser and keeps project records, media and rendered outputs in your local browser or device storage rather than uploading them to Rubix Labs, Inc.</p>
<p>Clearing site or app data, deleting a browser profile, storage eviction or closing a private window removes local browser data. Export a <code>.arya</code> backup with its media to keep a copy outside browser storage. The hosted browser editor does not include the AI assistant, Figma import or transcription.</p>
<h2 id="agents">AI assistant accounts</h2>
<p>Assistant editing is optional and runs through your own AI account. When you send a prompt in a native app or the local browser editor, Arya sends your prompt and relevant project context (such as selected layer properties, titles, transcript text, rendered frames or conversation history) to the third-party AI provider you select, including OpenAI (ChatGPT or Codex), Anthropic (Claude Code or API key) or Google (Google Antigravity). Those providers' terms and privacy policies apply.</p>
<p>On iPhone and iPad, desktop CLI assistants connect through a trusted Mac companion paired over HTTPS. Supported API connections send requests directly from your device.</p>
<p>${macStoreChatGPT ? 'Sign in with ChatGPT is available in the direct Mac app and, from version 1.2.0, in the iPhone, iPad and Mac App Store apps.' : 'Sign in with ChatGPT is available in the direct Mac app and, from version 1.2.0, in the iPhone and iPad apps. It comes to the Mac App Store edition with version 1.2.0.'} You sign in on OpenAI's page, and requests go directly from your device to OpenAI. Arya does not receive your ChatGPT password. Sign-in tokens, pairing tokens and optional API keys stay on your device in system credential storage or restricted local storage.</p>
<p>Before sending a request to an AI provider, Arya presents a sharing review describing the selected provider and project context. If you choose to remember sharing approval for a project, Arya stores an opaque local approval marker rather than your credentials.</p>
<h2 id="figma">Figma tokens</h2>
<p>Figma import is optional and available in the native apps and the local browser editor. Your Figma personal access token stays on your device and is used only to fetch the Figma frames and assets you select.</p>
<h2 id="updates">Updates and contact</h2>
<p>This privacy policy is effective 2026-12-12. Material updates will be posted on this page with an updated effective date. For privacy questions or data deletion requests, contact Rubix Labs, Inc. at <a href="mailto:support@editwitharya.app">support@editwitharya.app</a>.</p>${link('/terms/', 'Read the terms of use')}`);
const terms = pageHero('Effective 2026-12-12', 'Terms of use', 'Terms governing your use of the Arya website, hosted browser editor, Android app and software provided by Rubix Labs, Inc.', null) + article([['scope', 'Scope and license'], ['app-store', 'App Store purchases'], ['ai', 'Third-party AI providers'], ['as-is', 'Disclaimer of warranties'], ['liability', 'Limitation of liability'], ['law', 'Governing law and contact']], `
<p class="notice"><strong>Effective date: 2026-12-12.</strong> These Terms of Use govern your access to and use of the Arya website, hosted browser editor, Android Play app (<code>app.editwitharya</code>) and related software services provided by Rubix Labs, Inc.</p>
<h2 id="scope">Scope and license</h2>
<p>Arya open-source software is made available under the MIT License in its public repository. Third-party dependencies, fonts and sample media remain subject to their own licenses. The Android Play app (<code>app.editwitharya</code>) opens the hosted browser editor under these terms and Google Play's applicable terms. App Store downloads and in-app purchases are also governed by Apple's applicable terms, including the <a href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/" rel="noopener noreferrer">Apple Standard EULA <span aria-hidden="true">↗</span></a>. Optional one-time website contributions are voluntary and do not grant additional software rights or service guarantees.</p>
<h2 id="app-store">App Store subscriptions and purchases</h2>
<p>Auto-renewing subscriptions offered in Apple App Store builds${pro ? ' (including Arya Pro Monthly and Yearly plans)' : ''} are charged to your Apple Account at confirmation of purchase and automatically renew for the same term unless you cancel at least 24 hours before the end of the current period. Your Apple Account is charged for renewal within 24 hours prior to the end of the current period.</p>
<p>Where a subscription offers a free trial, any unused portion of the free trial period is forfeited when you purchase a subscription or switch plans. You can manage or cancel auto-renewing subscriptions at any time in your Apple Account settings at <a href="https://apps.apple.com/account/subscriptions" rel="noopener noreferrer">apps.apple.com/account/subscriptions <span aria-hidden="true">↗</span></a>.</p>
<p>${pro ? 'A one-time Arya Pro Lifetime purchase unlocks Arya Pro permanently on compatible App Store builds under your Apple Account, but purchasing Lifetime does not automatically cancel an active Monthly or Yearly subscription. Cancel any active recurring plan in your Apple Account settings to prevent future renewals.' : 'One-time in-app purchases do not automatically cancel an active recurring subscription; manage recurring plans in your Apple Account settings.'}</p>
<p>Apple handles all App Store billing and refund requests; to request a refund, visit <a href="https://reportaproblem.apple.com" rel="noopener noreferrer">reportaproblem.apple.com <span aria-hidden="true">↗</span></a>. Use of Apple App Store builds is also subject to the <a href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/" rel="noopener noreferrer">Apple Licensed Application End User License Agreement (Standard EULA) <span aria-hidden="true">↗</span></a>.</p>
<h2 id="ai">Third-party AI providers</h2>
<p>Optional AI assistant and Figma integrations connect directly to third-party services using your own accounts or API keys. You are solely responsible for reviewing and complying with those providers' terms, usage limits, privacy policies and charges. Rubix Labs, Inc. is not responsible for third-party services, availability, outputs or billing.</p>
<h2 id="as-is">Disclaimer of warranties</h2>
<p>The website, hosted browser editor and software are provided "as is" and "as available," without warranties of any kind, whether express, implied or statutory, including implied warranties of merchantability, fitness for a particular purpose and non-infringement. Keep independent backups of your projects and media.</p>
<h2 id="liability">Limitation of liability</h2>
<p>To the fullest extent permitted by law, Rubix Labs, Inc. and its contributors will not be liable for any indirect, incidental, special, consequential or punitive damages, or any loss of data, footage, revenue or profits arising out of or relating to your use of Arya or this website. Where liability cannot be excluded, Rubix Labs, Inc.'s total liability will not exceed the greater of the amount you paid for Arya (including through the Apple App Store or website contributions) in the twelve months preceding the claim, or fifty US dollars.</p>
<h2 id="law">Governing law and contact</h2>
<p>These terms are governed by the laws of the State of California, without regard to conflict-of-law principles. Questions about these terms may be sent to <a href="mailto:support@editwitharya.app">support@editwitharya.app</a>.</p>${link('/privacy/', 'Read the privacy policy')}`);
const project = pageHero('Development', 'Project status', publicSource ? 'Arya is open source under the MIT license. See what is available now and what is in development.' : 'The source is currently private. We plan to publish it after the repository, dependencies, licenses and release material are ready for other people to use.', 'project') + article([['shipped', 'Current release'], ['next', 'Next'], ['limitations', 'Known limits'], ['source', 'Source on GitHub']], `
<h2 id="shipped">Current release</h2>
<p>${releaseReady ? `Arya ${esc(config.release.version)} for Mac is a free, signed and notarized DMG for ${esc(config.release.architectures)} Macs running ${esc(config.release.minimumOS)} or later.` : 'A direct Mac download is in preparation.'} The Mac app and browser editor share one project format.</p><ul><li><strong>Timeline editing:</strong> Magnetic multitrack timeline (toggleable), live skimming across timeline and media browser, drag-and-drop onto tracks, right-click context menus with Ask Arya chips, blade, ripple, roll, slip and slide, snapping, markers, automatic proxies, nested compositions, multicam with audio sync for up to nine angles, and FCPXML and OpenTimelineIO interchange.</li><li><strong>Color and motion:</strong> Serial, parallel and layer-mixer color nodes, wheels, curves, HSL qualifiers, circle, rectangle and linear windows, .cube LUTs, four scopes, keyframe value and speed graphs, expressions, vector titles and shapes, masks, track mattes and point and box tracking.</li><li><strong>Audio and shorts:</strong> Track mixer with parametric EQ, compressor, gate, de-esser, limiter, reverb, delay, denoise, voice cleanup, LUFS and true-peak metering, and 9:16, 1:1 and 16:9 shorts compositions with captions and reframing.</li><li><strong>AI assistant and Figma:</strong> Optional plain-language timeline editing through Sign in with ChatGPT, or your own Claude Code, Codex or Google Antigravity account with undoable change receipts, and Figma frame import via personal access token or MCP.</li></ul>
<h2 id="next">Next</h2><div class="table-wrap" tabindex="0" role="region" aria-label="Release roadmap"><table><thead><tr><th scope="col">Work</th><th scope="col">Current status</th></tr></thead><tbody><tr><td>Mac app interface</td><td>${releaseReady ? `Arya ${esc(config.release.version)} is available on the download page. Native SwiftUI panels are being expanded to cover every tool in the local browser editor.` : 'A fresh signed installer, notarization and installation acceptance remain open.'}</td></tr><tr><td>iPhone and iPad</td><td>${mobileRoadmapStatus}</td></tr><tr><td>Hosted browser editor</td><td>Available at <code>/editor/</code> (beta) for editing, color, motion and audio. It has no AI assistant, Figma import, transcription, captions or interchange.</td></tr><tr><td>Figma sign-in</td><td>Personal access tokens work today. Claude Code users with the Figma MCP server can also ask Claude to import frames. Public OAuth sign-in is planned for a future update.</td></tr><tr><td>Contributions</td><td>${contributionsConfigured ? 'Configured contribution options send you to the payment provider. This site cannot collect payments or issue receipts.' : 'A provider and checkout destinations still need setup. This site cannot collect payments.'}</td></tr></tbody></table></div>
<h2 id="limitations">Known limits</h2>
<p>Keep these current boundaries in mind when choosing Arya for a project:</p><ul><li>The hosted browser editor at <code>/editor/</code> runs in browser storage only: no AI assistant, Figma import, speech transcription, shorts tools, denoise or voice cleanup. Its exports are capped at five minutes and limited to H.264, HEVC, WAV and AAC. The Mac app and the local browser editor export ProRes 4444 and PNG sequences with alpha.</li><li>The Mac app's native interface does not expose every panel shown in the browser editor captures yet; running the local browser editor from source provides all panels on your Mac today.</li><li>Motion tracking follows a point or box; there is no planar tracker and no third-party plug-in host.</li><li>Premiere XML and AAF are not supported, and EDL is export only (CMX 3600, from the Mac app or the browser editor). Move timelines with FCPXML or OpenTimelineIO, and captions with SRT or WebVTT.</li><li>Figma imports convert text, basic shapes and nested frames into editable layers, while complex vectors, boolean shapes, multi-fill layers and shadows arrive as rendered images.</li><li>Reference color matching compares overall color statistics and should be checked by eye on the scopes.</li></ul>
<h2 id="source">Source on GitHub</h2>${publicSource ? `
<p>Arya is open source under the MIT license. Read the repository, contribution guidelines and security policy on GitHub:</p><ul><li><a href="${esc(publicSource)}" rel="noopener noreferrer">GitHub repository (rubix-labs-hq/arya) <span aria-hidden="true">↗</span></a></li><li><a href="${esc(publicSource)}/blob/main/CONTRIBUTING.md" rel="noopener noreferrer">Contributing guide (CONTRIBUTING.md) <span aria-hidden="true">↗</span></a></li><li><a href="${esc(publicSource)}/blob/main/SECURITY.md" rel="noopener noreferrer">Security policy (SECURITY.md) <span aria-hidden="true">↗</span></a></li><li><a href="${esc(publicSource)}/releases" rel="noopener noreferrer">Releases and checksums <span aria-hidden="true">↗</span></a></li></ul>` : '<p class="notice">There is no public source link yet. A private repository is not an open-source release.</p>'}${link('/download/', releaseReady ? 'Get Arya for Mac' : 'Release status')}`);
const pages = [
  ['', 'Arya | Open-source video and motion editor', `Cut, grade, animate and make shorts with an optional AI assistant. ${releaseReady ? `Download Arya for ${esc(config.release.minimumOS)} or later${mobileReady ? ', iPhone, iPad or the browser.' : ', or edit in the browser.'}` : `Private beta for Mac, by invitation.${mobileReady ? ' Also on the App Store for iPhone and iPad.' : ''}`}`, home, homeFaq],
  ['download', releaseReady ? 'Download Arya | Available editions' : 'Arya beta access and release status', releaseReady ? `Get Arya ${esc(config.release.version)} for Mac and compare the available editions, export formats and requirements.` : 'Arya beta access, by invitation. Official release status, planned Mac requirements, mobile availability and installation guidance.', download],
  ['install', 'Install Arya | Setup guide', releaseReady ? `Step-by-step guide to installing Arya ${esc(config.release.version)} on Mac, setting up a project folder, connecting an assistant and updating.` : 'Understand Arya installation, project folders, assistant sign-in, permissions and troubleshooting before the public release.', install, installFaq, installHowTo],
  ['help', 'Arya Help | Import, playback, saving and export', 'Troubleshoot Arya imports and playback, back up projects, export videos and contact the project maintainers.', help],
  ['support', 'Support Arya development', contributionsConfigured ? 'Support development of Arya with an optional one-time contribution through the configured payment provider.' : 'Arya is free and open source under MIT. Contributions to Arya development are not open yet.', support],
  ['privacy', 'Arya | Privacy policy', 'Privacy policy for Arya by Rubix Labs, Inc.: local project files, optional feedback, browser storage, AI assistant accounts and payments.', privacy],
  ['terms', 'Arya | Terms of use', 'Terms of use for the Arya website, hosted browser editor and software provided by Rubix Labs, Inc.', terms],
  ['project', 'Arya | Project status', publicSource ? `Arya${releaseReady ? ` ${esc(config.release.version)}` : ''} release status, roadmap, known limits and open-source repository links.` : 'Current Arya development, release boundaries and the plan to publish a reviewed public repository.', project],
  ...landingPages({
    esc, button, link, faq, article, native, figures, config, releaseURL, releaseReady,
    mobileURL, mobileReady, mobileVersion, mobileProviderToken, pro, scope, publicSource, accessURL, browserEditor,
  }),
];
const css = `/assets/site.css?v=${await version('/assets/site.css')}`;
const script = `/assets/site.mjs?v=${await version('/assets/site.mjs')}`;
// The home page adds its own styles and motion. home-intro.mjs is a tiny classic script that must
// run before first paint, so it is the only blocking script on the site.
const homeHead = `<link rel="stylesheet" href="/assets/home.css?v=${await version('/assets/home.css')}"><script src="/assets/home-intro.mjs?v=${await version('/assets/home-intro.mjs')}"></script><script type="module" src="/assets/home.mjs?v=${await version('/assets/home.mjs')}"></script>`;
// Vercel Web Analytics: the event queue first, then the collector Vercel serves from this origin.
const insights = `/assets/insights.mjs?v=${await version('/assets/insights.mjs')}`;
const analytics = `<script type="module" src="${insights}"></script><script defer src="/_vercel/insights/script.js"></script>`;
pages.push(['404', 'Page not found | Arya', 'Return to Arya, see available downloads or get help.', pageHero('Error 404', 'Page not found', 'We couldn’t find a page at this address.', null, `<div class="actions">${button('/', 'Go to home')}${button('/download/', 'See downloads', 'secondary')}${link('/help/', 'Get help')}</div>`)]);

// The collapsed mobile header must apply before first paint, or the full no-script navigation renders and then
// collapses when site.mjs runs (a 0.09 layout shift on every page). site.mjs marks data-nav once the menu works;
// if it never does (module failed), the page falls back to the always-visible navigation on load.
// prepare-public.mjs hashes this exact text into the marketing content security policy.
const navBootstrap = `<script>document.documentElement.classList.add('has-navigation');(function(){var d=document.documentElement,n=typeof navigator!=='undefined'?navigator:{},u=String(n.userAgent||''),p=String(n.platform||''),t=Number(n.maxTouchPoints||0),a=/(?:^\\?|&)app=android(?:&|$)/.test(location.search)||String(document.referrer||'').indexOf('android-app://app.editwitharya/')===0;try{if(a)sessionStorage.setItem('arya_app','android');else if(sessionStorage.getItem('arya_app')==='android')a=true}catch(e){}if(a)d.dataset.app='android';else if(typeof navigator!=='undefined')d.dataset.visitorPlatform=/iPhone|iPad|iPod/i.test(u)||(/Macintosh/i.test(u)&&t>1)?'ios':/Mac/i.test(p)||/Macintosh|Mac OS X/i.test(u)?'mac':'other';addEventListener('load',function(){if(!d.dataset.nav)d.classList.remove('has-navigation')})})()</script>`;
// Preload the exact URL the stylesheet requests, or the browser fetches the font twice.
const font = '/assets/fonts/manrope-latin.woff2';
// Safari on iPhone and iPad shows its own banner for the live App Store release. Nothing is shown before release.
const appStoreId = mobileReady && /^\d+$/.test(String(mobile?.appId ?? '')) ? String(mobile.appId) : null;
const canonicalBase = safeDestination(config.siteURL, config.externalHosts);
const socialPath = '/assets/brand/link-preview.png';
let shareImage;
if (canonicalBase) {
  const png = await readFile(join(root, socialPath.slice(1)));
  if (png.length < 33 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      png.toString('ascii', 12, 16) !== 'IHDR' || png.readUInt32BE(16) !== 1200 || png.readUInt32BE(20) !== 630) {
    throw new Error('Share image must be a 1200 × 630 PNG');
  }
  shareImage = { url: new URL(socialPath, canonicalBase).href, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}
const shareAlt = 'Arya. Your edit. Every layer. The Color inspector of the Mac app, with a waveform scope and four color wheels.';
const screenshots = {
  // Use the direct-build Mac capture and the build's resolved iPhone/browser captures so JSON-LD never diverges from visible pages.
  mac: native.images['mac-motion-inspector'].src,
  ios: native.images['iphone-edit'].src,
  browser: shots[0].src,
};
const appStoreBannerRoutes = new Set(['', 'download', ...landingRoutes]);
for (const [route, title, description, body, faqEntries = null, howTo = null] of pages) {
  const canonical = canonicalBase && route !== '404' ? new URL(route ? `/${route}/` : '/', canonicalBase).href : null;
  const socialImage = canonical ? shareImage : null;
  const discovery = structuredMetadata(config, { canonical, title, description, image: socialImage, route, faqEntries, howTo, screenshots });
  const structured = discovery ? `<script type="application/ld+json">${JSON.stringify(discovery).replace(/</g, '\\u003c')}</script>` : '';
  const nav = [
    ['/#ai', 'Assistant'], ['/#suite', 'Workspaces'], ['/compare/', 'Compare'], ['/install/', 'Install'], ['/help/', 'Help'],
    ...(contributionsConfigured && route !== 'help' ? [['/support/', 'Support']] : []),
  ].map(([href, label]) => `<a href="${href}"${href === `/${route}/` ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  const footerLink = (href, label) => `<a href="${href}"${href === `/${route}/` ? ' aria-current="page"' : ''}>${label}</a>`;
  const downloadNav = releaseReady ? '/download/' : action.href;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="theme-color" content="#151615"><title>${esc(title)}</title><meta name="description" content="${esc(description)}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}"><meta property="og:type" content="website"><meta property="og:site_name" content="Arya">${socialImage ? `<meta property="og:image" content="${esc(socialImage.url)}"><meta property="og:image:width" content="${socialImage.width}"><meta property="og:image:height" content="${socialImage.height}"><meta property="og:image:alt" content="${esc(shareAlt)}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(description)}"><meta name="twitter:image" content="${esc(socialImage.url)}"><meta name="twitter:image:alt" content="${esc(shareAlt)}"><meta property="og:image:type" content="image/png"><meta property="og:locale" content="en_US">` : ''}${canonical ? `<link rel="canonical" href="${esc(canonical)}"><meta property="og:url" content="${esc(canonical)}">` : ''}${structured}${route === '404' ? '<meta name="robots" content="noindex">' : ''}${appStoreId && appStoreBannerRoutes.has(route) ? `<meta name="apple-itunes-app" content="app-id=${appStoreId}${mobileProviderToken ? `, affiliate-data=pt=${esc(mobileProviderToken)}&amp;ct=smart-banner-${esc(route || 'home')}` : ''}">` : ''}<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48"><link rel="icon" href="/assets/brand/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png"><link rel="manifest" href="/site.webmanifest">${navBootstrap}<link rel="preload" href="${font}" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="${css}"><script type="module" src="${script}"></script>${route === '' ? homeHead : ''}${analytics}</head><body class="page-${route || 'home'}"><a class="skip-link" href="#main">Skip to content</a><header class="site-header"><div class="wrap header-inner"><a class="brand" href="/" aria-label="Arya home">${mark}</a><a class="header-assistant" href="/#ai">Assistant</a><button class="menu-button" type="button" aria-controls="site-nav" aria-expanded="false">Menu</button><nav class="nav" id="site-nav" aria-label="Main navigation">${nav}</nav><a class="button small header-download" href="${downloadNav}"${route === 'download' ? ' aria-current="page"' : ''}>${releaseReady ? 'Downloads' : action.short}</a></div></header><main id="main" tabindex="-1">${body}</main><footer class="site-footer"><div class="wrap footer-grid"><div class="footer-brand"><a class="brand" href="/" aria-label="Arya home">${mark}</a><p>Direct the edit. <em>Keep every layer.</em></p></div><nav class="footer-nav" aria-label="Product"><span>Product</span><a href="/#ai">AI assistant</a><a href="/#suite">Workspaces</a><a href="/#editions">Edition comparison</a><a href="/#switch">Switching</a></nav><nav class="footer-nav" aria-label="Guides"><span>Guides</span>${footerLink('/mac/', 'Arya for Mac')}${footerLink('/ios/', 'iPhone and iPad')}${footerLink('/ai-editor/', 'AI video editor')}${footerLink('/compare/', 'Compare editors')}${footerLink('/shorts/', 'Shorts and captions')}${footerLink('/figma/', 'Figma to video')}${footerLink('/free-video-editor-no-watermark/', 'No watermark')}${footerLink('/capcut-alternative/', 'CapCut alternative')}${footerLink('/automatic-captions/', 'Automatic captions')}${footerLink('/vertical-video-editor/', 'Vertical video')}</nav><nav class="footer-nav" aria-label="Get started"><span>Get started</span>${footerLink('/download/', releaseReady ? 'Downloads' : 'Beta access and status')}${footerLink('/install/', 'Installation guide')}${footerLink('/help/', 'Help and troubleshooting')}${footerLink('/privacy/', 'Privacy policy')}${footerLink('/terms/', 'Terms of use')}</nav><nav class="footer-nav" aria-label="About"><span>About</span>${route === 'help' ? '' : footerLink('/support/', 'Support Arya')}${sourceLink}${contactLink}</nav></div><div class="wrap footer-bottom"><span>© 2026 Rubix Labs, Inc. Arya is licensed under MIT.</span><span>${releaseReady ? `Arya ${esc(config.release.version)} for Mac · macOS 14+` : 'Mac app in private beta by invitation. No public Mac download yet.'}</span></div></footer><noscript><div class="noscript">Navigation, guides and full-size workspace captures work without JavaScript. The layer illustration and form controls require JavaScript.</div></noscript></body></html>`;
  if (route === '404') await writeFile(join(root, '404.html'), html + '\n');
  else { const dir = join(root, route); await mkdir(dir, { recursive: true }); await writeFile(join(dir, 'index.html'), html + '\n'); }
}
const siteBase = config.siteURL && safeDestination(config.siteURL, config.externalHosts);
const indexable = config.indexing === true && Boolean(siteBase);
await writeFile(join(root, 'robots.txt'), indexable ? `User-agent: *\nAllow: /\nDisallow: /editor/\nDisallow: /api/\nSitemap: ${new URL('/sitemap.xml', siteBase).href}\n` : 'User-agent: *\nDisallow: /\n');
const validIsoDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
if (indexable) {
  const entries = pages.filter(([route]) => route !== '404').map(([route]) => {
    const lastmod = pageLastModified[route];
    if (!validIsoDate(lastmod)) throw new Error(`Missing or invalid sitemap lastmod date for route "${route}"`);
    return `  <url><loc>${esc(new URL(route ? `/${route}/` : '/', siteBase).href)}</loc><lastmod>${lastmod}</lastmod></url>`;
  });
  await writeFile(join(root, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}\n</urlset>\n`);
}
else await rm(join(root, 'sitemap.xml'), { force: true });
const manifestIcons = [
  { src: '/assets/brand/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
  { src: '/assets/brand/apple-touch-icon.png', sizes: '180x180', type: 'image/png', purpose: 'any' },
  { src: '/assets/brand/icon.png', sizes: '1024x1024', type: 'image/png', purpose: 'any' },
];
for (const icon of manifestIcons) {
  const bytes = await readFile(join(root, icon.src.slice(1)));
  if (icon.type === 'image/png') {
    const [w, h] = icon.sizes.split('x').map(Number);
    if (bytes.length < 33 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
        bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.readUInt32BE(16) !== w || bytes.readUInt32BE(20) !== h) {
      throw new Error(`Manifest icon ${icon.src} must be a ${w} × ${h} PNG`);
    }
  }
}
const manifest = {
  id: '/',
  name: config.brand,
  short_name: config.brand,
  description: 'Open-source video, color, motion and shorts editor.',
  lang: 'en',
  dir: 'ltr',
  start_url: '/',
  scope: '/',
  display: 'browser',
  background_color: '#151615',
  theme_color: '#151615',
  icons: manifestIcons,
};
await writeFile(join(root, 'site.webmanifest'), JSON.stringify(manifest, null, 2) + '\n');
await writeDiscoveryFiles(root, config);
console.log(`Built ${pages.length} static pages. Release ${releaseDestination(config) ? 'configured' : 'unavailable'}. Beta access ${accessURL ? 'links to the configured form' : 'shows the unconnected placeholder'}. Contributions ${contributionsConfigured ? 'configured' : 'not open'}. ${indexable ? 'Search indexing is allowed and sitemap.xml lists the pages.' : 'Search indexing is disabled by robots.txt.'}`);
