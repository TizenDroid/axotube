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

AxoTube wraps the official YouTube TV interface, strips ads and clutter before the screen even draws, and adds the playback, browsing, casting, and recovery features the stock app leaves out. It's built to stay snappy even on older, low-memory TVs.

> [!NOTE]
> AxoTube is a client for YouTube TV, not a separate video service. You sign in with your own Google account, and YouTube still serves your videos and watch history.

## What Makes AxoTube Different

Features built into AxoTube that you won't find in any other YouTube TV client:

- **Phone & Browser Web Config (`http://<tv-ip>:8090`)** — Scan a QR code or open your TV's IP on a phone or laptop to configure all **225 settings** with live sync, switch between Simple and Advanced mode, search YouTube without hunting-and-pecking on a TV remote, or send video URLs straight to the TV.
- **Most Replayed Heatmap + One-Press Jump to Peak** — Draws YouTube's "Most Replayed" engagement wave graph directly over the TV progress bar, paired with one-press **Jump to Peak** and **SponsorBlock Highlight** shortcuts—an open alternative to YouTube Premium's Jump Ahead, with an option to hide YouTube's Premium upsell prompt.
- **No-Reload Playback Speed on LG webOS** — Smoothly changes playback speed on LG webOS TVs (including LG C1 / webOS 6.5) without reloading the video, using MSE timestamp retiming with a brief countdown and tight A/V sync.
- **Built-In Safe Mode & Live Diagnostics (`/axotube/diagnostics`)** — Automatic Crash-Loop Safe Mode keeps Settings accessible so you never have to reinstall; press **Red** (or open `/axotube/diagnostics`) for service/bundle versions, broken-clock and watchdog telemetry, SponsorBlock/DeArrow/RYD API latency, and QR export.
- **Open LAN Casting (FCast v4 + Local LAN Media)** — Opt-in FCast v4 TCP receiver (port `46899`) for Grayjay, Linux/Windows/macOS, and GrapheneOS—zero Google Play Services, full playback controls (play/pause/seek/volume/speed), and a built-in fullscreen local LAN media overlay player with zero overhead when off.
- **SponsorBlock v6 Parity + DeArrow Long-Press Peek** — Hook/Exclusive Access categories, per-channel skip profiles, Skip Once, 5-second Undo Skip, SSAI/stitched-ad timestamp shift protection, custom server URLs, and DeArrow clickbait-free titles and thumbnails with long-press peek at the original.
- **OLED Screen-Off Audio Mode & LG Hardware Panel Off** — Turns the screen pure black with a drifting anti-burn-in clock (or shuts off the actual LG OLED panel via Luna) while audio keeps playing, with optional quality drop to save bandwidth.
- **Engineered for Real TVs (2018–2026)** — Tizen 9/10 LAN IP binding with per-session secret token, faster cold-boot and broken-clock ("1970" cert) protection, silent 30–60s SABR video-freeze recovery, rotatable TV User-Agent pool (including PS4 12.00 fallback), Fidelity Mode (dwell prefetch + thumbnail-over-spinner), QWERTY on-screen and hardware keyboard support, Continue Watching shelf, keyless original titles and original audio, and auto-translated captions HTTP 429 proxy fallback (65+ languages).

## Features

### Ad-Free & Clutter-Free
- **Clean ad blocking** — Removes video ads, home banners, promo shelves, paid-promotion popups, shopping QR codes, and end-screen cards before they render, while keeping watch history and resume positions intact.
- **SponsorBlock & DeArrow** — Skip or mute sponsors, intros, outros, self-promotions, interaction reminders, previews, filler, non-music sections, exclusive access, and community chapters—plus colored timeline markers, full-sponsor badges, and on-TV voting/submission. DeArrow replaces clickbait titles and thumbnails with community picks.
- **Less noise** — Hide Shorts, Live/Gaming rows, Library tabs, "Most Relevant" shelves, channel rows, the YouTube Music row, the "Ask" AI button, AI-disclosed videos, view counts, members-only videos, paid videos, free films with ads, 4K/8K and auto-dubbed badges, update reminders, and "Are you still watching?" prompts.

