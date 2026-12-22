// Pure HTML/CSS template generator for App Store search-tile screenshots (Slots 1-3)
// and a thumbnail-scale search-tile contact sheet for visual QA.

import { readFileSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

const MIME = {
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

const dataUriCache = new Map();

export function toDataUri(repoRelativePath, root = REPO_ROOT) {
  const key = `${root}:${repoRelativePath}`;
  if (dataUriCache.has(key)) return dataUriCache.get(key);
  const fullPath = resolve(root, repoRelativePath);
  const ext = extname(fullPath).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const uri = `data:${mime};base64,${readFileSync(fullPath).toString('base64')}`;
  dataUriCache.set(key, uri);
  return uri;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function baseStyles(fontUri, width, height) {
  return `
    @font-face {
      font-family: 'Manrope';
      src: url('${fontUri}') format('truetype');
      font-weight: 200 800;
      font-style: normal;
      font-display: block;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${width}px;
      height: ${height}px;
      overflow: hidden;
      background: #131512;
      color: #f2f0e9;
      font-family: 'Manrope', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', sans-serif;
      -webkit-font-smoothing: antialiased;
      text-rendering: geometricPrecision;
    }
    .canvas {
      position: relative;
      width: ${width}px;
      height: ${height}px;
      background:
        radial-gradient(ellipse 88% 58% at 50% 66%, rgba(44, 56, 39, 0.72) 0%, rgba(20, 23, 19, 0.92) 56%, #111310 100%),
        #131512;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .canvas::before {
      content: '';
      position: absolute;
      inset: 0;
      background-image:
        linear-gradient(to right, rgba(242, 240, 233, 0.035) 1px, transparent 1px),
        linear-gradient(to bottom, rgba(242, 240, 233, 0.035) 1px, transparent 1px);
      background-size: 160px 160px;
      mask-image: linear-gradient(to bottom, rgba(0, 0, 0, 0.65) 0%, rgba(0, 0, 0, 0.15) 65%, transparent 100%);
      pointer-events: none;
    }
    .eyebrow {
      display: inline-flex;
      align-items: center;
      gap: 14px;
      padding: 12px 24px;
      border-radius: 999px;
      background: rgba(32, 39, 30, 0.92);
      border: 2px solid rgba(239, 188, 104, 0.48);
      color: #efbc68;
      font-weight: 700;
      letter-spacing: 0.11em;
      text-transform: uppercase;
      line-height: 1;
      width: fit-content;
    }
    .eyebrow img {
      display: block;
      width: 1.05em;
      height: 1.05em;
    }
    .headline {
      font-weight: 800;
      letter-spacing: -0.036em;
      line-height: 1.03;
      color: #f2f0e9;
    }
    .headline .accent {
      color: #efbc68;
    }
    .proof-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 14px;
      color: #d7dad1;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .proof-dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: rgba(239, 188, 104, 0.72);
      flex: none;
    }
  `;
}

function renderHeadline(slot, inline = false) {
  const sep = inline ? ' ' : '<br>';
  return slot.headline
    .map((line, idx) =>
      idx === slot.accentLine
        ? `<span class="accent">${escapeHtml(line)}</span>`
        : escapeHtml(line)
    )
    .join(sep);
}

function renderProof(proof = []) {
  return proof
    .map((item, idx) => `${idx > 0 ? '<span class="proof-dot" aria-hidden="true"></span>' : ''}<span>${escapeHtml(item)}</span>`)
    .join('');
}

function renderIosSlide(slot, spec, root) {
  const fontUri = toDataUri('site/assets/fonts/manrope.ttf', root);
  const markUri = toDataUri('site/assets/brand/mark.svg', root);
  const scale = spec.width / 1290;
  const padX = Math.round(72 * scale);
  const padTop = Math.round(86 * scale);
  const deviceW = Math.round((slot.layout === 'ios-result' ? 1216 : 1018) * scale);
  const deviceH = Math.round(2154 * scale);
  const deviceRadius = Math.round(122 * scale);
  const bezelPad = Math.round(20 * scale);
  const screenRadius = Math.round(102 * scale);

  let screenInner = '';
  if (slot.layout === 'ios-deliver-composite') {
    const posterUri = toDataUri(slot.previewCapture, root);
    const deliverUri = toDataUri(slot.capture, root);
    screenInner = `
      <div class="ios-composite">
        <div class="ios-status-bar">
          <span>9:41</span>
          <div class="ios-island"></div>
          <span class="ios-status-meta">1080p · H.264</span>
        </div>
        <div class="ios-export-preview">
          <img src="${posterUri}" alt="Exported 1080p frame from After the Tide" />
          <div class="ios-export-badge">
            <span class="dot"></span>
            <span>Export.mp4 · 1080p · No watermark</span>
          </div>
        </div>
        <div class="ios-deliver-sheet">
          <img src="${deliverUri}" alt="${escapeHtml(slot.captureAlt)}" />
        </div>
      </div>
    `;
  } else {
    const captureUri = toDataUri(slot.capture, root);
    screenInner = `<img class="ios-screen-img" src="${captureUri}" alt="${escapeHtml(slot.captureAlt)}" style="object-position: ${slot.cropPosition || '50% 0%'}" />`;
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(`${spec.id} ${slot.id}`)}</title>
<style>
  ${baseStyles(fontUri, spec.width, spec.height)}
  .header {
    position: relative;
    z-index: 2;
    padding: ${padTop}px ${padX}px ${Math.round(36 * scale)}px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: ${Math.round(26 * scale)}px;
  }
  .eyebrow {
    font-size: ${spec.eyebrowPx}px;
    padding: ${Math.round(15 * scale)}px ${Math.round(30 * scale)}px;
  }
  .headline {
    font-size: ${spec.headlinePx}px;
  }
  .proof-row {
    font-size: ${spec.proofPx}px;
    justify-content: center;
    gap: ${Math.round(20 * scale)}px;
  }
  .stage {
    position: relative;
    z-index: 2;
    flex: 1;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding: ${Math.round(14 * scale)}px ${Math.round(40 * scale)}px 0;
  }
  .stage::before {
    content: '';
    position: absolute;
    width: ${Math.round(980 * scale)}px;
    height: ${Math.round(980 * scale)}px;
    top: ${Math.round(-40 * scale)}px;
    left: 50%;
    transform: translateX(-50%);
    background: radial-gradient(circle, rgba(239, 188, 104, 0.20) 0%, rgba(239, 188, 104, 0.04) 45%, transparent 72%);
    pointer-events: none;
  }
  .device {
    position: relative;
    width: ${deviceW}px;
    height: ${deviceH}px;
    padding: ${bezelPad}px;
    border-radius: ${deviceRadius}px;
    background: linear-gradient(160deg, #3c3f39 0%, #1d1f1c 32%, #131512 100%);
    box-shadow:
      0 0 0 3px rgba(242, 240, 233, 0.18),
      0 ${Math.round(46 * scale)}px ${Math.round(120 * scale)}px rgba(0, 0, 0, 0.78);
  }
  .screen {
    width: 100%;
    height: 100%;
    border-radius: ${screenRadius}px;
    overflow: hidden;
    background: #141513;
    border: 2px solid rgba(255, 255, 255, 0.08);
  }
  .ios-screen-img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #151615;
  }
  .ios-composite {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    background: #171816;
  }
  .ios-status-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: ${Math.round(30 * scale)}px ${Math.round(56 * scale)}px ${Math.round(20 * scale)}px;
    font-size: ${Math.round(34 * scale)}px;
    font-weight: 700;
    color: #f2f0e9;
  }
  .ios-island {
    width: ${Math.round(230 * scale)}px;
    height: ${Math.round(58 * scale)}px;
    border-radius: 999px;
    background: #060706;
  }
  .ios-status-meta {
    font-size: ${Math.round(26 * scale)}px;
    color: #efbc68;
    font-weight: 700;
  }
  .ios-export-preview {
    position: relative;
    margin: ${Math.round(10 * scale)}px ${Math.round(36 * scale)}px ${Math.round(24 * scale)}px;
    border-radius: ${Math.round(30 * scale)}px;
    overflow: hidden;
    border: 2px solid rgba(239, 188, 104, 0.35);
    box-shadow: 0 ${Math.round(20 * scale)}px ${Math.round(44 * scale)}px rgba(0, 0, 0, 0.55);
    aspect-ratio: 16 / 9;
    flex: none;
  }
  .ios-export-preview img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .ios-export-badge {
    position: absolute;
    left: ${Math.round(24 * scale)}px;
    bottom: ${Math.round(22 * scale)}px;
    display: inline-flex;
    align-items: center;
    gap: ${Math.round(12 * scale)}px;
    padding: ${Math.round(12 * scale)}px ${Math.round(22 * scale)}px;
    border-radius: 999px;
    background: rgba(19, 21, 18, 0.88);
    border: 1.5px solid rgba(239, 188, 104, 0.52);
    font-size: ${Math.round(26 * scale)}px;
    font-weight: 700;
    color: #f2f0e9;
  }
  .ios-export-badge .dot {
    width: ${Math.round(14 * scale)}px;
    height: ${Math.round(14 * scale)}px;
    border-radius: 999px;
    background: #77d48c;
  }
  .ios-deliver-sheet {
    flex: 1;
    padding: 0 ${Math.round(22 * scale)}px;
    overflow: hidden;
  }
  .ios-deliver-sheet img {
    display: block;
    width: 100%;
    height: auto;
    border-radius: ${Math.round(24 * scale)}px;
  }
</style>
</head>
<body>
  <main class="canvas">
    <header class="header">
      <div class="eyebrow"><img src="${markUri}" alt="" /><span>${escapeHtml(slot.eyebrow)}</span></div>
      <h1 class="headline">${renderHeadline(slot, false)}</h1>
      <div class="proof-row">${renderProof(slot.proof)}</div>
    </header>
    <section class="stage">
      <div class="device">
        <div class="screen">${screenInner}</div>
      </div>
    </section>
  </main>
</body>
</html>`;
}

function renderIpadSlide(slot, spec, root) {
  const fontUri = toDataUri('site/assets/fonts/manrope.ttf', root);
  const markUri = toDataUri('site/assets/brand/mark.svg', root);
  const padX = 112;
  const padTop = 92;
  const deviceW = 1660;
  const deviceH = 2040;

  let screenInner = '';
  if (slot.layout === 'ipad-deliver-composite') {
    const posterUri = toDataUri(slot.previewCapture, root);
    const deliverUri = toDataUri(slot.capture, root);
    screenInner = `
      <div class="ipad-composite">
        <div class="ipad-export-preview">
          <img src="${posterUri}" alt="Exported 1080p frame from After the Tide" />
          <div class="ipad-export-badge">
            <span class="dot"></span>
            <span>Export.mp4 · 1080p · No watermark</span>
          </div>
        </div>
        <div class="ipad-deliver-sheet">
          <img src="${deliverUri}" alt="${escapeHtml(slot.captureAlt)}" />
        </div>
      </div>
    `;
  } else {
    const captureUri = toDataUri(slot.capture, root);
    screenInner = `<img class="ipad-screen-img" src="${captureUri}" alt="${escapeHtml(slot.captureAlt)}" style="object-position: ${slot.cropPosition || '50% 0%'}" />`;
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(`${spec.id} ${slot.id}`)}</title>
<style>
  ${baseStyles(fontUri, spec.width, spec.height)}
  .header {
    position: relative;
    z-index: 2;
    padding: ${padTop}px ${padX}px 36px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 26px;
  }
  .eyebrow {
    font-size: ${spec.eyebrowPx}px;
    padding: 16px 32px;
  }
  .headline {
    font-size: ${spec.headlinePx}px;
  }
  .proof-row {
    font-size: ${spec.proofPx}px;
    justify-content: center;
    gap: 22px;
  }
  .stage {
    position: relative;
    z-index: 2;
    flex: 1;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding: 16px 64px 0;
  }
  .device {
    position: relative;
    width: ${deviceW}px;
    height: ${deviceH}px;
    padding: 28px;
    border-radius: 76px;
    background: linear-gradient(160deg, #3c3f39 0%, #1d1f1c 32%, #131512 100%);
    box-shadow:
      0 0 0 3px rgba(242, 240, 233, 0.18),
      0 48px 130px rgba(0, 0, 0, 0.78);
  }
  .screen {
    width: 100%;
    height: 100%;
    border-radius: 52px;
    overflow: hidden;
    background: #141513;
    border: 2px solid rgba(255, 255, 255, 0.08);
  }
  .ipad-screen-img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #151615;
  }
  .ipad-composite {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    padding: 36px;
    gap: 28px;
    background: #171816;
  }
  .ipad-export-preview {
    position: relative;
    border-radius: 30px;
    overflow: hidden;
    border: 2px solid rgba(239, 188, 104, 0.35);
    aspect-ratio: 16 / 9;
    flex: none;
  }
  .ipad-export-preview img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .ipad-export-badge {
    position: absolute;
    left: 28px;
    bottom: 24px;
    display: inline-flex;
    align-items: center;
    gap: 14px;
    padding: 14px 26px;
    border-radius: 999px;
    background: rgba(19, 21, 18, 0.88);
    border: 1.5px solid rgba(239, 188, 104, 0.52);
    font-size: 32px;
    font-weight: 700;
    color: #f2f0e9;
  }
  .ipad-export-badge .dot {
    width: 16px;
    height: 16px;
    border-radius: 999px;
    background: #77d48c;
  }
  .ipad-deliver-sheet {
    flex: 1;
    overflow: hidden;
    display: flex;
    justify-content: center;
  }
  .ipad-deliver-sheet img {
    display: block;
    height: 100%;
    width: auto;
    max-width: 100%;
    object-fit: contain;
    border-radius: 26px;
  }
</style>
</head>
<body>
  <main class="canvas">
    <header class="header">
      <div class="eyebrow"><img src="${markUri}" alt="" /><span>${escapeHtml(slot.eyebrow)}</span></div>
      <h1 class="headline">${renderHeadline(slot, false)}</h1>
      <div class="proof-row">${renderProof(slot.proof)}</div>
    </header>
    <section class="stage">
      <div class="device">
        <div class="screen">${screenInner}</div>
      </div>
    </section>
  </main>
</body>
</html>`;
}

function renderMacSlide(slot, spec, root) {
  const fontUri = toDataUri('site/assets/fonts/manrope.ttf', root);
  const markUri = toDataUri('site/assets/brand/mark.svg', root);
  const captureUri = toDataUri(slot.capture, root);

  const stageMarkup = `
      <div class="mac-window">
        <img src="${captureUri}" alt="${escapeHtml(slot.captureAlt)}" style="object-position: ${slot.objectPosition || '50% 0%'};" />
      </div>
    `;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(`${spec.id} ${slot.id}`)}</title>
<style>
  ${baseStyles(fontUri, spec.width, spec.height)}
  .header {
    position: relative;
    z-index: 2;
    padding: 36px 96px 18px;
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 44px;
  }
  .header-left {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
  }
  .eyebrow {
    font-size: ${spec.eyebrowPx}px;
    padding: 13px 26px;
  }
  .headline {
    font-size: ${spec.headlinePx}px;
    line-height: 1.02;
    white-space: nowrap;
  }
  .header-right {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 16px;
    padding-bottom: 10px;
    flex: none;
  }
  .proof-row {
    font-size: ${spec.proofPx}px;
    padding: 20px 32px;
    border-radius: 20px;
    background: rgba(32, 35, 30, 0.88);
    border: 1.5px solid rgba(242, 240, 233, 0.16);
    white-space: nowrap;
  }
  .stage {
    position: relative;
    z-index: 2;
    flex: 1;
    min-height: 0;
    padding: 0 96px 24px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .stage::before {
    content: '';
    position: absolute;
    width: 2280px;
    height: 980px;
    top: -40px;
    left: 50%;
    transform: translateX(-50%);
    background: radial-gradient(ellipse at center, rgba(239, 188, 104, 0.18) 0%, rgba(239, 188, 104, 0.03) 50%, transparent 74%);
    pointer-events: none;
  }
  .mac-window {
    position: relative;
    width: 2208px;
    height: 1380px;
    max-width: 100%;
    max-height: 100%;
    border-radius: 26px;
    overflow: hidden;
    background: #151615;
    border: 3px solid rgba(242, 240, 233, 0.22);
    box-shadow:
      0 0 0 1px rgba(0, 0, 0, 0.8),
      0 36px 110px rgba(0, 0, 0, 0.78);
  }
  .mac-window img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #151615;
  }
</style>
</head>
<body>
  <main class="canvas">
    <header class="header">
      <div class="header-left">
        <div class="eyebrow"><img src="${markUri}" alt="" /><span>${escapeHtml(slot.eyebrow)}</span></div>
        <h1 class="headline">${renderHeadline(slot, false)}</h1>
      </div>
      <div class="header-right">
        <div class="proof-row">${renderProof(slot.proof)}</div>
      </div>
    </header>
    <section class="stage">
      ${stageMarkup}
    </section>
  </main>
</body>
</html>`;
}

export function renderSlideHtml(slot, spec, root = REPO_ROOT) {
  if (spec.platform === 'ios') return renderIosSlide(slot, spec, root);
  if (spec.platform === 'ipad') return renderIpadSlide(slot, spec, root);
  return renderMacSlide(slot, spec, root);
}

// Renders an App Store Search Tile contact sheet showing Slots 1-3 at realistic iOS (~116px wide)
// and macOS (~320px wide) thumbnail scale so legibility regressions are caught before upload.
export function renderSearchTilePreviewHtml({ iosDataUris, macDataUris }, root = REPO_ROOT) {
  const fontUri = toDataUri('site/assets/fonts/manrope.ttf', root);
  const iconUri = toDataUri('site/assets/brand/icon.svg', root);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Arya App Store Search Tile Verification (Slots 1-3)</title>
<style>
  @font-face {
    font-family: 'Manrope';
    src: url('${fontUri}') format('truetype');
    font-weight: 400 800;
    font-display: block;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1440px;
    height: 980px;
    background: #0d0e0d;
    color: #f2f0e9;
    font-family: 'Manrope', -apple-system, BlinkMacSystemFont, sans-serif;
    padding: 40px 48px;
    display: flex;
    flex-direction: column;
    gap: 28px;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    border-bottom: 1px solid #2b2e28;
    padding-bottom: 16px;
  }
  .top h1 { font-size: 24px; font-weight: 800; letter-spacing: -0.02em; }
  .top p { font-size: 13px; color: #b5b8ae; }
  .grid {
    display: grid;
    grid-template-columns: 420px 1fr;
    gap: 36px;
    flex: 1;
    min-height: 0;
  }
  .card {
    background: #171916;
    border: 1px solid #2e322b;
    border-radius: 20px;
    padding: 24px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .card-label {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #efbc68;
  }
  .store-row {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .store-row img {
    width: 58px;
    height: 58px;
    border-radius: 13px;
  }
  .store-meta { flex: 1; }
  .store-meta h2 { font-size: 17px; font-weight: 700; }
  .store-meta p { font-size: 13px; color: #a7aba1; margin-top: 2px; }
  .get-pill {
    padding: 7px 22px;
    border-radius: 999px;
    background: #2b3227;
    color: #efbc68;
    font-size: 13px;
    font-weight: 800;
    letter-spacing: 0.04em;
  }
  .ios-strip {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
  }
  .ios-strip img {
    width: 100%;
    height: auto;
    border-radius: 14px;
    border: 1px solid rgba(242, 240, 233, 0.12);
    display: block;
  }
  .mac-strip {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 14px;
  }
  .mac-strip img {
    width: 100%;
    height: auto;
    border-radius: 12px;
    border: 1px solid rgba(242, 240, 233, 0.14);
    display: block;
  }
  .mac-hero {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px;
    margin-top: 4px;
  }
  .mac-hero img {
    width: 100%;
    height: auto;
    border-radius: 12px;
    border: 1px solid rgba(242, 240, 233, 0.14);
    display: block;
  }
  .note {
    font-size: 12px;
    color: #9da197;
    line-height: 1.5;
    margin-top: auto;
  }
</style>
</head>
<body>
  <header class="top">
    <h1>Arya App Store Search Tile Verification: Slots 1–3</h1>
    <p>Rendered at real iOS (116px slot) and macOS (280px slot) search-result scale · Manrope 800 · Zero paywall copy</p>
  </header>
  <div class="grid">
    <section class="card">
      <div class="card-label">iPhone Search Tile (390pt viewport · 1290×2796 assets)</div>
      <div class="store-row">
        <img src="${iconUri}" alt="Arya app icon" />
        <div class="store-meta">
          <h2>Arya Video Editor</h2>
          <p>Free 1080p · No Watermark</p>
        </div>
        <div class="get-pill">GET</div>
      </div>
      <div class="ios-strip">
        ${iosDataUris.map((uri, i) => `<img src="${uri}" alt="iOS Slot ${i + 1}" />`).join('')}
      </div>
      <p class="note">Slot 1: Value prop + real timeline. Slot 2: Ask Arya AI differentiator. Slot 3: Clean 1080p local export (zero Pro upsell scare).</p>
    </section>
    <section class="card">
      <div class="card-label">macOS Search Tile & Product Gallery (2880×1800 assets)</div>
      <div class="store-row">
        <img src="${iconUri}" alt="Arya app icon" />
        <div class="store-meta">
          <h2>Arya Video Editor</h2>
          <p>No Watermark, Color &amp; AI</p>
        </div>
        <div class="get-pill">GET</div>
      </div>
      <div class="mac-strip">
        ${macDataUris.map((uri, i) => `<img src="${uri}" alt="macOS Slot ${i + 1}" />`).join('')}
      </div>
      <div class="mac-hero">
        <img src="${macDataUris[0]}" alt="macOS Slot 1 close-up" />
        <img src="${macDataUris[2]}" alt="macOS Slot 3 close-up" />
      </div>
      <p class="note">136px 2-line headlines stay legible at 280px search-card width; all three Mac slots show single-project After the Tide captures (Edit, Color scopes, and Ask Arya AI with pinned context and one-click undo).</p>
    </section>
  </div>
</body>
</html>`;
}
