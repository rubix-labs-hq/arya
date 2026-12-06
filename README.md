<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="site/assets/brand/wordmark.svg">
    <source media="(prefers-color-scheme: light)" srcset="site/assets/brand/wordmark-ink.svg">
    <img alt="Arya" src="site/assets/brand/wordmark-ink.svg" width="200">
  </picture>
</p>

<p align="center"><strong>Your edit. Every layer.</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Platforms: macOS 14+, iOS and iPadOS 17+, web" src="https://img.shields.io/badge/platforms-macOS%2014%2B%20%7C%20iOS%2017%2B%20%7C%20web-lightgrey.svg">
  <a href="https://github.com/rubix-labs-hq/arya/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/rubix-labs-hq/arya?display_name=tag&sort=semver"></a>
</p>

<p align="center">
  <a href="https://editwitharya.app">Website</a> ·
  <a href="https://editwitharya.app/editor/">Browser editor</a> ·
  <a href="https://apps.apple.com/us/app/arya-video-editor/id6826357116">iPhone and iPad</a> ·
  <a href="https://github.com/rubix-labs-hq/arya/releases/latest">Download for Mac</a> ·
  <a href="https://editwitharya.app/compare/">Compare</a> ·
  <a href="docs/README.md">Docs</a>
</p>

Arya is an open-source video and motion editor. Cut, grade, animate, mix and make shorts in one project. Edit by hand on a timeline, or tell an AI assistant what should change. The assistant edits the same project you do, so every change is an ordinary edit you can see, adjust and undo.

Arya runs as a native SwiftUI and Metal app for Mac, iPhone and iPad, and as a browser editor. All of them use the same project format and editing operations.

## Get Arya

Pick the option that fits how you want to start.

