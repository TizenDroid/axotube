# AxoTube

<p align="center">
  <img src="standalone/icon.png" width="150" alt="AxoTube icon">
</p>

<p align="center">
  <a href="https://github.com/TizenDroid/axotube/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/TizenDroid/axotube?label=release"></a>
  <a href="https://github.com/TizenDroid/axotube/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/TizenDroid/axotube/ci.yml?label=CI"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-GPL--3.0--only-blue"></a>
</p>

<p align="center">
  A cleaner, ad-free YouTube TV client for Samsung Tizen, LG webOS (Homebrew), and Android TV.
</p>

AxoTube wraps the official YouTube TV interface, removes ads and clutter before the screen even draws, and adds the playback, browsing, and comfort features the stock app leaves out. It's built to stay snappy even on older, low-memory TVs.

> [!NOTE]
> AxoTube is a client for YouTube TV, not a separate video service. You sign in with your own Google account, and YouTube still serves your videos and watch history.

## Features

### Ad-Free & Clutter-Free
- **Clean ad blocking** — Removes video ads, home banners, promo shelves, paid-promotion popups, shopping QR codes, and end-screen cards before they appear.
- **Watch history stays intact** — Your watch history and resume positions keep working normally even with ad and tracking blockers turned on.
- **SponsorBlock** — Automatically or manually skip sponsors, intros, outros, self-promotions, interaction reminders, previews, filler, and off-topic music sections. Includes colored timeline markers, a 5-second Undo Skip button, highlight jumps, full-sponsor video badges, and voting right from your TV.
- **DeArrow** — Replaces clickbait titles and thumbnails with community-submitted ones. Long-press any video tile to peek at the original.
- **Less noise** — Hide Shorts, Live/Gaming shelves, "Most Relevant" shelves, the "Ask" AI button, AI-disclosed videos, and "Are you still watching?" prompts.

### Playback & Video Quality
- **Quality & codec control** — Pick your default resolution and video codec (VP9, AV1, or H.264), or unlock 1440p/4K playback on 1080p TVs.
- **No auto-dubbing or translated titles** — Always play a video's original audio track and keep original, untranslated titles.
- **Cinema Zoom** — Fill ultrawide movies across your TV screen with quick zoom modes.
- **Video Loop & Start From 0:00** — Loop a video once or forever, always start videos from the beginning instead of resuming mid-way, or automatically return Home when a video ends.
- **Playback speed & frame-rate matching** — Fine-grained speed steps, automatic display frame-rate matching, and remaining-time display on the player bar.
- **Subtitles** — Auto-enable subtitles in your preferred language (including an option to always use English auto-generated captions) plus extra language choices.
- **Live streams** — Shows a corner indicator when a live stream falls behind with one-click jump back to live, plus options for compact live chat and hiding SuperChats or polls.
- **Return YouTube Dislike & Exact Upload Date** — Brings back dislike counts and shows the exact upload date instead of vague "2 years ago" labels.
- **Smart pause & mini player** — Automatically pause when switching away, resume when closing menus, and use Picture-in-Picture or Previous/Next controls right on the player.

### Browsing & Discovery
- **Watched videos control** — Choose to leave watched videos as-is, dim them, or hide them once you've watched past a chosen percentage—plus an optional separate **Watched / Rewatch** shelf on Home.
- **Sharper thumbnails & hover previews** — Load higher-resolution thumbnails and customize hover previews (toggle on/off, adjust length, and enable preview sound).
- **Long-press menu & video queue** — Long-press any video to queue it up next or open quick actions.
- **Tidy navigation** — Sort your Subscriptions A–Z, hide unwanted sidebar sections or channels, pick which page opens on startup, and refresh your Home feed with a button press.

