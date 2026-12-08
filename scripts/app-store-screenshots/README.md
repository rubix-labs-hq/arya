# App Store Search-Tile Screenshot Pipeline (Slots 1–3)

Repeatable HTML/CSS renderer for Arya's App Store search-tile screenshots (iPhone 6.7", iPhone 6.9", and macOS Desktop 16:10), built from authentic native captures in `site/assets/product/` and the repository's Manrope font and cut-A brand mark.

## Why Slots 1–3 have strict budgets

98% of App Store impressions arrive through Search, where Slots 1–3 render at ~116 pt wide on iPhone and ~280 pt wide on Mac. `config.mjs` enforces:

- **Unified Manrope 800 headline scale** (`>= 8.5%` of portrait canvas width, `>= 4.5%` of landscape canvas width — `136px` 2-line headlines on macOS for `~13.2px` search-card legibility)
- **Short copy budgets** (max 2 lines, max 22 chars per line, max 7 words total)
- **Zero decorative top-bar chrome** (`Media Edit Motion Color Audio Deliver` removed)
- **Zero Pro upsell / paywall terms in Slots 1–3** (focus on free 1080p zero-watermark editing, Ask Arya AI, and live color scopes)
- **Opaque RGB PNG output** (alpha channel stripped for App Store Connect upload)

## Render upload-ready PNGs + search-tile contact sheet

```sh
node scripts/app-store-screenshots/render.mjs
```

Outputs to `build/app-store-screenshots/` (gitignored):

- `ios-6.7/01-edit-free.png`, `02-ask-arya.png`, `03-export-1080p.png` (`1290×2796`)
- `ios-6.9/01-edit-free.png`, `02-ask-arya.png`, `03-export-1080p.png` (`1320×2868`)
- `macos/01-edit-free.png`, `02-color-scopes.png`, `03-ask-arya.png` (`2880×1800`)
- `search-tile-preview.png` (`1440×980` contact sheet showing Slots 1–3 at real iOS and macOS search-tile thumbnail scale)

To test the spec and template contracts without launching Chrome:

```sh
node --test scripts/app-store-screenshots/test-app-store-screenshots.mjs
```