### Playback, Video Quality & Subtitles
- **Quality, codec & Dolby 5.1 control** — Pre-stream resolution lock with optional 30fps cap, codec preference (VP9, AV1, or H.264), Dolby 5.1 AC-3/EC-3 passthrough prioritization (plus optional `vb=1` Voice Boost blocking), and experimental 1440p/4K playback on 1080p TVs.
- **Original language & captions** — Always play a video's original audio track and keep untranslated titles (keyless or via YouTube Data API), auto-enable subtitles in your preferred language, pin your language in the translate menu, and fall back through the proxy on HTTP 429 for 65+ auto-translated caption languages.
- **Player controls & recovery** — Cinema Zoom (zoom/stretch for ultrawide movies), chapter strip and chapter jump, Video Loop (1× or ∞), Start From 0:00, Go Home on video end, stop at the end of a playlist, fine-grained speed steps, frame-rate matching, remaining-time display, Return YouTube Dislike, exact upload dates, 6-hour long-session stream refresh, and silent SABR freeze recovery.
- **Live streams & smart pause** — Live-edge indicator with one-click jump back to live, compact live chat, options to hide SuperChats or polls, auto-pause on switch, auto-resume on menu close, and Picture-in-Picture / Previous & Next buttons.
- **Hide player buttons** — Pick which of YouTube's buttons under the player to hide: Join, Subscribe, Like & Dislike, Save, Comments, Description, Previous, Next.

### Browsing & Discovery
- **Continue Watching & Watched Videos** — Dedicated Continue Watching shelf on Home, plus leave, dim, or hide watched videos past your chosen percentage—with an optional separate **Watched / Rewatch** row.
- **Channels left out of Subscriptions** — Pick subscribed channels under **Settings → Home & Browsing → Hide Elements → Subscriptions**; their videos disappear from the Subscriptions page and stay visible everywhere else. Channels are matched by name.
- **Hide a channel** — "Hide This Channel" in a video's long-press menu removes its videos from every page you open; **Settings → Home & Browsing → Hide Elements → Hidden channels** lists them, and selecting one shows it again. Channels are matched by name.
- **Snappier browsing** — Fidelity Mode with focus dwell prefetch and thumbnail-over-spinner cover, sharper thumbnails, customizable hover previews (toggle, length, quality, and preview sound), and long-press menu to queue videos up next.
- **Tidy navigation & search** — Sort Subscriptions A–Z, sort the sidebar, pin channels to it, hide sidebar sections, channels or the account entry, hide the Watch Later and Liked Videos playlists, pick a startup page, refresh Home with one press, and type faster with the optional QWERTY on-screen keyboard or a hardware keyboard.

### Remote, Comfort & OLED
- **OLED Audio Mode & Sleep Timer** — Pure-black screen-off mode (or LG hardware OLED panel off) with a drifting clock and optional bandwidth-saving quality drop, plus a Sleep Timer from 10 minutes to 24 hours (or until the video ends) that then asks whether to keep watching or leave YouTube, or exits the app by itself.
- **Custom remote shortcuts** — Map Color keys, Info, and Channel Up/Down to your favorite actions, use **0–9 number keys** to jump to 0%–90% or trigger quick shortcuts, and enable One-Press remote mode to control playback without waking the OSD first.
- **Look & comfort** — Dark-Room Mode (dimmed thumbnails), built-in color presets or custom backgrounds/text colors, shrunk side panel, idle screen dimming, and an on-screen clock (always on or only when paused).
- **Simple & Advanced Settings** — Keep everyday toggles tidy in Simple mode, or switch to Advanced mode for full access to all **225 settings**.

### Phone Sync, Sharing, Casting & Profiles
- **Phone Web Config & Clean Share QR** — Manage settings, search, or send links from `http://<tv-ip>:8090`, and pop up a scannable QR code (with tracking parameters stripped) to open the current video on your phone.
- **DIAL & FCast v4 Casting** — Standard YouTube DIAL casting alongside opt-in open LAN casting via FCast v4 (`46899`), plus configurable "Who's Watching" profile picker behavior (on launch, on exit, or auto-selected when casting).

### Platform-Native Extras
- **Samsung TV (Tizen)** — Smart Hub Continue Watching & Recommended preview tiles, screen-wake lock during playback, Tizen 9/10 LAN IP binding with per-session secret token, broken-clock ("1970" cert) protection, automatic tuning for older Tizen 4/5 TVs, optional SDB/CDP direct injection, and self-updates with automatic rollback.
- **LG TV (webOS Homebrew)** — No-Reload Playback Speed (MSE retiming), LG hardware OLED screen-off via Luna, LG Re:New OS-upgrade detection, Magic Remote scroll wheel (seek/volume) and pointer auto-hide, middle-click Video Details, native LG toasts, and phone Web Config via the bundled companion service.
- **Android TV / Google TV** — Home Screen Channels & Watch Next integration, Voice Search, Ambilight capture mode (Philips Hue Sync / Hyperion), VP9 red-tint decoder fix, background audio, system Picture-in-Picture, native frame-rate matching, remote media controls, FCast v4 receiver, and automatic bundle updates.

### Built to Stay Fast & Reliable
- **Fast startup & memory guards** — Heavy optional modules load on demand and warm up quietly in the background; Session Memory Guard, Performance Modes (`medium`, `balanced`, `ultra`), and Low-Memory Mode keep older TVs responsive.
- **Network resilience** — Built-in DNS-over-HTTPS (DoH) fallback, optional legacy TLS proxy, clean network state machine, and SSAI/SABR recovery.
- **Automatic Safe Mode & Diagnostics** — Recovers automatically from crash loops without losing Settings access, with live telemetry at `/axotube/diagnostics`.

