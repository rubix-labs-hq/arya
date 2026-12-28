import { appStoreCampaignURL } from '../assets/config.mjs';
// Home page. Every product claim here must be true of the code today; see site/README.md.
// Downloads are free with optional contributions. Checkout controls require a configured provider.
//
// The page answers one question: is Arya a real editor I can use on my device today, and what
// does it cost? The order follows that: availability, the app on each device, the assistant,
// the six pages the app is built from, then limits and answers.
export const footageCredit = 'Footage: <cite>Tears of Steel</cite>, (CC) Blender Foundation, <a href="https://mango.blender.org/" rel="noopener noreferrer">mango.blender.org</a>, licensed <a href="https://creativecommons.org/licenses/by/3.0/" rel="noopener noreferrer">CC BY 3.0</a>.';
export const betaRequestsClosed = 'Beta requests open when the form on the download page is connected.';

// Every assistant claim on the home page is in this object, so it can be reviewed and changed in
// one place. The assistant is in the native apps (Mac, plus iPad and iPhone while the App Store
// release is live) and the local browser editor. The hosted browser editor has none.
const assistantProviders = 'Claude Code, Codex or Google Antigravity';
export const assistantCopy = {
  providers: assistantProviders,
  scope: 'In the Mac app and the local browser editor',
  scopeMobile: 'In the Mac, iPad and iPhone apps and the local browser editor',
  heading: 'Edit with your AI account.',
  lead: 'Select some clips, a title or a stretch of the timeline and say what you want changed. The assistant looks at your selection, playhead, transcript and rendered frames, then makes the edit with the same timeline operations you use by hand.',
  points: [
    ['See what it did.', 'A card lists what changed, and one Undo takes it all back.'],
    ['Use your own account.', `Connect ChatGPT where offered, or ${assistantProviders} on a Mac. Arya includes no AI credits.`],
    ['Always optional.', 'You can edit and export without connecting an account.'],
  ],
  // Shown after the account point while the App Store release is live. It names no CLI provider,
  // because those run on a Mac.
  mobilePoint: ['On iPad and iPhone.', 'Use ChatGPT where offered, an Anthropic API key, or a connection to Arya on your Mac.'],
  ask: 'Open Ask Arya from the top bar on any editor page. For suggestions about a clip, right-click it on Mac, or press and hold it on a touch screen. When the edit is done, a card shows what changed, with Undo on it. Turn on Preview if you want to look before you choose Apply or Discard.',
  card: 'Assistant editing with your own AI account.',
  hostedLimit: 'The browser editor has no assistant, Figma import or transcription.',
  link: ['/install/#accounts', 'How assistant sign-in works'],
  // The "AI assistant" row of What works where: Mac app, local browser editor, hosted browser editor.
  editions: [
    `Sign in with ChatGPT, or connect your own ${assistantProviders} account. It makes ordinary timeline edits you can undo.`,
    `Sign in with ChatGPT, or connect your own ${assistantProviders} account through the local server.`,
    'Not available in the hosted browser editor.',
  ],
  faq: ['Do I need an AI subscription?', `No. Editing, grading, motion, audio and export all work without an assistant. Connecting ChatGPT or your own ${assistantProviders} account is optional.`],
};

// Arya Pro in the App Store edition. Every Pro sentence on the site comes from here and shows only
// when config.mobileRelease.pro is true and the App Store release is live. Which devices a sentence
// names comes from storeScope below, because the Mac App Store edition is released separately. The
// direct Mac download and the browser editor never need Pro. Prices vary by storefront, so no page
// states one.
export const proCopy = {
  short: 'Free editing and 1080p export. Arya Pro adds 4K, ProRes and HDR.',
  store: 'In the App Store edition, editing and 1080p export are free, and Arya Pro adds 4K, ProRes and HDR export.',
  storeMobile: 'On iPhone and iPad, editing and 1080p export are free, and Arya Pro adds 4K, ProRes and HDR export.',
  macStoreLater: 'Arya Pro starts there with version 1.2.0.',
  free: 'Editing and export up to 1080p are free, with no watermark, ads or account.',
  adds: 'Arya Pro adds export above 1080p (4K and up to 8K), Apple ProRes 422, 422 HQ and 4444, and HDR10 (PQ) and HLG delivery.',
  universal: 'One Arya Pro purchase covers iPhone, iPad and the Mac App Store edition.',
  plans: 'Choose a monthly plan, a yearly plan with a one-week free trial, or a one-time lifetime purchase. Plans and prices are shown in the app.',
  early: 'If you installed Arya from the App Store before version 1.2.0, Arya Pro is included at no charge.',
  direct: 'The Mac download from this site and the browser editor stay free and never need Arya Pro.',
};

// Each release channel is stated by itself. The Mac App Store edition shares the App Store listing
// with iPhone and iPad but passes App Review on its own schedule, so config.macAppStoreRelease
// records what is live there: { version, build, pro }. Its copy shows only beside Arya Pro copy.
// Without a valid object, no page names a Mac App Store version and no sentence says Arya Pro
// covers that edition.
export function storeScope(config, pro) {
  const store = config?.macAppStoreRelease;
  const stated = Boolean(store) && typeof store === 'object' && store.ready !== false && typeof store.version === 'string' && /^\d+\.\d+(?:\.\d+)?$/.test(store.version);
  const macVersion = pro === true && stated ? store.version : null;
  const macPro = macVersion !== null && store.pro === true;
  return {
    macVersion, macPro,
    where: macPro ? 'In the App Store edition' : 'On iPhone and iPad',
    edition: macPro ? 'In the App Store edition for iPhone, iPad and Mac' : 'On iPhone and iPad',
    store: macPro ? proCopy.store : proCopy.storeMobile,
    universal: macPro ? proCopy.universal : '',
    // One line for the Mac App Store edition, with its own version. Empty when nothing is recorded.
    macStore: macVersion === null ? '' : macPro
      ? `Mac App Store · Version ${macVersion}. The same free tier and Arya Pro as on iPhone and iPad.`
      : `Mac App Store · Version ${macVersion}. Free to edit and export, with optional tips. ${proCopy.macStoreLater}`,
  };
}

// The launch film. Its narration says Arya is free for Mac, on iPhone and iPad, and open source,
// so the home page shows it only while all three are true. What is in it is recorded in
// assets/film/README.md.
export const launchFilmCopy = {
  heading: 'Why Arya exists.',
  lead: 'A 75 second film with sound, from a single shot in 1895 to the edit you make today.',
  description: 'The Arya launch film, 75 seconds with narration and music. The narration appears on screen as it is spoken.',
  width: 1920, height: 1080,
};

// The six pages of the app, in the order of its tab bar.
export const pageNames = ['Media', 'Edit', 'Motion', 'Color', 'Audio', 'Deliver'];

// The official Homebrew tap installs the same signed, notarized DMG as the direct download.
export const brewCommand = 'brew install --cask rubix-labs-hq/tap/arya';

