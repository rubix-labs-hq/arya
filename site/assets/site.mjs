import { contributionAmount, checkoutDestination, releaseDestination, safeDestination } from './config.mjs';
const EMAIL_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
const isAndroidApp = (() => {
  if (typeof document !== 'undefined' && document.documentElement?.dataset?.app === 'android') return true;
  const fromQuery = typeof location !== 'undefined' && /(?:^\?|&)app=android(?:&|$)/.test(String(location.search || ''));
  const fromReferrer = typeof document !== 'undefined' && String(document.referrer || '').startsWith('android-app://app.editwitharya/');
  let fromSession = false;
  try {
    if (fromQuery || fromReferrer) {
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('arya_app', 'android');
    } else if (typeof sessionStorage !== 'undefined') {
      fromSession = sessionStorage.getItem('arya_app') === 'android';
    }
  } catch { /* ignore unavailable storage */ }
  return fromQuery || fromReferrer || fromSession;
})();
const menuButton = document.querySelector('.menu-button');
const menu = document.querySelector('#site-nav');
const navigationHeader = document.querySelector('.header-inner');
const closeNavigation = () => {
  menuButton?.setAttribute('aria-expanded', 'false');
  menu?.classList.remove('is-open');
};
menuButton?.addEventListener('click', () => {
  const open = menuButton.getAttribute('aria-expanded') !== 'true';
  menuButton.setAttribute('aria-expanded', String(open));
  menu.classList.toggle('is-open', open);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && menuButton?.getAttribute('aria-expanded') === 'true') {
    const returnToMenu = document.activeElement === menuButton || menu?.contains(document.activeElement);
    closeNavigation();
    if (returnToMenu) menuButton.focus();
  }
});
navigationHeader?.addEventListener('focusout', event => {
  if (menuButton?.getAttribute('aria-expanded') === 'true' && !navigationHeader.contains(event.relatedTarget)) closeNavigation();
});
document.addEventListener('click', event => {
  if (menuButton?.getAttribute('aria-expanded') === 'true' && !navigationHeader?.contains(event.target)) closeNavigation();
});
menu?.querySelectorAll('a').forEach(anchor => anchor.addEventListener('click', event => {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  if (menuButton?.getAttribute('aria-expanded') !== 'true') return;
  if (anchor.pathname === location.pathname && anchor.hash) {
    const target = document.getElementById(anchor.hash.slice(1));
    target?.focus({ preventScroll: true });
  }
  closeNavigation();
}));
if (menu && menuButton) {
  document.documentElement.classList.add('has-navigation');
  document.documentElement.dataset.nav = 'ready';
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const mobileNav = window.matchMedia('(max-width: 960px)');
    mobileNav.addEventListener?.('change', event => { if (!event.matches) closeNavigation(); });
  }
}
const articleIndex = document.querySelector('.article-index');
if (articleIndex) {
  const narrow = window.matchMedia('(max-width: 960px)');
  const setIndexLayout = () => { articleIndex.open = !narrow.matches; };
  setIndexLayout();
  narrow.addEventListener('change', setIndexLayout);
}
const stage = document.querySelector('.stage');
const layerDescription = document.querySelector('#layer-description');
const artboard = document.querySelector('.artboard');
const layerAction = document.querySelector('[data-layer-action]');
const layers = {
  title: { name: 'Afterlight', property: 'Position Y', value: '0 px', editedValue: '−40 px', description: 'Title selected. Text stays separate from the composition.', action: 'Move the title', result: 'Title moved. The other layers keep their positions.' },
  motion: { name: 'Orbital paths', property: 'Rotation', value: '0°', editedValue: '30°', description: 'Motion selected. The paths are their own graphic layer.', action: 'Rotate the graphic', result: 'Graphic rotated. The title and scenery stay separate.' },
  scenery: { name: 'Light & form', property: 'Layer view', value: 'Composed', editedValue: 'Separated', description: 'Scenery selected. The image is built from original shape layers.', action: 'See the separate layers', result: 'Layers separated for this illustration. Select a layer to restore the composition.' }
};
let activeLayer='title';let demoChanged=false;
const updateInspector=()=>{
  const layer=layers[activeLayer];
  document.querySelector('#inspector-name').textContent=layer.name;
  document.querySelector('#inspector-property').textContent=layer.property;
  document.querySelector('#inspector-value').textContent=demoChanged?layer.editedValue:layer.value;
  document.querySelector('#mobile-inspector-property').textContent=`${layer.name} · ${layer.property}`;
  document.querySelector('#mobile-inspector-value').textContent=demoChanged?layer.editedValue:layer.value;
};
document.querySelectorAll('[data-layer]').forEach(button => button.addEventListener('click',()=>{
  activeLayer=button.dataset.layer;demoChanged=false;
  document.querySelectorAll('[data-layer]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
  stage.classList.remove('selection-title','selection-motion','selection-scenery','stage-exploded');
  stage.classList.add(`selection-${activeLayer}`);artboard.classList.remove('demo-title','demo-motion');
  layerDescription.textContent=layers[activeLayer].description;layerAction.textContent=layers[activeLayer].action;updateInspector();
}));
layerAction?.addEventListener('click',()=>{
  demoChanged=!demoChanged;
  artboard.classList.toggle('demo-title',demoChanged&&activeLayer==='title');
  artboard.classList.toggle('demo-motion',demoChanged&&activeLayer==='motion');
  stage.classList.toggle('stage-exploded',demoChanged&&activeLayer==='scenery');
  layerDescription.textContent=demoChanged?layers[activeLayer].result:layers[activeLayer].description;
  layerAction.textContent=demoChanged?'Restore composition':layers[activeLayer].action;updateInspector();
});
if (stage && artboard && layerDescription && layerAction) {
  document.querySelectorAll('[data-layer]').forEach(button => { button.disabled=false; });
  layerAction.disabled=false;
}
let config;
const directDownloads = [...new Set([document.querySelector('[data-direct-download]'), ...document.querySelectorAll('[data-direct-download]')].filter(Boolean))];
const releaseAction = document.querySelector('#release-action');
const releaseDetails = document.querySelector('#release-details');
const currentDownload = document.querySelector('#release-action a');
const copyChecksum = document.querySelector('#copy-checksum');
const copyChecksumStatus = document.querySelector('#copy-checksum-status');
const showDownloadNext = anchor => {
  if (!anchor?.href || !/^https:\/\//.test(anchor.href)) return;
  const scope = anchor.closest?.('section, .edition, .hero-cta');
  let notice = scope?.querySelector?.('.download-next');
  if (!notice && scope) {
    const actions = anchor.closest?.('.actions') || anchor;
    if (typeof actions?.after === 'function') {
      notice = document.createElement('p');
      notice.className = 'download-next';
      notice.setAttribute('role', 'status');
      notice.setAttribute('aria-live', 'polite');
      actions.after(notice);
    }
  }
  notice = notice || document.querySelector('#download-next') || document.querySelector('#home-download-next');
  if (!notice) return;
  notice.hidden = false;
  const prefix = document.createTextNode('Download started. Open the DMG and drag Arya into Applications. ');
  const guide = document.createElement('a');
  guide.href = '/install/';
  guide.textContent = 'Installation guide';
  notice.replaceChildren(prefix, guide);
};
directDownloads.forEach(anchor => anchor.addEventListener('click', () => showDownloadNext(anchor)));
currentDownload?.addEventListener('click', () => showDownloadNext(currentDownload));
if (copyChecksum && typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
  copyChecksum.hidden = false;
  let copyTimer = 0;
  copyChecksum.addEventListener('click', async () => {
    const value = document.querySelector('#release-checksum')?.textContent?.trim();
    if (!value) return;
    clearTimeout(copyTimer);
    try {
      await navigator.clipboard.writeText(value);
      copyChecksum.textContent = 'Copied';
      if (copyChecksumStatus) copyChecksumStatus.textContent = 'SHA-256 checksum copied to clipboard.';
      copyTimer = setTimeout(() => {
        copyChecksum.textContent = 'Copy SHA-256';
        if (copyChecksumStatus) copyChecksumStatus.textContent = '';
      }, 2000);
    } catch {
      copyChecksum.textContent = 'Copy failed';
      if (copyChecksumStatus) copyChecksumStatus.textContent = 'Could not copy SHA-256 checksum.';
    }
  });
}
// Homebrew one-liners across Home, Downloads, Mac and Install. Each Copy button copies the command
// and confirms in place. A button copy raises no DOM copy event, so after a successful write it
// dispatches one on the command's <code> element, the same signal assets/insights.mjs counts when
// a visitor copies it by hand.
const brewRows = [...new Set([document.querySelector('#hero-brew'), ...document.querySelectorAll('[data-brew-row]')].filter(Boolean))];
const wiredBrewButtons = new Set();
const bindBrewCopy = (button, command, status) => {
  if (!button || !command || wiredBrewButtons.has(button) || typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') return;
  wiredBrewButtons.add(button);
  const label = button.querySelector('[data-copy-label]');
  let brewTimer = 0;
  const show = (text, state, announce) => {
    if (label) label.textContent = text;
    if (state) button.dataset.state = state; else delete button.dataset.state;
    if (status) status.textContent = announce;
  };
  button.addEventListener('click', async () => {
    const value = command.textContent?.trim();
    if (!value) return;
    clearTimeout(brewTimer);
    try {
      await navigator.clipboard.writeText(value);
      show('Copied', 'copied', 'Homebrew command copied to clipboard.');
      try { command.dispatchEvent(new Event('copy', { bubbles: true })); } catch { /* counting must never break copying */ }
    } catch {
      show('Copy failed', 'failed', 'Could not copy the Homebrew command. Select it and copy it by hand.');
    }
    brewTimer = setTimeout(() => show('Copy', '', ''), 2000);
  });
  button.dataset.ready = '';
};
for (const row of brewRows) {
  bindBrewCopy(row.querySelector?.('[data-brew-copy]'), row.querySelector?.('[data-brew-command]'), row.querySelector?.('[data-brew-status]'));
}
bindBrewCopy(document.querySelector('#copy-brew'), document.querySelector('#brew-command'), document.querySelector('#copy-brew-status'));
const heroMeta = document.querySelector('.hero-meta');
const heroRelease = document.querySelector('#hero-release');
const visitorPlatform = (() => {
  if (isAndroidApp) return null;
  const preset = document.documentElement?.dataset?.visitorPlatform;
  if (preset === 'ios' || preset === 'mac' || preset === 'other') return preset;
  if (typeof navigator === 'undefined') return null;
  const ua = String(navigator.userAgent || '');
  const plat = String(navigator.platform || '');
  const touch = Number(navigator.maxTouchPoints || 0);
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touch > 1)
    ? 'ios'
    : /Mac/i.test(plat) || /Macintosh|Mac OS X/i.test(ua)
      ? 'mac'
      : 'other';
})();
const syncIosHeroRelease = version => {
  if (visitorPlatform !== 'ios' || !heroRelease) return;
  const text = version ? `Free on App Store · Version ${version} · iOS 17+` : heroMeta?.dataset?.iosRelease;
  if (text) heroRelease.replaceChildren(document.createTextNode(text));
};
syncIosHeroRelease(null);
// The generated links also work without JavaScript. While refreshing their destinations,
// send early clicks to the release information instead of an installer that may be stale.
directDownloads.forEach(anchor => { anchor.href = '/download/#mac'; });
if (currentDownload) currentDownload.href = '#release-state';
const needsConfig = Boolean(
  directDownloads.length ||
  releaseAction ||
  releaseDetails ||
  document.querySelector('#release-state') ||
  heroRelease ||
  document.querySelector('#contribution-form') ||
  document.querySelector('#access-form')
);
// Say so when the check is slow. A quick check never changes the label.
const slowCheck = currentDownload && needsConfig && !isAndroidApp ? setTimeout(() => { currentDownload.textContent = 'Checking release…'; }, 400) : 0;
const configController=new AbortController();
const configTimeout=needsConfig && !isAndroidApp ? setTimeout(()=>configController.abort(),8000) : 0;
const configLoad=(isAndroidApp || !needsConfig) ? Promise.resolve(null) : fetch('/config.json',{cache:'no-store',signal:configController.signal}).then(async response=>{
  if(!response.ok)throw new Error('Configuration unavailable');
  const loaded=await response.json();
  if (typeof loaded?.release?.ready !== 'boolean' || typeof loaded?.release?.notarized !== 'boolean' ||
      !['optional-support','paid-download'].includes(loaded?.contributions?.policy) ||
      loaded.contributions.currency !== 'USD' || loaded.contributions.minimum !== 5 || loaded.contributions.suggested !== 15) {
    throw new Error('Unsupported configuration');
  }
  config=loaded;
  const releaseURL = config.contributions.policy === 'optional-support' ? releaseDestination(config) : null;
  if(releaseURL){
    directDownloads.forEach(anchor => { anchor.href = releaseURL; });
    document.querySelector('#release-state')?.replaceChildren(document.createTextNode(`Version ${config.release.version}`));
    document.querySelector('#release-description')?.replaceChildren(document.createTextNode('Free to edit and export in every format the Mac app supports.'));
    document.querySelector('#release-checksum')?.replaceChildren(document.createTextNode(config.release.sha256));
    document.querySelector('#release-verify')?.replaceChildren(document.createTextNode(`shasum -a 256 Arya-${config.release.version}.dmg`));
    document.querySelector('#release-size')?.replaceChildren(document.createTextNode(config.release.size ? ` · ${config.release.size}` : ''));
    if (releaseDetails) releaseDetails.hidden = false;
    if (releaseAction) {
      const anchor = currentDownload || document.createElement('a');
      anchor.href = releaseURL;
      anchor.className = 'button';
      anchor.textContent = 'Download Arya for Mac';
      if (anchor.dataset) anchor.dataset.placement = 'site-download';
      if (!currentDownload) {
        anchor.addEventListener('click', () => showDownloadNext(anchor));
        releaseAction.replaceChildren(anchor);
      }
    }
  } else {
    directDownloads.forEach(anchor => { anchor.textContent = 'Check Mac availability'; });
    heroRelease?.replaceChildren(document.createTextNode('Check the download page for the Mac release.'));
    brewRows.forEach(row => row.setAttribute('hidden', ''));
    document.querySelector('#hero-release-chip')?.setAttribute('hidden', '');
    document.querySelector('#release-state')?.replaceChildren(document.createTextNode('Release validation in progress'));
    document.querySelector('#release-description')?.replaceChildren(document.createTextNode('The public installer is not ready.'));
    document.querySelector('.download-hero .lead')?.replaceChildren(document.createTextNode('See which editions are available.'));
    if (releaseDetails) releaseDetails.hidden = true;
    releaseAction?.replaceChildren();
  }
  if (config.mobileRelease?.ready === true && config.mobileRelease?.version) {
    syncIosHeroRelease(config.mobileRelease.version);
  }
  return config;
}).catch(()=>{
  config=null;
  directDownloads.forEach(anchor => { anchor.textContent = 'Check Mac availability'; });
  heroRelease?.replaceChildren(document.createTextNode('Check the download page for the Mac release.'));
  brewRows.forEach(row => row.setAttribute('hidden', ''));
  document.querySelector('#hero-release-chip')?.setAttribute('hidden', '');
  document.querySelector('#release-state')?.replaceChildren(document.createTextNode('Release status unavailable'));
  document.querySelector('#release-description')?.replaceChildren(document.createTextNode('Reload this page to check the release status before downloading.'));
  document.querySelector('.download-hero .lead')?.replaceChildren(document.createTextNode('See which editions are available.'));
  if (releaseDetails) releaseDetails.hidden = true;
  releaseAction?.replaceChildren();
  const state=document.querySelector('#contribution-state');
  if(state)state.textContent='Contribution setup could not be loaded. No payment has been taken. Try reloading this page.';
  return null;
}).finally(()=>{clearTimeout(configTimeout);clearTimeout(slowCheck);});
const form=document.querySelector('#contribution-form');
const input=document.querySelector('#custom-amount');
const state=document.querySelector('#contribution-state');
const amountButtons=document.querySelectorAll('[data-amount]');
amountButtons.forEach(button=>button.addEventListener('click',()=>{
  input.value=button.dataset.amount;input.removeAttribute('aria-invalid');
  amountButtons.forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
  state.classList.remove('error');state.textContent=`$${button.dataset.amount} selected. No payment has been made.`;
}));
input?.addEventListener('input',()=>{
  amountButtons.forEach(button=>button.setAttribute('aria-pressed',String(input.value===button.dataset.amount)));
  input.removeAttribute('aria-invalid');state.classList.remove('error');
  state.textContent='Your amount has changed. No payment has been made.';
});
form?.addEventListener('submit',async event=>{
  event.preventDefault();state.replaceChildren();state.classList.remove('error');
  const result=contributionAmount(input.value,5);
  if(result.error){state.textContent=result.error;state.classList.add('error');input.setAttribute('aria-invalid','true');input.focus();return;}
  input.removeAttribute('aria-invalid');
  const capturedAmount=input.value;
  state.textContent='Checking contribution setup. No payment has been taken.';
  const submit=form.querySelector('[type=submit]');submit.disabled=true;submit.setAttribute('aria-busy','true');
  try{await configLoad;}finally{submit.disabled=false;submit.removeAttribute('aria-busy');}
  if(!config){state.textContent='Contribution setup could not be loaded. No payment has been taken. Try reloading this page.';return;}
  if(input.value!==capturedAmount){state.textContent='Your amount changed. Check contribution options again before continuing.';return;}
  const checkout=checkoutDestination(config,capturedAmount);
  if(!checkout.url){
    const otherOptions=Object.values(config.contributions.checkoutURLs || {}).some(value=>safeDestination(value,config.contributions.allowedHosts));
    state.textContent=otherOptions ? `There is no checkout for $${result.dollars}. Choose a different amount or check again later. No payment has been taken.` : `$${result.dollars} selected. Contributions are not open yet. No payment has been taken.${config.contributions.policy==='paid-download'?' Official download checkout is still in setup.':' The planned free download is separate from support.'}`;
    return;
  }
  const text=document.createElement('span');
  text.textContent=checkout.custom?`You selected $${result.dollars}. Set this amount at the provider's checkout before paying. `:`You selected $${result.dollars} as a one-time contribution. `;
  const anchor=document.createElement('a');anchor.href=checkout.url;anchor.rel='noopener noreferrer';anchor.textContent='Continue to secure checkout';
  state.replaceChildren(text,anchor);
});
if (form) form.querySelectorAll('[data-amount], input, [type=submit]').forEach(control => { control.disabled=false; });

const workspaceImage=document.querySelector('#workspace-image');
const workspaceCaption=document.querySelector('#workspace-caption');
const workspaceFull=document.querySelector('#workspace-full');
const reconcileCapture=()=>{
  if(!workspaceImage)return;
  const selected=Array.from(document.querySelectorAll('[data-workspace]')).find(anchor=>anchor.getAttribute('aria-current')==='true');
  if(!selected)return;
  const expected=new URL(selected.dataset.src,document.baseURI).href;
  if(workspaceFull)workspaceFull.style.display='none';
  if(workspaceImage.src!==expected||!workspaceImage.complete||(workspaceImage.currentSrc&&workspaceImage.currentSrc!==expected))return;
  if(workspaceImage.naturalWidth===0){
    if(workspaceCaption)workspaceCaption.textContent='The workspace capture could not load. Select another workspace or reload this page to try again.';
    return;
  }
  if(workspaceCaption)workspaceCaption.textContent=selected.dataset.caption;
  if(workspaceFull)workspaceFull.style.display='';
};
workspaceImage?.addEventListener('error',reconcileCapture);
workspaceImage?.addEventListener('load',reconcileCapture);
reconcileCapture();
document.querySelectorAll('[data-workspace]').forEach(button=>button.addEventListener('click',event=>{
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  document.querySelectorAll('[data-workspace]').forEach(item=>item.setAttribute('aria-current',String(item===button)));
  workspaceImage.src=button.dataset.src;
  workspaceImage.alt=button.dataset.alt;
  workspaceCaption.textContent=button.dataset.caption;
  workspaceFull.href=button.dataset.src;
  reconcileCapture();
}));

// Beta access placeholder. It validates in the browser and never sends or stores what was typed.
const accessForm=document.querySelector('#access-form');
const accessEmail=document.querySelector('#access-email');
const accessState=document.querySelector('#access-state');
accessEmail?.addEventListener('input',()=>{
  accessEmail.removeAttribute('aria-invalid');
  if(accessState?.classList.contains('error')){accessState.classList.remove('error');accessState.textContent='';}
});
accessForm?.addEventListener('submit',event=>{
  event.preventDefault();
  if(!accessEmail||!accessState)return;
  accessState.classList.remove('error');
  if(!EMAIL_RE.test(String(accessEmail.value).trim())){
    accessState.textContent='Enter an email address, for example name@example.com.';
    accessState.classList.add('error');accessEmail.setAttribute('aria-invalid','true');accessEmail.focus();return;
  }
  accessEmail.removeAttribute('aria-invalid');
  accessState.textContent='Access requests are not connected yet. Nothing you typed left this page.';
});
if (accessForm) accessForm.querySelectorAll('input, select, textarea, [type=submit]').forEach(control => { control.disabled=false; });

const feedbackForm = document.querySelector('#feedback-form');
if (feedbackForm) {
  const feedbackCategory = feedbackForm.querySelector('#feedback-category');
  const feedbackPlatform = feedbackForm.querySelector('#feedback-platform');
  const feedbackMessage = feedbackForm.querySelector('#feedback-message');
  const feedbackEmail = feedbackForm.querySelector('#feedback-email');
  const feedbackWebsite = feedbackForm.querySelector('#feedback-website');
  const feedbackState = feedbackForm.querySelector('#feedback-state');
  const feedbackSubmit = feedbackForm.querySelector('[type=submit]');

  const clearFeedbackError = field => {
    field.removeAttribute('aria-invalid');
    if (feedbackState?.classList.contains('error')) {
      feedbackState.classList.remove('error');
      feedbackState.textContent = '';
    }
  };
  feedbackForm.querySelectorAll('input, select, textarea, [type=submit]').forEach(control => { control.disabled = false; });
  feedbackMessage?.addEventListener('input', () => clearFeedbackError(feedbackMessage));
  feedbackEmail?.addEventListener('input', () => clearFeedbackError(feedbackEmail));

  feedbackForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!feedbackMessage || !feedbackState || !feedbackSubmit) return;
    feedbackState.classList.remove('error');
    feedbackMessage.removeAttribute('aria-invalid');
    feedbackEmail?.removeAttribute('aria-invalid');
    const message = String(feedbackMessage.value).trim();
    const email = String(feedbackEmail?.value ?? '').trim();
    if (message.length < 5) {
      feedbackState.textContent = 'Please enter at least 5 characters of feedback.';
      feedbackState.classList.add('error');
      feedbackMessage.setAttribute('aria-invalid', 'true');
      feedbackMessage.focus();
      return;
    }
    if (email && !EMAIL_RE.test(email)) {
      feedbackState.textContent = 'Enter a valid email address, or leave it blank.';
      feedbackState.classList.add('error');
      feedbackEmail?.setAttribute('aria-invalid', 'true');
      feedbackEmail?.focus();
      return;
    }
    feedbackSubmit.disabled = true;
    feedbackSubmit.setAttribute('aria-busy', 'true');
    feedbackState.textContent = 'Sending feedback…';
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          category: feedbackCategory?.value || 'other',
          platform: feedbackPlatform?.value || 'site',
          message,
          ...(email ? { email } : {}),
          ...(feedbackWebsite?.value ? { website: feedbackWebsite.value } : {}),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        feedbackState.textContent = result.message || (isAndroidApp ? 'Could not send feedback right now. Please try again or email support@editwitharya.app.' : 'Could not send feedback right now. Please try again or use the GitHub issue tracker below.');
        feedbackState.classList.add('error');
        return;
      }
      feedbackMessage.value = '';
      feedbackState.textContent = result.id
        ? `Thanks. Your feedback was sent (reference ${result.id}).`
        : 'Thanks. Your feedback was sent.';
    } catch {
      feedbackState.textContent = isAndroidApp ? 'Could not reach the feedback server. Please try again or email support@editwitharya.app.' : 'Could not reach the feedback server. Please try again or use the GitHub issue tracker below.';
      feedbackState.classList.add('error');
    } finally {
      feedbackSubmit.disabled = false;
      feedbackSubmit.removeAttribute('aria-busy');
    }
  });
}