## Install

Grab the installer for your TV from [GitHub Releases](https://github.com/TizenDroid/axotube/releases/latest) and follow its guide:

| Platform | File | Recommended method | Full guide |
| --- | --- | --- | --- |
| **Samsung TV (Tizen 4+)** | `AxoTube-<version>.wgt` | [Apps2Samsung](https://apps2samsung.com/) (also supports Tizen Studio CLI & TizenBrew) | [docs/samsung.md](docs/samsung.md) |
| **LG TV (webOS Homebrew)** | `AxoTube-webOS-<version>.ipk` | [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop) (also supports Homebrew Channel & `ares-install`) | [docs/lgtv.md](docs/lgtv.md) |
| **Android TV / Google TV** *(experimental)* | `AxoTube-Android-<version>.apk` | Sideload via Downloader / Send Files to TV (also supports `adb install`) | [docs/android.md](docs/android.md) |

All three installers—along with `org.axotube.tv.manifest.json`, the bundle package, and `SHA256SUMS.txt`—are built and verified automatically by the [CI workflow](https://github.com/TizenDroid/axotube/actions/workflows/ci.yml) on every push to `main` and published by the [Release workflow](.github/workflows/release.yml) on every `v*` tag.

## Settings

Open YouTube's **Settings** menu and choose **AxoTube Settings**, or press the settings button on your remote. You can also manage all 225 settings from your phone or browser at `http://<tv-ip>:8090` after scanning the pairing QR code.

## How it works

- **Samsung Tizen (`.wgt`) & Android TV (`.apk`):** A lightweight local background service loads YouTube TV with AxoTube's enhancements and runs the phone-sync page, casting receivers (DIAL + opt-in FCast v4), and automatic updates. On Samsung TVs with Developer Mode enabled, an optional direct-injection mode is also available ([docs/sdb-injection.md](docs/sdb-injection.md)).
- **LG webOS (`.ipk`):** Injects directly into YouTube TV using webOS's built-in user script support, paired with a small local companion service for phone configuration, QR sharing, and diagnostics.
- **Broad TV compatibility:** AxoTube ships separate builds for older TV browsers (like Tizen 4 and webOS 3) and newer ones, picking the right version automatically so older TVs stay compatible while newer TVs stay lean.

## Build from source

Requires Node.js 18+ (CI uses Node 24) and Python 3 (for unsigned `.wgt` and `.ipk` packaging). Signing a Samsung `.wgt` locally also needs Tizen Studio with a signing profile named `axotube`.

```sh
npm ci
npm run build                    # Full parallel production build (strict ES5 + ES2020)
npm run build:dev                # Fast dev build (SWC strict ES5, unminified, debug logs, inline sourcemaps)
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
| `docs/` | Platform install guides (`samsung.md`, `lgtv.md`, `android.md`), Tizen compatibility matrix (`tizen-compatibility.md`), and technical docs |
| `settings-manifest.json` | Single source of truth for all 225 settings (assembled from `settings/*.json`), menu structure, and migrations |
| `shared/` | Shared settings validation and host protocol definitions |
| `tests/` | Automated regression test suite |

## Limitations

- SponsorBlock, DeArrow, and Return YouTube Dislike rely on their public community services—if any of them is temporarily down, videos still play normally without them.
- Experimental 1440p/4K playback on a 1080p TV can stutter if your TV's video decoder can't keep up.
- Android TV is still experimental; codec and DRM support varies by device.

## Contributing

Pull requests are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for PR guidelines and version conventions, or [AGENTS.md](AGENTS.md) for the full architecture and compatibility invariants.

## Credits

- **Aayu5h** — creator and maintainer of AxoTube.
- **KrX3D** — Samsung Tizen testing, bug fixes, and feature contributions ([TizenTube fork](https://github.com/KrX3D/TizenTube), [TizenAppManager](https://github.com/KrX3D/TizenAppManager)).
- **Peter Amir** — testing and feedback ([fork](https://github.com/peteramir/TizenTubeVancedIcon_-Pause-Play-ButtonsWorkOnTizen-4.0)).
- **Ticklect** — fixes and feature contributions.
- **Reis Can (reisxd)** — creator of TizenTube, which AxoTube originally grew out of.

Inspired by and referencing [youtube-webos](https://github.com/NicholasBly/youtube-webos), [VacuumTube](https://github.com/shy1132/VacuumTube), and [SmartTube](https://github.com/yuliskov/SmartTube).

## License

GPL-3.0-only. See [LICENSE](LICENSE).
