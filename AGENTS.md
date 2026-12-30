# AxoTube — Agent & Maintainer Guide

AxoTube is a YouTube TV client mod targeting Samsung Tizen (primary), with secondary support for LG webOS and Android TV.

## Quick Commands

Install everything once from the repo root (unified npm workspace covering `mods/` and `service/`):

```bash
npm ci
```

Build & verify:

```bash
npm run build              # Production build (SWC strict ES5 + esbuild ES2020 + 17 chunks + services)
npm run build:dev          # Dev build (same SWC ES5 compiler as prod, unminified + inline sourcemaps)
npm run build:standalone   # Stage Tizen standalone WGT files (standalone/userscript + standalone/service/dist)
npm run sync:version       # Sync version from package.json into manifests and regenerate service/webConfigPage.js
```

4-tier test & verification commands:

```bash
# Tier 1 — Fast lint (CI, ~1.5s): version sync, i18n key check, TV ES5/Node 4 invariants
npm run test:lint

# Tier 2 — Automated tests (CI): unit tests, built-output Chrome 47 checks, real Node 4.4.4 checks
npm run test:unit
npm run test:output
npm run check:node4-smoke
npm run check:node4-routes

# Tier 3 — Local Playwright TV-UA browser tests (not run in CI)
npm run test:playwright

# Tier 4 — Local physical TV LAN smoke test (not run in CI)
npm run test:tv -- --tv <TV_IP>

# Run JavaScript in the YouTube page on a TV (needs Developer access, see docs/architecture.md)
node scripts/tv-eval.cjs --tv <TV_IP> 'document.title'
```

Optional Android parity check (not run in default lint):

```bash
npm run lint:android
```

## Architecture & Single Sources of Truth

- **`package.json`**: Root version (`1.94.0`) and npm workspaces (`["mods", "service"]`). Run `npm run sync:version` after bumping the version (it runs `scripts/build-web-pages.cjs` automatically; if running `scripts/sync-version.cjs` directly, always follow with `node scripts/build-web-pages.cjs` so `service/webConfigPage.js` does not embed a stale version and break Release).
- **`shared/chunks.json`**: Single source of truth for the 17 on-demand browser chunks (`settings`, `watch`, `watch-playback`, `watch-extras`, `modals`, `audio-mode`, `live-chat`, `subtitles`, `gif-comments`, `no-translation`, `tv-enhancements`, `browse-extras`, `platform-webos`, `platform-android`, `idle-services`, `browse-ui`, `browse-feeds`). Build, packaging, lint, and jsDelivr purge scripts all read this file.
- **`scripts/lib/runtime-bridge-plugin.mjs`**: Automatically generates chunk bridge proxies from `mods/core/runtimeBridge.js` and `mods/core/runtimeState.js` via Acorn AST, and blocks cross-chunk stateful feature imports at build time. To expose a new shared helper to lazy chunks, add it to `mods/core/runtimeBridge.js`.
- **`settings/*.json` -> `settings-manifest.json`**: Modular per-section source files (`settings/meta.json` + 8 section files covering all 219 settings, `schemaVersion: 3`). Labels in `settings/*.json` must be `<= 24` chars (enforced by `npm run test:lint`). Edit `settings/<section>.json` and run `npm run build` (which runs `scripts/assemble-settings.cjs` + `scripts/build-web-pages.cjs`) to regenerate `settings-manifest.json`, `config-schema.json`, `service/web/config-ui.json`, `service/web/config.js`, and `mods/ui/settings/manifestSettings.generated.js`.
- **`mods/translations/`**: Multi-locale i18n registry (`t.js`) currently shipping `resources/en.json` (386 keys). `npm run check:i18n` validates `en.json` and automatically enforces key and `{{placeholder}}` parity for any future locale file (e.g. `de.json`).

## Hard Runtime Constraints

