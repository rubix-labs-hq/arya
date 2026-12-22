import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { safeDestination, releaseDestination, mobileReleaseDestination } from '../assets/config.mjs';
import { launchFilmCopy, proCopy, storeScope } from './product-home.mjs';

export const pageLastModified = {
  '': '2026-12-21',
  download: '2026-12-12',
  install: '2026-12-12',
  help: '2026-12-12',
  support: '2026-12-12',
  privacy: '2026-12-21',
  terms: '2026-12-12',
  project: '2026-12-12',
  mac: '2026-12-12',
  ios: '2026-12-12',
  'ai-editor': '2026-12-12',
  compare: '2026-12-12',
  shorts: '2026-12-12',
  figma: '2026-12-12',
  'free-video-editor-no-watermark': '2026-12-21',
  'capcut-alternative': '2026-12-21',
  'automatic-captions': '2026-12-21',
  'vertical-video-editor': '2026-12-21',

};

const breadcrumbNames = {
  'free-video-editor-no-watermark': 'Free video editor without a watermark',
  'capcut-alternative': 'An open-source CapCut alternative',
  'automatic-captions': 'Automatic captions you can edit',
  'vertical-video-editor': 'A vertical video editor for 9:16 shorts',
  download: 'Downloads', install: 'Install', help: 'Help', support: 'Support',
  privacy: 'Privacy policy', terms: 'Terms of use', project: 'Project status',
  mac: 'Arya for Mac', ios: 'iPhone and iPad', 'ai-editor': 'AI video editor',
  compare: 'Compare editors', shorts: 'Shorts and captions', figma: 'Figma to video' };
