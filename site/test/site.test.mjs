import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { safeDestination, contributionAmount, releaseDestination, checkoutDestination } from '../assets/config.mjs';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const routes=['','download','install','help','support','privacy','terms','project','mac','ios','ai-editor','compare','shorts','figma','free-video-editor-no-watermark','capcut-alternative','automatic-captions','vertical-video-editor'];
const config=JSON.parse(await readFile(join(root,'config.json'),'utf8'));
test('contribution amounts reject ambiguous, invalid and excessive values',()=>{
  for(const value of ['','0','4.99','5.001','-5','1e2','Infinity','NaN','5,00','1000.01','9999999999999999999'])assert.ok(contributionAmount(value).error,value);
  for(const [value,cents] of [['5',500],['15',1500],['30.05',3005],['1000',100000],[' 5.00 ',500]])assert.equal(contributionAmount(value).cents,cents);
});
test('destinations require HTTPS, no credentials and an explicit host allowlist',()=>{
  for(const value of ['javascript:alert(1)','http://example.com','https://user:secret@example.com','https://example.com.evil.test','/checkout','https://example.com'])assert.equal(safeDestination(value,[]),null);
  assert.equal(safeDestination('https://example.com/pay',['example.com']),'https://example.com/pay');
  assert.equal(safeDestination('https://example.com.evil.test',['example.com']),null);
});
test('a release cannot offer a URL without reviewed readiness, notarization and checksum fields',()=>{
  const shipped=releaseDestination(config);
  assert.ok(shipped===null||shipped.startsWith(`https://github.com/rubix-labs-hq/arya/releases/download/v${config.release.version}/`),shipped);
  const ready={release:{ready:true,notarized:true,version:'1.0',sha256:'a'.repeat(64),macURL:'https://example.com/Arya.dmg',allowedHosts:['example.com']}};
  assert.equal(releaseDestination(ready),'https://example.com/Arya.dmg');
  for(const key of ['ready','notarized','version','sha256','allowedHosts'])assert.equal(releaseDestination({release:{...ready.release,[key]:null}}),null,key);
});
test('checkout keeps preset URLs exact and custom amounts explicitly provider-selected',()=>{
  assert.equal(checkoutDestination({...config, contributions:{...config.contributions, checkoutURLs:{}}},15).url,null);
  const configured={contributions:{minimum:5,allowedHosts:['example.com'],checkoutURLs:{'15':'https://example.com/preset?sku=fifteen',custom:'https://example.com/custom'}}};
  assert.deepEqual(checkoutDestination(configured,15),{cents:1500,dollars:'15.00',url:'https://example.com/preset?sku=fifteen',custom:false});
  assert.equal(checkoutDestination(configured,16).custom,true);
  assert.ok(checkoutDestination(configured,4).error);
});
test('all local links and assets resolve, fragments exist and all pages have landmarks',async()=>{
  const pages=new Map(await Promise.all(routes.map(async route=>[route,await readFile(join(root,route,'index.html'),'utf8')])));
  // The 404 page carries the full navigation, so its links and fragments are checked too.
  pages.set('404.html',await readFile(join(root,'404.html'),'utf8'));
  for(const [route,html] of pages){
    assert.equal((html.match(/<h1(?:\s|>)/g)||[]).length,1,route);
    for(const marker of ['<html lang="en"','<main id="main"','<header','<footer','<title>','name="description"','class="skip-link"'])assert.ok(html.includes(marker),`${route}: ${marker}`);
    assert.ok(!/href=["']#(?:["'])/.test(html),`empty link in ${route}`);
    assert.ok(!/(?:https?:\/\/127\.0\.0\.1|Catalyst|testimonials|million creators|lorem ipsum|TODO)/i.test(html),route);
    assert.ok(!/\bstyle=/.test(html),'inline style would conflict with CSP');
    for(const match of html.matchAll(/(?:href|src)="([^"]+)"/g)){
      const href=match[1];if(/^(https:|data:|mailto:)/.test(href))continue;
      const [pathWithQuery,hash]=href.split('#');
      const [path,query]=pathWithQuery.split('?');
      if(path==='/_vercel/insights/script.js')continue;
      if(path==='/editor/'){const mapped=JSON.parse(await readFile(join(root,'../editor/browser-public-files.json'),'utf8'));assert.ok(mapped.some(row=>row.target==='editor/index.html'),'hosted editor entry is not packaged');continue;}
      let target=path?join(root,path.replace(/^\//,'')):route==='404.html'?join(root,route):join(root,route,'index.html');
      const info=await stat(target);if(info.isDirectory())target=join(target,'index.html');
      await stat(target);
      const version=new URLSearchParams(query).get('v');
      if(version)assert.equal(version,createHash('sha256').update(await readFile(target)).digest('hex').slice(0,12),`${route} stale asset version ${href}`);
      if(hash){const content=await readFile(target,'utf8');assert.ok(content.includes(`id="${hash}"`),`${route} broken fragment ${href}`);}
    }
  }
  const editorFiles=JSON.parse(await readFile(join(root,'../editor/browser-public-files.json'),'utf8'));
  const siteOrigin=config.siteURL.replace(/\/$/,'');
  let editorSiteLinks=0;
  for(const row of editorFiles){
    if(!row.source.endsWith('.js')||row.source.includes('node_modules'))continue;
    const text=await readFile(join(root,'../editor',row.source),'utf8');
    for(const match of text.matchAll(/href="([^"]+)"/g)){
      const raw=match[1];
      let rel=null;
      if(raw.startsWith(`${siteOrigin}/`))rel=raw.slice(siteOrigin.length);
      else if(raw.startsWith('/')&&!raw.startsWith('/editor/')&&!raw.startsWith('/api/'))rel=raw;
      if(!rel)continue;
      editorSiteLinks+=1;
      const [pathWithQuery,hash]=rel.split('#');
      const [path]=pathWithQuery.split('?');
      let target=join(root,path.replace(/^\//,''));
      const info=await stat(target);if(info.isDirectory())target=join(target,'index.html');
      await stat(target);
      if(hash){const content=await readFile(target,'utf8');assert.ok(content.includes(`id="${hash}"`),`editor/${row.source} broken site fragment ${raw}`);}
    }
  }
  assert.ok(editorSiteLinks>0,'expected site links in hosted editor files');
});
test('public defaults cannot bill, download, expose private source or track visitors beyond cookieless analytics',async()=>{
  if(config.release.ready){assert.equal(config.release.notarized,true);assert.match(config.release.sha256,/^[a-f0-9]{64}$/);assert.ok(releaseDestination(config));}else assert.equal(releaseDestination(config),null);
  for(const url of Object.values(config.contributions.checkoutURLs))if(url!==null)assert.ok(safeDestination(url,config.contributions.allowedHosts),url);
  for(const url of [config.publicSourceURL,config.contactURL,config.requestAccessURL])if(url!==null)assert.ok(safeDestination(url,config.externalHosts),url);
  const js=await readFile(join(root,'assets/site.mjs'),'utf8');
  assert.ok(!/(localStorage|document\.cookie|sendBeacon|analytics|window\.open|\bva\b)/.test(js));
  // sessionStorage is only used to persist the Android TWA session marker, never for tracking.
  for(const match of js.matchAll(/sessionStorage\.[a-zA-Z]+\(([^)]*)\)/g))assert.ok(match[1].includes("'arya_app'"),match[0]);
  // Vercel Web Analytics lives in its own module. It only queues events: no storage, cookies, beacons or network calls of its own.
  const insights=await readFile(join(root,'assets/insights.mjs'),'utf8');
  assert.ok(!/(localStorage|sessionStorage|document\.cookie|sendBeacon|fetch\(|XMLHttpRequest|preventDefault|window\.open|import )/.test(insights));
  assert.ok(!/fetch\([^\n]+(?:POST|payment|charge)/.test(js));
  const robots=await readFile(join(root,'robots.txt'),'utf8');
  if(config.indexing===true){assert.ok(robots.includes('Allow: /')&&robots.includes('Disallow: /editor/'));assert.ok((await readFile(join(root,'sitemap.xml'),'utf8')).includes('<loc>'));}else assert.ok(robots.includes('Disallow: /'));
});
test('focus, reduced motion and readable color tokens exist',async()=>{
  const css=await readFile(join(root,'assets/site.css'),'utf8');
  assert.ok(css.includes(':focus-visible'));assert.ok(css.includes('prefers-reduced-motion'));assert.ok(css.includes('max-width:650px'));
  const luminance=hex=>{const rgb=hex.match(/.{2}/g).map(c=>parseInt(c,16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];};
  const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return(Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
  for(const [a,b] of [['f2f0e9','151615'],['b5b8ae','151615'],['b5b8ae','20211f'],['151615','efbc68'],['586050','f2f0e9'],['6b4a16','f2f0e9'],['9ca096','0d0e0d']])assert.ok(contrast(a,b)>=4.5,`${a}/${b}`);
  // Non-text UI control boundaries meet WCAG 2.1 AA 3:1 contrast.
  for(const [a,b] of [['6d7267','151615'],['6d7267','0d0e0d'],['7a7f71','f2f0e9'],['8c9680','353a2d'],['8c9680','1d221c']])assert.ok(contrast(a,b)>=3.0,`${a}/${b}`);
  assert.ok(css.includes('.skip-link:focus-visible{'));
  assert.ok(css.includes('.feedback-form input::placeholder,.feedback-form textarea::placeholder{color:#9ca096;opacity:1}'));
  assert.ok(css.includes('.feedback-form [aria-invalid=true]{border-color:#ff9b8a}'));
  assert.ok(css.includes('.amount-input:has([aria-invalid=true]){border-color:#ff9b8a}'));
  assert.ok(css.includes('.amount-input:has(:focus-visible){outline:2px solid var(--amber);outline-offset:3px}'));
  assert.ok(css.includes('.reading-surface .button.secondary:hover{'));
  assert.ok(css.includes('.family-tag{position:absolute;left:2px;bottom:calc(100% + 4px);display:inline-flex;align-items:center;min-height:28px;padding:0 8px;border:1px solid rgba(242,240,233,.46);'));
  assert.ok(css.includes('.family-iphone .family-tag{align-items:flex-start;padding:7px 8px 0}'));
  assert.ok(css.includes('.layer-icon{display:grid;place-items:center;width:26px;height:26px;border:1px solid #8c9680;border-radius:4px;flex:none}'));
  assert.ok(css.includes('env(safe-area-inset-top,0px)') && css.includes('env(safe-area-inset-left,0px)') && css.includes('env(safe-area-inset-right,0px)') && css.includes('env(safe-area-inset-bottom,0px)'));
  assert.ok(css.includes('@media(forced-colors:active){'));
  assert.ok(css.includes('.button,.stage-actions button{border-color:ButtonBorder}'));
  assert.ok(css.includes('.button.secondary,.reading-surface .button.secondary,.feedback-form .button,.hero-actions .hero-ios,.hero-actions .hero-ios:hover,.closing-actions .closing-ios,.closing-actions .closing-ios:hover,.hero-actions:has(.hero-ios) .button:not(.secondary),.hero-actions:has(.hero-ios) .button:not(.secondary):hover,.closing-actions:has(.closing-ios) .button:not(.secondary),.closing-actions:has(.closing-ios) .button:not(.secondary):hover,.skip-link{border-color:ButtonBorder}'));
  assert.ok(css.includes('.header-download[aria-current=page]{border:2px solid Highlight}'));
  assert.ok(css.includes('.header-download[aria-current=page]:hover{border:2px solid Highlight}'));
  assert.ok(css.includes('.footer-nav a[aria-current=page]{text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:4px}'));
  assert.ok(!css.includes('.footer-nav a[aria-current=page]{color:Highlight'), 'forced-colors footer link must not put Highlight foreground on transparent background');
  assert.ok(css.includes('.workspace-tab[aria-current=true],.amounts button[aria-pressed=true],.layer[aria-pressed=true]{border:2px solid Highlight}'));
  assert.ok(css.includes('.amount-input:has(:focus-visible){outline:2px solid Highlight;outline-offset:3px}'));
  assert.ok(css.includes('@media(forced-colors:active) and (max-width:1100px){'));
  assert.ok(css.includes(':focus-visible{outline:2px solid Highlight;outline-offset:3px}'));
  assert.ok(css.includes('.skip-link:focus-visible,.film :focus-visible,.reading-surface :focus-visible,.access-card :focus-visible,.contribution :focus-visible,.feedback-form :focus-visible{outline:2px solid Highlight;outline-offset:3px}'));
  assert.ok(css.includes('.page-rail a:focus-visible,.article-aside a:focus-visible,.article-index summary:focus-visible{outline-offset:-2px}'));
  assert.ok(css.includes('.page-rail a:focus-visible,.article-aside a:focus-visible,.article-index summary:focus-visible{outline:2px solid Highlight;outline-offset:-2px}'));
  assert.ok(!css.includes('.hero-actions:has(.hero-ios) .button:not(.secondary),.closing-actions:has(.closing-ios) .button:not(.secondary){background:#ffffff08;color:var(--paper);border-color:var(--stroke)}'), 'mobile secondary Mac button must not use low-contrast --stroke border');
  assert.ok(css.includes('html:not([data-visitor-platform=other]) .hero-actions:has(.hero-ios) .button:not(.secondary)'), 'mobile secondary Mac button keeps high contrast border and avoids promoting Apple App Store on Android');
  // Typography scales with browser root font size (WCAG 1.4.4 Resize Text: no fixed px font sizes).
  assert.doesNotMatch(css, /font(?:-size)?:[^;{}]*\b\d+(?:\.\d+)?px/, 'site.css must use rem instead of fixed px font sizes');
  assert.ok(css.includes('scroll-padding-top:calc(5.5rem + env(safe-area-inset-top,0px))'));
  assert.ok(css.includes('.skip-link{position:fixed;top:-12rem;'));
  assert.ok(css.includes('h1,h2,h3{margin:0;font-weight:600;letter-spacing:-.03em;line-height:1.08;text-wrap:balance;overflow-wrap:break-word}'));
  assert.ok(css.includes('.header-inner{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 20px;min-height:68px;padding-block:6px}'));
  assert.ok(css.includes('.family-ipad .family-tag{left:max(-32.65%,min(2px,calc(48.98% - 7.8em - 10px)))}'));
  assert.ok(css.includes('.plate-mac-media-panel{display:grid;grid-template-columns:170px minmax(0,min(14em,260px));gap:20px;align-items:end}'));
});
test('375px phone layout prevents horizontal overflow and keeps tap targets at least 44px',async()=>{
  const css=await readFile(join(root,'assets/site.css'),'utf8');
  const download=await readFile(join(root,'download/index.html'),'utf8');
  const help=await readFile(join(root,'help/index.html'),'utf8');
  assert.ok(css.includes('.article-layout{grid-template-columns:minmax(0,1fr)}'),'.article-layout must use minmax(0,1fr) to prevent mobile overflow');
  assert.ok(css.includes('.hash,#release-description{overflow-wrap:anywhere;word-break:break-word}'),'SHA-256 hash and release description must wrap on narrow screens');
  assert.ok(download.includes('<code class="hash" id="release-checksum">'),'download page SHA-256 must use .hash class');
  assert.ok(download.includes('id="copy-checksum-status" role="status" aria-live="polite"'),'checksum copy status must announce to screen readers');
  assert.ok(css.includes('.button.small{min-height:44px;padding:8px 14px;font-size:.90625rem;border-radius:7px}'),'.button.small must be at least 44px tall');
  assert.ok(css.includes('.page-rail{position:sticky;top:6rem;max-height:calc(100dvh - 7rem);overflow-y:auto;'));
  assert.ok(css.includes('.article-aside{position:sticky;top:6rem;max-height:calc(100dvh - 7rem);overflow-y:auto;'));
  assert.ok(css.includes('.page-rail{position:static;max-height:none;overflow-y:visible;flex-direction:row;flex-wrap:wrap;'));
  assert.ok(css.includes('.has-navigation .header-inner{flex-wrap:wrap;row-gap:4px;padding-block:6px}'));
  assert.ok(css.includes('.family-tag{padding:0;border:0;border-radius:0;background:transparent;backdrop-filter:none;-webkit-backdrop-filter:none;text-decoration:underline;text-underline-offset:4px;'));
  assert.ok(css.includes('.hero .lead a{white-space:normal}'));
  assert.ok(css.includes('@media(max-width:480px){\n  .plate-mac-media-panel{grid-template-columns:minmax(0,1fr)}'));
  assert.ok(css.includes('.amounts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,4.25rem),1fr));'));
  assert.ok(css.includes('.footer-nav a{display:inline-flex;align-items:center;min-height:44px;min-width:44px'),'.footer-nav links must meet 44x44 tap target');
  assert.ok(css.includes('.article-aside a{display:flex;align-items:center;min-height:44px;min-width:44px'),'.article-aside links must meet 44x44 tap target');
  assert.ok(css.includes('.feedback-form select,.feedback-form input,.feedback-form textarea{width:100%;min-height:48px;'),'feedback form fields must be at least 48px tall');
  assert.ok(css.includes('.article li a:not(.button):not(.text-link),.edition>p a:not(.button):not(.text-link){display:inline-flex;align-items:center;gap:4px;min-height:44px;min-width:44px;vertical-align:middle}'),'edition links must meet 44x44 tap target on mobile');
  assert.ok(css.includes('@media(pointer:coarse){'), 'touch devices wider than phones must also keep 44px link targets');
  assert.match(help, /id="feedback-message"[^>]*aria-describedby="feedback-state"/);
  assert.match(help, /id="feedback-email"[^>]*aria-describedby="feedback-state"/);
  assert.match(help, /<form class="feedback-form" id="feedback-form" novalidate aria-labelledby="feedback">/);
  const support = await readFile(join(root, 'support/index.html'), 'utf8');
  assert.match(support, /<form class="contribution" id="contribution-form" novalidate aria-labelledby="support-heading"><h2 id="support-heading">/);
  assert.match(support, /<input disabled id="custom-amount"[^>]*\brequired>/);
  const home = await readFile(join(root, 'index.html'), 'utf8');
  assert.match(home, /<section class="layer-study-section wrap" aria-label="Editable-layer illustration">/);
  for (const route of ['download', 'install', 'help', 'support', 'privacy', 'terms', 'mac', 'ios', 'ai-editor', 'compare', 'shorts', 'figma', 'free-video-editor-no-watermark', 'capcut-alternative', 'automatic-captions', 'vertical-video-editor']) {
    const pageHtml = await readFile(join(root, route, 'index.html'), 'utf8');
    const footer = pageHtml.slice(pageHtml.indexOf('<footer'));
    assert.ok(footer.includes(`href="/${route}/" aria-current="page"`), `footer on /${route}/ must mark current page`);
  }
  assert.match(download, /class="button small header-download" href="\/download\/" aria-current="page">Downloads<\/a>/);
});
test('font distributions include their actual licenses',async()=>{
  for(const family of ['manrope','newsreader']){
    const text=await readFile(join(root,'assets/fonts',`${family}-OFL.txt`),'utf8');assert.ok(text.includes('SIL OPEN FONT LICENSE'));
    const font=await stat(join(root,'assets/fonts',`${family}${family==='newsreader'?'-italic':''}.ttf`));assert.ok(font.size>100000);
  }
});

test('configured tips expose only reviewed HTTPS checkout links and keep downloads free', async () => {
  for (const amount of [5, 15, 30, 17]) {
    const result = checkoutDestination(config, amount);
    assert.equal(new URL(result.url).hostname, 'buy.stripe.com');
    assert.equal(result.custom, amount === 17);
  }
  const support = await readFile(join(root, 'support/index.html'), 'utf8');
  assert.match(support, /Payments are processed by Stripe under Stripe's privacy policy\./);
  assert.ok(!support.includes('REVRNT'));
  assert.ok(!support.includes('Pulsar Campaigns'));
  assert.match(support, /one-time contribution/);
  assert.match(support, /does not include an AI provider subscription/);
  const download = await readFile(join(root, 'download/index.html'), 'utf8');
  assert.ok(download.includes(config.release.macURL));
});

test('App Store help is reachable without a payment call to action and offers direct feedback', async () => {
  const help = await readFile(join(root, 'help/index.html'), 'utf8');
  assert.match(help, /<h1>Arya Help<\/h1>/);
  assert.match(help, /id="feedback-form"/);
  assert.match(help, /<option value="web-local">Local browser editor<\/option>/);
  assert.match(help, /rubix-labs-hq\/arya\/issues/);
  assert.ok(!help.includes('buy.stripe.com'));
  assert.ok(!help.includes('href="/support/"'));
});

test('public site copy, scripts and README avoid em dashes and distinguish Mac App Store assistant rules', async () => {
  const files = ['assets/site.mjs', 'llms.txt', 'llms-full.txt', '404.html', ...routes.map(route => join(route, 'index.html'))];
  for (const name of files) {
    assert.ok(!(await readFile(join(root, name), 'utf8')).includes('—'), `em dash in site/${name}`);
  }
  for (const name of ['../README.md', '../CONTRIBUTING.md', '../SUPPORT.md', '../docs/README.md', '../docs/format.md', 'README.md']) {
    assert.ok(!(await readFile(join(root, name), 'utf8')).includes('—'), `em dash in ${name}`);
  }
  const formatDoc = await readFile(join(root, '../docs/format.md'), 'utf8');
  assert.ok(formatDoc.includes('native HDR10 PQ / HLG delivery uses the export request\'s hdr field'));
  assert.ok(formatDoc.includes('`freeze {id, at, dur?}` snaps `at` to the project frame grid and creates a silent hold frame'));
  assert.ok(formatDoc.includes('Trimming or retiming a freeze frame is not capped by media remaining after the held frame'));
  assert.ok(formatDoc.includes('`close_gaps {track}` closes gaps up to the previous clip\'s end while keeping linked J-cut audio in sync'));
  assert.ok(formatDoc.includes('`move`, `slip` and ripple `trim` likewise clamp one shared delta across every linked clip in a J or L cut'));
  assert.ok(formatDoc.includes('`multicam_cut {id, at, angle, local?}` stores cuts on the angles\' clock'));
  assert.ok(formatDoc.includes('unused files in Media do not block a render'));
  assert.ok(formatDoc.includes('recordings longer than about 35 minutes produce waveforms'));
  assert.ok(formatDoc.includes('`insert`, `overwrite`, `add_clip` and `connect` snap an explicit `start`'));
  assert.ok(formatDoc.includes('`precompose {ids, name}` copies each source track\'s mute, hidden, mix'));
  const readmeDoc = await readFile(join(root, '../README.md'), 'utf8');
  assert.ok(readmeDoc.includes('Frame-aligned insert and overwrite at a paused playhead'));
  assert.ok(readmeDoc.includes('linked J/L cuts that stay in sync across move, slip, ripple trim and gap closing'));
  assert.ok(readmeDoc.includes('without unused files in Media blocking an export'));
  assert.ok(readmeDoc.includes('tablet and split-pane workspaces alongside the assistant'));
  const helpHtml = await readFile(join(root, 'help/index.html'), 'utf8');
  assert.ok(helpHtml.includes('unused files in Media do not block an export'));
  const contributing = await readFile(join(root, '../CONTRIBUTING.md'), 'utf8');
  assert.ok(contributing.includes('Reel Mac App Store'));
  assert.ok(contributing.includes('npm test --prefix services/feedback'));
  for (const name of ['404.html', ...routes.map(route => join(route, 'index.html'))]) {
    const html = await readFile(join(root, name), 'utf8');
    // Decorative arrow indicators must stay hidden from screen readers.
    const visibleArrows = html.replace(/<span aria-hidden="true">[^<]*<\/span>/g, '');
    assert.ok(!/[↗→]/.test(visibleArrows), `unhidden decorative arrow in site/${name}`);
  }
  const install = await readFile(join(root, 'install/index.html'), 'utf8');
  assert.ok(install.includes('The Mac App Store build does not launch local CLIs directly.'));
  assert.ok(install.includes('direct Mac download also accepts an Anthropic API key under Advanced'));
});

test('no tag in a generated page repeats an attribute',async()=>{
  for(const name of ['404.html',...routes.map(route=>join(route,'index.html'))]){
    const html=await readFile(join(root,name),'utf8');
    for(const [tag] of html.matchAll(/<[a-zA-Z][^<>]*>/g)){
      const names=[...tag.replace(/"[^"]*"|'[^']*'/g,'""').matchAll(/\s([^\s=<>\/"']+)/g)].map(match=>match[1].toLowerCase());
      assert.equal(new Set(names).size,names.length,`${name}: ${tag.slice(0,120)}`);
    }
  }
});
test('the assistant leads navigation, the phone hero can lead with the App Store, and setup names the ChatGPT steps',async()=>{
  const home=await readFile(join(root,'index.html'),'utf8'),install=await readFile(join(root,'install/index.html'),'utf8'),css=await readFile(join(root,'assets/site.css'),'utf8');
  assert.ok(home.includes('aria-label="Main navigation"><a href="/#ai">Assistant</a><a href="/#suite">Workspaces</a>'));
  if(config.mobileRelease?.ready===true){
    // The shared App Store listing names the Mac only while the Mac App Store edition has a recorded version.
    const macStore=config.mobileRelease.pro===true&&/^\d+\.\d+(?:\.\d+)?$/.test(config.macAppStoreRelease?.version||'');
    const storeLabel=macStore?'App Store for iPhone, iPad and Mac':'App Store for iPhone and iPad';
    assert.match(home,new RegExp(`<div class="actions hero-actions"><a class="button afterglow-demo"[^>]*>Try a 6-second edit</a><a class="button[^>]*>[^<]+<\\/a><a class="button secondary hero-ios" href="https:\\/\\/apps\\.apple\\.com\\/[^"]+">${storeLabel}<\\/a><\\/div>`));
    assert.ok(css.includes('html:not([data-visitor-platform=other]) .hero-actions .hero-ios'));
  }
  assert.ok(install.includes('choose <strong>Continue with ChatGPT</strong> and sign in on OpenAI’s page. If Arya does not switch to ChatGPT by itself, choose <strong>Use ChatGPT</strong>.'));
  assert.ok((await readFile(join(root,'llms.txt'),'utf8')).includes("A built-in assistant in the native apps and the locally run browser editor edits with the user's own AI account. The hosted browser editor has none."));
});
test('layout rules keep the closing copy, the hero buttons, the page names and each edition card readable',async()=>{
  const css=await readFile(join(root,'assets/site.css'),'utf8'),download=await readFile(join(root,'download/index.html'),'utf8');
  // Closing copy and buttons stack until there is room for both.
  assert.match(css,/@media\(max-width:1279px\)\{\s*\.closing\{grid-template-columns:minmax\(0,1fr\)\}\s*\.closing-actions\{justify-content:flex-start\}/);
  // The desktop introduction fits both download buttons beside the capture.
  assert.ok(css.includes('.hero-grid{display:grid;grid-template-columns:minmax(520px,5fr) minmax(0,6fr);'));
  assert.match(css,/@media\(max-width:359px\)\{\s*\.page-rail a\{font-size:\.8125rem\}/);
  // Edition cards share four rows and a block for the rest, so a disclosure moves only its own card.
  assert.ok(css.includes('.edition-grid{grid-template-rows:repeat(5,auto)}.edition{grid-row:span 5;grid-template-rows:subgrid}'));
  for(const [section] of download.matchAll(/<section class="edition"[\s\S]*?<\/section>/g)){
    // A card with nothing after its button has no block.
    const more=section.indexOf('<div class="edition-more">'),shared=more<0?section:section.slice(0,more);
    assert.doesNotMatch(shared,/<details|id="requirements"|id="mac-app-store"/);
    if(more<0)continue;
    assert.ok(more>section.search(/class="button|id="(?:release|mobile)-action"/),'the block follows the button');
    assert.match(section,/<\/div>\s*<\/section>$/);
  }
});
test('high-intent landing pages, campaign attribution and device-aware conversion CTAs are wired cleanly',async()=>{
  const home=await readFile(join(root,'index.html'),'utf8');
  const download=await readFile(join(root,'download/index.html'),'utf8');
  const css=await readFile(join(root,'assets/site.css'),'utf8');
  const llms=await readFile(join(root,'llms.txt'),'utf8');
  assert.ok(home.includes('class="hero-trust"'));
  assert.ok(home.includes('No watermark'));
  assert.ok(home.includes('data-browser-cta'));
  assert.ok(css.includes('html[data-visitor-platform=ios]'));
  assert.ok(css.includes('html[data-visitor-platform=other]'));
  for(const edition of ['mac','ios','browser'])assert.ok(download.includes(`data-edition="${edition}"`),edition);
  assert.ok(download.includes('id="download-next"'));
  for(const [route,token] of [['mac','site-mac'],['ios','site-ios-hero'],['ai-editor','site-ai-editor'],['compare','site-compare'],['shorts','site-shorts'],['figma','site-figma']]){
    const html=await readFile(join(root,route,'index.html'),'utf8');
    assert.ok(llms.includes(`/${route}/`),`llms.txt missing /${route}/`);
    if(config.release?.ready===true){
      assert.ok(html.includes('id="download-next"'),`${route} missing post-click download notice`);
    }
    if(config.mobileRelease?.ready===true){
      assert.ok(html.includes('name="apple-itunes-app"'),`${route} missing Smart App Banner`);
      assert.ok(html.includes(`ct=${token}`),`${route} missing App Store campaign token ${token}`);
    }
  }
  // Landing CTA rules must override .reading-surface/.article light-surface text and button styles.
  assert.ok(css.indexOf('.reading-surface .landing-cta .button{background:var(--amber);color:var(--ink)') > css.indexOf('.reading-surface .button{background:var(--ink);color:var(--paper)}'));
  assert.ok(css.indexOf('.reading-surface .landing-cta .button.secondary{') > css.indexOf('.reading-surface .button.secondary{'));
  assert.ok(css.includes('.article .landing-cta p{color:var(--soft)'));
  assert.ok(css.includes('.article .landing-cta-note a:not(.button){color:var(--amber)}'));
  // Every /download/ edition card keeps .edition-head and places post-CTA items in .edition-more so the 5-row subgrid never overlaps.
  const js=await readFile(join(root,'assets/site.mjs'),'utf8');
  assert.ok(js.includes("closest?.('.edition-head')"),'recommended badge must mount inside .edition-head');
  for(const [section] of download.matchAll(/<section class="edition"[\s\S]*?<\/section>/g)){
    assert.ok(section.includes('<div class="edition-head">'),'edition card missing .edition-head');
    const more=section.indexOf('<div class="edition-more">');
    if(more>=0){
      const beforeMore=section.slice(0,more);
      assert.doesNotMatch(beforeMore,/id="download-next"|Mac installation guide/);
    }
  }
  // No generated HTML page leaves unescaped ampersands inside href attributes.
  for(const name of ['404.html',...routes.map(route=>join(route,'index.html'))]){
    const html=await readFile(join(root,name),'utf8');
    assert.doesNotMatch(html,/href="[^"]*&(?!(?:amp|lt|gt|quot|#39|#x[0-9a-fA-F]+);)[^"]*"/,`unescaped & in href in ${name}`);
  }
  // Compare FAQ and JSON-LD preserve proper-noun capitalization for App Store / iPhone / iPad.
  const compare=await readFile(join(root,'compare/index.html'),'utf8');
  assert.doesNotMatch(compare,/\bin the app store edition\b|\bon iphone and ipad\b/);
  // Guideline 3.1.2 Terms of Use, Privacy Policy, Help self-service restore, and iOS Free vs Pro table.
  const terms=await readFile(join(root,'terms/index.html'),'utf8');
  for(const required of ['id="app-store"','24 hours','forfeited','https://apps.apple.com/account/subscriptions','https://reportaproblem.apple.com','https://www.apple.com/legal/internet-services/itunes/dev/stdeula/','does not automatically cancel an active Monthly or Yearly subscription','app.editwitharya']){
    assert.ok(terms.includes(required),`/terms/ missing ${required}`);
  }
  const privacy=await readFile(join(root,'privacy/index.html'),'utf8');
  for(const required of ['OpenAI','Anthropic','Google','Resend','support@editwitharya.app','StoreKit 2','app.editwitharya']){
    assert.ok(privacy.includes(required),`/privacy/ missing ${required}`);
  }
  const help=await readFile(join(root,'help/index.html'),'utf8');
  assert.ok(help.includes('Restore Purchases') && help.includes('https://apps.apple.com/account/subscriptions') && help.includes('mailto:support@editwitharya.app'));
  const ios=await readFile(join(root,'ios/index.html'),'utf8');
  assert.ok(ios.includes('Free tier and Arya Pro comparison') && ios.includes('Up to 1080p') && ios.includes('4K and up to 8K'));
  assert.ok(home.includes('One Arya Pro purchase covers iPhone, iPad and the Mac App Store edition.'));
  assert.ok(home.includes('<th scope="col" role="columnheader">iPhone and iPad'));
  const support=await readFile(join(root,'support/index.html'),'utf8');
  assert.doesNotMatch(support,/separate from beta access/);
  // Landing pages use .hero-ios / .closing-ios and avoid trailing spaces in class="button ".
  for(const route of ['ai-editor','compare','shorts','figma']){
    const html=await readFile(join(root,route,'index.html'),'utf8');
    assert.ok(html.includes('secondary hero-ios'),`${route} missing hero-ios`);
    assert.ok(html.includes('secondary closing-ios'),`${route} missing closing-ios`);
    assert.ok(!html.includes('class="button "'),`${route} has trailing space in button class`);
  }
});
test('the collapsed header and article index apply before first paint, so pages do not shift',async()=>{
  for(const route of [...routes,'404']){
    const html=await readFile(join(root,route==='404'?'404.html':route?`${route}/index.html`:'index.html'),'utf8');
    const bootstrap=html.indexOf("<script>document.documentElement.classList.add('has-navigation');");
    assert.ok(bootstrap>0,`${route||'home'} needs the navigation bootstrap`);
    assert.ok(bootstrap<html.indexOf('<link rel="stylesheet"'),`${route||'home'} must set the class before the stylesheet`);
    assert.ok(html.includes("if(!d.dataset.nav)d.classList.remove('has-navigation')"),`${route||'home'} must fall back to the full navigation when site.mjs does not run`);
    if(html.includes('class="article-index"'))assert.match(html,/<\/details><script>if\(matchMedia\('\(max-width:960px\)'\)\.matches\)document\.currentScript\.previousElementSibling\.open=false<\/script><\/nav>/);
  }
});
test('the home device stage offers right-sized copies of its large captures',async()=>{
  const home=await readFile(join(root,'index.html'),'utf8');
  for(const [name,widths] of [['native-mac-color',[800,1200,1600,2560]],['native-ipad-color-ask-arya',[520,1032]],['native-iphone-edit-ask-arya',[400,660]]]){
    const img=home.match(new RegExp(`<img src="/assets/product/${name}\\.webp\\?v=[0-9a-f]{12}"[^>]*>`))?.[0];
    assert.ok(img,`${name} must be on the home page`);
    const srcset=img.match(/ srcset="([^"]+)"/)?.[1];
    assert.ok(srcset&&/ sizes="[^"]+"/.test(img),`${name} needs srcset and sizes`);
    assert.deepEqual(srcset.split(', ').map(candidate=>Number(candidate.split(' ')[1].slice(0,-1))),widths);
  }
});

test('each editing guide pairs the real export with an editable project', async () => {
  const home = await readFile(join(root, 'index.html'), 'utf8');
  for (const slug of ['free-video-editor-no-watermark', 'capcut-alternative', 'automatic-captions', 'vertical-video-editor']) {
    const page = await readFile(join(root, slug, 'index.html'), 'utf8');
    assert.ok(home.includes(`href="/${slug}/"`));
    assert.ok(page.includes('href="/editor/?demo=afterglow"'));
    assert.ok(page.includes('src="/assets/product/afterglow.mp4"'));
    assert.ok(page.includes('poster="/assets/product/afterglow.webp"'));
    if (slug === 'automatic-captions') assert.match(page, /does not transcribe audio/);
  }
});
