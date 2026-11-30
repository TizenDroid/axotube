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
- **SponsorBlock** — Modularized fetcher, skipper, and HUD (`mods/features/sponsorblock/`) with auto-skip or manual skip for sponsors, intros, outros, self-promo, and more, a 5-second Undo Skip window (Left/Back key with per-video exemption), TV community segment voting (upvote/downvote), `poi_highlight` jumps, and Full-Sponsor video badges.
- **DeArrow** — Replaces clickbait titles and thumbnails with community-submitted ones; long-press any video tile to peek at the original.
- **Live Stream Edge Sync & Compact Chat** — Shows a corner drift pill when a live stream falls more than 10 seconds behind with one-action jump-to-live-edge, plus toggles for compact live chat and hiding SuperChats or polls.
- **Quality & codec control** — Lock a preferred resolution and codec (`VP9`, `AV1`, `H.264`), or unlock experimental 1440p/4K streams on 1080p panels.
- **OLED Screen-Off / Audio-Only Mode** — Turns the screen pure `#000000` black with an optional drifting anti-burn-in clock and now-playing HUD, optionally drops video quality to minimum bandwidth while audio plays, passes through Volume and Play/Pause keys, and wakes on any other keypress.
- **Native-feel settings & themes** — Everything lives inside YouTube's own modal menus, with custom theme presets, text colors, and optional backgrounds.
- **Phone sync with QR pairing** — Scan a QR code in AxoTube's settings (or enter the 6-digit code at `http://<tv-ip>:8090`) to tweak settings, search, or send videos from your phone without typing on a TV remote.
- **Self-updating & Crash-Loop Safe Mode** — On Samsung Tizen, both the page scripts and the background service update themselves through jsDelivr with checksum verification and automatic rollback if a new build fails to boot; a client-side boot watchdog automatically enters Safe Mode on repeated crash loops so settings and diagnostics stay accessible.
- **Watch history that stays working** — Even when ad and QoE telemetry blocking is on, YouTube's watch-history and resume-position pings stay intact.
- **Playback extras** — Custom playback speed steps, automatic frame-rate matching, auto-subtitles by language (including Force English auto-generated mode), picture-in-picture, one-press remote mode, remaining-time display, and pause-on-blur with optional auto-resume on menu close.
- **Browsing & comfort tweaks** — High-quality thumbnails, inline previews with optional sound, watched-video hiding, a Shorts toggle, long-press video queueing, sidebar cleanup, custom startup page, overlay clock, screen dimming, panel shrink, and a one-switch Performance Mode for slower TVs.
- **Platform-native TV packs** — Samsung Tizen Smart Hub Preview Suggestions (Continue Watching & Recommended tiles with direct deep-link launch), remote shortcuts (color/Info/Channel keys), `tizen.power` screen-wake, and Tizen 4/5 auto-tuning; Android TV Home Screen Channels & Watch Next, `MediaSession` transport controls, system Picture-in-Picture, native Auto Frame Rate, hardware codec/HDR detection, and DIAL casting; LG webOS Magic Remote wheel seek/volume, pointer auto-hide, middle-click Video Details, and native Luna toasts.

## Install