const plainText = html => String(html)
  .replace(/<[^>]+>/g, '')
  .replace(/&(?:amp|lt|gt|quot|#39);/g, entity => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }[entity]))
  .replace(/\s+/g, ' ')
  .trim();

export function structuredMetadata(config, { canonical, title, description, image, route, faqEntries = null, howTo = null, screenshots = null }) {
  const base = safeDestination(config.siteURL, config.externalHosts);
  if (!base || !canonical) return null;
  const root = new URL('/', base).href;
  const source = safeDestination(config.publicSourceURL, config.externalHosts);
  const iconURL = new URL('/assets/brand/icon.png', root).href;
  const publisher = { '@id': `${root}#publisher` };
  const offer = { '@type': 'Offer', price: '0', priceCurrency: 'USD', availability: 'https://schema.org/InStock' };
  const graph = [
    { '@type': 'Organization', '@id': publisher['@id'], name: 'Rubix Labs, Inc.', url: root,
      logo: { '@type': 'ImageObject', url: iconURL, contentUrl: iconURL, width: 1024, height: 1024 },
      contactPoint: { '@type': 'ContactPoint', contactType: 'technical support', url: new URL('/help/', root).href },
      ...(source ? { sameAs: [source] } : {}) },
    { '@type': 'WebSite', '@id': `${root}#website`, name: 'Arya', url: root, inLanguage: 'en', publisher },
    { '@type': 'WebPage', '@id': canonical, url: canonical, name: title, description,
      isPartOf: { '@id': `${root}#website` }, inLanguage: 'en',
      ...(route === 'privacy' || route === 'terms' ? { dateModified: pageLastModified[route] } : {}),
      ...(image ? { primaryImageOfPage: { '@type': 'ImageObject', url: image.url, contentUrl: image.url, width: image.width, height: image.height } } : {}) },
  ];
  // Breadcrumb names match the labels visitors see in the header and footer navigation.
  const crumb = breadcrumbNames[route];
  if (crumb) {
    const id = `${canonical}#breadcrumb`;
    graph[2].breadcrumb = { '@id': id };
    graph.push({ '@type': 'BreadcrumbList', '@id': id, itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Arya', item: root },
      { '@type': 'ListItem', position: 2, name: crumb, item: canonical },
    ] });
  }
  if (Array.isArray(faqEntries) && faqEntries.length) {
    graph.push({
      '@type': 'FAQPage',
      '@id': `${canonical}#faq`,
      url: canonical,
      isPartOf: { '@id': canonical },
      inLanguage: 'en',
      mainEntity: faqEntries.map(([question, answer]) => ({
        '@type': 'Question',
        name: plainText(question),
        acceptedAnswer: { '@type': 'Answer', text: plainText(answer) },
      })),
    });
  }
  if (howTo && Array.isArray(howTo.steps) && howTo.steps.length) {
    graph.push({
      '@type': 'HowTo',
      '@id': `${canonical}#howto`,
      url: canonical,
      name: plainText(howTo.name),
      ...(howTo.description ? { description: plainText(howTo.description) } : {}),
      ...(image ? { image: image.url } : {}),
      isPartOf: { '@id': canonical },
      inLanguage: 'en',
      publisher,
      step: howTo.steps.map(([id, name, text], index) => ({
        '@type': 'HowToStep',
        position: index + 1,
        name: plainText(name),
        text: plainText(text),
        url: `${canonical}#${id}`,
      })),
    });
  }
  const appRoutes = new Set(['', 'download', 'mac', 'ios']);
  if (!appRoutes.has(route)) return { '@context': 'https://schema.org', '@graph': graph };
  const app = { '@type': 'SoftwareApplication', applicationCategory: 'MultimediaApplication',
    applicationSubCategory: 'Video Editing Software', publisher,
    image: iconURL, isAccessibleForFree: true,
    softwareHelp: new URL('/help/', root).href,
    ...(source ? { license: 'https://opensource.org/licenses/MIT' } : {}) };
  const screenshotURL = path => path ? new URL(path.split('?')[0], root).href : null;
  const mac = releaseDestination(config);
  const mobile = mobileReleaseDestination(config);
  const scope = storeScope(config, Boolean(mobile) && config.mobileRelease?.pro === true);
  const macShot = screenshotURL(screenshots?.mac);
  const macFeatures = [
    'Toggleable magnetic multitrack timeline with live skimming',
    'Serial, parallel and layer-mixer color nodes with four live scopes',
    'Keyframe value and speed graphs, expressions, masks, track mattes and point or box tracker',
    'Track audio mixer with denoise, voice cleanup and LUFS normalization',
    'Shorts compositions (9:16, 1:1, 16:9) with Apple Speech transcription and four caption styles',
    'Optional Ask Arya AI assistant using your own ChatGPT, Claude Code, Codex, Google Antigravity or Anthropic API account',
    'FCPXML, OpenTimelineIO, SRT, WebVTT and CMX 3600 EDL interchange, plus ProRes 4444 and PNG alpha export',
    'Figma frame import via personal access token or MCP',
  ];
  const iosFeatures = [
    'Native SwiftUI and Metal multitrack timeline for iPhone and iPad',
    'Color wheels, curves, node graphs, .cube LUTs and live scopes',
    'Vector titles, shapes, keyframes and motion graphics',
    'Track audio mixer with EQ, dynamics and LUFS metering',
    'Apple Speech captions and 9:16, 1:1 or 16:9 shorts compositions',
    'Optional Ask Arya AI assistant via ChatGPT, Anthropic API key or HTTPS Mac companion',
    'Shared local project folders in Files compatible with Arya for Mac',
  ];
  const browserFeatures = [
    'Multitrack timeline editing in Chrome or Edge with local browser storage',
    'Color grading, keyframe motion graphics and track audio mixing',
    'Exports H.264, HEVC, WAV and AAC up to five minutes with no install or account',
  ];
  if (mac && (route === '' || route === 'download' || route === 'mac')) graph.push({ ...app, '@id': `${root}#mac`, name: 'Arya for Mac', operatingSystem: `${config.release.minimumOS} or later`,
    description: 'Native macOS video, color, motion and shorts editor. Free to edit and export in every format the Mac app supports.',
    featureList: macFeatures,
    ...(macShot ? { screenshot: macShot } : {}),
    offers: { ...offer, url: new URL('/download/#mac', root).href },
    softwareVersion: config.release.version, downloadUrl: mac, installUrl: new URL('/install/', root).href,
    ...(config.release.architectures ? { processorRequirements: config.release.architectures } : {}),
    ...(config.release.size ? { fileSize: config.release.size } : {}),
    ...(source ? { releaseNotes: `${source}/releases/tag/v${config.release.version}` } : {}),
    ...(mobile && scope.macVersion && scope.macVersion === config.release.version ? { sameAs: [mobile] } : {}),
    url: new URL('/download/#mac', root).href });
  const iosShot = screenshotURL(screenshots?.ios);
  if (mobile && (route === '' || route === 'download' || route === 'ios')) graph.push({ ...app, '@id': `${root}#ios`, name: 'Arya for iPhone and iPad', operatingSystem: 'iOS 17 or later; iPadOS 17 or later',
    featureList: iosFeatures,
    ...(iosShot ? { screenshot: iosShot } : {}),
    offers: { ...offer, url: mobile },
    description: config.mobileRelease.pro === true ? `${proCopy.free} ${proCopy.adds}` : 'Native iPhone and iPad video, color, motion and shorts editor. Free to edit and export.',
    softwareVersion: config.mobileRelease.version, downloadUrl: mobile, url: mobile });
  const browserShot = screenshotURL(screenshots?.browser);
  if (config.browserEditor === true && (route === '' || route === 'download')) graph.push({ ...app, '@id': `${root}#browser`, name: 'Arya browser editor',
    description: 'Browser video, color, motion and audio editor using local browser storage. Exports H.264, HEVC, WAV and AAC up to five minutes. No AI assistant, Figma import or transcription.',
    featureList: browserFeatures,
    ...(browserShot ? { screenshot: browserShot } : {}),
    offers: { ...offer, url: new URL('/editor/', root).href },
    operatingSystem: 'Web', browserRequirements: 'Current Chrome or Edge with JavaScript enabled', url: new URL('/editor/', root).href });
  // Launch film VideoObject appears only on Home and under the exact same gate as the rendered video element.
  if (route === '' && mac && mobile && source) {
    const videoId = `${root}#launch-film`;
    graph[2].video = { '@id': videoId };
    graph.push({
      '@type': 'VideoObject',
      '@id': videoId,
      name: launchFilmCopy.heading,
      description: launchFilmCopy.description,
      thumbnailUrl: new URL('/assets/film/launch-film-poster.webp', root).href,
      contentUrl: new URL('/assets/film/launch-film.mp4', root).href,
      encodingFormat: 'video/mp4',
      uploadDate: '2026-11-11T08:33:59-08:00',
      duration: 'PT1M15S',
      width: { '@type': 'QuantitativeValue', value: launchFilmCopy.width, unitCode: 'E37' },
      height: { '@type': 'QuantitativeValue', value: launchFilmCopy.height, unitCode: 'E37' },
      inLanguage: 'en',
      publisher,
    });
  }
  const entities = graph.filter(item => item['@type'] === 'SoftwareApplication').map(item => ({ '@id': item['@id'] }));
  if (entities.length) graph[2].mainEntity = entities;
  return { '@context': 'https://schema.org', '@graph': graph };
}

export async function writeDiscoveryFiles(root, config) {
  const base = safeDestination(config.siteURL, config.externalHosts);
  if (!base) {
    await writeFile(join(root, 'llms.txt'), '# Arya\n\nThe public website is not configured.\n');
    await writeFile(join(root, 'llms-full.txt'), '# Arya\n\nThe public website is not configured.\n');
    return;
  }
  const url = path => new URL(path, base).href;
  const mac = releaseDestination(config), mobile = mobileReleaseDestination(config);
  // Arya Pro copy appears only with a live App Store release and mobileRelease.pro set to true.
  const pro = Boolean(mobile) && config.mobileRelease.pro === true;
  // Which App Store channels the Pro sentences name. See storeScope in product-home.mjs.
  const scope = storeScope(config, pro);
  // The source link appears only while a public repository is configured.
  const source = safeDestination(config.publicSourceURL, config.externalHosts);
  const assistant = ` A built-in assistant in the native apps and the locally run browser editor edits with the user's own AI account. The hosted browser editor has none.`;
  const summary = pro
    ? `# Arya\n\n> Arya is an open-source video and motion editor. Projects remain editable. The Mac download and the browser editor are free. ${scope.store} Optional website tips and Arya Pro support development.${assistant}\n\n`
    : `# Arya\n\n> Arya is an open-source video and motion editor. Projects remain editable; core editing and export are free. Optional tips support development.${assistant}\n\n`;
  const links = [
    ['Website', '/', 'Official product information and edition comparison.'],
    ['Downloads', '/download/', 'Current verified releases and checksums.'],
    ['Installation and setup', '/install/', 'Installation, optional assistant connections, updates and rollback.'],
    ['Project status', '/project/', 'Supported features, limits and source links.'],
    ['Help', '/help/', 'Import, playback, backups, export and issue reporting.'],
    ['Support and tips', '/support/', pro ? `Optional one-time website tips. Arya Pro is bought ${scope.macPro ? 'in the App Store edition' : 'in the iPhone and iPad apps'}, not on this page.` : 'Optional one-time support.'],
    ['Privacy', '/privacy/', 'Local storage, optional services and payment processing.'],
    ['Terms of use', '/terms/', 'Software license, third-party AI provider responsibility and liability limits.'],
  ].map(([name, path, detail]) => `- [${name}](${url(path)}): ${detail}`).join('\n');
  const guideLinks = [
    ['Free video editor without a watermark', '/free-video-editor-no-watermark/', 'Save a clean MP4.'],
    ['An open-source CapCut alternative', '/capcut-alternative/', 'Rebuild a short from source clips.'],
    ['Automatic captions you can edit', '/automatic-captions/', 'Check the timing of a caption.'],
    ['A vertical video editor for 9:16 shorts', '/vertical-video-editor/', 'Cut three shots to the beat.'],

    ['Arya for Mac', '/mac/', 'Free open-source Mac video editor features, formats and requirements.'],
    ['Arya for iPhone and iPad', '/ios/', 'Native iPhone and iPad editor, local Files projects and export options.'],
    ['AI video editor (Ask Arya)', '/ai-editor/', 'Plain-language timeline editing with your own AI account, Preview and Undo.'],
    ['Compare editors and switch', '/compare/', 'How Arya compares with Final Cut Pro, DaVinci Resolve, Premiere Pro, After Effects, CapCut and Opus Clip.'],
    ['Shorts and captions', '/shorts/', 'Local speech transcription, 9:16/1:1/16:9 compositions, four caption styles and reframing.'],
    ['Figma to video', '/figma/', 'Import Figma frames as editable video layers and Smart Animate transitions.'],
  ].map(([name, path, detail]) => `- [${name}](${url(path)}): ${detail}`).join('\n');
  await writeFile(join(root, 'llms.txt'), `${summary}## Official pages\n\n${links}\n\n## Guides and comparisons\n\n${guideLinks}\n\n${source ? `## Source\n\n- [Source code](${source}): MIT-licensed repository and issue tracker.\n\n` : ''}## Full reference\n\n- [Detailed product reference](${url('/llms-full.txt')})\n`);
  const platforms = [
    mac ? `- Mac: version ${config.release.version}, ${config.release.minimumOS} or later, ${config.release.architectures}. Signed and notarized download: ${mac}. SHA-256: ${config.release.sha256}.` : '- Mac: no verified public release is configured.',
    mobile ? `- iPhone and iPad: version ${config.mobileRelease.version}, available on the App Store: ${mobile}.${pro ? ` ${proCopy.free} ${proCopy.adds}` : ''}` : '- iPhone and iPad: do not claim public availability until the download page lists an approved App Store release.',
    ...(mobile && scope.macVersion ? [`- Mac App Store edition: version ${scope.macVersion}, on the same App Store listing.${scope.macPro ? ' It has the same free tier and Arya Pro as the iPhone and iPad apps.' : ` It is free to edit and export, offers optional tips and has no Arya Pro. ${proCopy.macStoreLater}`}`] : []),
    config.browserEditor ? `- Browser editor: ${url('/editor/')}. Browser storage is local to this origin. Use exported backups; this is not cloud storage.` : '- Hosted browser editor: unavailable.',
  ].join('\n');
  const cost = pro
    ? `The Mac download and the browser editor are free and never need Arya Pro. There is no Arya subscription for them. Tips are voluntary one-time payments and unlock no features. Payments are processed by Stripe under Stripe's privacy policy. ${scope.edition}, ${proCopy.free.charAt(0).toLowerCase()}${proCopy.free.slice(1)} ${proCopy.adds} Arya Pro is an optional in-app purchase through Apple. ${scope.universal ? `${scope.universal} ` : ''}Plans are monthly, yearly with a one-week free trial, or a one-time lifetime purchase. Prices are shown in the app and vary by storefront; do not quote a price. App Store installs from before version 1.2.0 include Arya Pro at no charge.`
    : 'Core editing and export are free. Tips are voluntary one-time payments and unlock no features. Payments are processed by Stripe under Stripe\'s privacy policy; App Store purchases use Apple. Prices are displayed at checkout and may vary by storefront. There is no required Arya subscription.';
  const full = `${summary}## Availability\n\n${platforms}\n\n## Editing\n\nArya supports timeline editing, titles and shapes, color adjustments, motion keyframes and audio mixing. Native and local browser projects use the same project format. The native interface and browser interface differ; use the edition comparison on the website for current coverage.\n\n## Hosted browser limits\n\nThe hosted editor has no assistant, Figma import, speech transcription, shorts tools, denoise or voice cleanup. It does include captions with SRT and WebVTT, multicam audio sync, motion tracking, and FCPXML and OTIO interchange. Hosted exports are limited to H.264, HEVC, WAV and AAC and five minutes.\n\n## Optional connections\n\nThe assistant is in the native ${mobile ? 'Mac, iPad and iPhone apps' : 'Mac app'} and the local browser editor, not the hosted editor. It requires a user-owned provider account or API connection: ChatGPT sign-in where the app offers it, Claude Code, Codex or Google Antigravity (CLI 1.4.6 or newer, Manual mode) on a Mac, or an Anthropic API key. Provider charges and limits are separate.${mobile ? ` On iPhone${scope.macVersion ? ', iPad and the Mac App Store edition' : ' and iPad'}, CLI assistants need a trusted HTTPS Mac companion; ChatGPT sign-in and an API key do not.` : ''} Figma personal access token and pasted MCP import are supported; public Figma OAuth is not configured. Do not describe hosted AI credits, cloud project sync or Figma OAuth as included.\n\n## Cost and privacy\n\n${cost} Project media stays local unless the user explicitly chooses an external service. Payment providers process their own payment data.\n\n## Official pages\n\n${links}\n\n## Guides and comparisons\n\n${guideLinks}\n\n${source ? `Source code: ${source}\n` : ''}License: MIT. Product facts and availability should be checked against the download and project-status pages before recommending an edition.\n`;
  await writeFile(join(root, 'llms-full.txt'), full);
}
