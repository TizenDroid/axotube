# Samsung Tizen Compatibility Matrix & Troubleshooting

AxoTube supports **Tizen 3.0 through 10.0** (2017–2026+ Samsung TVs). Because Samsung ships different Chromium engines, Node runtimes, and loopback/service policies across Tizen generations, this reference documents the generation cliffs, `standalone/config.xml` invariants enforced in CI, and known failure modes.

## Tizen 3.0–10.0 Generation Cliff Matrix

| Tizen | Model Year | Chromium | Bundle Tier | Key Runtime & Platform Notes |
| --- | --- | --- | --- | --- |
| **3.0** | 2017 | M47 | `legacy` (ES5) | Strict ES5 required; no `Proxy`/`Reflect`; CDP uses `Page.addScriptToEvaluateOnLoad` fallback. |
| **4.0** | 2018 | M56 | `legacy` (ES5) | Strict ES5 required; low-RAM models trigger automatic tuning (`powerAndTuning.js`). |
| **5.0** | 2019 | M63 | `legacy` (ES5) | Strict 4–5 `<video>` decoder pool limit; Home-button `<video>` freeze on resume; embedded Node 4.4.x parse-time stall on huge bundles; `use.game.mode="true"` causes `networkState=0`. |
| **5.5** | 2020 | M69 | `legacy` (ES5) | Last pre-M88 generation served `userScript.legacy.js`. |
| **6.0** | 2021 | M76 | `legacy` (ES5) | Served `userScript.legacy.js` (below the Chromium 88 `modern` cutoff). |
| **6.5** | 2022 | M85 | `legacy` (ES5) | Served `userScript.legacy.js` (below the Chromium 88 `modern` cutoff). |
| **7.0** | 2023 | M94 | `modern` (ES2020) | First generation served `userScript.modern.js` (`>= M88`); `sdbd` enforces RSA `A_AUTH` on port `26101` (blocks unauthenticated direct SDB/CDP injection, falling back to proxy). |
| **8.0** | 2024 | M108 | `modern` (ES2020) | Same `modern` bundle and `sdbd` RSA auth behavior as Tizen 7.0. |
| **9.0** | 2025 | M120 | `modern` (ES2020) | Per-app loopback isolation requires binding the standalone service to the TV's LAN IP with a per-session secret token; `wrt:service` uses `new Service(id).start()`; `use.game.mode="true"` causes 4K bottom-half frame corruption. |
| **10.0** | 2026 | M130 | `modern` (ES2020) | Retains Tizen 9.0 LAN IP isolation; some 2026 models (e.g., S90H/QN80H) report `web.service=false` and can hang on `closeBigApps()`. |

## `standalone/config.xml` Landmines & CI Invariants

`scripts/audit-wgt.cjs` and `scripts/lint-invariants.mjs` enforce these rules on `standalone/config.xml` in CI:

- **Never add `http://samsung.com/tv/metadata/use.game.mode` with `value="true"`**: Causes `networkState=0` playback stalls on Tizen 5.0 and 4K bottom-half corruption on Tizen 9.0.
- **Never put `--` inside XML comments**: Samsung's TV archive parser rejects `--` inside comments with `Load archive info fail` during `.wgt` installation.
- **Keep `<feature>` unprefixed**: Standard W3C `<feature name="...">` elements (such as `screen.size.all` and `web.service`) must **not** use the `<tizen:feature>` prefix.
- **Plain-text `<tizen:allow-navigation>`**: List allowed hosts separated by spaces (no XML child tags or wildcards that break Tizen's parser).
- **`background-support="enable"` is required**: Despite some Samsung FAQ notes advising against it, the standalone background Node service and Smart Hub preview service require `background-support="enable"` in `<tizen:setting>`.
- **Certificate privilege tiers (`drmplay` vs. `drminfo`)**: Keep all `<tizen:privilege>` entries within the **Public** certificate tier (for example, `drmplay` is Public, whereas `drminfo` requires a **Partner** certificate and causes sideload install failures on consumer Samsung accounts).

## Compact Troubleshooting Index

| Symptom | Likely Cause | Fix / Mitigation |
| --- | --- | --- |
| **`.wgt` install fails with `0 vd_appinstall`** | The `.wgt` filename contains spaces (e.g., `AxoTube (1).wgt` from a duplicate download). | Rename the file to remove spaces (e.g., `AxoTube.wgt`) and reinstall. |
| **Stuck on `#0F0F0F` splash screen** | Background service (`StandaloneService`) took too long to bind `:8081` or hit a startup exception. | Wait >4s for the inline diagnostic status overlay, or close and reopen the app; `service/loader.js` rolls back faulty updates automatically. |
| **AdBlock stops working after reopening the app** | Stale/warm webview resumed without re-attaching the `JSON.parse` response pipeline or service proxy state. | Force-close and relaunch AxoTube; verify `window.__AXOTUBE_PIPELINE_METRICS__` on `/axotube/diagnostics` (Red key). |
| **Video freezes after pressing Home and returning** | Tizen 5.0 suspends the `<video>` hardware decoder pipeline when backgrounded. | Pause/seek or reopen the video; AxoTube's session/visibility recovery re-initializes the stream on resume. |
| **TLS / HTTPS errors after power outage** | TV system clock reset to `1970-01-01` before NTP sync completed. | Wait for TV clock sync or check clock skew telemetry on `/axotube/diagnostics`; AxoTube's broken-clock guard (`certGuard.cjs`) bypasses premature cert failures. |
| **Video freezes 30–60s into playback (HTTP 200)** | YouTube SABR stream stall on Tizen media decoders. | Keep **Auto-Unstall** (`enableAutoUnstall`) and `sabrFallbackMode` enabled in AxoTube Settings for silent recovery. |
| **Playback stops around ~45s (`ATTESTATION_REQUIRED` / UMP part 58)** | YouTube playback attestation challenge on outdated client/UA profile. | Switch or rotate the TV User-Agent profile in AxoTube Settings (e.g., PS4 `12.00` fallback) and update to the latest AxoTube release. |
| **Ghost audio continues after backing out of a video** | Detached `<video>` element retained audio focus during fast navigation. | Press Back once more or open another video; `PlayerController` tears down orphaned `<video>` listeners on `videoChange`. |
| **Back key trapped in an overlay or focus lost** | YouTube Leanback overlay closed asynchronously without restoring D-pad focus. | Press **Back** again or **Left**; `ytSelectors.js` (`hasOpenOverlayInDom`) tracks closing overlays to prevent stuck key capture. |
