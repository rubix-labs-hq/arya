import { appStoreCampaignURL } from '../assets/config.mjs';
import { assistantCopy, brewRowMarkup, footageCredit, primaryAction, proCopy } from './product-home.mjs';

export const landingRoutes = ['mac', 'ios', 'ai-editor', 'compare', 'shorts', 'figma', 'free-video-editor-no-watermark', 'capcut-alternative', 'automatic-captions', 'vertical-video-editor'];

export function landingPages({
  esc,
  button,
  link,
  faq,
  article,
  native,
  figures,
  config,
  releaseURL,
  releaseReady,
  mobileURL,
  mobileReady,
  mobileVersion,
  mobileProviderToken,
  pro,
  scope,
  publicSource,
  accessURL,
  browserEditor,
}) {
  const action = primaryAction(releaseReady, accessURL);
  const version = esc(config.release.version);
  const minimumOS = esc(config.release.minimumOS);
  const architectures = esc(config.release.architectures);
  const size = config.release.size ? esc(config.release.size) : '';
  const storeLabel = scope.macVersion ? 'App Store for iPhone, iPad and Mac' : 'App Store for iPhone and iPad';
  const macButton = (label = 'Download Arya for Mac', style = '', placement = null) =>
    releaseReady && releaseURL
      ? `<a class="button${style ? ` ${style}` : ''}"${placement ? ` data-placement="${placement}"` : ''} href="${esc(releaseURL)}" data-direct-download>${label}</a>`
      : button(action.href, action.label, style);
  const iosButton = (campaign, label = 'Download on the App Store', style = 'secondary') =>
    mobileReady && mobileURL
      ? button(esc(appStoreCampaignURL(mobileURL, campaign, mobileProviderToken)), label, style)
      : '';
  const browserButton = (label = 'Open browser editor', style = 'secondary', placement = null) =>
    browserEditor
      ? `<a class="button${style ? ` ${style}` : ''}"${placement ? ` data-placement="${placement}"` : ''} href="${browserEditor}">${label}</a>`
      : '';

  const shot = id => native.images[id];
  const pictured = item => {
    if (!item?.still) return '';
    return native.stills?.[item.project] ? ` ${native.stills[item.project]}` : '';
  };
  const nativeFigure = id => {
    const item = shot(id);
    if (!item) return '';
    const caption = item.caption ? ` ${item.caption}` : '';
    return `<figure class="landing-figure"><a class="figure-link" href="${item.src}"><img src="${item.src}" alt="${item.alt}" width="${item.width}" height="${item.height}" loading="lazy" decoding="async"></a><figcaption><span class="plate-label">${item.label}</span>${caption}${pictured(item)}</figcaption></figure>`;
  };
  const browserFigure = (id, label = 'Browser editor') => {
    const item = figures[id];
    if (!item) return '';
    return `<figure class="landing-figure"><a class="figure-link" href="${item.src}"><img src="${item.src}" alt="${item.alt}" width="${item.width}" height="${item.height}" loading="lazy" decoding="async"></a><figcaption>${label ? `<span class="plate-label">${label}</span> ` : ''}${item.caption}</figcaption></figure>`;
  };

  const hero = (eyebrow, title, lead, actions, meta = '', extra = '') => `<section class="page-hero landing-hero"><div class="wrap">
<p class="eyebrow">${eyebrow}</p>
<h1>${title}</h1>
<p class="lead">${lead}</p>
${actions ? `<div class="actions landing-actions">${actions}</div>` : ''}
${actions?.includes('data-direct-download') ? '<p class="download-next" id="download-next" role="status" aria-live="polite" hidden></p>' : ''}
${extra}
${meta ? `<p class="landing-meta">${meta}</p>` : ''}
</div></section>`;

  const ctaBand = (heading, text, actions, note = '') => `<section class="landing-cta" aria-label="${esc(heading)}">
<h2>${heading}</h2>
<p>${text}</p>
<div class="actions">${actions}</div>
${note ? `<p class="landing-cta-note">${note}</p>` : ''}
</section>`;

  const trustLine = publicSource
    ? 'No watermark · No ads · No account required · Open source (MIT)'
    : 'No watermark · No ads · No account required · Local project folders';

  // 1. /mac/ - Free video editor for Mac
  const macFaq = [
    ['Is Arya for Mac free?', publicSource
      ? 'Yes. The direct Mac download from this site and GitHub Releases is free and MIT open source, with no watermarks, no ads, no account requirement and no feature paywall.'
      : 'Yes. The direct Mac download is free, with no watermarks, no ads and no account requirement.'],
    ['Does Arya run on Apple silicon and Intel Macs?', `Yes. The direct Mac installer is a notarized universal DMG for ${minimumOS} or later supporting ${architectures}.`],
    ['What formats does Arya for Mac export?', 'Arya for Mac exports H.264, HEVC, Apple ProRes 422, 422 HQ and 4444, GIF, PNG sequences, WAV and AAC, plus FCPXML, OpenTimelineIO, CMX 3600 EDL, SRT and WebVTT.'],
    ['Where are my project files stored?', 'In the local folder you choose on your Mac. Footage, previews and exports stay on your drive with no cloud upload or background analytics.'],
  ];
  const macBody = hero(
    releaseReady ? `macOS ${minimumOS.replace(/^macOS\s*/i, '')}+ · Free direct download` : 'macOS · Release status',
    'Free, open-source video editor for <em>Mac.</em>',
    'Cut on a magnetic timeline, grade with color nodes and live scopes, animate with keyframes and expressions, and mix to a loudness target. There\'s no watermark and no subscription.',
    `${macButton('Download Arya for Mac', '', 'site-mac-hero')}${iosButton('site-mac', 'Also on iPhone &amp; iPad', 'secondary')}${button('/install/', 'Installation guide', 'secondary')}`,
    `${releaseReady ? `Arya ${version} · ${size ? `${size} ` : ''}signed &amp; notarized universal DMG · ${minimumOS}+ · ` : ''}${trustLine}`,
    releaseReady && publicSource ? brewRowMarkup({ placement: 'site-mac-hero' }) : ''
  ) + article([
    ['overview', 'Why Arya on Mac'],
    ['tools', 'Editing, color, motion &amp; audio'],
    ['assistant', 'Optional Ask Arya assistant'],
    ['specs', 'Requirements &amp; checksum'],
    ['faq', 'Mac FAQ'],
  ], `
<h2 id="overview">A Mac app that keeps your work in a folder</h2>
<p>Arya for Mac is built with SwiftUI and Metal, so scrubbing, skimming and playback stay responsive on Apple silicon and Intel Macs. Each project is an ordinary folder on your drive. You don't have to sign in, and there are no background analytics.</p>
${mobileReady && scope.macVersion ? '<p><strong>Direct Mac vs Mac App Store.</strong> The download on this page has every export format for free, can run command-line assistants on your Mac, and can install its own updates when you quit. The Mac App Store version is sandboxed and updates through Apple.</p>' : ''}
<ul>
<li><strong>Every export format is free.</strong> The direct Mac download exports H.264, HEVC, ProRes 422, 422 HQ and 4444, GIF, PNG sequences, WAV and AAC, all without a watermark.</li>
<li><strong>A magnetic timeline you can turn off.</strong> Leave it on and gaps close as you cut. Turn it off and clips stay where you put them. Blade, ripple, roll, slip, slide, nested compositions and 9-angle multicam are built in.</li>
<li><strong>Works with other editors.</strong> Import and export FCPXML and OpenTimelineIO, import and export SRT and WebVTT captions, and export CMX 3600 EDL from the Mac app or the browser editor.</li>
</ul>
${nativeFigure('mac-edit')}
<h2 id="tools">Six pages in one Mac app</h2>
<p>Media, Edit, Motion, Color, Audio and Deliver all open the same project, so you don't export a cut just to grade or mix it.</p>
<ul>
<li><strong>Media &amp; Edit.</strong> Skim clips in the media browser and drag them onto tracks. There are automatic proxies, linked J and L cuts, markers, and freeze frames that keep their grade and transform.</li>
<li><strong>Color.</strong> Serial, parallel and layer-mixer node graphs, lift/gamma/gain/offset wheels, curves, HSL qualifiers, circle, rectangle or linear windows, <code>.cube</code> LUTs and four live scopes (waveform, RGB parade, vectorscope and histogram).</li>
<li><strong>Motion.</strong> Keyframes with value and speed graphs, expressions like <code>wiggle(2, 30)</code>, parenting, masks, alpha and luma track mattes, vector titles and point or box tracking (no planar tracker or third-party plug-ins).</li>
<li><strong>Audio &amp; Shorts.</strong> Per-track EQ, compressor, gate, de-esser, limiter, reverb, delay, denoise, voice cleanup, integrated LUFS metering (-14, -16, -23 LUFS), plus Apple Speech transcription and 9:16, 1:1 or 16:9 shorts with captions.</li>
</ul>
${nativeFigure('mac-color-inspector')}
<p>Compare the Mac app, local browser editor and hosted browser editor on the <a href="/#editions">edition comparison table</a>.</p>
<h2 id="assistant">Edit by hand or with your own AI account</h2>
<p>Open <strong>Ask Arya</strong> from the top bar or right-click a clip, then say what you want changed. It uses the same timeline operations you use by hand, so you can adjust or undo the result. Connect ChatGPT, Claude Code, Codex, Google Antigravity or an Anthropic API key. Arya adds no markup, and you never have to connect an assistant to edit.</p>
<p>${link('/ai-editor/', 'See how the AI assistant works')}</p>
<h2 id="specs">Requirements and verification</h2>
<ul>
<li><strong>System.</strong> ${minimumOS} or later, ${architectures}.</li>
${releaseReady ? `<li><strong>Current release.</strong> Arya ${version}${size ? ` (${size})` : ''}, signed and Apple notarized. Checksum and verification command are on the <a href="/download/#mac">download page</a>.</li>` : '<li><strong>Release status.</strong> Check the <a href="/download/">download page</a> for current Mac installer availability.</li>'}
${releaseReady && publicSource ? '<li><strong>Homebrew.</strong> Install directly from Terminal with <code>brew install --cask rubix-labs-hq/tap/arya</code>.</li>' : ''}
<li><strong>License.</strong> ${publicSource ? `<a href="${esc(publicSource)}" rel="noopener noreferrer">MIT open source on GitHub <span aria-hidden="true">↗</span></a>.` : 'Open-source release planned.'}</li>
</ul>
<h2 id="faq">Mac FAQ</h2>
${faq(macFaq)}
${ctaBand(
  'Start editing on your Mac.',
  releaseReady
    ? `Download Arya ${version} for Mac (${minimumOS}+, ${architectures}). Free, notarized and MIT licensed.`
    : 'Check Mac availability and explore the browser editor.',
  `${macButton('Download Arya for Mac', '', 'site-mac-closing')}${button('/download/', 'All downloads &amp; checksums', 'secondary')}`,
  browserEditor ? `Not on a Mac right now? <a data-placement="site-mac-closing" href="${browserEditor}">Open the browser editor</a> in Chrome or Edge. ${assistantCopy.hostedLimit}` : ''
)}`);

  // 2. /ios/ - Free video editor for iPhone and iPad
  const iosFaq = [
    ['Does Arya add a watermark on iPhone or iPad?', pro
      ? `No. ${proCopy.free}`
      : 'No. Core editing and export on iPhone and iPad have no watermarks, no ads and no required account.'],
    ['What is included in Arya on iPhone and iPad?', pro
      ? `${proCopy.free} ${proCopy.adds} ${scope.universal ? `${scope.universal} ` : ''}${proCopy.plans}`
      : 'Full multitrack timeline editing, color grading, motion graphics, audio mixing, on-device Apple Speech captions and optional Ask Arya AI assistance.'],
    ['Can I move projects between iPhone, iPad and Mac?', 'Yes. Arya uses the same open project folder format across iPhone, iPad and Mac. New mobile projects save inside Arya\'s Projects folder in Files, and you can open any project folder you choose.'],
    ['Does the AI assistant work on iPhone and iPad?', 'Yes. Sign in with ChatGPT, add your own Anthropic API key, or connect to Arya on your Mac over HTTPS to use Claude Code, Codex or Google Antigravity.'],
  ];
  const iosBody = hero(
    mobileReady ? `iOS 17+ &amp; iPadOS 17+ · App Store v${esc(mobileVersion)}` : 'iPhone &amp; iPad',
    'Free video editor for <em>iPhone &amp; iPad.</em>',
    pro
      ? 'A full timeline, color grading, motion graphics, audio mixing and captions in one app. Editing and 1080p export are free, with no watermark, ads or account.'
      : 'Full timeline editing, color grading, motion graphics, audio mixing and captions in one native app with no watermark, ads or account.',
    `${iosButton('site-ios-hero', 'Download on the App Store', '')}${macButton('Also for Mac', 'secondary', 'site-ios-hero')}`,
    mobileReady
      ? `Arya ${esc(mobileVersion)} · Requires iOS 17 or iPadOS 17+ · ${pro ? proCopy.short : 'No watermark · No ads · No account'}`
      : 'Check the download page for App Store release status.'
  ) + article([
    ['overview', 'Made for touch &amp; iPad'],
    ['pricing', pro ? 'Free tier &amp; Arya Pro' : 'Free editing'],
    ['assistant', 'Ask Arya on mobile'],
    ['files', 'Shared projects with Mac'],
    ['faq', 'iPhone &amp; iPad FAQ'],
  ], `
<h2 id="overview">Desktop editing tools you can use by touch</h2>
<p>Arya is a native app on iPhone and iPad, built with SwiftUI and Metal. You get a multitrack timeline, and your projects are stored in Files.</p>
<ul>
<li><strong>Magnetic multitrack timeline.</strong> Cut, trim, split, reorder tracks, add markers, change speed and make J and L cuts by touch. On iPad, the panels sit side by side.</li>
<li><strong>Color, motion &amp; audio.</strong> Grade with color wheels, curves, node graphs, <code>.cube</code> LUTs and live scopes. Animate titles and shapes with keyframes. Mix tracks with EQ, dynamics and LUFS metering.</li>
<li><strong>Captions &amp; shorts.</strong> Transcribe speech with Apple Speech, build 9:16, 1:1 or 16:9 shorts, and pick a plain, boxed, word-highlight or one-word caption style.</li>
</ul>
${mobileReady ? nativeFigure('iphone-edit') : ''}
<h2 id="pricing">${pro ? 'Free to edit and export, with Arya Pro for 4K, ProRes and HDR' : 'Free editing with no watermarks'}</h2>
${pro ? `<p>${proCopy.free} ${proCopy.adds}</p>
<div class="table-wrap" tabindex="0" role="region" aria-label="Free tier and Arya Pro comparison"><table><thead><tr><th scope="col">Capability</th><th scope="col">Free</th><th scope="col">Arya Pro</th></tr></thead><tbody>
<tr><th scope="row">Timeline, color, motion, audio &amp; captions</th><td>Included</td><td>Included</td></tr>
<tr><th scope="row">Watermark, ads &amp; account</th><td>None</td><td>None</td></tr>
<tr><th scope="row">Ask Arya AI (your own account)</th><td>Included</td><td>Included</td></tr>
<tr><th scope="row">Export resolution</th><td>Up to 1080p</td><td>4K and up to 8K</td></tr>
<tr><th scope="row">Apple ProRes (422, 422 HQ, 4444)</th><td>Not included</td><td>Included</td></tr>
<tr><th scope="row">HDR delivery (HDR10 PQ &amp; HLG)</th><td>Not included</td><td>Included</td></tr>
<tr><th scope="row">Plans</th><td>Free download</td><td>Monthly, yearly (1-week free trial) or lifetime in the app</td></tr>
</tbody></table></div>
<p>${[scope.universal, proCopy.plans].filter(Boolean).join(' ')}</p>
<p>${proCopy.early} ${proCopy.direct}</p>` : `<p>Editing and export on iPhone and iPad stay free with no watermarks, ads or account required.</p>`}
${mobileReady ? nativeFigure('ipad-color-inspector') : ''}
<h2 id="assistant">Ask Arya from your phone or iPad</h2>
<p>Tap <strong>Ask Arya</strong> in the top bar or press and hold a clip for suggestions. You can undo anything it changes. Sign in with ChatGPT, use your own Anthropic API key, or pair with Arya on your Mac over HTTPS to use the assistants installed there.</p>
${mobileReady && shot('iphone-assistant') ? nativeFigure('iphone-assistant') : ''}
<h2 id="files">Start on your phone, finish on your Mac</h2>
<p>Import footage from Photos or Files. Projects are saved in Arya's Projects folder in Files, or any folder you pick, in the same open format the Mac app uses. Rough out a cut on iPhone, then open it on your Mac to grade it.</p>
${mobileReady ? nativeFigure('iphone-deliver') : ''}
<h2 id="faq">iPhone and iPad FAQ</h2>
${faq(iosFaq)}
${ctaBand(
  'Start editing on iPhone and iPad.',
  mobileReady
    ? (pro ? `Download Arya ${esc(mobileVersion)} free on the App Store. ${proCopy.short}` : `Download Arya ${esc(mobileVersion)} free on the App Store.`)
    : 'Check the download page for current mobile availability.',
  `${iosButton('site-ios-closing', 'Download on the App Store', '')}${button('/download/', 'Compare all editions', 'secondary')}`
)}`);

  // 3. /ai-editor/ - AI video editor using your own account
  const aiFaq = [
    ['Do I have to pay Arya for AI credits?', 'No. Arya includes no AI credits and adds no markup. Connect your existing ChatGPT account, Claude Code, Codex, Google Antigravity or an Anthropic API key. Your provider sets limits and billing.'],
    ['Can I adjust or undo what the AI changes?', 'Yes. Ask Arya uses the same timeline, title, color and audio operations you use by hand, so you can adjust anything it did. Undo reverses its latest change as one edit. With Preview on, you can check an edit before you choose Apply or Discard.'],
    ['Does Arya upload my video files automatically?', 'No. Project footage stays on your device. Before you allow sharing, Arya lists the providers and models that can receive project data, such as clip properties, transcript lines and rendered frames. You can withdraw permission in Assistant settings.'],
    ['Where does Ask Arya work?', `Ask Arya runs in the native Mac${mobileReady ? ', iPhone and iPad apps' : ' app'} and the local browser editor run from source. The hosted browser editor at /editor/ has no AI assistant.`],
  ];
  const aiBody = hero(
    'Ask Arya · Bring your own AI account',
    'An AI video editor where <em>every edit stays editable.</em>',
    'Select clips, a title or a range and say what you want changed. Ask Arya looks at your timeline, transcript and rendered frames, makes the edit and tells you what it did. You can adjust or undo any of it.',
    `${macButton('Download Arya for Mac', '', 'site-ai-editor-hero')}${iosButton('site-ai-editor', storeLabel, 'secondary hero-ios')}${button('/install/#accounts', 'Assistant setup guide', 'secondary')}`,
    'No AI credits to buy · Works with ChatGPT, Claude Code, Codex, Antigravity &amp; Anthropic API · Always optional'
  ) + article([
    ['how-it-works', 'How Ask Arya works'],
    ['byok', 'Bring your own AI account'],
    ['privacy', 'What gets sent'],
    ['platforms', 'Where the assistant runs'],
    ['faq', 'AI editor FAQ'],
  ], `
<h2 id="how-it-works">It edits the same timeline you do</h2>
<p>Ask Arya cuts clips, changes titles, moves keyframes, builds color nodes, mixes audio and makes captioned shorts. Each of those lands on your timeline as an ordinary edit that you can open and change.</p>
<ul>
<li><strong>Right-click anywhere.</strong> Right-click a clip, media item or grade for suggestions about it, or open <strong>Ask Arya</strong> from the top bar.</li>
<li><strong>Preview before applying.</strong> Turn on Preview to see the edit in the viewer and on the timeline, then choose Apply or Discard.</li>
<li><strong>See what changed.</strong> After each edit you get a reply, then a card listing what changed, with Undo on it.</li>
</ul>
${mobileReady && shot('iphone-assistant') ? nativeFigure('iphone-assistant') : browserFigure('assistant', 'Local browser editor')}
<h2 id="byok">Use the AI subscription you already pay for</h2>
<p>Arya doesn't sell AI credits or keep editing features behind an AI plan. Editing and export work offline with nothing connected. When you want help, connect one of these:</p>
<ul>
<li><strong>ChatGPT.</strong> Sign in with ChatGPT directly in the Mac${mobileReady ? ', iPhone, iPad and Mac App Store apps' : ' app'} or the local browser editor.</li>
<li><strong>Claude Code, Codex or Google Antigravity.</strong> Connect your installed desktop CLI on Mac (Antigravity CLI 1.4.6 or newer, Manual mode) or pair from iPhone and iPad over HTTPS to Arya on your Mac.</li>
<li><strong>Anthropic API key.</strong> Enter your own API key under Advanced settings (stored in your device Keychain, billed directly by Anthropic).</li>
</ul>
<h2 id="privacy">Arya asks before it shares your project</h2>
<p>Your raw footage stays in your local project folder. Before anything goes to an AI provider, Arya shows you who would receive your project data and what they could read, and asks for permission. That permission covers later requests to the same destination from that project, and you can withdraw it in Assistant settings. Command-line logins stay with their own tools, and API keys stay in your device Keychain. Read the <a href="/privacy/#agents">privacy policy</a> for full details.</p>
<h2 id="platforms">Where the assistant runs</h2>
<p>Ask Arya is built into the direct Mac download${mobileReady ? ', the iPhone, iPad and Mac App Store apps' : ''} and the local browser editor run from source. ${assistantCopy.hostedLimit}</p>
<h2 id="faq">AI video editor FAQ</h2>
${faq(aiFaq)}
${ctaBand(
  'Try Ask Arya on your next edit.',
  'Download Arya free, and connect your AI account when you want a hand.',
  `${macButton('Download Arya for Mac', '', 'site-ai-editor-closing')}${iosButton('site-ai-editor-closing', 'Download on the App Store', 'secondary closing-ios')}${button('/install/#accounts', 'Setup guide', 'secondary')}`
)}`);

  // 4. /compare/ - Compare Arya & Switch from Final Cut, Resolve, Premiere, CapCut, Opus Clip
  const compareFaq = [
    ['Can I open Final Cut Pro or DaVinci Resolve timelines in Arya?', 'Yes. Arya imports and exports FCPXML and OpenTimelineIO (OTIO). It also opens .fcpxmld bundles, except in the hosted browser editor, which takes the .fcpxml file inside. Resolve grades, Fusion compositions and Premiere XML/AAF do not import yet.'],
    ['How does Arya compare to CapCut for free editing?', pro
      ? `Arya has no watermarks, no ads, no required account and no analytics in the app. The direct Mac download is free for all formats; ${scope.where.charAt(0).toLowerCase()}${scope.where.slice(1)}, editing and 1080p export are free while Arya Pro adds 4K to 8K, ProRes and HDR.`
      : 'Arya has no watermarks, no ads, no required account and no analytics in the app, with local project folders you own.'],
    ['Can Arya replace After Effects or DaVinci Resolve?', 'It depends on your work. Arya covers timeline editing, node-based color grading, keyframe motion graphics, expressions, masks, track mattes and audio mixing in one app. It has no planar tracker, no third-party plug-in host and no Premiere XML/AAF import.'],
    ['Can I try Arya before switching?', browserEditor
      ? `Yes. Download Arya free for Mac${mobileReady ? ' or iPhone and iPad' : ''}, or open the hosted browser editor at /editor/ in Chrome or Edge. ${assistantCopy.hostedLimit}`
      : `Yes. Download Arya free for Mac${mobileReady ? ' or iPhone and iPad' : ''} with no account required.`],
  ];
  const compareBody = hero(
    'Compare &amp; switch',
    'How Arya compares, and <em>what carries over.</em>',
    'What you can bring over from Final Cut Pro, DaVinci Resolve, Premiere Pro, After Effects, CapCut and Opus Clip, and what Arya can\'t do yet.',
    `${macButton('Download Arya for Mac', '', 'site-compare-hero')}${iosButton('site-compare', storeLabel, 'secondary hero-ios')}${browserButton('Try browser editor', 'secondary', 'site-compare-hero')}`,
    `${trustLine}${browserEditor ? ` · ${assistantCopy.hostedLimit}` : ''}`
  ) + article([
    ['at-a-glance', 'At a glance'],
    ['final-cut', 'From Final Cut Pro'],
    ['resolve', 'From DaVinci Resolve'],
    ['premiere-ae', 'From Premiere &amp; After Effects'],
    ['capcut-opus', 'From CapCut &amp; Opus Clip'],
    ['faq', 'Switching FAQ'],
  ], `
<h2 id="at-a-glance">The short version</h2>
<div class="table-wrap" tabindex="0" role="region" aria-label="Arya positioning summary"><table><thead><tr><th scope="col">Area</th><th scope="col">Arya</th></tr></thead><tbody>
<tr><th scope="row">Pricing &amp; license</th><td>MIT open source. Direct Mac download and browser editor are free with no paid tiers.${pro ? ` ${scope.store}` : ''}</td></tr>
<tr><th scope="row">Watermark, ads &amp; accounts</th><td>None, and there are no analytics in the app.</td></tr>
<tr><th scope="row">Platforms</th><td>Native SwiftUI &amp; Metal app for Mac${mobileReady ? ', iPhone and iPad' : ''}, plus a local and hosted browser editor sharing one project format.</td></tr>
<tr><th scope="row">AI editing</th><td>Optional. Ask Arya uses your own ChatGPT, Claude Code, Codex, Antigravity or Anthropic API account and makes ordinary timeline edits, with Preview and Undo.</td></tr>
<tr><th scope="row">Interchange</th><td>FCPXML &amp; OpenTimelineIO import/export, SRT &amp; WebVTT captions, CMX 3600 EDL export from the Mac app or the browser editor.</td></tr>
</tbody></table></div>
<h2 id="final-cut">Switching from Final Cut Pro</h2>
<p><strong>What carries over.</strong> A magnetic timeline you can turn off, live skimming in the media browser and timeline, multicam editing, and FCPXML (<code>.fcpxml</code> and <code>.fcpxmld</code>) import and export.</p>
<p><strong>Current limits.</strong> Generators arrive as solid colors, multicam clips import as their active angle, and variable speed imports as one constant speed. No third-party FxPlug support.</p>
<h2 id="resolve">Switching from DaVinci Resolve</h2>
<p><strong>What carries over.</strong> Six-page workflow (Media, Edit, Motion, Color, Audio, Deliver), serial/parallel/layer-mixer color nodes, lift/gamma/gain/offset wheels, curves, HSL qualifiers, circle/rectangle/linear windows, <code>.cube</code> LUTs, four live scopes, and timeline interchange via FCPXML or OpenTimelineIO.</p>
<p><strong>Current limits.</strong> Resolve color grades and Fusion compositions do not import into Arya, and there is no planar tracker or Fairlight third-party VST/AU host.</p>
<h2 id="premiere-ae">Switching from Premiere Pro &amp; After Effects</h2>
<p><strong>What carries over.</strong> Multitrack editing (magnetic mode off), linked J/L cuts, keyframe value and speed graphs, expressions (<code>wiggle</code>, <code>loopOut</code>), precompose, parenting, masks, alpha and luma track mattes, vector shapes/titles, SRT/WebVTT captions, and CMX 3600 EDL export from the Mac app or the browser editor.</p>
<p><strong>Current limits.</strong> Premiere XML and AAF are not supported, EDL is export only, and there is no planar tracking and no support for third-party plug-ins.</p>
<h2 id="capcut-opus">Switching from CapCut &amp; Opus Clip</h2>
<p><strong>What carries over.</strong> 9:16, 1:1 and 16:9 shorts, speech transcription, four editable caption styles (plain, boxed, word highlight and one word at a time) and tracked reframing. There are no watermarks, ads or forced accounts, and you can keep editing a short after you make it.</p>
<p><strong>Current limits.</strong> Passage suggestion scores rank transcript structure only and do not predict views. Transcription runs locally via Apple Speech (native apps) or whisper.cpp (local browser editor), not in the hosted browser editor.</p>
<h2 id="faq">Switching FAQ</h2>
${faq(compareFaq)}
${ctaBand(
  'Try Arya on your next edit.',
  'Export an FCPXML or OTIO from the editor you use now, or drop a few clips into Arya. You don\'t need an account.',
  `${macButton('Download Arya for Mac', '', 'site-compare-closing')}${iosButton('site-compare-closing', 'Download on the App Store', 'secondary closing-ios')}${browserButton('Open browser editor', 'secondary', 'site-compare-closing')}`,
  browserEditor ? assistantCopy.hostedLimit : ''
)}`);

  // 5. /shorts/ - Free Shorts & Auto Captions Editor
  const shortsFaq = [
    ['Which aspect ratios does Arya support for shorts?', 'Each short is created as its own editable 9:16, 1:1 or 16:9 composition with linked audio, captions and reframing keyframes.'],
    ['Does transcription upload my audio to Arya servers?', 'No. Native Mac, iPhone and iPad apps use Apple Speech (on device where supported; otherwise Apple\'s speech service). The local browser editor uses whisper.cpp on your Mac.'],
    ['Can I edit the transcript and caption timing?', 'Yes. Correct any transcribed word, adjust timing on the timeline, switch between plain, boxed, word-highlight and one-word caption styles, or import and export SRT and WebVTT files.'],
    ['Do short suggestion scores predict views?', 'No. Passage suggestions quote the transcript lines they come from, and their scores rank structure only. They do not predict views.'],
  ];
  const shortsBody = hero(
    'Shorts, captions &amp; local transcription',
    'Cut long recordings into <em>editable shorts.</em>',
    'Transcribe a recording, find the good parts by topic or length, and turn each one into a 9:16, 1:1 or 16:9 short with captions. There\'s no watermark and no monthly credit limit.',
    `${macButton('Download Arya for Mac', '', 'site-shorts-hero')}${iosButton('site-shorts', storeLabel, 'secondary hero-ios')}`,
    `Mac${mobileReady ? ', iPhone, iPad' : ''} &amp; local browser editor · On-device speech transcription · No watermark`
  ) + article([
    ['workflow', 'From long video to shorts'],
    ['captions', 'Four caption styles &amp; SRT'],
    ['reframe', 'Reframing &amp; tracking'],
    ['local', 'Runs on your device'],
    ['faq', 'Shorts &amp; captions FAQ'],
  ], `
<h2 id="workflow">Each short gets its own timeline</h2>
<p>Arya turns each passage you pick into its own 9:16, 1:1 or 16:9 composition. The audio, grade, titles and captions all stay editable, down to the frame.</p>
<ul>
<li><strong>Cut from the transcript.</strong> Transcribe the recording, correct any wrong words, and search for passages by topic or length.</li>
<li><strong>Suggestions with quotes.</strong> Passage suggestions quote the exact transcript lines they come from. Their scores rank structure only and do not predict views.</li>
<li><strong>No watermark or pay-per-minute credits.</strong> Cut as many clips as your Mac${mobileReady ? ', iPhone or iPad' : ''} can render.</li>
</ul>
${browserFigure('shorts', '')}
<p class="credit">${footageCredit}</p>
<h2 id="captions">Captions you can still change</h2>
<p>Captions are layers in the project, so you can switch styles at any point without starting over.</p>
<ul>
<li><strong>Four built-in styles.</strong> Plain, boxed, word highlight and one word at a time.</li>
<li><strong>SRT &amp; WebVTT support.</strong> Import subtitle files you already have, or export SRT and WebVTT files alongside your video.</li>
<li><strong>Sharp text.</strong> Titles and captions are vector layers inside the composition.</li>
</ul>
<h2 id="reframe">Keep the speaker in frame</h2>
<p>Going from 16:9 to 9:16 or 1:1 cuts off the sides of the picture. Follow the speaker with the point or box tracker, or set position keyframes yourself. You can adjust the curves in the Motion graph editor afterward.</p>
<h2 id="local">Where transcription runs</h2>
<p>Native apps on Mac${mobileReady ? ', iPhone and iPad' : ''} transcribe with Apple Speech (on device where supported). The local browser editor run from source uses <code>whisper.cpp</code> on your Mac. The hosted browser editor at <code>/editor/</code> supports manual 9:16, 1:1 and 16:9 timelines and captions, but has no transcription or shorts tools.</p>
<h2 id="faq">Shorts and captions FAQ</h2>
${faq(shortsFaq)}
${ctaBand(
  'Got a long recording?',
  'Download Arya free and cut a few shorts from it. There are no watermarks, ads or export credits.',
  `${macButton('Download Arya for Mac', '', 'site-shorts-closing')}${iosButton('site-shorts-closing', 'Download on the App Store', 'secondary closing-ios')}${button('/download/', 'All downloads', 'secondary')}`
)}`);

  // 6. /figma/ - Figma to Video
  const figmaFaq = [
    ['How do I connect Figma to Arya?', 'Add your own Figma personal access token in Arya Settings (in the Mac, iPhone or iPad apps or the local browser editor), or paste Figma MCP node data. If you use Claude Code with the Figma MCP server, Claude can import frames directly. Public Figma OAuth sign-in is not available yet.'],
    ['Which Figma layers stay editable in Arya?', 'Text layers, rectangles and ellipses with solid or gradient fills, and nested frames arrive as editable vector layers. Complex vectors, boolean shapes, stars, polygons, lines, image fills, shadows and masked groups arrive as rendered images you can still animate.'],
    ['Does Arya support Figma Smart Animate?', 'Yes. Select two frames to generate an animated transition with editable keyframes you can refine using value and speed graphs, easing presets and expressions.'],
    ['Does Figma import work in the hosted browser editor?', 'No. Figma import runs in the native Mac, iPhone and iPad apps and the local browser editor run from source. The hosted browser editor at /editor/ has no Figma import.'],
  ];
  const figmaBody = hero(
    'Figma to video',
    'Bring Figma frames in as <em>editable video layers.</em>',
    'Import a Figma frame and its text, basic shapes and nested frames arrive as layers you can animate. Turn two frames into a Smart Animate transition, adjust the curves, and export up to ProRes 4444 or PNG sequences.',
    `${macButton('Download Arya for Mac', '', 'site-figma-hero')}${iosButton('site-figma', storeLabel, 'secondary hero-ios')}`,
    `Mac${mobileReady ? ', iPhone, iPad' : ''} &amp; local browser editor · Personal access token or Figma MCP · Token stored locally`
  ) + article([
    ['how-it-works', 'Import Figma frames'],
    ['smart-animate', 'Smart Animate &amp; motion curves'],
    ['layers', 'Editable layers vs images'],
    ['setup', 'Your Figma token'],
    ['faq', 'Figma to video FAQ'],
  ], `
<h2 id="how-it-works">Animate a design without rebuilding it</h2>
<p>Text, rectangles, ellipses and nested frames land on your Arya timeline as live vector layers.</p>
<ul>
<li><strong>Personal access token.</strong> Browse and import frames directly inside Arya on Mac${mobileReady ? ', iPhone, iPad' : ''} or the local browser editor.</li>
<li><strong>Figma MCP &amp; Claude Code.</strong> Paste Figma MCP node data into the native apps, or ask Claude Code with the Figma MCP server to import frames into your open project.</li>
<li><strong>Export formats.</strong> Export H.264, HEVC, Apple ProRes 422, 422 HQ and 4444, GIF or PNG sequences.</li>
</ul>
${nativeFigure('mac-motion-inspector')}
<h2 id="smart-animate">Smart Animate transitions you can refine</h2>
<p>Turn two imported frames into an animated transition, then adjust it on Arya's Motion page.</p>
<ul>
<li><strong>Value &amp; speed graphs.</strong> Shape easing curves for position, scale, rotation and opacity.</li>
<li><strong>Expressions and parenting.</strong> Add expressions like <code>wiggle(2, 30)</code>, parent layers to nulls, apply masks and use alpha or luma track mattes.</li>
<li><strong>Ask Arya.</strong> Select imported layers and ask your connected AI assistant to animate them with editable keyframes.</li>
</ul>
<h2 id="layers">What arrives editable, and what arrives as an image</h2>
<ul>
<li><strong>Editable vector layers.</strong> Text, rectangles and ellipses with solid or gradient fills, and nested frames arrive as live Arya layers.</li>
<li><strong>Rendered images.</strong> Complex vectors, boolean shapes, stars, polygons, lines, image fills, shadows and masked groups arrive as rendered images you can still transform, mask and animate on the timeline.</li>
</ul>
<h2 id="setup">Your Figma token stays on your device</h2>
<p>Your Figma personal access token is stored locally and used only to fetch the frames and assets you select. Public hosted Figma OAuth sign-in is planned for a later release. Figma import is not available in the hosted browser editor at <code>/editor/</code>.</p>
<h2 id="faq">Figma to video FAQ</h2>
${faq(figmaFaq)}
${ctaBand(
  'Animate your Figma designs in Arya.',
  'Download Arya free and bring in a frame to try it.',
  `${macButton('Download Arya for Mac', '', 'site-figma-closing')}${iosButton('site-figma-closing', 'Download on the App Store', 'secondary closing-ios')}${button('/install/', 'Installation guide', 'secondary')}`
)}`);

  const guides = [
    {
      route: 'free-video-editor-no-watermark',
      title: 'Free video editor without a watermark',
      lead: 'Export a finished video without a logo, an end card or an account. Try a six-second project before you bring your own footage.',
      task: 'Save a clean MP4',
      steps: [
        'Open Afterglow and press Play. Watch the bottom of each frame. The words are editable captions. Select a caption on the timeline to change it.',
        'Choose Export video to open Deliver. Keep Entire timeline selected to include all three shots. Choose a video preset your browser supports, then select Render.',
        'In Saved exports, choose Download. Open the file outside Arya and check the first and last frames. To keep editing on another device, also download a project backup under Projects &amp; backups.',
      ],
      detail: 'The hosted editor renders up to five minutes per export. For a longer cut, start in the direct Mac edition. It includes free ProRes and HDR export. The App Store edition has its own export options.',
      question: 'Does the free browser editor add a watermark?',
      answer: 'No. The MP4 contains the layers you put on the timeline. You can change or remove the example captions before exporting.',
    },
    {
      route: 'capcut-alternative',
      title: 'An open-source CapCut alternative',
      lead: 'Moving a short to Arya? Bring the original clips for a flexible recut, or bring a finished video to make a quick trim. Here is what you can change in each case.',
      task: 'Rebuild a short from source clips',
      steps: [
        'Use the existing export as a timing reference. Write down where the cuts land and keep a copy of the original footage and music you have permission to use.',
        'Open Afterglow to see a three-shot sequence. In the timeline, each image lasts two seconds. Select one shot to try a trim, then undo it. The score and captions have separate tracks.',
        'Start a new vertical project from Projects &amp; backups. Import your originals, place them in order, and rebuild your titles and timing. If you only have the final MP4, you can cut it and add layers, but its baked-in titles stay in the picture.',
      ],
      detail: 'Arya does not open CapCut project files. Keep the original project until you have checked the new export. See the <a href="/compare/">format comparison</a> for other editing tools and timeline formats.',
      question: 'Can I keep the video on my device?',
      answer: 'Yes. Manual editing and rendering in the browser use local storage. Download a backup before clearing site data. The direct Mac app saves projects as folders.',
    },
    {
      route: 'automatic-captions',
      title: 'Automatic captions you can edit',
      lead: 'Turn recorded speech into timed words in the native app. Then correct names, adjust timing and check the text against the picture before you export.',
      task: 'Check the timing of a caption',
      steps: [
        'In the native app, select a clip with speech and open the transcript tools. Transcribe the clip, then listen back while you check names, numbers and pauses.',
        'Create captions from the corrected transcript. For a quick timing exercise, open Afterglow in the browser. It contains three prepared captions and an instrumental score.',
        'Find the cut at two seconds, where THE COAST changes to AFTER HOURS. Select the second caption and adjust its start. Play across the cut to check whether the first word lands on the new picture.',
      ],
      detail: 'The hosted browser editor lets you type captions, edit them and import SRT or WebVTT. It does not transcribe audio. Native transcription uses Apple Speech on device where supported and may use Apple’s service otherwise. The locally run editor uses whisper.cpp.',
      question: 'Can I deliver a separate subtitle file?',
      answer: 'Yes. The native apps and the browser editor import and export SRT and WebVTT. For a video with the words always visible, use a caption track with burn-in enabled.',
    },
    {
      route: 'vertical-video-editor',
      title: 'A vertical video editor for 9:16 shorts',
      lead: 'See how three two-second shots fit a six-second music loop. Adjust the framing and change the pace without flattening your edit.',
      task: 'Cut three shots to the beat',
      steps: [
        'Press Play in Afterglow. At 120 beats per minute, four beats take two seconds. Watch where the sun changes position at the two- and four-second marks.',
        'Select a shot on the video track. Adjust its position in the inspector, keeping the horizon and subject inside the tall frame. Check how the caption sits over the darker hills.',
        'Choose Deliver and check that the height is greater than the width. Render the entire timeline, download the result, and watch it on your phone before posting.',
      ],
      detail: 'For your own footage, choose New 9:16 project in the browser. In the native editor you can also create a separate short from a longer recording and adjust the reframing over time.',
      question: 'Can I change the music without rebuilding the cut?',
      answer: 'Yes. The music is a separate audio clip. Mute its track to compare the rhythm, then add a track you have permission to use.',
    },
  ]
  const guidePages = guides.map(({ route, title, lead, task, steps, detail, question, answer }) => {
    const entries = [[question, answer]]
    const demo = browserEditor ? `<a class="button" data-placement="${route}" href="${browserEditor}?demo=afterglow">Edit Afterglow in your browser</a>` : ''
    const intro = hero('Arya editing guide', title, lead, demo + macButton('Download Arya for Mac', 'secondary'), browserEditor ? 'Chrome or Edge · No install · Creates a separate project' : '')
    const body = article([['example', 'Watch the export'], ['practice', task], ['faq', 'Questions'], ['more', 'More guides']], `
<h2 id="example">Afterglow in six seconds</h2>
<figure class="afterglow-film"><video controls playsinline preload="none" width="1080" height="1920" aria-label="Afterglow, three sunset illustrations with instrumental music and the captions The Coast, After Hours and Last Light" poster="/assets/product/afterglow.webp" src="/assets/product/afterglow.mp4"></video>
<figcaption>Exported from Arya in Chrome. Three original landscapes, three caption clips and a separate music track.</figcaption></figure>
<h2 id="practice">${task}</h2><ol>${steps.map(step => `<li>${step}</li>`).join('')}</ol>
<p>${detail}</p>
${demo ? `<div class="actions">${demo}</div>` : ''}
<h2 id="faq">Questions</h2>${faq(entries)}
<h2 id="more">More editing guides</h2><ul>${guides.filter(g => g.route !== route).map(g => `<li><a href="/${g.route}/">${g.title}</a></li>`).join('')}</ul>`)
    return [route, title + ' | Arya', lead, intro + body, entries]
  })

  return [
    ...guidePages,
    [
      'mac',
      'Arya for Mac | Free open-source video editor',
      releaseReady
        ? `Free, notarized video, color, motion and shorts editor for ${minimumOS}+. No watermark, no ads, MIT open source, with ProRes, FCPXML, OTIO and Ask Arya.`
        : `Arya for Mac: native video, color, motion and shorts editor for ${minimumOS}+. Check release status, supported formats, local storage and AI setup.`,
      macBody,
      macFaq,
    ],
    [
      'ios',
      'Arya for iPhone and iPad | Free video editor',
      mobileReady && pro
        ? 'Free video, color, motion and captions editor for iPhone and iPad. No watermark, no ads, no account. 1080p export is free; Arya Pro adds 4K, ProRes and HDR.'
        : 'Native video, color, motion and captions editor for iPhone and iPad. Shared local project folders, Ask Arya assistant and no watermark or ads.',
      iosBody,
      iosFaq,
    ],
    [
      'ai-editor',
      'AI video editor using your own account | Arya',
      'Edit video in plain language with Ask Arya. Uses your own ChatGPT, Claude Code, Codex or Antigravity account. Every edit stays on the timeline with Undo.',
      aiBody,
      aiFaq,
    ],
    [
      'compare',
      'Compare Arya | Final Cut, Resolve and CapCut',
      'Compare Arya with Final Cut Pro, DaVinci Resolve, Premiere Pro, After Effects, CapCut and Opus Clip. See what imports via FCPXML, OTIO, EDL and SRT.',
      compareBody,
      compareFaq,
    ],
    [
      'shorts',
      'Free shorts and auto captions editor | Arya',
      'Turn long recordings into 9:16, 1:1 or 16:9 shorts locally. On-device transcription, four caption styles, tracked reframing and no watermarks.',
      shortsBody,
      shortsFaq,
    ],
    [
      'figma',
      'Figma to video | Animate Figma frames in Arya',
      'Import Figma frames into Arya as editable text, shape and nested video layers. Turn two frames into Smart Animate transitions and export ProRes 4444.',
      figmaBody,
      figmaFaq,
    ],
  ];
}
