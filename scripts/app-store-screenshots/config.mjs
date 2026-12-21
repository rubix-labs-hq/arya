// App Store search-tile screenshot specifications, copy budgets and slot definitions.
// Slots 1-3 are what shoppers see in App Store search results (98% of impressions),
// so every slide obeys strict thumbnail-scale legibility budgets.

export const DISPLAY_SPECS = {
  'ios-6.7': {
    id: 'ios-6.7',
    platform: 'ios',
    label: 'iPhone 6.7" Display',
    width: 1290,
    height: 2796,
    headlinePx: 126,
    eyebrowPx: 34,
    proofPx: 40,
    minHeadlineRatio: 0.085,
  },
  'ios-6.9': {
    id: 'ios-6.9',
    platform: 'ios',
    label: 'iPhone 6.9" Display',
    width: 1320,
    height: 2868,
    headlinePx: 130,
    eyebrowPx: 35,
    proofPx: 41,
    minHeadlineRatio: 0.085,
  },
  'ipad-13': {
    id: 'ipad-13',
    platform: 'ipad',
    label: 'iPad Pro 13" Display',
    width: 2064,
    height: 2752,
    headlinePx: 146,
    eyebrowPx: 42,
    proofPx: 46,
    minHeadlineRatio: 0.065,
  },
  macos: {
    id: 'macos',
    platform: 'macos',
    label: 'Mac Desktop (16:10)',
    width: 2880,
    height: 1800,
    headlinePx: 136,
    eyebrowPx: 38,
    proofPx: 42,
    minHeadlineRatio: 0.045,
  },
};

export const LEGIBILITY_BUDGET = {
  maxHeadlineLines: 2,
  maxHeadlineWords: 7,
  maxCharsPerLine: 22,
  forbiddenSearchTileTerms: [/\bunlock\b/i, /\barya pro\b/i, /\bpro\b/i, /\bsubscribe\b/i, /\bupgrade\b/i],
};