- **Try it in your browser, no install.** Open [editwitharya.app/editor](https://editwitharya.app/editor/) in current Chrome or Edge. The hosted editor has no assistant, Figma import or transcription, and its projects live in that browser's storage. See [Where each feature runs](#where-each-feature-runs).
- **iPhone and iPad.** Get [Arya on the App Store](https://apps.apple.com/us/app/arya-video-editor/id6826357116). Requires iOS 17 or iPadOS 17 or later. The Mac App Store edition is on the same App Store listing. Editing and export up to 1080p are free. See [Pricing](#pricing).
- **Mac download.** Download the notarized DMG from [GitHub Releases](https://github.com/rubix-labs-hq/arya/releases/latest), or install with Homebrew (`brew install --cask rubix-labs-hq/tap/arya`). Free. Requires macOS 14 or later, Apple silicon or Intel. The [download page](https://editwitharya.app/download/) lists checksums, and the [install guide](https://editwitharya.app/install/) covers setup, assistant sign-in and updates.
- **Guides and comparisons.** [Arya for Mac](https://editwitharya.app/mac/) · [iPhone and iPad](https://editwitharya.app/ios/) · [AI video editor](https://editwitharya.app/ai-editor/) · [Compare with Final Cut, Resolve & CapCut](https://editwitharya.app/compare/) · [Shorts and captions](https://editwitharya.app/shorts/) · [Figma to video](https://editwitharya.app/figma/).
- **Build from source.** Run the full browser editor locally, use the Claude Code plugin, or build the native apps. See [Quick start for developers](#quick-start-for-developers).

Help with import, playback, backups, export and direct feedback is at [editwitharya.app/help](https://editwitharya.app/help/).

### Moving browser projects to the new domain

The official website is https://editwitharya.app. Browser projects are stored per site address. Projects created at https://arya-beta-delta.vercel.app/editor/ stay at that address; opening the new domain does not move them. Keep the old editor open long enough to export your project backup, then import the backup at https://editwitharya.app/editor/. The old editor remains accessible for this migration.

<p align="center">
  <img src="site/assets/product/edit-workspace.webp" alt="Arya Edit page with a scene from Tears of Steel: a viewer with a selected title, and a timeline with seven picture clips, linked dialogue, a location card and markers." width="900">
</p>

<table>
  <tr>
    <td width="33%"><img src="site/assets/product/color-workspace.webp" alt="Arya Color page with a node graph, RGB parade and color wheels."></td>
    <td width="33%"><img src="site/assets/product/motion-workspace.webp" alt="Arya Motion page with a location card's Position X and Opacity keyframes."></td>
    <td width="33%"><img src="site/assets/product/shorts-workspace.webp" alt="A 9:16 composition open on the Edit page with the Shorts panel."></td>
  </tr>
  <tr>
    <td align="center">Color</td>
    <td align="center">Motion</td>
    <td align="center">Shorts</td>
  </tr>
</table>

<sub>Captures of the Arya browser editor, development build. Footage: <em>Tears of Steel</em>, (CC) Blender Foundation, <a href="https://mango.blender.org/">mango.blender.org</a>, licensed <a href="https://creativecommons.org/licenses/by/3.0/">CC BY 3.0</a>. The native app does not expose every feature shown here yet.</sub>

## Features

**Edit**
- Blade, ripple, roll, slip and slide on a multitrack timeline. The native app also adds a toggleable magnetic timeline and live skimming.
- Frame-aligned insert and overwrite at a paused playhead, freeze frames that keep the clip's visual look (crop, transform, grade, nodes, effects, masks and evaluated keyframes/expressions) across trims, retimes, splits and EDL export, and linked J/L cuts that stay in sync across move, slip, ripple trim and gap closing.
- Snapping, markers, automatic proxies that finish across edits, streaming waveforms for long recordings and nested compositions (carrying track mute, visibility, mix and caption settings into precompositions).
- Multicam with audio sync for up to nine angles, backwards playback for reversed multicam clips and retimed angle cuts aligned to the playhead.
- Import and export FCPXML, OpenTimelineIO, SRT and WebVTT. Export CMX 3600 EDL for individual video tracks.
- Export H.264, HEVC, ProRes 422, 422 HQ and 4444, GIF, PNG sequences, WAV and AAC from a render queue without unused files in Media blocking an export.
- The native apps export above 1080p, at 4K and up to 8K, and deliver HDR10 (PQ) and HLG. See [Pricing](#pricing) for the App Store edition.

**Color**
- A node graph with serial, parallel and layer-mixer nodes.
- Lift, gamma, gain and offset wheels, curves, HSL qualifiers and circle, rectangle or linear windows.
- `.cube` LUTs and grade copy across clips.
- Waveform, RGB parade, vectorscope and histogram, with responsive Edit, Motion and Color layouts and keyboard focus management that stay inside tablet and split-pane workspaces alongside the assistant.

**Motion**
- Keyframes with easing presets and value and speed graphs.
- Expressions such as `wiggle(2, 30)`, parenting, masks, alpha and luma track mattes and precompose.
- Shapes, titles and nine title animations. Titles and shapes stay vector layers.
- A point and box tracker that can drive a layer, a mask or a color window. There is no planar tracker.

**Audio**
- Per-track fader, pan and an effect rack: parametric EQ, compressor, gate, de-esser, limiter, reverb and delay.
- Denoise and voice cleanup.
- Loudness measurement in LUFS and true peak, and clip normalization to -14, -16 or -23 LUFS.

**Shorts and transcript**
- Transcribe speech, correct any word and select passages by length or topic.
- Suggestions quote the transcript lines they come from. Their scores rank structure only and do not predict views.
- Each short is its own editable 9:16, 1:1 or 16:9 composition with linked audio and captions.
- Caption styles: plain, boxed, word highlight and one word at a time.
- Reframe with editable position keyframes.
- Transcription uses whisper.cpp in the browser editor and Apple speech recognition in the native app.

**Figma import**
- Import a frame with your own Figma access token in the native apps (Mac, iPhone and iPad) or the local browser editor. The Claude Code plugin can also import frame data supplied by the Figma MCP server; the native apps accept pasted MCP data.
- Text, rectangles, ellipses and nested frames arrive as editable layers. Other layers arrive as rendered images.
- Smart Animate turns two frames into an animated transition.
- Public Figma sign-in is not available yet. See [Figma account connection](docs/figma-account-setup.md).

**AI assistant**
- Select clips, a title or a range and say what should change.
- The assistant reads the project, can look at rendered frames and edits through the same operations as the timeline. Undo reverses its edits.
- In the local browser editor, each request also carries your first request and the latest messages of the conversation, and the assistant can read older saved messages when it needs them.
- Use your own AI account. Arya includes no AI credits, and your provider sets model access, limits and billing.
  - **Direct Mac download and local browser editor:** sign in with ChatGPT, or connect Claude Code, Codex or Google Antigravity (CLI 1.4.6 or newer, with a model chosen in Manual mode). Install the CLI from its provider first, then sign in through Arya's Assistant settings. The direct Mac download also accepts an Anthropic API key under Advanced (billed by Anthropic).
  - **iPhone, iPad and Mac App Store edition:** sign in with ChatGPT, add an Anthropic API key (billed by Anthropic), or connect to Arya on a Mac over HTTPS to use a CLI account. Desktop CLIs cannot run on iPhone or iPad, and the Mac App Store build does not launch local CLIs directly.
  - Arya has no Claude account sign-in button. Use Claude through Claude Code or an Anthropic API key.
  - Setup steps are in the [install guide](https://editwitharya.app/install/#accounts).
- Optional. Editing and export never need an assistant.

### Where each feature runs

The native apps (Mac, iPhone and iPad) and the local browser editor share the same project format and editing operations. On iPhone, iPad and the Mac App Store edition, desktop CLIs require a paired Mac over HTTPS (ChatGPT sign-in and an Anthropic API key work directly on the device), new mobile projects default to Arya's Projects folder in Files, and exports above 1080p, ProRes and HDR use Arya Pro (see [Pricing](#pricing)). The hosted browser editor runs entirely in your browser, with no server, so it leaves out anything that needs ffmpeg, a speech model or an agent CLI.

| | Mac app | Browser editor, run locally | Hosted browser editor |
| --- | --- | --- | --- |
| Timeline editing, color, motion, audio mixing | Yes | Yes | Yes |
| Track matte controls, render queue | Yes | Yes | Yes |
| Export formats | H.264, HEVC, ProRes, GIF, PNG, WAV, AAC | H.264, HEVC, ProRes, GIF, PNG, WAV, AAC | H.264, HEVC, WAV, AAC, up to 5 minutes |
| Transcription, captions and shorts | Yes (Apple speech) | Yes (whisper.cpp) | No |
| Loudness metering and normalization | Yes | Yes | Yes |
| Denoise, voice cleanup, multicam sync | Yes | Yes | No |
| FCPXML, OpenTimelineIO, SRT, WebVTT | Yes | Yes | No |
| CMX 3600 EDL export | Yes | Yes | No |
| Figma import | Yes | Yes | No |
| AI assistant | Yes | Yes | No |
| Where projects live | A folder you choose | A folder you choose | This browser's storage. Use backups. |

## Pricing

- **Mac download and browser editor.** Free, with no account, subscription, watermark or paid tier. The Mac download exports 4K and 8K, ProRes and HDR at no charge. The hosted browser editor has its own export limits; see [Where each feature runs](#where-each-feature-runs). Optional one-time tips on the [support page](https://editwitharya.app/support/) fund development. They start at $5 and unlock nothing.
- **App Store edition (iPhone, iPad and Mac App Store).** Up to version 1.1.1 it is free, with optional tips through Apple. Starting with 1.2.0, editing and export up to 1080p are free, with no watermark, ads or account. Arya Pro adds export above 1080p (4K and up to 8K), Apple ProRes 422, 422 HQ and 4444, and HDR10 (PQ) and HLG delivery. It also funds development. Choose a monthly plan, a yearly plan with a one-week free trial, or a one-time lifetime purchase. Prices are shown in the app and vary by storefront.
- **Early supporters.** If you installed Arya from the App Store before 1.2.0, you keep Arya Pro at no charge.

## Quick start for developers

Arya was called Reel during development. The Claude Code command (`/reel`), the project file (`reel.project.json`), the `ReelKit` module, the Xcode project and the bundle identifiers keep that name until a tested migration exists.

The short path to a running editor: install the prerequisites, run the [install](#install) commands, then [run the browser editor](#run-the-browser-editor) on an empty folder.

### Prerequisites

- macOS 14 or newer
- Node.js 22 or newer
- ffmpeg and ffprobe on the `PATH` (`brew install ffmpeg`)
- Google Chrome (headless Chrome renders browser exports and frame snapshots)
- Xcode Command Line Tools (`xcode-select --install`) to build the local persistence helper
- Xcode 26.4.1 or newer for the native app
- Optional: whisper.cpp and its English base model for browser transcription. The editor looks for both on every request, so you can install them while it runs, with no restart:

  ```bash
  brew install whisper-cpp
  mkdir -p ~/.reel/models && curl -L -o ~/.reel/models/ggml-base.en.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
  ```

### Install

From the repository root:

```bash
npm ci --prefix editor
npm ci --prefix services/tips
npm run --prefix editor prepare:persistence
npm run --prefix editor check:persistence
```

The second install is for the website's optional tip receiver. The website tests package it. The preparation step builds the project file writer for arm64 and x86_64, signs it ad hoc and records its hash. Saves fail closed if the helper is missing or changed. Other operating systems do not have a supported writer yet.

### Run the browser editor

```bash
node editor/server.mjs --root /path/to/your/project --port 4870
```

Then open `http://127.0.0.1:4870/`. Any empty folder works as a project root. Arya creates `reel.project.json` in it on first save.

### Use the Claude Code plugin

```bash
claude --plugin-dir /path/to/arya
```

In Claude Code, `/reel` opens the editor for the project in the current folder. `/reel off` stops the server and turns the tools off.

### Build the native app

Run the install step above first. The native build copies the web editor and its packages from `editor/node_modules`.

Open `native/Reel.xcodeproj` in Xcode, or build and launch the Mac app from the command line:

```bash
./script/build_and_run.sh --verify
```

The Xcode project includes Mac, iPad and iPhone targets. The `Reel` scheme builds the direct Mac app, `Reel iOS` builds the iPhone and iPad app, and `Reel Mac App Store` builds the Mac App Store edition. To build for the iOS Simulator from the command line:

```bash
xcodebuild -project native/Reel.xcodeproj -scheme "Reel iOS" -destination 'generic/platform=iOS Simulator' -derivedDataPath build/DerivedData build
```

Install the result from `build/DerivedData/Build/Products/Debug-iphonesimulator/Arya.app` with `xcrun simctl install`. A physical iPhone or iPad needs your own signing team in Xcode. Its build phase bundles the shared JavaScript core, the web editor, fonts and third-party notices. `native/project.yml` is the XcodeGen source if the project needs regenerating. See [Native builds and distribution](docs/native-release.md).

### Run the tests

```bash
# Browser editor and server
npm test --prefix editor
npm run --prefix editor renderer:regressions
npm run --prefix editor processing:smoke
npm run --prefix editor golden

# Website and its optional tip and feedback receivers
npm test --prefix services/tips
npm test --prefix services/feedback
npm test --prefix site

# Third-party notices
node --test scripts/test-third-party-notices.mjs
node scripts/check-third-party-notices.mjs

# Native package
NODE="$(command -v node)" swift test --package-path native/ReelKit

# Release tooling
python3 native/scripts/test-release.py

# Claude Code plugin
claude plugin validate .
claude plugin test .
```

`python3 native/scripts/verify-arya-local.py --list` lists the phases of the serial local verifier. It runs the selected checks in a separate source copy and records the results under `build/local-verification`.

Type-checking the plugin needs the Claude Code API declarations. Run `/plugin-types` in a Claude Code session to write them to `.claude/types`, then run `npx tsc -p .`.

## Architecture

| Path | What it is |
| --- | --- |
| `editor/core/` | The project format and every edit operation (`project.js`), plus the expression language (`expr.js`). Plain JavaScript shared by the server, the browser and the native app. |
| `editor/server.mjs` | Local media server. Owns `reel.project.json`, serves media, makes filmstrips, waveforms and proxies with ffmpeg, and runs analysis and export jobs. |
| `editor/web/` | The browser editor: WebGL2 compositor, Web Audio mixer and Preact UI with Media, Edit, Motion, Color, Audio and Deliver pages. |
| `editor/agent/` | Adapters and the paired local companion for Claude Code, Codex, Google Antigravity and configured custom agents. |
| `.claude-plugin/`, `hooks/`, `types/`, `tests/` | The Claude Code plugin: `/reel` command, `mcp__reel__*` tools, the chat bridge and a launcher pane. |
| `native/` | SwiftUI editor, Metal compositor, ReelKit backend, native audio and Vision processing, Speech transcription, Figma connection and assistant. |
| `script/` | `build_and_run.sh` builds and opens the Mac app. |
| `scripts/` | Repository checks, including the third-party notices check. |
| `site/` | The static website. |
| `services/` | Optional serverless receivers packaged with the website deploy: Stripe tip webhook (`services/tips/`) and feedback form (`services/feedback/`). |
| `docs/` | Project format, build, release and design documents. |

The native app has its own assistant connection and exports without the Node server. iPhone, iPad and the Mac App Store edition do not launch desktop CLIs locally and can connect to an explicitly configured HTTPS companion.

## Security model

The local server listens on 127.0.0.1 only. It refuses writes from other web origins and requests addressed to any other host name. Requests a browser marks as cross-site are refused, except opening the editor page or Figma's sign-in callback in a tab. Media reads stay inside the project folder or reach a media file the project points to. Project files are served with a sandbox policy, so an HTML or SVG file in a project cannot run as the editor. Expressions run in Arya's own small language, never as JavaScript, so opening a shared project cannot run code.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Documentation

- [Docs index](docs/README.md)
- [Project format and backend API](docs/format.md)
- [Native builds and distribution](docs/native-release.md)
- [Mac distribution and installation](docs/arya-distribution.md)
- [App Store release](docs/app-store-release.md)
- [Native roadmap](docs/native-roadmap.md)
- [Subscription agent bridge](docs/subscription-agent-bridge.md)
- [Assistant accounts and model routing](docs/assistant-routing.md)
- [Figma account connection](docs/figma-account-setup.md)
- [Website](site/README.md)

## Contributing, support and security

- [Contributing guide](CONTRIBUTING.md)
- [Support](SUPPORT.md): use [GitHub Issues](https://github.com/rubix-labs-hq/arya/issues) for bugs and feature requests, and [GitHub Discussions](https://github.com/rubix-labs-hq/arya/discussions) for questions.
- [Security policy](SECURITY.md): report vulnerabilities privately through [GitHub](https://github.com/rubix-labs-hq/arya/security/advisories/new).
- [Code of conduct](CODE_OF_CONDUCT.md)
- [Data guide](https://editwitharya.app/privacy/)

## License

Arya is an open-source project by Rubix Labs. Its code is released under the [MIT License](LICENSE). Dependencies, fonts and media keep their own terms. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