Grab the installer for your TV from [GitHub Releases](https://github.com/TizenDroid/axotube/releases/latest) and follow its guide:

| Platform | File | Recommended method | Full guide |
| --- | --- | --- | --- |
| **Samsung TV (Tizen 4+)** | `AxoTube-<version>.wgt` | [Apps2Samsung](https://apps2samsung.com/) (also supports Tizen Studio CLI & TizenBrew) | [docs/samsung.md](docs/samsung.md) |
| **LG TV (webOS Homebrew)** | `AxoTube-webOS-<version>.ipk` | [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop) (also supports Homebrew Channel & `ares-install`) | [docs/lgtv.md](docs/lgtv.md) |
| **Android TV / Google TV** *(experimental)* | `AxoTube-Android-<version>.apk` | Sideload via Downloader / Send Files to TV (also supports `adb install`) | [docs/android.md](docs/android.md) |

All three installers—along with `org.axotube.tv.manifest.json`, the npm/CDN bundle package, and `SHA256SUMS.txt`—are built and verified automatically by the [CI workflow](https://github.com/TizenDroid/axotube/actions/workflows/ci.yml) on every push to `main` and published by the unified [Release workflow](.github/workflows/release.yml) on every `v*` tag.

## Settings

Open YouTube's **Settings** menu and choose **AxoTube Settings**, or press the settings button on your remote. On Samsung Tizen and Android TV, you can also configure everything from your phone at `http://<tv-ip>:8090` after pairing.

## How it works

- **Samsung Tizen (`.wgt`) & Android TV (`.apk`):** A lightweight modular local service (`service/routes/*`, `service/proxy/*`) proxies YouTube TV on `127.0.0.1:8081` and injects AxoTube's `early.js` and `userScript.js` bundles, while a control server on port `8090` handles phone pairing/config sync, Smart Hub preview caching, diagnostics, and DIAL casting. On Samsung Tizen with Developer Mode enabled, an optional hardened binary SDB + CDP direct-injection pipeline (`service/cdp/`, see [docs/sdb-injection.md](docs/sdb-injection.md)) can inject scripts directly into `https://www.youtube.com/tv` with automatic proxy fallback.
- **LG webOS (`.ipk`):** Uses webOS's native `webOSUserScripts/userScript.js` injection, LG `vendorExtension.userAgent`, and `webOSRelaunch` handling directly on `youtube.com/tv`—no local proxy needed.
- **Dual browser bundles, per-platform tree-shaking & unified runtime:** Builds both `userScript.legacy.js` (ES5 + polyfills for Chromium 38–47) and `userScript.modern.js` (ES2020 without polyfills for Chromium 88+), routed automatically by User-Agent, tree-shaken per platform via `__AXOTUBE_PLATFORM__`, and driven by `FeatureRegistry` (with Crash-Loop Safe Mode watchdog), the unified `PlayerController` event bus, and the single-pass `responsePipeline.js` AST visitor. The Tizen service is verified as ES5 for Node 4.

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
| `mods/` | Browser bundles: adblock, modular SponsorBlock (`features/sponsorblock/`), DeArrow, Live Tweaks, Audio-Only Mode, playback tweaks, settings UI |
| `mods/platforms/` | Platform modules (`tizen/`, `webos/`, `android/`) with unified detection, capability matrix & tree-shaking |
| `service/` | Node 4 ES5 service: modular routes (`routes/`), content proxy (`proxy/`), hardened SDB/CDP injector (`cdp/`), DIAL casting, phone pairing, Smart Hub preview cache, self-updater & crash-loop loader |
| `standalone/` | Samsung Tizen WGT shell, splash page, and service loader |
| `webos/` | LG webOS Homebrew app (`appinfo.json`, launch wrapper, icons) |
| `android/` | Experimental Android TV WebView app, local proxy, control server, and Home Screen Channel / Watch Next publisher |
| `docs/` | Platform install guides (`samsung.md`, `lgtv.md`, `android.md`), SDB/CDP deep-dive (`sdb-injection.md`) & architecture docs |
| `settings-manifest.json` | Single source of truth for all 121 settings, UI metadata, and migrations |
| `shared/configPolicy.js` | Shared settings validation used by browser and service |
| `shared/host-protocol.json` | Shared HTTP/DIAL/auth protocol contract across Node and Android hosts |
| `tests/` | Regression suite, including ES5 output, SDB/CDP injection, proxy parity, and webOS IPK tests |

## Limitations

- SponsorBlock and DeArrow rely on their public APIs—if either is down, playback still works normally without them.
- Experimental 1440p/2160p on a 1080p panel can stutter if your TV's hardware decoder can't keep up.
- Android TV is still experimental; codec/DRM behavior varies by device.

## Credits

- **Aayu5h** — creator and maintainer of AxoTube.
- **Peter Amir** — testing and feedback ([fork](https://github.com/peteramir/TizenTubeVancedIcon_-Pause-Play-ButtonsWorkOnTizen-4.0)).
- **Ticklect** — fixes and feature contributions.
- **Reis Can (reisxd)** — creator of TizenTube, which AxoTube originally grew out of.

Inspired by and referencing [youtube-webos](https://github.com/NicholasBly/youtube-webos), [VacuumTube](https://github.com/shy1132/VacuumTube), and [SmartTube](https://github.com/yuliskov/SmartTube).

## License

GPL-3.0-only. See [LICENSE](LICENSE).