### Remote, Comfort & OLED
- **OLED Screen-Off / Audio-Only Mode** — Turns the screen pure black for music or podcasts, with an optional drifting anti-burn-in clock and now-playing bar. Can drop video quality to save bandwidth while audio keeps playing, and wakes on any button press (except Volume and Play/Pause).
- **Sleep Timer** — Automatically stop playback or exit the app after a set time.
- **Custom remote shortcuts** — Map your TV remote's Color keys, Info button, and Channel Up/Down buttons to your favorite actions, plus **0–9 number keys** to jump straight to 0%–90% of a video or change speed.
- **One-Press remote mode** — Control playback without having to wake the on-screen controls first.
- **Dark-Room Mode & themes** — Soften bright video thumbnails for late-night viewing, pick built-in themes or custom background images and text colors, shrink the side panel, or dim the screen when idle.
- **On-screen clock** — Display a customizable clock in any corner—always visible or only while paused.
- **Simple & Advanced Settings** — Keep the menu clean with everyday toggles in Simple mode, or switch to Advanced mode for full control over all 138 settings.

### Phone Sync, Sharing & Profiles
- **Phone remote & settings sync** — Scan a QR code in Settings (or visit `http://<tv-ip>:8090` on your phone) to change settings, search without typing on a remote, or send videos straight to your TV.
- **Clean Share QR** — Pop up a scannable QR code for the video you're watching (with tracking links stripped) to open it right on your phone.
- **Casting & Profiles** — Cast videos from your phone, and choose when the "Who's Watching" profile picker appears (on launch, on exit, or auto-selected when casting).

### Platform-Native Extras
- **Samsung TV (Tizen)** — Smart Hub Continue Watching & Recommended preview tiles, keeps your TV screen awake during playback, automatic tuning for older Tizen 4/5 TVs, and built-in self-updates with automatic rollback.
- **LG TV (webOS Homebrew)** — Magic Remote scroll wheel for seeking or volume, pointer auto-hide, middle-click for Video Details, native LG toast notifications, and phone sync + QR sharing via the bundled companion service.
- **Android TV / Google TV** — Home Screen Channels & Watch Next integration, system Picture-in-Picture, native frame-rate matching, remote media controls, and automatic bundle updates.

### Built to Stay Fast & Reliable
- **Fast startup** — Heavy optional features (like Settings, Subtitles, Watch extras, and Audio Mode) load only when needed and warm up quietly in the background while you browse.
- **Performance & Low-Memory Modes** — One-switch options to cut animations and trim memory usage on older TVs.
- **Automatic Safe Mode** — If anything ever prevents AxoTube from starting cleanly, it automatically falls back to Safe Mode so you can still open Settings and recover without reinstalling.

## Install