1. **Legacy TV browser compatibility (Tizen 2.4–4.0 / Chromium 38–47)**: All legacy bundles (`dist/userScript.legacy.js`, `dist/early.js`, `dist/chunks/*.js`) must parse as strict ES5 (`acorn` `ecmaVersion: 5`) and run without `Proxy`, `Reflect`, or modern Web APIs not polyfilled by `mods/early.js`. `dist/early.js` also has a hard **96 KiB** size budget enforced by `npm run test:lint`.
2. **TV background service runtime (Node 4.4.4)**: Everything under `service/` and `standalone/service/` runs on Tizen's embedded Node 4.4.4 using zero-dependency Node `http`/`https` modules (`service/httpRouter.js`, `service/httpClient.js`, `service/cdp/websocket.js`). Keep service code strict ES5 (verify single files quickly with `npm run check:es5 -- service/file.js`).
3. **Tizen-first workflow**: Tizen is the primary, gating platform in CI and releases. Android and webOS build steps are non-blocking; in `release.yml`, if Android or webOS fails, the previous release's `.apk` or `.ipk` is carried forward automatically.
4. **`dist/` is gitignored**: Do not commit built `dist/` files. CI builds fresh `dist/` on every run for tests, Release installers (`.wgt`/`.ipk`/`.apk`), and npm publishing.
5. **Always keep docs up to date**: Whenever you add, rename, or change features, chunks, settings, build/test commands, or platform behavior, update the relevant documentation (`README.md`, `CHANGELOG.md`, `AGENTS.md`, `docs/*.md`) in the same change so docs never go stale.

## Known Gotchas & Local Dev Tips

- **Build before lint on a fresh checkout**: `npm run test:lint` validates built bundles (`dist/`, `standalone/`, `webos/dist-service/`). Run `npm run build && npm run build:standalone && npm run build:webos` first if those directories are missing.
- **Proxy serves `standalone/userscript/`, not `dist/`**: `service/proxy.js` serves bundles from `standalone/userscript/` — always run `npm run build:standalone` before testing or benchmarking through the proxy.
- **Fast single-file ES5 check**: Run `npm run check:es5 -- <path>` to validate strict ES5 syntax on a service or legacy file without running the full build + lint suite.
- **Windows dev gotchas**:
  - A running `:8081` daemon (e.g., `login-session.cjs`) conflicts with `proxy-core.test.cjs` and `node4-*` scripts.
  - Missing `python3` on Windows causes 2 expected packaging/Python test failures.
  - `check:node4-smoke` / `check:node4-routes` fail on Windows (`spawnSync npm ENOENT` / Linux-only `node-linux-x64` binary).
  - Git worktrees may need `NODE_PATH` pointed at the main checkout's `node_modules`.
  - In `pwsh`, write `.cjs` helper scripts instead of quote-escaped `node -e` one-liners.
- **Benchmarking**: Pin an identical `videoId`, compare against truly raw YouTube (bypassing the proxy), and note that `ytcfg.get('LOGGED_IN')` is `false` on the "Who's watching?" profile-picker screen.
- **`qrcode-npm` requires explicit `typeNumber` (1–10)**: Unlike newer QR libraries, `qrcode-npm` rejects `typeNumber = 0` (auto-fit). Pick a version/error-correction pair that fits the payload or step up through candidates in a `try/catch` (see `service/diagnostics.js`).
- **Do not `.unref()` per-request deadline timers**: Calling `.unref()` on per-request timeout/deadline timers in `service/proxy.js` or `service/httpClient.js` can allow short-lived CLI/test scripts to exit before an in-flight request completes; keep `.unref()` strictly on background periodic/watchdog intervals.
- **Android Java tests without Gradle**: `tests/unit/android-control.test.cjs` requires a host JDK (`javac`/`java`) and skips when absent. To compile/run `ControlServerTest.java` standalone with a JDK installed, run `node --test tests/unit/android-control.test.cjs`. Note that `ControlServer.java`'s `dialRunning` flag tracks `POST /apps/YouTube` launch state (distinct from `service/dialServer.js` SSDP server lifecycle).

## Scoped Guides

- Browser & TV UI code: see `mods/AGENTS.md`
- Background service & local proxy: see `service/AGENTS.md`
- Deep architecture, build & Tizen compatibility details: see `docs/architecture.md`, `docs/build-system.md`, and `docs/tizen-compatibility.md`
