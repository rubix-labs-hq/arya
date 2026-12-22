import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { AFTERGLOW, MAC_AFTERGLOW, DISPLAY_SPECS, LEGIBILITY_BUDGET, SLOTS, validateSlot } from './config.mjs';
import { verifyPngInfo } from './render.mjs';
import { REPO_ROOT, renderSearchTilePreviewHtml, renderSlideHtml } from './template.mjs';

test('display specs match Apple App Store Connect dimensions and legibility floors', () => {
  assert.deepEqual([DISPLAY_SPECS['ios-6.7'].width, DISPLAY_SPECS['ios-6.7'].height], [1290, 2796]);
  assert.deepEqual([DISPLAY_SPECS['ios-6.9'].width, DISPLAY_SPECS['ios-6.9'].height], [1320, 2868]);
  assert.deepEqual([DISPLAY_SPECS['ipad-13'].width, DISPLAY_SPECS['ipad-13'].height], [2064, 2752]);
  assert.deepEqual([DISPLAY_SPECS.macos.width, DISPLAY_SPECS.macos.height], [2880, 1800]);
  assert.equal(DISPLAY_SPECS.macos.headlinePx, 136);
  assert.ok(DISPLAY_SPECS.macos.eyebrowPx >= 36, 'macOS eyebrow stays legible at thumbnail scale');
  assert.ok(DISPLAY_SPECS.macos.proofPx >= 40, 'macOS proof strip stays legible at thumbnail scale');
  for (const spec of Object.values(DISPLAY_SPECS)) {
    assert.ok(spec.headlinePx / spec.width >= spec.minHeadlineRatio, `${spec.id} meets headline ratio`);
  }
});

test('macOS Slots 1-3 follow the 1.4.9 search-tile spec without cross-project compositing', () => {
  const [slot1, slot2, slot3] = SLOTS.macos;
  assert.equal(slot1.eyebrow, 'FREE 1080P · NO WATERMARK');
  assert.deepEqual(slot1.headline, ['Edit on Mac.', 'Zero watermark.']);
  assert.equal(slot1.accentLine, 1);
  assert.deepEqual(slot1.proof, ['Magnetic timeline', 'No ads', 'No account']);

  assert.equal(slot2.eyebrow, 'COLOR & LIVE SCOPES');
  assert.deepEqual(slot2.headline, ['Grade every shot', 'with live scopes.']);
  assert.deepEqual(slot2.proof, ['Lift · Gamma · Gain', 'IRE waveform']);

  assert.equal(slot3.eyebrow, 'ASK ARYA AI');
  assert.deepEqual(slot3.headline, ['Direct with AI.', 'Keep every layer.']);
  assert.deepEqual(slot3.proof, ['Pinned context', 'One-click undo']);

  for (const slot of SLOTS.macos) {
    assert.equal(slot.layout, 'mac-hero-window', `${slot.id} uses a single consistent project window`);
    assert.equal(slot.assistantCapture, undefined, `${slot.id} does not composite a second project`);
    const html = renderSlideHtml(slot, DISPLAY_SPECS.macos, REPO_ROOT);
    assert.match(html, /<h1 class="headline">[^<]+<br><span class="accent">[^<]+<\/span><\/h1>/, `${slot.id} renders a 2-line headline`);
  }
});

test('all Slots 1-3 satisfy search-tile legibility budgets and reference real committed captures', () => {
  for (const spec of Object.values(DISPLAY_SPECS)) {
    const slots = SLOTS[spec.platform];
    assert.equal(slots.length, 3, `${spec.id} defines Slots 1-3`);
    for (const slot of slots) {
      assert.deepEqual(validateSlot(slot, spec), [], `${spec.id}/${slot.id} passes legibility guardrails`);
      for (const rel of [slot.capture, slot.previewCapture, slot.assistantCapture].filter(Boolean)) {
        assert.ok(existsSync(resolve(REPO_ROOT, rel)), `capture exists: ${rel}`);
      }
    }
  }
});