// All screenshots reference authentic, committed captures in site/assets/product/ or scripts/app-store-screenshots/assets/.
export const SLOTS = {
  ios: [
    {
      slot: 1,
      id: '01-edit-free',
      eyebrow: 'FREE · NO WATERMARK',
      headline: ['Edit free.', 'Zero watermark.'],
      accentLine: 1,
      proof: ['1080p free', 'No ads', 'No account'],
      layout: 'ios-device',
      capture: 'site/assets/product/native-iphone-edit-ask-arya.webp',
      captureAlt: 'Arya Edit page on iPhone showing After the Tide viewer and multitrack timeline',
      cropPosition: '50% 0%',
    },
    {
      slot: 2,
      id: '02-ask-arya',
      eyebrow: 'ASK ARYA AI',
      headline: ['Ask Arya to edit.', 'Keep every layer.'],
      accentLine: 1,
      proof: ['Plain requests', 'Editable timeline'],
      layout: 'ios-device',
      capture: 'site/assets/product/native-iphone-assistant.webp',
      captureAlt: 'Arya Assistant on iPhone with Fade the title in over one second request',
      cropPosition: '50% 0%',
    },
    {
      slot: 3,
      id: '03-export-1080p',
      eyebrow: 'ON-DEVICE EXPORT',
      headline: ['Export 1080p free.', 'No ads or login.'],
      accentLine: 1,
      proof: ['H.264 & HEVC', 'Local files'],
      layout: 'ios-deliver-composite',
      previewCapture: 'site/assets/product/after-the-tide-poster.webp',
      capture: 'site/assets/product/native-iphone-deliver.webp',
      captureAlt: 'Arya Deliver sheet on iPhone with completed 1080p H.264 export',
    },
  ],
  ipad: [
    {
      slot: 1,
      id: '01-edit-free',
      eyebrow: 'FREE · NO WATERMARK',
      headline: ['Edit on iPad.', 'Zero watermark.'],
      accentLine: 1,
      proof: ['1080p free', 'No ads', 'No account'],
      layout: 'ipad-device',
      capture: 'site/assets/product/native-ipad-color-ask-arya.webp',
      captureAlt: 'Arya workspace on iPad showing After the Tide viewer, Color inspector, multitrack timeline and Ask Arya button',
      cropPosition: '50% 0%',
    },
    {
      slot: 2,
      id: '02-color-curves',
      eyebrow: 'COLOR & LIVE CURVES',
      headline: ['Grade every clip', 'with live curves.'],
      accentLine: 1,
      proof: ['RGB & luma curves', 'Nodes & LUTs'],
      layout: 'ipad-device',
      capture: 'site/assets/product/native-ipad-color-inspector.webp',
      captureAlt: 'Arya Color inspector on iPad showing RGB and luma curves for Coastal arrival',
      cropPosition: '50% 0%',
    },
    {
      slot: 3,
      id: '03-export-1080p',
      eyebrow: 'ON-DEVICE EXPORT',
      headline: ['Export 1080p free.', 'No ads or login.'],
      accentLine: 1,
      proof: ['H.264 & HEVC', 'Local Files'],
      layout: 'ipad-deliver-composite',
      previewCapture: 'site/assets/product/after-the-tide-poster.webp',
      capture: 'site/assets/product/native-iphone-deliver.webp',
      captureAlt: 'Arya Deliver sheet with completed 1080p H.264 export',
    },
  ],
  macos: [
    {
      slot: 1,
      id: '01-edit-free',
      eyebrow: 'FREE 1080P · NO WATERMARK',
      headline: ['Edit on Mac.', 'Zero watermark.'],
      accentLine: 1,
      proof: ['Magnetic timeline', 'No ads', 'No account'],
      layout: 'mac-hero-window',
      capture: 'site/assets/product/native-mac-edit.webp',
      captureAlt: 'Arya Edit workspace on Mac showing After the Tide viewer and multitrack timeline',
      objectPosition: '50% 0%',
    },
    {
      slot: 2,
      id: '02-color-scopes',
      eyebrow: 'COLOR & LIVE SCOPES',
      headline: ['Grade every shot', 'with live scopes.'],
      accentLine: 1,
      proof: ['Lift · Gamma · Gain', 'IRE waveform'],
      layout: 'mac-hero-window',
      capture: 'site/assets/product/native-mac-color.webp',
      captureAlt: 'Arya Color page on Mac showing waveform scope and Lift, Gamma, Gain and Offset wheels',
      objectPosition: '50% 0%',
    },
    {
      slot: 3,
      id: '03-ask-arya',
      eyebrow: 'ASK ARYA AI',
      headline: ['Direct with AI.', 'Keep every layer.'],
      accentLine: 1,
      proof: ['Pinned context', 'One-click undo'],
      layout: 'mac-hero-window',
      capture: 'scripts/app-store-screenshots/assets/native-mac-ask-arya.webp',
      captureAlt: 'Arya Edit workspace on Mac showing After the Tide timeline with the Ask Arya panel open, pinned Coastal arrival context, applied grade changes, and one-click Undo',
      objectPosition: '50% 0%',
    },
  ],
};