Grab the installer for your TV from [GitHub Releases](https://github.com/TizenDroid/axotube/releases/latest) and follow its guide:

| Platform | File | Recommended method | Full guide |
| --- | --- | --- | --- |
| **Samsung TV (Tizen 4+)** | `AxoTube-<version>.wgt` | [Apps2Samsung](https://apps2samsung.com/) (also supports Tizen Studio CLI & TizenBrew) | [docs/samsung.md](docs/samsung.md) |
| **LG TV (webOS Homebrew)** | `AxoTube-webOS-<version>.ipk` | [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop) (also supports Homebrew Channel & `ares-install`) | [docs/lgtv.md](docs/lgtv.md) |
| **Android TV / Google TV** *(experimental)* | `AxoTube-Android-<version>.apk` | Sideload via Downloader / Send Files to TV (also supports `adb install`) | [docs/android.md](docs/android.md) |

All three installers—along with `org.axotube.tv.manifest.json`, the bundle package, and `SHA256SUMS.txt`—are built and verified automatically by the [CI workflow](https://github.com/TizenDroid/axotube/actions/workflows/ci.yml) on every push to `main` and published by the [Release workflow](.github/workflows/release.yml) on every `v*` tag.

## Settings

Open YouTube's **Settings** menu and choose **AxoTube Settings**, or press the settings button on your remote. You can also manage everything from your phone at `http://<tv-ip>:8090` after scanning the pairing QR code.

## How it works

- **Samsung Tizen (`.wgt`) & Android TV (`.apk`):** A lightweight local background service loads YouTube TV with AxoTube's enhancements and runs the phone-sync page, casting receiver, and automatic updates. On Samsung TVs with Developer Mode enabled, an optional direct-injection mode is also available ([docs/sdb-injection.md](docs/sdb-injection.md)).
- **LG webOS (`.ipk`):** Injects directly into YouTube TV using webOS's built-in user script support, paired with a small local companion service for phone configuration and QR sharing.
- **Broad TV compatibility:** AxoTube ships separate builds for older TV browsers (like Tizen 4 and webOS 3) and newer ones, picking the right version automatically so older TVs stay compatible while newer TVs stay lean.

## Build from source

Requires Node.js 18+ (CI uses Node 24) and Python 3 (for unsigned `.wgt` and `.ipk` packaging). Signing a Samsung `.wgt` locally also needs Tizen Studio with a signing profile named `axotube`.

```sh
npm ci --prefix mods && npm ci --prefix service
npm run build                    # Full parallel production build (strict ES5 + ES2020)
npm run build:dev                # Fast dev build (esbuild, debug logs, inline sourcemaps)
npm run build:watch              # Incremental watch mode (supports -- --only=modern,chunk:watch)
npm run build:standalone         # Samsung WGT bundle
npm run build:webos              # LG webOS Homebrew app
npm run package:ipk              # LG webOS .ipk + Homebrew manifest
python3 scripts/package-wgt-unsigned.py --output release/axotube.wgt
npm run package:wgt              # Signed WGT (Tizen Studio)
npm test                         # Full test suite
```

See [docs/build-system.md](docs/build-system.md) for all targeted build and debugging flags (`--only`, `--dev`, `--watch`, `--no-minify`, `--sourcemap`, `--debug`, `--analyze`).

## Project layout

| Path | What lives there |
| --- | --- |
| `mods/` | YouTube TV enhancements: adblock, SponsorBlock, DeArrow, playback & browsing features, themes, and settings UI |
| `mods/platforms/` | Platform-specific integrations for Samsung Tizen, LG webOS, and Android TV |
| `service/` | Lightweight background service for Samsung Tizen (proxy, phone sync, casting, Smart Hub previews, self-updater) |
| `standalone/` | Samsung Tizen `.wgt` app shell and splash screen |
| `webos/` | LG webOS Homebrew app and companion service |
| `android/` | Experimental Android TV app, local proxy, and Home Screen integration |
| `docs/` | Platform install guides (`samsung.md`, `lgtv.md`, `android.md`) and technical docs |
| `settings-manifest.json` | Single source of truth for all 138 settings, menu structure, and migrations |
| `shared/` | Shared settings validation and host protocol definitions |
| `tests/` | Automated regression test suite |

## Limitations

- SponsorBlock, DeArrow, and Return YouTube Dislike rely on their public community services—if any of them is temporarily down, videos still play normally without them.
- Experimental 1440p/4K playback on a 1080p TV can stutter if your TV's video decoder can't keep up.
- Android TV is still experimental; codec and DRM support varies by device.

## Credits

- **Aayu5h** — creator and maintainer of AxoTube.
- **Peter Amir** — testing and feedback ([fork](https://github.com/peteramir/TizenTubeVancedIcon_-Pause-Play-ButtonsWorkOnTizen-4.0)).
- **Ticklect** — fixes and feature contributions.
- **Reis Can (reisxd)** — creator of TizenTube, which AxoTube originally grew out of.

Inspired by and referencing [youtube-webos](https://github.com/NicholasBly/youtube-webos), [VacuumTube](https://github.com/shy1132/VacuumTube), and [SmartTube](https://github.com/yuliskov/SmartTube).

## License

GPL-3.0-only. See [LICENSE](LICENSE).