test('validateSlot catches illegible headlines and paywall copy in Slots 1-3', () => {
  const bad = {
    slot: 2,
    id: 'bad',
    eyebrow: 'PRO',
    headline: ['Unlock 4K ProRes and HDR delivery with Arya Pro today'],
    accentLine: 0,
    proof: [],
  };
  const errors = validateSlot(bad, DISPLAY_SPECS['ios-6.7']);
  assert.ok(errors.some(msg => msg.includes('words')));
  assert.ok(errors.some(msg => msg.includes('paywall term')));
});

test('template generator emits self-contained HTML without decorative nav clutter', () => {
  for (const spec of Object.values(DISPLAY_SPECS)) {
    for (const slot of SLOTS[spec.platform]) {
      const html = renderSlideHtml(slot, spec, REPO_ROOT);
      assert.match(html, /font-family: 'Manrope'/);
      assert.match(html, /data:font\/ttf;base64,/);
      assert.match(html, /data:image\/webp;base64,/);
      assert.doesNotMatch(html, /Media\s+Edit\s+Motion\s+Color\s+Audio\s+Deliver/);
      assert.ok(html.includes(slot.headline[0]));
    }
  }
  const preview = renderSearchTilePreviewHtml({
    iosDataUris: ['data:image/png;base64,AA==', 'data:image/png;base64,BB==', 'data:image/png;base64,CC=='],
    macDataUris: ['data:image/png;base64,DD==', 'data:image/png;base64,EE==', 'data:image/png;base64,FF=='],
  }, REPO_ROOT);
  assert.match(preview, /Arya App Store Search Tile Verification/);
  assert.match(preview, /1290×2796 assets/);
  assert.match(preview, /2880×1800 assets/);
  const subtitles = [...preview.matchAll(/<div class="store-meta">\s*<h2>[^<]+<\/h2>\s*<p>([^<]+)<\/p>/g)]
    .map(([, raw]) => raw.replace(/&amp;/g, '&'));
  assert.equal(subtitles.length, 2);
  for (const subtitle of subtitles) {
    assert.ok(subtitle.length <= 30, `App Store subtitle exceeds 30 chars (${subtitle.length}): ${subtitle}`);
  }
  assert.equal(LEGIBILITY_BUDGET.maxHeadlineLines, 2);
});

test('verifyPngInfo enforces opaque RGB (colorType=2) when stripAlpha is enabled', () => {
  assert.deepEqual(
    verifyPngInfo({ width: 1290, height: 2796, colorType: 2 }, { width: 1290, height: 2796, stripAlpha: true }),
    { width: 1290, height: 2796, colorType: 2 },
  );
  assert.throws(
    () => verifyPngInfo({ width: 1290, height: 2796, colorType: 6 }, { width: 1290, height: 2796, stripAlpha: true }),
    /colorType=2/,
  );
  assert.deepEqual(
    verifyPngInfo({ width: 1290, height: 2796, colorType: 6 }, { width: 1290, height: 2796, stripAlpha: false }),
    { width: 1290, height: 2796, colorType: 6 },
  );
});

test('Afterglow treatment has three real assets and passes both phone budgets', () => {
  assert.deepEqual(AFTERGLOW.map(slot => slot.slot), [1, 2, 3]);
  for (const spec of Object.values(DISPLAY_SPECS).filter(s => s.platform === 'ios')) {
    for (const slot of AFTERGLOW) {
      assert.deepEqual(validateSlot(slot, spec), []);
      assert.match(renderSlideHtml(slot, spec, REPO_ROOT), /data:image\/webp;base64,/);
    }
  }
});

test('Mac Afterglow slots render native window captures within the landscape budget', () => {
  assert.deepEqual(MAC_AFTERGLOW.map(slot => slot.slot), [1, 2, 3]);
  for (const slot of MAC_AFTERGLOW) {
    assert.deepEqual(validateSlot(slot, DISPLAY_SPECS.macos), []);
    assert.match(renderSlideHtml(slot, DISPLAY_SPECS.macos, REPO_ROOT), /data:image\/webp;base64,/);
  }
});
