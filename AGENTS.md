# AxoTube — Agent & Developer Guide

This file documents the repository layout, runtime constraints, lint invariants, and release conventions for coding agents and contributors working on AxoTube.

## 1. Repository Map

| Path | Purpose | Runtime Target |
| --- | --- | --- |
| `mods/` | YouTube TV client enhancements (adblock, SponsorBlock, DeArrow, playback, UI) | Chromium 47+ (legacy ES5) & Chromium 88+ (modern ES2020) |
| `mods/core/` | Boot/feature lifecycle (`featureRegistry.js`, `chunkLoader.js`, `runtimeState.js`) | Browser |
| `mods/shared/` | Shared utilities (`scheduler.js`, `eventBus.js`, `ytSelectors.js`, `responsePipeline.js`) | Browser |
| `mods/platforms/` | Platform-isolated hooks (`tizen/`, `webos/`, `android/`) | Per-platform |
| `service/` | Background Node service for Samsung Tizen (proxy, auth, SDB/CDP, DIAL, FCast, OTA updater) | **Strict Node 4.4.3 ES5** |
| `standalone/` | Samsung Tizen `.wgt` wrapper (`config.xml`, `index.html`, service entry) | Tizen 3–10 Web Engine |
| `webos/` | LG webOS Homebrew app + companion service | webOS 3–26+ |
| `android/` | Android TV Kotlin/Java wrapper (`ControlServer.java`, `LocalProxy.java`) | Android TV |
| `settings-manifest.json` | Single source of truth for all settings, defaults, UI metadata, and migrations | Build-time input |
| `scripts/` | Build (`build.mjs`, `build-standalone.js`), version sync (`sync-version.cjs`), lint (`lint-invariants.mjs`) | Node 18+ (dev/CI) |
| `tests/` | Node `node:test` regression suite (`*.test.cjs`) | Node 18+ (dev/CI) |

**Platform isolation:** Everything is modular. If you are working on Samsung/Tizen features, you only need to touch `mods/`, `service/`, `standalone/`, and `settings-manifest.json` — you do not need to modify `android/` or `webos/` unless you add a shared `/api/*` route or CORS allowlist host (see Android parity below).

## 2. Hard Runtime & Lint Invariants

Run `npm run lint` (`node scripts/lint-invariants.mjs`, 78 checks) before opening a PR. CI blocks merges on any failure.

- **Strict Node 4.4.3 ES5 in `service/`:**
  - Use `var` and `function (...) {}` only. No `const`, `let`, arrow functions, template literals, classes, destructuring, spread/rest, or `async`/`await`.
- **Chromium 47+ / Tizen 3–5 safety in `mods/` & `standalone/index.html`:**
  - `mods/` ESM modules are compiled to strict ES5 for `userScript.legacy.js`, while `standalone/index.html` is shipped verbatim and must be strict ES5.
  - Avoid modern CSS unsupported on Chromium 47/56/63: no `inset`, `gap` (flexbox/grid), `clamp()`, `backdrop-filter`, or `:has()`.
  - Route periodic timers through `mods/shared/scheduler.js` (`scheduleInterval`) and route-change listeners through `mods/shared/eventBus.js` (`subscribeRoute`) instead of raw `setInterval` or `window.addEventListener("hashchange", ...)`.
- **Settings are manifest-driven:**
  - Never hand-edit `config-schema.json`, `service/web/config-ui.json`, or `mods/ui/settings/manifestSettings.generated.js`.
  - Add or edit settings in `settings-manifest.json`, then run `npm run build` (which regenerates all derived files).
- **Feature registration:**
  - Register new client features in `mods/core/featureRegistry.js` with proper `enabledWhen` / `requiresCapability` / `platforms` metadata so platform tree-shaking and hot-init work automatically.
- **Cross-platform parity checks:**
  - `scripts/lint-invariants.mjs` checks that shared `/api/*` endpoints and CORS proxy allowlist hosts stay aligned between `service/` and `android/app/src/main/java/org/axotube/tv/` (`ControlServer.java` and `LocalProxy.java`). If CI flags a parity mismatch on a new route or host, either mirror it there or ask a maintainer in the PR.
- **Bundle size budgets:**
  - `scripts/lint-invariants.mjs` enforces bundle size ceilings on `dist/userScript.legacy.js` and `dist/userScript.modern.js`. Heavy UI/modals belong in lazy chunks under `mods/chunks/`.

## 3. Version Naming Conventions

AxoTube uses **Semantic Versioning** (`MAJOR.MINOR.PATCH`) with `v`-prefixed release tags (`v1.86.1`):

- **Patch (`1.86.x`):** Bug fixes, TV firmware/hardware workarounds, test or doc updates.
- **Minor (`1.x.0`):** New user-facing features, platform reliability overhauls, or breaking internal service/cache changes.
- **Major (`x.0.0`):** Reserved for major architectural rewrites.

**Rules for contributors & agents:**
- Do **not** bump version numbers in feature/fix PRs unless explicitly asked — maintainers bump the version at release time.
- When cutting a release, update `"version"` in `package.json` and run `node scripts/sync-version.cjs` to sync all manifests (`standalone/config.xml`, `standalone/service/package.json`, `webos/appinfo.json`, `webos/service/package.json`, `mods/package-lock.json`), verified by `npm run check:version`.
- **Always write release notes in `CHANGELOG.md` before tagging:** Add a `## vX.Y.Z` section at the top of `CHANGELOG.md` with clear, user-facing bullet points for every release. Keep the heading format `## vX.Y.Z` exact.
- Pushing a `v*` annotated tag (e.g., `git tag -a v1.86.4 -m "Release v1.86.4" && git push origin v1.86.4`) triggers `.github/workflows/release.yml`, which builds and publishes the Tizen `.wgt`, bundle tarball, webOS `.ipk`, Android `.apk`, and `SHA256SUMS.txt`. The workflow automatically builds the GitHub Release body with `TBI_METADATA` on line 1 (required by TizenAppManager), followed by the matching `## vX.Y.Z` section from `CHANGELOG.md` (falling back to the annotated tag message if omitted), and then GitHub's auto-generated changelog.

## 4. Common Commands

```sh
# Install dependencies
npm ci && npm ci --prefix mods && npm ci --prefix service

# Build
npm run build                    # Full parallel production build
npm run build:dev                # Fast dev build with sourcemaps
npm run build:standalone         # Samsung Tizen standalone WGT bundle
npm run build:webos              # LG webOS Homebrew app + service
node android/copy-bundles.cjs    # Sync bundles into Android assets

# Verify
npm run check:version            # Verify all manifests match package.json
npm run lint                     # Run all 78 static/bundle/compat invariants
AXOTUBE_SKIP_PLAYWRIGHT=1 node --test tests/*.test.cjs   # Full unit test suite
```