export function validateSlot(slot, spec) {
  const errors = [];
  if (!Array.isArray(slot.headline) || slot.headline.length === 0 || slot.headline.length > LEGIBILITY_BUDGET.maxHeadlineLines) {
    errors.push(`${spec.id}/${slot.id}: headline must have 1-${LEGIBILITY_BUDGET.maxHeadlineLines} lines`);
  }
  const words = slot.headline.join(' ').trim().split(/\s+/).filter(Boolean);
  if (words.length > LEGIBILITY_BUDGET.maxHeadlineWords) {
    errors.push(`${spec.id}/${slot.id}: headline has ${words.length} words (max ${LEGIBILITY_BUDGET.maxHeadlineWords})`);
  }
  for (const line of slot.headline) {
    if (line.length > LEGIBILITY_BUDGET.maxCharsPerLine) {
      errors.push(`${spec.id}/${slot.id}: headline line "${line}" exceeds ${LEGIBILITY_BUDGET.maxCharsPerLine} chars`);
    }
  }
  const ratio = spec.headlinePx / spec.width;
  if (ratio < spec.minHeadlineRatio) {
    errors.push(`${spec.id}/${slot.id}: headline ratio ${ratio.toFixed(4)} below minimum ${spec.minHeadlineRatio}`);
  }
  const allCopy = [slot.eyebrow, ...slot.headline, ...(slot.proof ?? [])].join(' ');
  for (const pattern of LEGIBILITY_BUDGET.forbiddenSearchTileTerms) {
    if (pattern.test(allCopy)) {
      errors.push(`${spec.id}/${slot.id}: search-tile copy contains conversion-leaking paywall term ${pattern}`);
    }
  }
  return errors;
}

// Alternative iPhone sequence for the 1.5 listing. Keep the current set as control.
export const AFTERGLOW = [
  {
    slot: 1, id: '01-finished-short', eyebrow: 'FREE 1080P EXPORT',
    headline: ['Your video.', 'No watermark.'], accentLine: 1,
    proof: ['No ads', 'No account'], layout: 'ios-result',
    capture: 'scripts/app-store-screenshots/assets/afterglow-poster.webp',
    captureAlt: 'First exported frame of the Afterglow sample short',
  },
  {
    slot: 2, id: '02-timeline', eyebrow: 'START WITH PHOTOS',
    headline: ['Cut to music.', 'Edit every shot.'], accentLine: 1,
    proof: ['Trim clips', 'Style captions'], layout: 'ios-device',
    capture: 'scripts/app-store-screenshots/assets/afterglow-edit.webp',
    captureAlt: 'Arya on iPhone with the vertical Afterglow project on the timeline',
  },
  {
    slot: 3, id: '03-share', eyebrow: 'SAVE TO PHOTOS',
    headline: ['Export free.', 'Share in 1080p.'], accentLine: 1,
    proof: ['On your device', 'No login'], layout: 'ios-device',
    capture: 'scripts/app-store-screenshots/assets/afterglow-saved.webp',
    captureAlt: 'A completed H.264 export with Share video and Save to Photos actions',
  },
];

// Variant B uses actual Mac windows from one continuous edit of the bundled sample.
export const MAC_AFTERGLOW = [
  {
    slot: 1, id: '01-edit', eyebrow: 'START WITH PHOTOS',
    headline: ['Make a short.', 'Keep every cut.'], accentLine: 1,
    proof: ['Editable timeline', 'Original music'], layout: 'mac-hero-window',
    capture: 'scripts/app-store-screenshots/assets/mac-afterglow-edit.webp',
    captureAlt: 'Afterglow on the Mac timeline with three separate portrait shots',
  },
  {
    slot: 2, id: '02-caption', eyebrow: 'CAPTIONS',
    headline: ['Time each line.', 'Set the type.'], accentLine: 1,
    proof: ['Text', 'Timing', 'Type size'], layout: 'mac-hero-window',
    capture: 'scripts/app-store-screenshots/assets/mac-afterglow-caption.webp',
    captureAlt: 'A selected caption and its timing, text and type controls in Arya',
  },
  {
    slot: 3, id: '03-grade', eyebrow: 'COLOR & SCOPES',
    headline: ['Shape the light.', 'Shot by shot.'], accentLine: 1,
    proof: ['Color wheels', 'Live waveform'], layout: 'mac-hero-window',
    capture: 'scripts/app-store-screenshots/assets/mac-afterglow-grade.webp',
    captureAlt: 'The first sunset shot with color wheels and a waveform scope',
  },
];