// The six-page rail marks the chapter on screen. Without this script the links still work.
const railLinks = [...document.querySelectorAll('.page-rail a')];
if (railLinks.length && typeof IntersectionObserver === 'function') {
  const onScreen = new Set();
  const watcher = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) onScreen.add(entry.target.id); else onScreen.delete(entry.target.id);
    }
    const current = railLinks.find(item => onScreen.has(item.hash.slice(1)));
    for (const item of railLinks) {
      if (item === current) item.setAttribute('aria-current', 'true'); else item.removeAttribute('aria-current');
    }
  }, { rootMargin: '-35% 0px -55% 0px' });
  document.querySelectorAll('[data-chapter]').forEach(chapter => watcher.observe(chapter));
}

// Privacy-preserving device detection in memory only (no storage, cookies or network calls).
// Highlights the matching edition on /download/ and prioritizes the right primary CTA for iPad and non-Mac visitors.
if (visitorPlatform && document.documentElement?.dataset) {
  document.documentElement.dataset.visitorPlatform = visitorPlatform;
  const preferredEdition = visitorPlatform === 'ios' ? 'ios' : visitorPlatform === 'mac' ? 'mac' : 'browser';
  const editionHeading = document.querySelector(`[data-edition="${preferredEdition}"]`);
  const editionCard = editionHeading?.closest?.('.edition');
  const editionHead = editionHeading?.closest?.('.edition-head') || editionCard;
  if (editionCard && typeof editionHead?.prepend === 'function') {
    editionCard.classList.add('is-recommended');
    const badge = document.createElement('p');
    badge.className = 'edition-badge';
    badge.textContent = 'Recommended for your device';
    editionHead.prepend(badge);
  }
}

