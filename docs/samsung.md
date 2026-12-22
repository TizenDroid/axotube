# Installing AxoTube on Samsung TVs (Tizen)

AxoTube supports **Tizen 3 and later** (2017+ Samsung TVs, including low-memory models).

## 1. Apps2Samsung (Recommended)

[Apps2Samsung](https://apps2samsung.com/) is a free, open-source installer for Windows, macOS, Linux, Android, and iOS. It discovers your TV, handles the Samsung signing certificate, and installs the `.wgt` without needing Tizen Studio or the command line.

1. Download `AxoTube-<version>.wgt` from the [latest release](https://github.com/TizenDroid/axotube/releases/latest).
2. On your TV, open **Apps**, type `12345` on the remote to open Developer Mode, enable it, and set **Host PC IP** to the IP address of the computer or phone running Apps2Samsung. Restart the TV if prompted.
3. Install Apps2Samsung from [apps2samsung.com](https://apps2samsung.com/) or its [GitHub releases](https://github.com/Apps2Samsung/Apps2Samsung/releases) on the same Wi-Fi/LAN as your TV.
4. Open Apps2Samsung, let it scan, and select your TV.
5. Choose **Custom WGT**, select `AxoTube-<version>.wgt`, and install. The first install asks you to sign in to a Samsung account to generate a certificate; future updates reuse it.
6. Open **AxoTube** from the TV's Apps screen.

> [!TIP]
> The first launch shows a dark `#0F0F0F` splash while starting the local service (diagnostic status appears if startup takes more than 4 seconds). If it stays stuck for more than a minute, close and reopen the app.
>
> **Filename tip:** Make sure the downloaded `.wgt` filename has **no spaces** (for example, rename `AxoTube (1).wgt` to `AxoTube.wgt`)—Samsung's `sdbd` installer (`0 vd_appinstall`) fails on filenames with spaces.

## 2. TizenAppManager

[TizenAppManager](https://github.com/KrX3D/TizenAppManager) (by KrX3D, a fork of TizenBrew Installer) can sign and install `AxoTube-<version>.wgt` directly on the TV without needing Tizen Studio on a PC.

1. Download `AxoTube-<version>.wgt` from the [latest release](https://github.com/TizenDroid/axotube/releases/latest).
2. Enable Developer Mode on the TV (**Apps** → `12345` → set **Host PC IP** to your PC).
3. Install `AxoTube-<version>.wgt` through TizenAppManager and launch **AxoTube** from the TV's Apps screen.

## 3. Tizen Studio CLI

If you already have Tizen Studio and a Samsung signing profile set up:

1. Download `AxoTube-<version>.wgt` from the [latest release](https://github.com/TizenDroid/axotube/releases/latest).
2. Enable Developer Mode on the TV (**Apps** → `12345` → set **Host PC IP** to your PC).
3. Release `.wgt` files are unsigned, so sign the package with your Tizen Studio certificate profile (or build & sign from source with `npm run package:wgt`).
4. Install over the network:

   ```sh
   tizen install -n AxoTube-<version>.wgt -t <tv-name>
   ```

5. Launch **AxoTube** from the TV's Apps screen.

## 4. TizenBrew

If you already use TizenBrew on your Samsung TV:

1. Open the TizenBrew module manager.
2. Add `axotube` as an npm module.

Note that the standalone `.wgt` is the recommended setup—it includes the modular local proxy (`127.0.0.1:8081`), phone sync/pairing page (`http://<tv-ip>:8090`), DIAL and opt-in FCast v4 casting, Smart Hub Preview integration, optional SDB/CDP direct injection, and automatic self-updates with rollback protection for both the page scripts and the background service.

## Tizen Reliability & Casting Extras

- **Tizen 9/10 LAN IP binding:** On newer Tizen 9/10 firmware where strict loopback restrictions apply, the standalone service binds to the TV's LAN IP and authenticates local requests with a per-session secret token so proxy and control traffic stay isolated to your session.
- **Faster cold-boot & broken-clock ("1970" cert) protection:** If a TV boots with a reset system clock (such as `1970-01-01` after a power loss) before NTP sync completes, AxoTube detects the skew so TLS certificate validation and startup checks don't stall or fail—and surfaces clock telemetry on `/axotube/diagnostics`.
- **Silent 30–60s SABR video-freeze recovery:** Built-in stall detection (`enableAutoUnstall` and `sabrFallbackMode`) recovers silently when YouTube's SABR stream freezes mid-video after 30–60 seconds on Tizen decoders, without kicking you back to the home screen.
- **Opt-in FCast v4 casting (port `46899`):** Enable `enableFcastReceiver` in **AxoTube Settings → Profiles & Casting** to accept open LAN casts from Grayjay, Linux/Windows/macOS, and GrapheneOS over TCP port `46899` (with optional LAN-only media playback via `fcastLanOnlyMedia`). Zero background overhead when disabled.

## Direct SDB/CDP Injection (Optional)

By default, the standalone `.wgt` serves YouTube TV through the local proxy on `127.0.0.1:8081`. If you enable **Debugger / Direct Injection** on the phone config page (`http://<tv-ip>:8090`) and set your TV's Developer Mode **Host PC IP** to `127.0.0.1`, AxoTube launches YouTube TV directly at `https://www.youtube.com/tv` over the TV's binary SDB daemon (port `26101`) and injects the UA-matched bundle (`userScript.modern.js` on Chromium 88+ or `userScript.legacy.js` on older Tizen models) via Chrome DevTools Protocol:

- Automatically handles Tizen 3–9 `sdbd` flow control, Chromium 47–56 `Page.addScriptToEvaluateOnLoad` fallback, and idempotent post-navigation re-injection.
- If Developer Mode is off, the IP mismatches, or Tizen 7+ requires RSA authentication (`SDB_AUTH_REQUIRED`), AxoTube automatically falls back to the localhost proxy and records the exact failure class on the diagnostics page.
- See [docs/sdb-injection.md](sdb-injection.md) for the full technical design and troubleshooting details.

## Crash-Loop Safe Mode & Diagnostics

- **Red key diagnostics:** Press the **Red** button on your Samsung remote to open `/axotube/diagnostics` (also accessible from your phone at `http://<tv-ip>:8090/api/diagnostics` or via QR export), showing service/bundle versions, broken-clock and SDB/CDP injection telemetry, third-party API latency, per-feature boot timings, and watchdog status.
- **Automatic rollback & Safe Mode:** `service/loader.js` automatically rolls back any service update that crashes or fails its `127.0.0.1:8081` health check, while the client-side boot watchdog (`mods/ui/bootLoader.js`) enters **Crash-Loop Safe Mode** after repeated startup failures so settings and diagnostics remain accessible for recovery.

## Samsung Smart Hub Preview Suggestions

When installed via the standalone `.wgt`, AxoTube integrates with the Samsung Smart Hub preview bar (`http://samsung.com/tv/metadata/use.preview` and `previewsupport` in `standalone/config.xml`):

- **Continue Watching & Recommended tiles** — As you browse or play videos, `mods/platforms/tizen/smartHubPreview.js` collects ad-free, non-Shorts video suggestions via the single-pass `responsePipeline.js` visitor and publishes them through `webapis.preview.setPreviewData` (respecting Samsung's 10-minute throttle) as well as the local control server (`POST /axotube/preview`, served at `GET /axotube/preview.json`).
- **Direct deep-link playback** — Selecting any preview tile on the Samsung Smart Hub launches or resumes AxoTube directly into that video via Tizen `appcontrol` payloads or `webapis.preview.setActionDataEventListener`.
- **Settings toggle** — Can be turned on or off anytime under **AxoTube Settings** (`enableTizenSmartHubPreview`).

## Signing Certificate Expiry (2027-01-01)

Samsung's legacy Tizen Developer CA certificate (`tizen-developer-ca.cer`) expires on **2027-01-01**. If you sign `.wgt` packages with an older Tizen Studio or Apps2Samsung certificate profile and run into signature or expiration errors, re-export your distributor certificate (`tizen-distributor-signer-new.p12`) in Apps2Samsung or Tizen Studio Certificate Manager to extend signing validity through **2032**.

## App ID & Port Coexistence

AxoTube installs side-by-side with stock YouTube and other TV apps using its own App ID and dedicated local ports:

| Resource | Value | Notes |
| --- | --- | --- |
| **App ID** | `axotubeapp.AxoTubeStandalone` | Does not overwrite stock YouTube. |
| **Local proxy** | `127.0.0.1:8081` (or LAN IP on Tizen 9/10) | Only collides if TizenBrew runs concurrently on port `8081`. Port `8080` is intentionally unused. |
| **Control / Phone Web Config / DIAL** | `:8090` | Phone settings UI (`http://<tv-ip>:8090`), diagnostics, and DIAL casting. |
| **FCast v4 receiver** | `:46899` | Opt-in (`enableFcastReceiver`); unbound when disabled. |
| **SDB daemon (optional)** | `:26101` | Used only when optional SDB/CDP direct injection is enabled. |

For the full Tizen 3.0–10.0 Chromium/hardware matrix, `config.xml` constraints, and symptom-by-symptom troubleshooting, see [docs/tizen-compatibility.md](tizen-compatibility.md).
