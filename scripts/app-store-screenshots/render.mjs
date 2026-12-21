#!/usr/bin/env node
// Repeatable App Store search-tile screenshot renderer for iOS (6.7", 6.9") and macOS (16:10).
// Uses local Google Chrome headless to render exact Apple-spec opaque RGB PNGs + a search-tile contact sheet.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AFTERGLOW, MAC_AFTERGLOW, DISPLAY_SPECS, SLOTS, validateSlot } from './config.mjs';
import { REPO_ROOT, renderSearchTilePreviewHtml, renderSlideHtml } from './template.mjs';

const CHROME_CANDIDATES = [
  process.env.ARYA_CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
].filter(Boolean);

function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('No headless Chromium/Chrome binary found. Set ARYA_CHROME_BIN to a Chrome executable.');
}

export function readPngInfo(filePath) {
  const bytes = readFileSync(filePath);
  if (bytes.length < 33 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error(`Invalid PNG generated at ${filePath}`);
  }
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    colorType: bytes.readUInt8(25), // 2 = RGB (opaque), 6 = RGBA
  };
}

export function verifyPngInfo(info, { width, height, stripAlpha = true, outPath = 'output.png' }) {
  if (info.width !== width || info.height !== height) {
    throw new Error(`Expected ${width}x${height} at ${outPath}, got ${info.width}x${info.height}`);
  }
  if (stripAlpha && info.colorType !== 2) {
    throw new Error(`Expected opaque RGB PNG (colorType=2) at ${outPath}, got colorType=${info.colorType}`);
  }
  return info;
}

function stripAlphaInPlace(pngPath) {
  // App Store Connect rejects screenshots containing an alpha channel.
  try {
    execFileSync('magick', [pngPath, '-alpha', 'off', '-define', 'png:color-type=2', pngPath], { stdio: 'ignore' });
    return;
  } catch {
    // Fallback to macOS sips when ImageMagick is unavailable.
  }
  execFileSync('/usr/bin/sips', ['-s', 'format', 'png', pngPath, '--out', pngPath], { stdio: 'ignore' });
}

function renderHtmlToPng({ chrome, htmlPath, outPath, width, height, stripAlpha = true }) {
  const profileDir = mkdtempSync(join(tmpdir(), 'arya-shot-chrome-'));
  try {
    execFileSync(chrome, [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--disable-extensions',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${profileDir}`,
      `--window-size=${width},${height}`,
      `--screenshot=${outPath}`,
      pathToFileURL(htmlPath).href,
    ], { stdio: 'pipe', timeout: 30000 });
  } finally {
    rmSync(profileDir, { recursive: true, force: true });
  }
  if (stripAlpha) stripAlphaInPlace(outPath);
  const info = readPngInfo(outPath);
  return verifyPngInfo(info, { width, height, stripAlpha, outPath });
}

function parseArgs(argv) {
  const options = {
    outDir: resolve(REPO_ROOT, 'build/app-store-screenshots'),
    targets: ['ios-6.7', 'ios-6.9', 'ipad-13', 'macos'],
    previewPath: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--afterglow') options.afterglow = true;
    else if (arg === '--out' && argv[i + 1]) options.outDir = resolve(argv[++i]);
    else if (arg === '--only' && argv[i + 1]) options.targets = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
    else if (arg === '--preview' && argv[i + 1]) options.previewPath = resolve(argv[++i]);
  }
  return options;
}

export function renderAll({ outDir, afterglow = false, targets = ['ios-6.7', 'ios-6.9', 'ipad-13', 'macos'], previewPath = null } = {}) {
  const chrome = findChrome();
  const targetDir = resolve(outDir || join(REPO_ROOT, 'build/app-store-screenshots'));
  mkdirSync(targetDir, { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), 'arya-shots-html-'));
  const outputs = [];
  const iosFiles = [];
  const macFiles = [];

  try {
    for (const targetId of targets) {
      const spec = DISPLAY_SPECS[targetId];
      if (!spec) throw new Error(`Unknown display target: ${targetId}`);
      const slots = (afterglow && ({ ios: AFTERGLOW, macos: MAC_AFTERGLOW })[spec.platform]) || SLOTS[spec.platform];
      const specDir = join(targetDir, spec.id);
      mkdirSync(specDir, { recursive: true });

      for (const slot of slots) {
        const errors = validateSlot(slot, spec);
        if (errors.length) throw new Error(`Legibility validation failed:\n${errors.join('\n')}`);
        const html = renderSlideHtml(slot, spec, REPO_ROOT);
        const htmlPath = join(scratch, `${spec.id}-${slot.id}.html`);
        const outPath = join(specDir, `${slot.id}.png`);
        writeFileSync(htmlPath, html, 'utf8');
        const info = renderHtmlToPng({ chrome, htmlPath, outPath, width: spec.width, height: spec.height });
        outputs.push({ target: spec.id, slot: slot.slot, path: outPath, ...info });
        if (spec.id === 'ios-6.7') iosFiles.push(outPath);
        if (spec.id === 'macos') macFiles.push(outPath);
      }
    }

    if (iosFiles.length === 3 && macFiles.length === 3) {
      const iosDataUris = iosFiles.map(p => `data:image/png;base64,${readFileSync(p).toString('base64')}`);
      const macDataUris = macFiles.map(p => `data:image/png;base64,${readFileSync(p).toString('base64')}`);
      const previewHtml = renderSearchTilePreviewHtml({ iosDataUris, macDataUris }, REPO_ROOT);
      const previewHtmlPath = join(scratch, 'search-tile-preview.html');
      writeFileSync(previewHtmlPath, previewHtml, 'utf8');
      const finalPreviewPath = previewPath || join(targetDir, 'search-tile-preview.png');
      mkdirSync(resolve(finalPreviewPath, '..'), { recursive: true });
      const info = renderHtmlToPng({ chrome, htmlPath: previewHtmlPath, outPath: finalPreviewPath, width: 1440, height: 980 });
      outputs.push({ target: 'preview', slot: 0, path: finalPreviewPath, ...info });
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return outputs;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  const rendered = renderAll(options);
  for (const item of rendered) {
    console.log(`${item.target.padEnd(8)} ${String(item.width).padStart(4)}x${String(item.height).padEnd(4)} colorType=${item.colorType} ${item.path}`);
  }
}