// Android Play app (Trusted Web Activity) opens /editor/?app=android and reaches /help/?app=android
// from Settings > Send feedback. Keep the app session free of Apple App Store, Mac download, install
// and tip links while preserving Android-appropriate help, feedback and legal pages.
if (isAndroidApp) {
  if (document.documentElement?.dataset) document.documentElement.dataset.app = 'android';
  for (const selector of [
    '.header-assistant', '.menu-button', '#site-nav', '.header-download',
    '.site-footer .footer-grid', '.hero-brew', '[data-brew-row]',
    '#mobile-action', '#release-action', '#contribution-form', '#access-form', '#access-form-area',
  ]) {
    document.querySelectorAll(selector).forEach(node => node.remove?.());
  }
  const headerBrand = document.querySelector('.site-header .brand');
  if (headerBrand) {
    headerBrand.setAttribute('href', '/editor/?app=android');
    headerBrand.setAttribute('aria-label', 'Back to Arya editor');
  }
  if (navigationHeader && !navigationHeader.querySelector?.('.android-back-editor')) {
    const back = document.createElement('a');
    back.className = 'button small secondary android-back-editor';
    back.setAttribute('href', '/editor/?app=android');
    back.textContent = 'Back to editor';
    navigationHeader.append?.(back);
  }
  const footerBottom = document.querySelector('.site-footer .footer-bottom');
  if (footerBottom) {
    const spans = footerBottom.querySelectorAll?.('span') ?? [];
    if (spans.length > 1) spans[spans.length - 1]?.remove?.();
    if (!footerBottom.querySelector?.('.android-footer-nav')) {
      const legalNav = document.createElement('nav');
      legalNav.className = 'android-footer-nav';
      legalNav.setAttribute('aria-label', 'Help and legal');
      const currentPath = String(location.pathname || '');
      for (const [href, label] of [
        ['/help/', 'Help and feedback'],
        ['/privacy/', 'Privacy policy'],
        ['/terms/', 'Terms of use'],
      ]) {
        const item = document.createElement('a');
        item.setAttribute('href', `${href}?app=android`);
        item.textContent = label;
        if (currentPath === href || currentPath === href.slice(0, -1)) item.setAttribute('aria-current', 'page');
        legalNav.append?.(item);
      }
      footerBottom.append?.(legalNav);
    }
  }
  const onHelpPage = /^\/help\/?$/.test(String(location.pathname || ''));
  if (onHelpPage) {
    const lead = document.querySelector('.page-hero .lead');
    if (lead) lead.textContent = 'Import, playback, saving and export help for Arya on Android.';
    const exportOpt = document.querySelector('#feedback-category option[value="export"]');
    if (exportOpt) exportOpt.textContent = 'Export';
    const platformSelect = document.querySelector('#feedback-platform');
    if (platformSelect) {
      const opt = document.createElement('option');
      opt.setAttribute('value', 'android');
      opt.value = 'android';
      opt.textContent = 'Android app';
      platformSelect.replaceChildren(opt);
      platformSelect.value = 'android';
    }
    const importHeading = document.getElementById('import');
    const importCopy = importHeading?.nextElementSibling;
    if (importCopy) importCopy.textContent = 'Add media from your device storage using Import Media. Keep the original files available until importing finishes.';
    const saveHeading = document.getElementById('save');
    const saveNative = saveHeading?.nextElementSibling;
    const saveBrowser = saveNative?.nextElementSibling;
    if (saveNative && saveBrowser) {
      saveNative.remove?.();
      const code = document.createElement('code');
      code.textContent = '.arya';
      saveBrowser.replaceChildren(
        document.createTextNode('Your projects stay in local storage on this device. Export a '),
        code,
        document.createTextNode(' backup before clearing app data or switching devices.'),
      );
    }
    const exportHeading = document.getElementById('export');
    const exportCopy = exportHeading?.nextElementSibling;
    if (exportCopy) {
      const deliver = document.createElement('strong');
      deliver.textContent = 'Deliver';
      exportCopy.replaceChildren(
        document.createTextNode('Open '),
        deliver,
        document.createTextNode(', choose a format and destination, and check the available space. Exports check every media file used on the timeline or in compositions, while unused files in Media do not block an export. Wait for export to finish before closing Arya or moving the file.'),
      );
    }
    const purchasesHeading = document.getElementById('purchases');
    if (purchasesHeading) {
      document.querySelector('.article-aside a[href="#purchases"]')?.remove?.();
      let cursor = purchasesHeading.nextElementSibling;
      while (cursor && cursor.tagName !== 'H2') {
        const next = cursor.nextElementSibling;
        cursor.remove?.();
        cursor = next;
      }
      purchasesHeading.remove?.();
    }
    const contactHeading = document.getElementById('contact');
    if (contactHeading) {
      contactHeading.textContent = 'Email support';
      const contactToc = document.querySelector('.article-aside a[href="#contact"]');
      if (contactToc) contactToc.textContent = 'Email support';
      const contactCopy = contactHeading.nextElementSibling;
      if (contactCopy) {
        const mail = document.createElement('a');
        mail.setAttribute('href', 'mailto:support@editwitharya.app');
        mail.textContent = 'support@editwitharya.app';
        contactCopy.replaceChildren(
          document.createTextNode('Need direct help? Email '),
          mail,
          document.createTextNode(' with the steps to reproduce the problem and your Android device model. Remove private media from attachments.'),
        );
      }
    }
  }
  const allowedAndroidPaths = new Set(['/help/', '/privacy/', '/terms/', '/editor/']);
  document.querySelectorAll('a[href]').forEach(anchor => {
    const raw = String(anchor.getAttribute('href') || '').trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('mailto:')) return;
    let rel = raw;
    if (rel.startsWith('https://editwitharya.app/')) rel = rel.slice('https://editwitharya.app'.length);
    if (!rel.startsWith('/')) {
      anchor.remove?.();
      return;
    }
    const hashIndex = rel.indexOf('#');
    const hash = hashIndex >= 0 ? rel.slice(hashIndex) : '';
    const beforeHash = hashIndex >= 0 ? rel.slice(0, hashIndex) : rel;
    const queryIndex = beforeHash.indexOf('?');
    const rawPath = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
    const normalized = rawPath.endsWith('/') ? rawPath : `${rawPath}/`;
    if (allowedAndroidPaths.has(normalized)) {
      anchor.setAttribute('href', `${normalized}?app=android${hash}`);
    } else {
      anchor.remove?.();
    }
  });
}
