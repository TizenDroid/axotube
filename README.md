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

AxoTube wraps the official YouTube TV interface, strips ads before the page renders, and adds the playback, browsing, and appearance controls the stock app leaves out. It's built to stay fast even on older low-memory TVs (Tizen 4 / Chromium 47 and webOS 3+).

> [!NOTE]
> AxoTube is a client for YouTube TV, not a separate video service. You sign in with your own Google account, and YouTube still serves your videos and watch history.

## Features

- **Clean ad blocking** — Strips video ads, home banners, promo shelves, paid-promotion overlays, and end-screen cards directly from YouTube's responses before they render.
- **SponsorBlock** — Auto-skip or manually skip sponsors, intros, outros, self-promo, and more, jump straight to `poi_highlight` moments, and hit Back to undo a skip while the toast is up.
- **DeArrow** — Replaces clickbait titles and thumbnails with community-submitted ones; long-press any video tile to peek at the original.
- **Quality & codec control** — Lock a preferred resolution and codec (`VP9`, `AV1`, `H.264`), or unlock experimental 1440p/4K streams on 1080p panels.
- **Native-feel settings & themes** — Everything lives inside YouTube's own modal menus, with custom theme presets, text colors, and optional backgrounds.
- **Phone sync with QR pairing** — Scan a QR code in AxoTube's settings (or enter the 6-digit code at `http://<tv-ip>:8090`) to tweak settings, search, or send videos from your phone without typing on a TV remote.
- **Self-updating without reinstalling** — On Samsung Tizen, both the page scripts and the background service update themselves through jsDelivr with checksum verification and automatic rollback if a new build ever fails to boot.
- **Watch history that stays working** — Even when ad and QoE telemetry blocking is on, YouTube's watch-history and resume-position pings stay intact.
- **Playback extras** — Custom playback speed steps, automatic frame-rate matching, auto-subtitles by language, picture-in-picture, one-press remote mode, remaining-time display, and pause-on-blur.
- **Browsing & comfort tweaks** — High-quality thumbnails, inline previews with optional sound, watched-video hiding, a Shorts toggle, long-press video queueing, sidebar cleanup, custom startup page, overlay clock, screen dimming, panel shrink, and a one-switch Performance Mode for slower TVs.

## Install

Grab the installer for your TV from [GitHub Releases](https://github.com/TizenDroid/axotube/releases/latest) and follow its guide:

| Platform | File | Recommended method | Full guide |
| --- | --- | --- | --- |
| **Samsung TV (Tizen 4+)** | `AxoTube-<version>.wgt` | [Apps2Samsung](https://apps2samsung.com/) (also supports Tizen Studio CLI & TizenBrew) | [docs/samsung.md](docs/samsung.md) |
| **LG TV (webOS Homebrew)** | `AxoTube-webOS-<version>.ipk` | [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop) (also supports Homebrew Channel & `ares-install`) | [docs/lgtv.md](docs/lgtv.md) |
| **Android TV / Google TV** *(experimental)* | `AxoTube-Android-<version>.apk` | Sideload via Downloader / Send Files to TV (also supports `adb install`) | [docs/android.md](docs/android.md) |

All three installers (plus `org.axotube.tv.manifest.json` for webOS Homebrew Channel) are built automatically by the [CI workflow](https://github.com/TizenDroid/axotube/actions/workflows/ci.yml) on every push to `main` and every version tag.

## Settings

Open YouTube's **Settings** menu and choose **AxoTube Settings**, or press the settings button on your remote. On Samsung Tizen and Android TV, you can also configure everything from your phone at `http://<tv-ip>:8090` after pairing.

## How it works

- **Samsung Tizen (`.wgt`) & Android TV (`.apk`):** A lightweight local service proxies YouTube TV on `127.0.0.1:8081` and injects AxoTube's `early.js` and `userScript.js` bundles, while a control server on port `8090` handles phone pairing/config sync and DIAL casting.
- **LG webOS (`.ipk`):** Uses webOS's native `webOSUserScripts/userScript.js` injection, LG `vendorExtension.userAgent`, and `webOSRelaunch` handling directly on `youtube.com/tv`—no local proxy needed.
- **Legacy TV compatibility:** Browser bundles are compiled and verified as ES5 for Chromium 38–47, and the Tizen service is tested against Node 4.

## Build from source

Requires Node.js 18+ (CI uses Node 24) and Python 3 (for unsigned `.wgt` and `.ipk` packaging). Signing a Samsung `.wgt` locally also needs Tizen Studio with a signing profile named `axotube`.

```sh
npm ci --prefix mods && npm ci --prefix service
npm run build                    # dist/userScript.js, dist/early.js, dist/service.js
npm run build:standalone         # Samsung WGT service + page bundles
npm run build:webos              # LG webOS Homebrew app (webos/dist/)
npm run package:ipk              # LG webOS .ipk + Homebrew manifest
python3 scripts/package-wgt-unsigned.py --output release/axotube.wgt
npm run package:wgt              # Signed WGT (Tizen Studio)
npm test                         # Full regression suite
```

## Project layout

| Path | What lives there |
| --- | --- |
| `mods/` | Browser bundles: adblock, SponsorBlock, DeArrow, playback tweaks, settings UI |
| `service/` | Node 4 service: content proxy, DIAL casting, phone pairing, self-updater |
| `standalone/` | Samsung Tizen WGT shell, splash page, and service loader |
| `webos/` | LG webOS Homebrew app (`appinfo.json`, launch wrapper, icons) |
| `android/` | Experimental Android TV WebView app, local proxy, and control server |
| `docs/` | Platform install guides (`samsung.md`, `lgtv.md`, `android.md`) & architecture docs |
| `shared/configPolicy.js` | Shared settings schema and validation used by browser and service |
| `tests/` | Regression suite, including ES5 output, proxy parity, and webOS IPK tests |

## Limitations

- SponsorBlock and DeArrow rely on their public APIs—if either is down, playback still works normally without them.
- Experimental 1440p/2160p on a 1080p panel can stutter if your TV's hardware decoder can't keep up.
- Android TV is still experimental; codec/DRM behavior varies by device.

## Credits

- **Aayu5h** - creator and maintainer of AxoTube.
- **Peter Amir** ([peteramir](https://github.com/peteramir/)) - testing, feedback, and feature suggestions. His [TizenTube fork](https://github.com/peteramir/TizenTubeVancedIcon_-Pause-Play-ButtonsWorkOnTizen-4.0) is a reference for the app.
- **Ticklect** - built the Android TV version.
- **Reis Can (reisxd)** - created [TizenTube](https://github.com/reisxd/TizenTube), which AxoTube originally grew out of.

Also referencing [youtube-webos](https://github.com/NicholasBly/youtube-webos).

Two more projects, each owned by its author, are worth a look if you watch YouTube on a different box:

- [VacuumTube](https://github.com/shy1132/VacuumTube) by shy1132
- [SmartTube](https://github.com/yuliskov/SmartTube) by Yurii Lyskov

## License

GPL-3.0-only. See [LICENSE](LICENSE).