// Copyable Homebrew one-liner row. The command stays alone in its <code> element so
// assets/insights.mjs counts both manual copies and Copy button clicks. Each token is wrapped in a
// <span> so narrow screens wrap between words, never inside --cask.
export function brewRowMarkup({ placement, home = false, label = 'Homebrew' } = {}) {
  const tokens = brewCommand.split(' ').map(token => `<span>${token}</span>`).join(' ');
  const attrs = placement ? ` data-placement="${placement}"` : '';
  if (home) {
    return `<div class="hero-brew" id="hero-brew" data-brew-row${attrs}><span class="hero-brew-label">${label}</span><code class="hero-brew-command" id="brew-command" data-brew-command${attrs}>${tokens}</code><button type="button" class="hero-brew-copy" id="copy-brew" data-brew-copy><span data-copy-label>Copy</span><span class="sr-only"> Homebrew command</span></button><span class="sr-only" id="copy-brew-status" data-brew-status role="status" aria-live="polite"></span></div>`;
  }
  return `<div class="hero-brew" data-brew-row${attrs}><span class="hero-brew-label">${label}</span><code class="hero-brew-command" data-brew-command${attrs}>${tokens}</code><button type="button" class="hero-brew-copy" data-brew-copy><span data-copy-label>Copy</span><span class="sr-only"> Homebrew command</span></button><span class="sr-only" data-brew-status role="status" aria-live="polite"></span></div>`;
}

export function primaryAction(releaseReady, accessURL) {
  if (releaseReady) return { href: '/download/#mac', label: 'Download for Mac', short: 'Download for Mac' };
  return { href: '/download/#access', label: accessURL ? 'Request beta access' : 'Beta access', short: accessURL ? 'Request access' : 'Beta access' };
}

// Native screens are captured from one app version. When a downloadable version is older or
// newer, the caption says so. It never describes a version that is not available. It also names
// the sample projects on screen, says what their media is, and says when a screen comes from a
// build other than the one this site offers.
const minorVersion = value => String(value || '').split('.').slice(0, 2).join('.');
const listed = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
export function nativeCaptureNote({ native, shown = null, releaseReady = false, version = null, mobileURL = null, mobileVersion = null }) {
  const devices = mobileURL ? 'Mac, iPad and iPhone' : 'Mac';
  const items = (shown || Object.keys(native.images)).map(id => native.images[id] || native.clips?.[id]);
  const projects = [...new Set(items.map(item => item.project))];
  const media = [...projects.map(name => native.projects?.[name]), ...new Set(items.map(item => native.editions?.[item.edition]))].filter(Boolean).join(' ');
  const differing = [];
  if (releaseReady && minorVersion(version) !== minorVersion(native.version)) differing.push(`Arya ${version} for Mac`);
  if (mobileURL && minorVersion(mobileVersion) !== minorVersion(native.version)) differing.push(`Arya ${mobileVersion} for iPhone and iPad`);
  const current = differing.length === 2 && version === mobileVersion
    ? ` The current download is Arya ${version} for Mac, iPhone and iPad. Screens in that version can differ.`
    : differing.length === 2
    ? ` The current downloads are ${differing.join(' and ')}. Screens in those versions can differ.`
    : differing.length === 1 ? ` The current download is ${differing[0]}. Screens in that version can differ.` : '';
  return `Captured from Arya ${native.version} on ${devices}, ${native.captured}, with the ${listed(projects)} sample project${projects.length > 1 ? 's' : ''}.${media ? ` ${media}` : ''}${current}`;
}

// Release and capture versions use numeric major.minor or major.minor.patch.
export function atLeastMinor(version, minimum) {
  if (typeof version !== 'string' || !/^\d+\.\d+(?:\.\d+)?$/.test(version)) return false;
  const [major, minor] = version.split('.').map(Number);
  const [requiredMajor, requiredMinor] = minimum.split('.').map(Number);
  return major > requiredMajor || (major === requiredMajor && minor >= requiredMinor);
}

export function homeFaqEntries({ releaseReady = false, version = null, mobileURL = null, mobileVersion = null, pro = false, scope = storeScope(null, pro), publicSource = null, accessURL = null, browserEditor = null } = {}) {
  const downloadAnswer = releaseReady
    ? `Yes. Arya ${version} for Mac is on the <a href="/download/">download page</a> with its version, requirements and SHA-256 checksum. It is free, signed, notarized and licensed under MIT. ${mobileURL ? `Arya ${mobileVersion} is also available on the App Store for iPhone and iPad.${pro ? ` ${scope.store}` : ''}` : 'iPhone and iPad builds are coming later.'}`
    : `${mobileURL ? 'Not for Mac yet. The Mac app is in a private beta by invitation. It' : 'Not yet. Arya is in a private beta by invitation. The Mac app'} needs final interface checks, a signed package and Apple notarization before a public download. ${accessURL ? 'You can request beta access on the download page.' : betaRequestsClosed}${mobileURL ? ` Arya ${mobileVersion} is available on the App Store for iPhone and iPad.${pro ? ` ${scope.store}` : ''}` : ''}`;
  const hostedDiff = browserEditor
    ? ' The hosted browser editor at /editor/ keeps projects in your browser storage and has no AI assistant, Figma import, transcription, shorts tools or audio cleanup.'
    : ' A hosted browser editor is not enabled on this site.';
  const hostedFootage = browserEditor
    ? ' In the hosted browser editor, files stay in your browser profile storage.'
    : '';
  return [
    ['Can I download Arya now?', downloadAnswer],
    ['What is the difference between the Mac app and the browser editor?', `The Mac app and the local browser editor (run from source) support local project folders, AI assistant connections, Figma imports and local transcription.${hostedDiff}`],
    assistantCopy.faq,
    ['Where does my footage go?', `On Mac, your project file and media stay in the local folder you choose.${hostedFootage} Nothing is uploaded unless you send a prompt to your connected AI provider, or the Mac app transcribes a language your Mac cannot recognize on device, which sends that audio to Apple. Read the <a href="/privacy/">privacy policy</a> for details.`],
    ['Is Arya really free and open source?', publicSource ? (pro ? `Arya is open source under the MIT license, and the full source code is on GitHub. The Mac download from this site and the browser editor are free, with no subscriptions, watermarks or paid tiers. ${scope.edition}, editing and export up to 1080p are free, with no watermark, ads or account. ${proCopy.adds} ${proCopy.plans}` : 'Yes. Arya is released under the MIT license with no subscriptions, watermarks or paid tiers. The full source code is on GitHub.') : 'The repository is currently private. The plan is to publish it after a review of history, dependencies and licenses.'],
  ];
}

