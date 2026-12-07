# Arya website

A framework-free static website with thirteen pages and a 404 page, real editor captures and local fonts. Its only analytics script is Vercel Web Analytics, served from the site's own origin. It is a separate marketing site, not the editing application.

## Build and check

From this directory:

```sh
npm run build
npm test
```

The build needs no package install. The tests package the real repository, so run `npm ci --prefix editor` and `npm ci --prefix services/tips` from the repository root first. Serve this directory as the document root with any local static server. All links use root paths, so opening the HTML directly as a file is not the supported preview method.

The generated HTML is checked in. Edit `scripts/build.mjs`, then regenerate it. CSS and browser behavior live in `assets/`. The site has no card form. `assets/insights.mjs` loads Vercel Web Analytics on the marketing pages only (never `/editor/`): cookieless page views plus four funnel events, `Mac DMG download`, `App Store click` (with the button's `ct` token as `placement`), `Web editor open` and `Homebrew copy`. Events are decided from the link address at click time and never delay a click. Web Analytics must be enabled on the Vercel project, which serves `/_vercel/insights/script.js` from the same origin, so the content security policy stays `'self'`. Custom events are recorded only on Vercel Pro or Enterprise; Hobby records page views. Optional tips open Stripe-hosted checkout; the server-only receiver lives in `../services/tips`. The beta access form is an unconnected placeholder used only when no release is available.

For deployment, install the locked editor and tip-receiver dependencies, prepare the editor persistence writer, and run `node site/scripts/prepare-public.mjs` from the repository root. It writes a new `build/web-public` directory containing the allowlisted website, browser editor, bundled tip signature-verification endpoint (`services/tips`) and feedback endpoint (`services/feedback`), plus a hashed receipt. Deploy that prepared directory using Vercel's prebuilt-output support after the release checks pass. Keep payment signing secrets in sensitive server environment variables.

## Configuration and release gates

`config.json` contains public destinations only. Never put credentials, payment secrets, provider tokens or private source URLs in it.

Downloads are free with optional contributions (`optional-support`). Until a checkout destination is configured, the support page says contributions are not open. The contribution form and its amounts render only after a checkout destination is configured. The `paid-download` alternative changes pricing copy, but the build rejects a ready paid release until a separate reviewed checkout and authorized delivery flow exists. Do not route paid release fulfillment through this static form.

A Mac download requires `ready`, `notarized`, version, SHA-256 and an HTTPS URL on the explicit release host allowlist. Readiness and notarization must be the JSON boolean `true`. String values fail closed. These fields record a release decision; they do not verify an artifact. Packaging, signature, notarization, install and checksum checks must precede that configuration change. The static build and browser configuration use those same fields. The build generates a working download link for an approved release even without JavaScript. Browser configuration can withdraw that link when readiness is removed. Keep public copy consistent with the actual packaged version.

Arya Pro copy for the App Store edition follows `mobileRelease.pro`. It appears only when that field is the JSON boolean `true` and the App Store release is live (`mobileRelease.ready` and a valid App Store URL). Any other value keeps the tip-era copy, byte for byte. Set it to `true` only after the App Store version that sells Arya Pro (1.2.0) is live, then run `npm run build`. The Pro sentences live in `proCopy` in `scripts/product-home.mjs`. They never state a price, because prices vary by storefront. Check the privacy policy date when you flip it, because the privacy page text changes.

App Store links: once `mobileRelease` is live, the Home, Download and product landing pages carry the Smart App Banner tag `<meta name="apple-itunes-app" content="app-id=6826357116">`, and each "Download on the App Store" button adds its own campaign token (`ct=site-home-hero`, `site-home-assistant`, `site-home-platforms`, `site-home-closing`, `site-download`, `site-mac`, `site-ios-hero`, `site-ios-closing`, `site-ai-editor`, `site-compare`, `site-shorts`, `site-figma`) through `appStoreCampaignURL` in `assets/config.mjs`, so App Store Connect can attribute installs to each button. When `mobileRelease.providerToken` is set in `config.json`, the helper also appends `pt` and `mt=8` for Apple App Analytics attribution. Structured data and `config.json` keep the plain App Store URL.

Each release channel is stated by itself. `release` is the direct Mac download, `mobileRelease` is the iPhone and iPad app, and the optional `macAppStoreRelease` object records what is live on the Mac App Store, which passes App Review on its own schedule:

```json
"macAppStoreRelease": { "version": "1.1.1", "build": "5", "pro": false }
```

`version` is the live Mac App Store version, `build` is its build number (recorded for the release checklist and not printed) and `pro` is the JSON boolean `true` once that version sells Arya Pro. The object changes nothing while `mobileRelease.pro` is not `true`. With `mobileRelease.pro` true:

- `pro` false: the Pro sentences name iPhone and iPad only. The download page adds a "Mac App Store · Version" line that says that edition has optional tips and that Arya Pro starts there with version 1.2.0. No sentence says one purchase covers the Mac App Store edition, and the privacy and support pages keep the tip disclosure.
- `pro` true: the sentence "One Arya Pro purchase covers iPhone, iPad and the Mac App Store edition." returns. When both versions match, the version line reads "iPhone, iPad and Mac"; otherwise each channel keeps its own line.
- Object missing, or without a version such as `1.2.0`: no page names a Mac App Store version or says Arya Pro covers that edition. `storeScope` in `scripts/product-home.mjs` decides all of this.

The privacy page says Sign in with ChatGPT "comes to the Mac App Store edition with version 1.2.0" until `version` here is 1.2.0 or later. From then on it lists the Mac App Store app beside the iPhone and iPad apps.

Update `macAppStoreRelease` whenever the Mac App Store version changes. It can change without anyone acting, because an approved version releases by itself. The direct Mac download and the browser editor are always stated as free and never needing Arya Pro.

Contribution URLs have a separate allowlist. A preset checkout URL must represent that exact one-time USD amount at the provider. The custom destination must let the user explicitly choose the amount at the provider. The site never creates a payment, changes provider amounts by query string or claims payment success. Test the actual hosted checkout and receipt before configuring it.

`publicSourceURL` holds the public repository URL once it is published. An approved HTTPS `contactURL` on `externalHosts` adds a footer support link. A configured `siteURL` adds canonical links and the link preview metadata, which points at `assets/brand/link-preview.png`. The build checks the preview PNG is 1200 by 630 before emitting social metadata. Every page links `/favicon.ico` (16, 32 and 48 pixel PNGs), `assets/brand/apple-touch-icon.png` (180 by 180, opaque so iOS does not fill its corners with black) and `/site.webmanifest` (generated during build with validated icon dimensions). Both raster icons are committed renders of `assets/brand/icon.svg`; `scripts/sync-brand.mjs` regenerates them through `scripts/render-icons.mjs`. The deploy answers `/download`, `/install`, `/help`, `/support`, `/privacy`, `/project`, `/mac`, `/ios`, `/ai-editor`, `/compare`, `/shorts` and `/figma` with a 308 redirect to the slash address, so each page has one URL, the one in its canonical link and the sitemap. `test/metadata.test.mjs` checks canonical links, share tags, sitemap, titles and icons together. Home and Downloads identify the available editions in SoftwareApplication markup. Guide and policy pages describe themselves without app offers. Neither field proves deployment or reachability. All pages explain current product and release limits. Check those facts against the product before every release.

The assistant section describes the top-bar button, change card and preview controls for each live 1.3 or later download separately. The direct Mac download follows `release`, and the iPhone and iPad apps follow `mobileRelease`. The desktop App Store edition has its own release schedule. The home page shows the iPhone assistant capture from `native.next` once `mobileRelease` is live at 1.3 or later, and falls back to the reviewed local browser capture otherwise.

Beta access: until a form service is chosen, `requestAccessURL` stays `null` and the download page shows a placeholder form marked "Placeholder. This form is not connected yet." Its controls start disabled, it has no `action`, and its handler validates the email in the browser, sends nothing and says so. Until then, primary buttons read "Beta access" and no page asks visitors to request access. After a release is approved, the header button reads "Downloads" and goes to `/download/`. The Home hero button reads "Download Arya for Mac" and links to the release URL; the browser script points it at `/download/#mac` until it has re-checked `config.json`. The closing button reads "Download for Mac" and goes to `/download/#mac`. At 650px and below, the App Store button comes first and takes the primary color in the Home hero and the closing section, because a phone visitor cannot use the Mac download. To connect the form, put the hosted form's HTTPS URL in `requestAccessURL` and its host in `externalHosts`; the build then replaces the placeholder with a link to that form. Update the data guide in the same change to name the service.

Search indexing follows `indexing` in `config.json`. It is `true` now, so `robots.txt` excludes `/editor/` and `/api/` and the build writes `sitemap.xml`. With `indexing` false or no `siteURL`, `robots.txt` blocks everything and no sitemap is written. Before changing `siteURL`, confirm the canonical metadata, the raster social preview and the dated privacy policy still match. The included SVG social artwork has outlined type and a 1200 by 630 PNG export. The identity board, app-icon concept and installer artwork live beside it in `assets/brand/`. Do not claim it is a validated preview for every social platform.

Response headers come from `scripts/prepare-public.mjs`, which writes them into the Vercel build config: one content security policy for the site pages, a separate one for `/editor/`, `nosniff`, a referrer policy and a permissions policy. `site/test/prepare-public.test.mjs` checks them. Keep scripts, fonts and configuration on the same origin. Vercel adds the HSTS header.

## Assets and licenses

All marks, illustrations and social artwork were authored for this website. The link preview image, `assets/brand/link-preview.png`, places a real capture of the Mac Color inspector beside the brand line. The Home page shows captures of the browser editor editing *Tears of Steel*, (CC) Blender Foundation, licensed CC BY 3.0 and credited on the page. Third-party licenses and media attributions are recorded in `THIRD_PARTY_NOTICES.md`. The optional Afterlight illustration labels itself as an interactive brand study and its controls only change that illustration. No asset contains client footage. Never use private client media.

Manrope and Newsreader italic come from the [Google Fonts Manrope directory](https://github.com/google/fonts/tree/main/ofl/manrope) and [Google Fonts Newsreader directory](https://github.com/google/fonts/tree/main/ofl/newsreader). Their complete SIL Open Font License texts accompany the self-hosted fonts. Pages load Latin WOFF2 subsets (`manrope-latin.woff2`, about 23 KB, and a single italic instance in `newsreader-italic-latin.woff2`, about 20 KB) made with fontTools `pyftsubset` and `varLib.instancer`. The TTF sources stay beside them. Font requests stay on the site's own origin.

## Manual checks

Node checks validate content, link paths, pricing and destination guards. They cannot judge visual quality. After visible changes, render every page at desktop and 375px, test 400 percent browser zoom, touch and keyboard navigation, contribution invalid and unconfigured states, reduced motion, and VoiceOver.

## Brand source

The current illustration is Afterlight, an original study of the cut-A identity. It labels itself as an interactive illustration. Selecting a layer changes its inspector and timeline highlight. The action changes only that layer, apart from the explicitly labeled composition-separation action. No action calls a model or changes an editing project.

`python3 scripts/generate-brand.py` rebuilds the outlined SVG assets on macOS with Swift and CoreText. The fonts are local and licensed. The checked-in PNG exports include a 1024-pixel app-icon concept, a 1200 by 630 social graphic (`social.png`, the earlier link preview, kept so that cached previews still resolve), 1800 by 1200 installer artwork and a 1600 by 1180 identity board. These are branding deliverables. Native icon integration and installer packaging require their own implementation and checks.

## Product evidence

Home is generated by `scripts/product-home.mjs`. Its workspace gallery reads the reviewed local images and captions in `assets/product/captures.json`; the chapter images come from `assets/product/figures.json`. The gallery needs exactly four entries and the first must be the editing workspace. The build rejects a missing capture or a nonlocal image path. It preserves each image's original aspect ratio and provides a full-size link. Capture URLs include a SHA-256 content version so revised screenshots cannot reuse an older browser-cache entry. The link check verifies those versions against the actual bytes. New workspace sections appear only after their corresponding capture is registered.

Every product claim on Home must be true of the code today. Before changing feature copy, check it against the editor source, and state limits next to the claim (for example, no Premiere XML, no planar tracker, suggestion scores do not predict views). The captures show a development build of the browser editor; the Mac app opens a native editor with the same project format. The optional Afterlight illustration remains a distinct secondary demonstration. No image establishes a public release or a performance result.

## Home and download pages

Home leads with the suite headline and a lead that names the assistant. The assistant section is the first section after the hero, ahead of the launch film. It says where the assistant works (the Mac app, the iPad and iPhone apps while the App Store release is live, and the local browser editor), what it reads, that every change has a receipt and reverses with Undo, and that Arya includes no AI credits. Its copy lives in `assistantCopy` in `scripts/product-home.mjs`.

The download page shows one section per edition: Mac download, App Store and Browser editor. Each states its own version or requirements and keeps longer detail (checksum, purchase options, browser storage) in a disclosure. Its heading and lead change when no Mac release is ready, and the browser script changes the lead when it withdraws the Mac link. On Home, the script also replaces "Free Mac download" under the hero buttons with "Check the download page for the Mac release." Under the hero buttons, Home shows the direct download's version and, beside a ready release with a public source, the Homebrew command with a Copy button. The button copies the command, says "Copied" in place and dispatches a `copy` event on the command's `<code>` element, which `assets/insights.mjs` counts as `Homebrew copy`; a copy by hand counts the same way. The button keeps its space before its handler is installed, and the row hides when the script withdraws the Mac link. The App Store button reads "App Store for iPhone, iPad and Mac" while `macAppStoreRelease` records a live version, and "App Store for iPhone and iPad" otherwise.

Wherever a page offers the hosted browser editor, a visible sentence beside the link says it has no assistant, Figma import or transcription. Keep that sentence when moving or adding a link to `/editor/`.

## Navigation and failed scripts

Phone navigation stays visible until the menu handlers are installed. Workspace gallery entries are ordinary full-size links without JavaScript; their installed handlers switch the image, alternative text, caption and selected state in place. Modified clicks retain the normal link behavior. Contribution inputs and buttons start disabled and enable only after their handlers are installed. A failed script cannot submit the amount as a form request.

The release-readiness fixture suite builds disposable copies with configured and incomplete releases, exercises the production browser handlers in a minimal DOM, and checks current defaults. It does not certify browser layout or accessibility. After any navigation change, repeat phone layout, keyboard focus, screen reader, reduced-motion and JavaScript-disabled browser acceptance.

If configuration loading fails, the enhanced download page removes its download action and reports that release status could not be checked. Reload the page to try again. Support submission preserves the load error. When another contribution amount has a destination, a missing checkout for the chosen amount is reported separately from closed contributions. Runtime configuration must retain literal release booleans and the reviewed USD, $5 minimum and $15 suggestion. These checks do not verify the actual release or payment provider.

The navigation disclosure closes when keyboard focus leaves its header. Escape returns focus to Menu when focus is inside navigation and preserves focus elsewhere. The Afterlight controls start disabled and enable after their handlers are installed; its local no-script explanation keeps the static artwork understandable. Guide illustration status follows the configured release and public-source state. Check these behaviors with a real keyboard, VoiceOver and browser zoom after changes.

## Search and AI discovery

The build derives JSON-LD application records (including screenshots), FAQPage markup on Home and Install, HowTo installation steps on Install (when a Mac release is ready), launch-film VideoObject markup (with ISO-8601 timezone `uploadDate`, `encodingFormat` and a `WebPage.video` link) on Home, `site.webmanifest` (`id`, `scope`, `lang`, `dir` and verified icons), `llms.txt` and `llms-full.txt` from the same release configuration as the download buttons and visible page content. Pages use `viewport-fit=cover` with CSS `env(safe-area-inset-*)` padding so full-bleed bands stay clear of hardware cutouts in landscape. Unavailable editions and gated media are not advertised as released. Keep edition limits, current version numbers, privacy disclosures and the 1200 × 630 social preview accurate when updating a release.
