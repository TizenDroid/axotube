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
npm run sync:version       # Sync version from package.json into all platform manifests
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

- **`package.json`**: Root version (`1.91.0`) and npm workspaces (`["mods", "service"]`). Run `npm run sync:version` after bumping the version.
- **`shared/chunks.json`**: Single source of truth for the 17 on-demand browser chunks (`settings`, `watch`, `watch-playback`, `watch-extras`, `modals`, `audio-mode`, `live-chat`, `subtitles`, `gif-comments`, `no-translation`, `tv-enhancements`, `browse-extras`, `platform-webos`, `platform-android`, `idle-services`, `browse-ui`, `browse-feeds`). Build, packaging, lint, and jsDelivr purge scripts all read this file.
- **`scripts/lib/runtime-bridge-plugin.mjs`**: Automatically generates chunk bridge proxies from `mods/core/runtimeBridge.js` and `mods/core/runtimeState.js` via Acorn AST, and blocks cross-chunk stateful feature imports at build time. To expose a new shared helper to lazy chunks, add it to `mods/core/runtimeBridge.js`.
- **`settings/*.json` -> `settings-manifest.json`**: Modular per-section source files (`settings/meta.json` + 8 section files covering all 213 settings, `schemaVersion: 3`). Edit `settings/<section>.json` and run `npm run build` (which runs `scripts/assemble-settings.cjs` + `scripts/build-web-pages.cjs`) to regenerate `settings-manifest.json`, `config-schema.json`, `service/web/config-ui.json`, `service/web/config.js`, and `mods/ui/settings/manifestSettings.generated.js`.
- **`mods/translations/`**: Multi-locale i18n registry (`t.js`) currently shipping `resources/en.json` (344 keys). `npm run check:i18n` validates `en.json` and automatically enforces key and `{{placeholder}}` parity for any future locale file (e.g. `de.json`).

## Hard Runtime Constraints

1. **Legacy TV browser compatibility (Tizen 2.4–4.0 / Chromium 38–47)**: All legacy bundles (`dist/userScript.legacy.js`, `dist/early.js`, `dist/chunks/*.js`) must parse as strict ES5 (`acorn` `ecmaVersion: 5`) and run without `Proxy`, `Reflect`, or modern Web APIs not polyfilled by `mods/early.js`.
2. **TV background service runtime (Node 4.4.4)**: Everything under `service/` and `standalone/service/` runs on Tizen's embedded Node 4.4.4. Keep service code strict ES5 and keep `express` (<5), `ws` (<4), and `node-fetch` (<3) pinned.
3. **Tizen-first workflow**: Tizen is the primary, gating platform in CI and releases. Android and webOS build steps are non-blocking; in `release.yml`, if Android or webOS fails, the previous release's `.apk` or `.ipk` is carried forward automatically.
4. **`dist/` is gitignored**: Do not commit built `dist/` files. CI builds fresh `dist/` on every run for tests, Release installers (`.wgt`/`.ipk`/`.apk`), and npm publishing.
5. **Always keep docs up to date**: Whenever you add, rename, or change features, chunks, settings, build/test commands, or platform behavior, update the relevant documentation (`README.md`, `CHANGELOG.md`, `AGENTS.md`, `docs/*.md`) in the same change so docs never go stale.

## Scoped Guides

- Browser & TV UI code: see `mods/AGENTS.md`
- Background service & local proxy: see `service/AGENTS.md`
- Deep architecture, build & Tizen compatibility details: see `docs/architecture.md`, `docs/build-system.md`, and `docs/tizen-compatibility.md`