export function productHome({ esc = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char])), button, link, faq, stage, shots, figures, native, film = null, releaseURL = null, releaseReady = Boolean(releaseURL), publicSource = null, accessURL = null, browserEditor = null, mobileURL = null, mobileVersion = null, mobileProviderToken = null, pro = false, scope = storeScope(null, pro), contributionsConfigured = false, version = null, size = '104 MB', minimumOS = 'macOS 14', architectures = 'Apple silicon and Intel' }) {
  if (!Array.isArray(shots) || shots.length !== 4 || shots[0].id !== 'edit') throw new Error('The home gallery needs four verified captures, starting with Edit');
  const nativeIds = ['mac-color', 'mac-edit', 'ipad-color', 'iphone-edit', 'mac-color-inspector', 'mac-motion-inspector', 'mac-media-panel', 'ipad-color-inspector', 'iphone-deliver'];
  if (!native?.images || nativeIds.some(id => !native.images[id])) throw new Error('The home page needs every native capture listed in assets/product/native.json');
  if (!native.clips?.['after-the-tide']) throw new Error('The home page needs the exported clip listed in assets/product/native.json');
  // What a visitor can see: iPad and iPhone screens and the iPhone export appear only while the App Store release is live.
  const shownIds = mobileURL ? [...nativeIds, 'after-the-tide'] : nativeIds.filter(id => native.images[id].device === 'Mac');
  const action = primaryAction(releaseReady, accessURL);
  const shot = id => native.images[id];
  // A capture that shows a sample project's picture says what that picture is, in its own caption.
  const pictured = item => {
    if (!item.still) return '';
    return native.stills?.[item.project] ? ` ${native.stills[item.project]}` : '';
  };

  // A browser editor figure. It is always labelled as such and never sits under a device name.
  // The assistant figure says Local browser editor, because the hosted editor has no assistant.
  const figure = (id, label = 'Browser editor') => {
    const item = figures[id];
    if (!item) throw new Error(`Missing chapter figure ${id}`);
    return `<figure class="chapter-figure figure-${id}"><a href="${item.src}" class="figure-link"><img src="${item.src}" alt="${item.alt}" width="${item.width}" height="${item.height}" loading="lazy" decoding="async"></a><figcaption>${label ? `<span class="plate-label">${label}</span> ` : ''}${item.caption}</figcaption></figure>`;
  };
  // A native capture, labelled with its device. `small` swaps in a detail of the same screen on phones.
  // sizes is the slot the image draws in; with item.srcset the browser fetches the smallest copy that fills it.
  const picture = (item, { small = null, alt = item.alt, eager = false, priority = false, sizes = null } = {}) => `<picture>${small ? `<source media="(max-width:760px)" srcset="${small.src}" width="${small.width}" height="${small.height}">` : ''}<img src="${item.src}"${item.srcset && sizes ? ` srcset="${item.srcset}" sizes="${sizes}"` : ''} alt="${alt}" width="${item.width}" height="${item.height}"${eager ? '' : ' loading="lazy"'}${priority ? ' fetchpriority="high"' : ''} decoding="async"></picture>`;
  const plate = (id, note = '') => {
    const item = shot(id);
    return `<figure class="plate plate-${id}"><div class="plate-frame">${picture(item)}</div><figcaption><span class="plate-label">${item.label}</span> ${item.caption}${pictured(item)}${note ? ` ${note}` : ''}</figcaption></figure>`;
  };
  // A clip the native app exported. It plays only when the visitor starts it.
  const clipFigure = id => {
    const clip = native.clips[id];
    return `<figure class="chapter-figure figure-clip"><video controls playsinline preload="none" poster="${clip.poster}" width="${clip.width}" height="${clip.height}" aria-label="${clip.description}"><source src="${clip.src}" type="video/mp4"><a href="${clip.src}">Open the exported clip</a></video><figcaption><span class="plate-label">${clip.label}</span> ${clip.caption} ${native.projects?.[clip.project] || ''}</figcaption></figure>`;
  };
  const launchFilm = film && releaseReady && mobileURL && publicSource
    ? `<section class="launch-film" id="film" aria-labelledby="launch-film-heading">
<div class="wrap">
<div class="section-head"><h2 id="launch-film-heading">${launchFilmCopy.heading}</h2><p>${launchFilmCopy.lead}</p></div>
<figure class="launch-film-figure"><video controls playsinline preload="none" poster="${film.poster}" width="${launchFilmCopy.width}" height="${launchFilmCopy.height}" aria-label="${launchFilmCopy.description}"><source src="${film.src}" type="video/mp4"><a href="${film.src}">Download the launch film</a></video></figure>
</div>
</section>
`
    : '';
  const gallery = shots.map((item, index) => `<a class="workspace-tab" href="${item.src}" data-workspace="${item.id}" data-src="${item.src}" data-alt="${item.alt}" data-caption="${item.caption}" aria-current="${index === 0}" aria-controls="workspace-image workspace-caption">${item.label}</a>`).join('');

  const releaseLine = releaseReady
    ? `${minimumOS} or later · free · ${architectures}`
    : `Private beta for Mac, by invitation. The public Mac download is not available yet.${accessURL ? '' : ` ${betaRequestsClosed}`}`;
  const captureNote = nativeCaptureNote({ native, shown: shownIds, releaseReady, version, mobileURL, mobileVersion });

  // The App Store listing is shared with the Mac App Store edition, so the label names the Mac only
  // while that edition has a recorded live version (storeScope). Its version and Arya Pro terms stay
  // on the download page; the hero version line belongs to the direct download.
  const storeLabel = scope.macVersion ? 'App Store for iPhone, iPad and Mac' : 'App Store for iPhone and iPad';
  const heroActions = [
    browserEditor ? `<a class="button afterglow-demo" data-placement="home-afterglow" href="${browserEditor}?demo=afterglow">Try a 6-second edit</a>` : '',
    releaseReady && releaseURL
      ? `<a class="button" data-placement="site-home-hero" href="${releaseURL}" data-direct-download>Download Arya for Mac</a>`
      : button(action.href, action.label),
    mobileURL ? button(esc(appStoreCampaignURL(mobileURL, 'site-home-hero', mobileProviderToken)), storeLabel, 'secondary hero-ios') : '',
  ].join('');
  // The Homebrew one-liner installs the same notarized DMG from the official tap, so it shows only
  // beside a ready release.
  const brewRow = releaseReady && publicSource
    ? brewRowMarkup({ placement: 'site-home-hero', home: true })
    : '';

  // The illustrated Edit page with Ask Arya shows in the hero only while a Mac release that has Ask
  // Arya is downloadable. Without it, the family of real captures takes the hero instead.
  const studioShown = releaseReady && atLeastMinor(version, '1.3');
  // The sample project's exported frame dresses the hero, the studio viewer and the closing. It is
  // shown only while the App Store release is live, because the clip came from Arya on iPhone.
  const tide = native.clips['after-the-tide'];
  const still = (className, lazy = true) => mobileURL ? `<img class="${className}" src="${tide.poster}" alt="" width="${tide.width}" height="${tide.height}"${lazy ? ' loading="lazy"' : ''} decoding="async">` : '';

  // The app on each device. iPad and iPhone screens appear only while the App Store release is live.
  const eager = !studioShown;
  const layer = (id, kind, options) => `<div class="family-layer family-${kind}"><a class="family-tag" href="${shot(id).src}" aria-label="${shot(id).label}. Open the capture at full size.">${shot(id).label}</a>${picture(shot(id), options)}</div>`;
  const family = `<figure class="family${mobileURL ? '' : ' family-solo'}">
<div class="family-stage">
${mobileURL ? `${layer('iphone-edit', 'iphone', { eager, sizes: '(max-width:760px) min(51.5vw,212px), (max-width:1100px) 12vw, 90px' })}
${layer('ipad-color', 'ipad', { small: shot('ipad-color-inspector'), alt: 'The Color inspector on iPad with the grade for Coastal arrival open.', eager, sizes: '(max-width:1100px) 22.3vw, 166px' })}
` : ''}${layer('mac-color', 'mac', { small: shot('mac-color-inspector'), alt: 'The Color inspector on Mac with a waveform and four color wheels for Coastal arrival.', eager, priority: eager, sizes: mobileURL ? '(max-width:1100px) 73vw, 540px' : '(max-width:1100px) 91vw, 670px' })}
</div>
<figcaption class="credit">${captureNote}</figcaption>
</figure>`;

  // An illustration of Ask Arya on the Edit page, drawn in HTML and played by assets/home.mjs. It
  // follows the shipped flow: right-click a clip, Add to Ask Arya, ask, then a reply with a card of
  // what changed and Undo. Everything inside is hidden from assistive technology; the caption says
  // what it is.
  const icon = {
    ask: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
    add: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z M8 5v4M6 7h4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
    spark: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2l1.4 3.6L13 7l-3.6 1.4L8 12l-1.4-3.6L3 7l3.6-1.4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
    send: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3m0 0L4 7m4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    cursor: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 2l13 7.5-6 1.3-2.8 5.7z" fill="#f2f0e9" stroke="#151615" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  };
  const track = (name, clip, tall = false) => `<div class="track${tall ? ' track-tall' : ''}"><b>${name}</b><div class="lane">${clip}</div></div>`;
  const studio = studioShown ? `<figure class="studio-demo" data-build="studio" aria-labelledby="studio-note">
<div class="studio" aria-hidden="true" data-studio>
<div class="studio-bar"><span class="lights"><i></i><i></i><i></i></span><span class="studio-project">After the Tide</span><span class="studio-tabs">${pageNames.map(name => `<span${name === 'Edit' ? ' class="is-on"' : ''}>${name}</span>`).join('')}</span><span class="studio-ask">${icon.ask}Ask Arya</span></div>
<div class="studio-body">
<div class="studio-main">
<div class="viewer"><div class="viewer-frame" data-viewer>${still('viewer-still')}</div><div class="transport"><span class="tc" data-tc>00:00:00:00</span><span class="transport-buttons"><svg viewBox="0 0 16 16"><path d="M4 3v10M13 3 6 8l7 5z" fill="currentColor"/></svg><svg viewBox="0 0 16 16"><path d="M5 3v10l8-5z" fill="currentColor"/></svg><svg viewBox="0 0 16 16"><path d="M12 3v10M3 3l7 5-7 5z" fill="currentColor"/></svg></span><span class="tc tc-dim">16:9 HD · 30 fps</span></div></div>
<div class="timeline"><div class="ruler">${['0:00', '0:02', '0:04', '0:06', '0:08', '0:10', '0:12', '0:14'].map(mark => `<span>${mark}</span>`).join('')}</div>
${track('Subtitle', '<span class="clip clip-title">A COASTAL STORY</span>')}
${track('Titles', '<span class="clip clip-title">AFTER THE TIDE</span>')}
${track('Design', '<span class="clip clip-title">Amber rule</span>')}
${track('Picture', '<span class="clip clip-picture" data-picture>Coastal arrival<span class="graded-dot"></span></span>', true)}
${track('Audio 1', '')}
<div class="playhead" data-playhead><i></i></div></div>
</div>
<div class="studio-panel"><div class="panel-head">Ask Arya<span class="panel-tag">Illustrative</span></div><div class="thread" data-thread><p class="thread-empty">Select clips, a title or a range and say what should change.</p></div><div class="composer"><div class="composer-chips" data-chips></div><div class="composer-row"><span class="composer-text" data-typed></span><span class="caret"></span><span class="send">${icon.send}</span></div></div></div>
</div>
<div class="fake-cursor" data-cursor>${icon.cursor}</div>
<div class="context-menu" data-menu><span data-add>${icon.add}Add to Ask Arya</span><span class="has-sub">${icon.spark}Ask Arya</span><span>Split at playhead</span><span>Copy grade</span></div>
</div>
<figcaption class="studio-note" id="studio-note">An illustration of Ask Arya on the Edit page of the Mac app. It is drawn by this page and does not run Arya or call an AI model.${mobileURL ? ' The picture is from the After the Tide sample project.' : ''} <button type="button" class="studio-replay" data-replay hidden>Replay</button></figcaption>
</figure>` : '';

  // What a cut needs, each with a small drawing. Every card restates a capability the six pages
  // and the table below already describe.
  const cards = [
    ['magnet', '<i class="c1"></i><i class="c2"></i><i class="c3"></i><i class="c4"></i>', 'Magnetic timeline', 'Gaps close as you cut. Turn it off for free track placement.'],
    ['keys', '<svg viewBox="0 0 240 120"><path class="curve" d="M16 100 C 90 100, 110 20, 224 20"/><circle cx="16" cy="100" r="5"/><circle cx="224" cy="20" r="5"/><circle class="dot" cx="224" cy="20" r="6"/></svg><code>wiggle(2, 30)</code>', 'Keyframes and expressions', 'Easing presets, value and speed graphs, and expressions on any property.'],
    ['nodes', '<svg viewBox="0 0 240 120"><path d="M20 60H70M110 60h20M130 60c10 0 10-30 26-30M130 60c10 0 10 30 26 30M194 30c14 0 14 30 26 30M194 90c14 0 14-30 26-30"/><path class="flow" d="M20 60H70M110 60h20c10 0 10-30 26-30M194 30c14 0 14 30 26 30"/><g class="n1"><rect x="68" y="45" width="44" height="30" rx="7"/><text x="90" y="60">01</text></g><g><rect x="153" y="15" width="44" height="30" rx="7"/><text x="175" y="30">Q</text></g><g><rect x="153" y="75" width="44" height="30" rx="7"/><text x="175" y="90">W</text></g></svg>', 'Node color', 'Serial, parallel and layer-mixer graphs with qualifiers and windows.'],
    ['scope', '<i></i>'.repeat(32), 'Four live scopes', 'Waveform, RGB parade, vectorscope and histogram.'],
    ['lufs', '<div class="meter"><i></i><b></b></div><span class="readout">-14.0 <small>LUFS</small></span>', 'Loudness targets', 'Measure integrated LUFS and true peak, then normalize to -14, -16 or -23 LUFS.'],
    ['multicam', '<i></i>'.repeat(9), 'Multicam', 'Up to nine angles, synced by their audio.'],
    ['shorts', '<div class="wide"><i class="frame"></i></div><p class="caption-line"><span>Cut</span> <span>long</span> <span>talks</span> <span>into</span> <span>shorts</span></p>', 'Shorts and captions', '9:16, 1:1 and 16:9 compositions with tracked reframing and four caption styles.'],
    ['track', '<i class="target"></i><i class="box"></i><span>Box tracker</span>', 'Point and box tracker', 'Pin titles and shapes to something that moves.'],
  ].map(([kind, art, title, text]) => `<li class="card reveal"><div class="viz viz-${kind}" aria-hidden="true">${art}</div><h3>${title}</h3><p>${text}</p></li>`).join('');
  const craft = `<div class="pixel-band to-paper" aria-hidden="true"><canvas></canvas></div>
<section class="craft" aria-labelledby="craft-heading">
<div class="wrap">
<h2 class="craft-title" id="craft-heading">The tools, <span>at a glance.</span></h2>
<p class="craft-lead">Shorts, transcription and audio cleanup need the native app${mobileURL ? 's' : ''} or the local browser editor. <a href="#editions">See what works where</a>.</p>
<ul class="cards">${cards}</ul>
</div>
</section>
`;

  // The six pages. Copy is the reviewed suite and craft copy; each screen is labelled with where it was captured.
  // Layouts: plate (copy beside a native panel), duo (copy and a browser figure beside a native panel),
  // side (copy beside a browser figure), wide (copy above a whole window), text (copy only).
  const chapters = [
    {
      id: 'media', statement: 'Import, skim and drop onto any track.',
      text: `On Mac, drag files into Arya or use Import Media. Skim each clip in the media browser, then drag the one you want onto a track. Your project file and media stay in the local folder you choose.${mobileURL ? ' On iPhone and iPad, add media from Files or Photos.' : ''}`,
      highlights: ['Skim in the media browser', 'Drag onto any track', 'Local project folders'],
      layout: 'plate', plate: plate('mac-media-panel'),
    },
    {
      id: 'edit', statement: 'Cut on a magnetic multitrack timeline.',
      text: 'The magnetic timeline closes gaps as you cut. Switch it off and clips stay where you put them. Skim across every track, and trim with blade, ripple, roll, slip and slide tools. Arya also has snapping, markers, automatic proxies, nested compositions and multicam, with up to nine angles synced by audio.',
      highlights: ['Magnetic timeline (toggleable)', 'Live timeline skimming', 'Drag-and-drop tracks', 'Right-click menus'],
      layout: 'wide', figure: `<figure class="chapter-figure figure-mac-edit"><a class="figure-link" href="${shot('mac-edit').src}">${picture(shot('mac-edit'))}</a><figcaption><span class="plate-label">${shot('mac-edit').label}</span> ${shot('mac-edit').caption}${pictured(shot('mac-edit'))}</figcaption></figure>`,
    },
    {
      id: 'motion', statement: 'Keyframes, expressions and vector layers.',
      text: 'Animate position, scale, rotation and opacity with easing presets, or shape your own curves in the value and speed graphs. Write expressions such as <code>wiggle(2, 30)</code>, parent layers to nulls, draw masks and use alpha or luma track mattes. Pin a title or shape to something that moves with the point or box tracker.',
      highlights: ['Value & speed graphs', 'Expressions', 'Masks & track mattes', 'Point & box tracker'],
      layout: 'duo', plateFirst: true, plate: plate('mac-motion-inspector'), figure: figure('motion'),
    },
    {
      id: 'color', statement: 'Grade with nodes, then check the scopes.',
      text: 'Build serial, parallel and layer-mixer graphs. Each corrector has its own lift, gamma, gain and offset wheels, curves, HSL qualifier and circle, rectangle or linear window. Load a .cube LUT, copy a grade to other clips, and check it all on the waveform, RGB parade, vectorscope and histogram.',
      highlights: ['Serial, parallel & layer nodes', '.cube LUTs', 'Four live scopes'],
      layout: 'duo', plateFirst: true, plate: plate('mac-color-inspector'), figure: figure('color'),
    },
    {
      id: 'audio', statement: 'Mix to a loudness target.',
      text: 'Every track has a fader, pan and an effect rack with parametric EQ, compressor, gate, de-esser, limiter, reverb and delay. Use denoise and voice cleanup on rough dialogue. Then measure integrated LUFS and true peak, and normalize clips to -14, -16 or -23 LUFS.',
      highlights: ['Track effect rack', 'Denoise & voice cleanup', 'LUFS normalization'],
      layout: 'side', figure: figure('audio'),
    },
    {
      id: 'deliver', statement: 'Export the file you need.',
      text: `Arya reads and writes FCPXML, OpenTimelineIO, SRT and WebVTT, and exports H.264, HEVC, ProRes 422, 422 HQ and 4444, GIF, PNG sequences, WAV and AAC. <a href="#editions">What each edition exports</a> is listed below.${pro && mobileURL ? ` ${scope.store}` : ''}`,
      highlights: ['FCPXML & OpenTimelineIO', 'ProRes 4444 & PNG alpha', 'SRT & WebVTT'],
      layout: mobileURL ? 'duo' : 'text', plate: mobileURL ? plate('iphone-deliver') : '', figure: mobileURL ? clipFigure('after-the-tide') : '',
    },
  ].map((chapter, index) => {
    const name = pageNames[index];
    const highlights = chapter.highlights?.length
      ? `<ul class="chapter-highlights" aria-label="${name} highlights">${chapter.highlights.map(item => `<li>${item}</li>`).join('')}</ul>`
      : '';
    return `<article class="chapter chapter-${chapter.layout}" id="${chapter.id}" aria-labelledby="${chapter.id}-heading" data-chapter>
<div class="chapter-head"><h3 id="${chapter.id}-heading"><em>${name}</em> <span>${chapter.statement}</span></h3><div class="chapter-detail"><p>${chapter.text}</p>${highlights}</div></div>
${chapter.plateFirst ? `${chapter.plate}${chapter.figure}` : `${chapter.figure || ''}${chapter.plate || ''}`}
</article>`;
  }).join('\n');
  const rail = pageNames.map(name => `<a href="#${name.toLowerCase()}">${name}</a>`).join('');

  const whatWorksWhere = [
    ['Editing', 'Magnetic multitrack timeline (toggleable), live skimming, drag-and-drop from Media to tracks, context-aware right-click menus, local project folders, automatic proxies, FCPXML and OTIO, CMX 3600 EDL export, ProRes 4444 and PNG alpha export.', pro ? 'Magnetic multitrack timeline, local Files folders, FCPXML and OTIO. Free up to 1080p; Arya Pro adds 4K to 8K, ProRes and HDR.' : 'Magnetic multitrack timeline, local Files folders, FCPXML and OTIO. Free core editing and export.', 'Full timeline, proxies and render queue via local server. ProRes 4444 and PNG alpha export, plus CMX 3600 EDL.', 'Full timeline in browser storage (IndexedDB). FCPXML and OTIO, CMX 3600 EDL export. Exports H.264, HEVC, WAV and AAC up to 5 minutes.'],
    ['Color', 'Serial, parallel and layer-mixer nodes, wheels, curves, HSL qualifiers, windows, .cube LUTs, four scopes and reference matching.', 'Wheels, curves, serial, parallel and layer-mixer nodes, qualifiers, windows, .cube LUTs and four live scopes.', 'Included (renders Rec. 709).', 'Included (renders Rec. 709).'],
    ['Motion', 'Keyframes, value and speed graphs, expressions, vector titles and shapes, masks, track mattes, parenting, point and box tracker.', 'Keyframes, value and speed graphs, expressions, vector titles and shapes, masks, track mattes and point or box tracker.', 'Included (point and box tracker; no planar tracker).', 'Included (point and box tracker; no planar tracker).'],
    ['Audio', 'Track mixer, EQ, dynamics, reverb, delay, denoise, voice cleanup, LUFS and true-peak metering, normalize to -14, -16 or -23 LUFS.', 'Track mixer, EQ, dynamics, reverb, delay, denoise, voice cleanup, LUFS metering and normalization.', 'Included, with offline LUFS measurement and normalization.', 'Track mixer, effects, loudness metering and normalization. No denoise or voice cleanup.'],
    ['Shorts and transcription', '9:16, 1:1 and 16:9 compositions, reframing, four caption styles, and transcription with Apple Speech, on device where the Mac supports it.', '9:16, 1:1 and 16:9 compositions, reframing, four caption styles and Apple Speech transcription.', 'Included, with local transcription when whisper.cpp is installed.', 'Manual 16:9, 9:16, 1:1 or custom aspect ratios, four caption styles, SRT and WebVTT. No transcription or shorts tools.'],
    ['AI assistant', assistantCopy.editions[0], 'Sign in with ChatGPT, Anthropic API key, or a paired Mac over HTTPS.', assistantCopy.editions[1], assistantCopy.editions[2]],
    ['Figma import', 'Import frames as editable text, shape and nested layers with a personal access token, or paste Figma MCP node data.', 'Import frames with a personal access token or pasted Figma MCP node data.', 'Import frames with a personal access token, or ask Claude Code through the Figma MCP server.', 'Not available in the hosted browser editor.'],
  ].map(([feature, mac, ios, local, hosted]) => `<tr role="row"><th scope="row" role="rowheader">${feature}</th><td role="cell"><span class="comparison-label" aria-hidden="true">Mac app</span>${mac}</td>${mobileURL ? `<td role="cell"><span class="comparison-label" aria-hidden="true">iPhone and iPad</span>${ios}</td>` : ''}<td role="cell"><span class="comparison-label" aria-hidden="true">Local browser editor</span>${local}</td><td role="cell"><span class="comparison-label" aria-hidden="true">Hosted browser editor</span>${hosted}</td></tr>`).join('');
  const switching = [
    ['Final Cut Pro', 'Import FCPXML files, and .fcpxmld bundles outside the hosted browser editor. Export FCPXML.', 'Generators arrive as solid colors, multicam clips as their active angle and variable speed as one constant speed.'],
    ['DaVinci Resolve', 'Move timelines as FCPXML or OpenTimelineIO. Grades use a node graph with wheels, curves, qualifiers and windows.', 'Resolve grades and Fusion compositions do not import.'],
    ['Premiere Pro', 'Bring captions as SRT or WebVTT. Send a cut list as a CMX 3600 EDL from the Mac app or the browser editor.', 'Premiere XML and AAF are not supported, and EDL is export only.'],
    ['After Effects', 'Precompose, parenting, track mattes, masks and expressions such as wiggle and loopOut.', 'No planar tracking and no third-party plug-ins.'],
    ['Opus Clip', 'Passage suggestions quote the transcript they come from. Each short stays an editable composition.', 'Suggestion scores rank structure only. They do not predict views.'],
  ].map(([from, carries, missing]) => `<tr role="row"><th scope="row" role="rowheader">${from}</th><td role="cell"><span class="comparison-label" aria-hidden="true">Carries over</span>${carries}</td><td role="cell"><span class="comparison-label" aria-hidden="true">Not yet</span>${missing}</td></tr>`).join('');
  const faqEntries = homeFaqEntries({ releaseReady, version, mobileURL, mobileVersion, pro, scope, publicSource, accessURL, browserEditor });

  // The assistant's points. The iPad and iPhone point shows only while the App Store release is live.
  const askOnMobile = Boolean(mobileURL) && atLeastMinor(mobileVersion, '1.3');
  const askOnMac = releaseReady && atLeastMinor(version, '1.3');
  const askEditions = [askOnMac && 'the direct Mac download', askOnMobile && 'the iPhone and iPad apps'].filter(Boolean);
  const askWorkflowTags = ['Right-click anywhere', 'Suggestions for what you clicked', 'Add to Ask Arya', 'Preview & Undo']
    .map(label => `<li>${label}</li>`).join('');
  const askNote = askEditions.length
    ? `<div class="assistant-workflow"><h3>Using Ask Arya in ${askEditions.join(' and ')}</h3><p>${assistantCopy.ask}</p><ul class="workflow-tags" aria-label="Ask Arya workflow">${askWorkflowTags}</ul></div>`
    : '';
  const heroCraft = [
    'Magnetic timeline',
    'Live skimming',
    'Drag media to tracks',
    askEditions.length ? 'Right-click to Ask Arya' : 'Right-click menus',
  ].map(label => `<li>${label}</li>`).join('');
  const assistantFigure = askOnMobile && shot('iphone-assistant')
    ? plate('iphone-assistant', native.editions?.[shot('iphone-assistant').edition])
    : figure('assistant', 'Local browser editor');
  const assistantPoints = [...assistantCopy.points.slice(0, 2), ...(mobileURL ? [assistantCopy.mobilePoint] : []), ...assistantCopy.points.slice(2)];

  // What each place gives you. Facts only, each one already stated on a guide page or in the table below.
  const platforms = [
    `<article class="platform"><h3>Mac</h3><p class="platform-state">${releaseReady ? `Arya ${version}, a ${size ? `${size} ` : ''}notarized universal DMG for ${minimumOS} or later.` : 'Private beta, by invitation.'}</p><ul><li>Local project folders with automatic proxies.</li><li>FCPXML and OpenTimelineIO interchange, with ProRes 4444 and PNG alpha export.</li><li>Assistant connections, Figma import and transcription with Apple Speech.</li></ul><div class="platform-links">${link(action.href, action.label)}${link('/mac/', 'Mac overview')}</div></article>`,
    mobileURL
      ? `<article class="platform"><h3>iPhone and iPad</h3><p class="platform-state">Arya ${mobileVersion} for iPhone and iPad. ${pro ? proCopy.short : 'Free core editor.'}</p><ul>${pro ? `<li>${proCopy.free} ${proCopy.adds}</li><li>${[scope.universal, proCopy.plans, proCopy.early].filter(Boolean).join(' ')}</li>` : ''}<li>${assistantCopy.card}</li><li>Add media from Files or Photos.</li><li>New projects are saved in Arya’s Projects folder in Files. You can also open project folders you choose.</li><li>Export from Deliver. Keep Arya active until the export finishes if your device does not support background export.</li></ul><div class="platform-links">${link(esc(appStoreCampaignURL(mobileURL, 'site-home-platforms', mobileProviderToken)), 'Download on the App Store')}${link('/ios/', 'iPhone and iPad overview')}</div></article>`
      : `<article class="platform"><h3>iPhone and iPad</h3><p class="platform-state">Coming later. There is no public mobile download or TestFlight link yet.</p><ul><li>iPad and iPhone builds share the project format.</li></ul><div class="platform-links">${link('/ios/', 'iPhone and iPad overview')}</div></article>`,
    browserEditor ? `<article class="platform"><h3>Browser</h3><p class="platform-state">Free editing and export in Chrome and Edge. No install.</p><ul><li>Exports up to five minutes in supported formats.</li><li>Timeline editing, color grading, motion and audio, with projects kept in your browser profile.</li><li>Captions, multicam audio sync, motion tracking, and FCPXML and OTIO interchange.</li><li>No AI assistant, Figma import or transcription.</li></ul><div class="platform-links"><a class="text-link" data-placement="site-home-platforms" href="${browserEditor}">Open browser editor<span aria-hidden="true"> →</span></a></div></article>` : '',
  ].join('');
  const heroTrust = [
    'No watermark',
    'No ads',
    'No account',
    ...(publicSource ? ['MIT open source'] : []),
  ].join(' · ');
  const midActions = [
    releaseReady && releaseURL
      ? `<a class="button" data-placement="site-home-assistant" href="${releaseURL}" data-direct-download>Download Arya for Mac</a>`
      : '',
    mobileURL ? button(esc(appStoreCampaignURL(mobileURL, 'site-home-assistant', mobileProviderToken)), storeLabel, 'secondary hero-ios') : '',
  ].join('');

  const releaseChip = releaseReady
    ? `<a class="release-chip" id="hero-release-chip" href="/download/#mac" data-build="chip"><span class="release-dot" aria-hidden="true"></span>Arya ${version} for Mac is available<span aria-hidden="true"> →</span></a>`
    : '';
  return `<section class="hero">
<div class="hero-backdrop" aria-hidden="true">${still('hero-still', false)}<canvas class="hero-dither"></canvas><div class="hero-shade"></div></div>
<div class="wrap hero-copy">
${releaseChip}<div class="hero-title" data-build="title"><h1>Open-source video, color, motion and audio editor. <em>Your edit. Every layer.</em></h1></div>
<div class="hero-side" data-build="lede">
<p class="lead">Work by hand on a timeline, or tell the <a href="#ai">built-in assistant</a> what should change. Every change is an ordinary edit you can adjust and undo.</p>
</div>
<div class="hero-cta" data-build="actions">
<div class="actions hero-actions">${heroActions}</div>
<p class="download-next" id="home-download-next" role="status" aria-live="polite" hidden></p>
<p class="hero-meta"${mobileURL && mobileVersion ? ` data-ios-release="Free on App Store · Version ${esc(mobileVersion)} · iOS 17+"` : ''}>${releaseReady ? `<span id="hero-release">Free Mac download · Version ${version} · ${minimumOS} or later · Apple silicon and Intel.</span>` : releaseLine}</p>
${brewRow}
<div class="actions hero-links">${browserEditor ? `<a class="text-link" data-placement="site-home-hero" href="${browserEditor}" data-browser-cta>Open browser editor (no install)<span aria-hidden="true"> →</span></a>` : ''}${link('/download/', releaseReady ? 'All downloads' : 'Release status')}</div>
${browserEditor ? `<p class="hero-note">${assistantCopy.hostedLimit}</p>` : ''}
<p class="hero-trust">${heroTrust}</p>
<ul class="craft-pills" aria-label="Editing workflow highlights">${heroCraft}</ul>
</div>
</div>
${studio || `<div class="wrap hero-family">${family}</div>`}
</section>
<section class="assistant" id="ai" tabindex="-1" aria-labelledby="ai-heading">
<div class="wrap assistant-grid">
<div class="chapter-copy assistant-intro"><p class="where">${mobileURL ? assistantCopy.scopeMobile : assistantCopy.scope}</p><h2 id="ai-heading">${assistantCopy.heading}</h2><p>${assistantCopy.lead}</p>
${askNote}
${midActions ? `<div class="actions assistant-cta">${midActions}</div>` : ''}
<div class="actions hero-links">${link('/ai-editor/', 'Explore AI editing')}${link(...assistantCopy.link)}</div></div>
${assistantFigure}
<ul class="points">${assistantPoints.map(([lead, text]) => `<li><strong>${lead}</strong> ${text}</li>`).join('')}</ul>
</div>
</section>
${launchFilm}<section class="pages" id="suite" tabindex="-1" aria-labelledby="suite-heading">
<div class="wrap">
<div class="section-head"><h2 id="suite-heading">Six pages, one project file.</h2><p>Cut, grade, animate, mix and export without sending anything to another app. All six pages work on the same project, so you can still fix a title after you've graded the shot under it.</p></div>
<div class="pages-grid">
<nav class="page-rail" aria-label="The six pages">${rail}</nav>
<div class="chapters">
${chapters}
</div>
</div>
<p class="credit pages-note">Screens labelled Mac${mobileURL ? ', iPad or iPhone' : ''} are from the native app${mobileURL ? 's' : ''}. Screens labelled Browser editor are from the browser editor. <a href="#editions">See what works where</a>.</p>
</div>
</section>
${craft}<section class="film" id="workspace" aria-labelledby="film-heading">
<div class="wrap">
<div class="section-head"><h2 id="film-heading">A film in the timeline.</h2><p>Four workspaces from the browser editor, with shots from <cite>Tears of Steel</cite> on the timeline. Choose one to look closer, or open it at full size.</p></div>
<div class="workspace">
<div class="workspace-tabs" role="group" aria-label="Show an Arya workspace">${gallery}</div>
<div class="workspace-frame"><img id="workspace-image" src="${shots[0].src}" alt="${shots[0].alt}" width="${shots[0].width}" height="${shots[0].height}" loading="lazy" decoding="async"></div>
<div class="workspace-meta"><p class="workspace-caption" id="workspace-caption" aria-live="polite">${shots[0].caption}</p><a class="workspace-full" id="workspace-full" href="${shots[0].src}">Open full size <span aria-hidden="true">↗</span></a></div>
<p class="credit">Captured from the Arya browser editor, October 2026. ${footageCredit}</p>
</div>
</div>
</section>
<div class="pixel-band to-ink" aria-hidden="true"><canvas></canvas></div>
<section class="extras wrap" aria-label="Shorts and Figma">
<article class="extra extra-shorts" id="shorts" aria-labelledby="shorts-heading">
${figure('shorts', '')}
<div class="chapter-copy"><p class="where">${mobileURL ? 'In the Mac, iPad and iPhone apps and the local browser editor' : 'In the Mac app and the local browser editor'}</p><h2 id="shorts-heading">Cut long recordings into editable shorts.</h2><p>Transcribe speech, search passages by topic or duration, and build each short as its own 9:16, 1:1 or 16:9 composition with linked audio, tracked reframing keyframes and captions in plain, boxed, word-highlight or one-word styles.</p>${link('/shorts/', 'Shorts and captions guide')}</div>
</article>
<article class="extra extra-figma" id="figma" aria-labelledby="figma-heading">
<div class="chapter-copy"><p class="where">${mobileURL ? 'In the Mac, iPad and iPhone apps and the local browser editor' : 'In the Mac app and the local browser editor'}</p><h2 id="figma-heading">Bring Figma frames in as layers.</h2><p>Import frames with a Figma personal access token. If you use the Figma MCP server in Claude Code, Claude can import frames for you. Smart Animate turns two frames into an animated transition.</p>${link('/figma/', 'Figma to video guide')}</div>
<ul class="figma-limits"><li><strong>Editable layers</strong>Text, rectangles and ellipses with a solid or gradient fill, and nested frames arrive as live Arya layers.</li><li><strong>Rendered images</strong>Complex vectors, boolean shapes, stars, polygons, lines, image fills, shadows and masked groups arrive as images you can still animate.</li><li><strong>Local token</strong>Your Figma personal access token stays on your device. Hosted OAuth sign-in is planned for a later release.</li></ul>
</article>
</section>
<section class="platforms wrap" id="platforms" aria-labelledby="platforms-heading">
<div class="section-head"><h2 id="platforms-heading">${mobileURL ? 'On your Mac, iPhone and iPad.' : 'On your Mac.'}</h2><p>The Mac app and the browser editor share one open project format${mobileURL ? ', and the iPad and iPhone builds share it too' : ''}.</p></div>
<div class="platform-list">${platforms}</div>
${studio ? family : ''}
</section>
<section class="editions-section wrap" id="editions" aria-labelledby="editions-heading">
<div class="section-head"><h2 id="editions-heading">What works where.</h2><p>Arya runs as a native Mac app${mobileURL ? ', an iPhone and iPad app on the App Store' : ''}, a local browser editor run from source, and a hosted browser preview at <code>/editor/</code>. The hosted preview keeps projects in browser storage and exports H.264, HEVC, WAV and AAC up to five minutes.</p></div>
<div class="table-wrap" tabindex="0" role="region" aria-label="What works in each Arya edition"><table class="editions-table" role="table"><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Capability</th><th scope="col" role="columnheader">Mac app${releaseReady ? ` (v${version})` : ''}</th>${mobileURL ? `<th scope="col" role="columnheader">iPhone and iPad${mobileVersion ? ` (v${mobileVersion})` : ''}</th>` : ''}<th scope="col" role="columnheader">Local browser editor (from source)</th><th scope="col" role="columnheader">Hosted browser editor (/editor/)</th></tr></thead><tbody role="rowgroup">${whatWorksWhere}</tbody></table></div>
</section>
<section class="switching wrap" id="switch" aria-labelledby="switch-heading">
<div class="section-head"><h2 id="switch-heading">Bring your timeline with you.</h2><p>Move timelines with FCPXML or OpenTimelineIO, and captions with SRT or WebVTT. This is what carries over from the tool you use now, and what does not yet.</p></div>
<div class="table-wrap" tabindex="0" role="region" aria-label="What carries over from other tools"><table role="table"><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Coming from</th><th scope="col" role="columnheader">What carries over</th><th scope="col" role="columnheader">What does not, yet</th></tr></thead><tbody role="rowgroup">${switching}</tbody></table></div>
<div class="actions switch-cta">${button('/compare/', 'Compare editors and migration guide', 'secondary')}${releaseReady ? button(action.href, action.label) : ''}</div>
</section>
<section class="wrap practice-links" aria-labelledby="practice-title">
<h2 id="practice-title">Try an edit</h2>
<div><a href="/free-video-editor-no-watermark/">Free video editor without a watermark <span aria-hidden="true">↗</span></a><a href="/capcut-alternative/">An open-source CapCut alternative <span aria-hidden="true">↗</span></a><a href="/automatic-captions/">Automatic captions you can edit <span aria-hidden="true">↗</span></a><a href="/vertical-video-editor/">A vertical video editor for 9:16 shorts <span aria-hidden="true">↗</span></a></div>
</section>
<section class="faq-section wrap" id="faq" aria-labelledby="faq-heading">
<h2 id="faq-heading">Questions before you start</h2>
${faq(faqEntries)}
</section>
<section class="layer-study-section wrap" aria-label="Editable-layer illustration"><details class="layer-study"><summary>Explore the editable-layer illustration<span>An interactive brand study</span></summary><div class="layer-study-body"><noscript><p>Layer controls need JavaScript. The artwork remains available to view.</p></noscript><p>Afterlight is a separate illustration of editable layers. It does not run the Arya application or call an agent.</p>${stage}</div></details></section>
<section class="closing" aria-labelledby="closing-heading">
${mobileURL ? `<div class="closing-art" aria-hidden="true">${still('closing-still')}<canvas></canvas><span class="closing-hint">Move to develop the frame</span></div>` : ''}<div class="wrap closing-inner">
<div class="closing-copy"><h2 id="closing-heading">${mobileURL ? 'Start your first cut.' : 'Start cutting on your Mac.'}</h2><p class="closing-meta">${releaseReady ? `Arya ${version} for Mac is a ${size ? `${size} ` : ''}notarized universal DMG for ${minimumOS} or later.${mobileURL ? ` Arya ${mobileVersion} for iPhone and iPad is on the App Store.` : ''}${pro && mobileURL ? ` Arya is MIT licensed, and the Mac download is free. ${scope.store}` : ' Arya is free and MIT licensed.'}` : releaseLine}${browserEditor ? ` ${assistantCopy.hostedLimit}` : ''}</p></div>
<div class="closing-actions">${button(action.href, action.label)}${mobileURL ? button(esc(appStoreCampaignURL(mobileURL, 'site-home-closing', mobileProviderToken)), 'Download on the App Store', 'secondary closing-ios') : ''}${browserEditor ? `<a class="button secondary" data-placement="site-home-closing" href="${browserEditor}">Open browser editor (limited)</a>` : ''}</div>
${contributionsConfigured ? (pro && mobileURL ? `<p class="closing-support">The Mac download and the browser editor are free to use. If Arya helps your work, you can <a href="/support/">support its development</a> with a one-time contribution. ${scope.where}, Arya Pro also funds development.</p>` : '<p class="closing-support">Arya is free to use. If it helps your work, you can <a href="/support/">support its development</a> with a one-time contribution.</p>') : ''}
</div>
</section>`;
}
