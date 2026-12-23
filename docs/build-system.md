# AxoTube Build System

AxoTube uses a hybrid **Rollup 4 + SWC + esbuild** build pipeline orchestrated by `scripts/build.mjs`. All `mods/` and `service/` bundles compile in parallel (`Promise.all`), cutting full production builds from ~48s down to ~8-9s while keeping strict ES5 output where older TVs require it.

## How the Hybrid Pipeline Works

| Target | Production Compiler | Dev (`--dev`) Compiler | Output Syntax | Runtime Target |
| --- | --- | --- | --- | --- |
| `userScript.legacy.js` (+ `userScript.js`) | Rollup 4 + SWC | Rollup 4 + SWC (only if explicitly selected) | Strict ES5 | Chromium 38-87 (Tizen 4, older webOS) |
| `userScript.modern.js` | Rollup 4 + esbuild | Rollup 4 + esbuild | ES2020 | Chromium 88+ (newer TVs, Chrome DevTools) |
| `early.js` | Rollup 4 + SWC | Rollup 4 + SWC | Strict ES5 | Injected before YouTube scripts |
| `chunks/*.js` (17 lazy chunks) | Rollup 4 + SWC | Rollup 4 + SWC | Strict ES5 | Loaded on demand via `chunkLoader.js`: from the TV's own service (proxy and debugger launch), jsDelivr only if that fails |
| `dist/service.js`, `standalone/service/dist/core.js`, `webos/dist-service/index.js` | Rollup 4 + SWC | Rollup 4 + SWC | Strict ES5 (CJS) | Node 4.4.3+ (Tizen TV, webOS) |

## Quick Start

Install dependencies once after cloning or pulling lockfile updates:

```sh
npm ci
```

Common npm scripts:

```sh
npm run build             # Full parallel production build (web + mods + single + service)
npm run build:dev         # Fast dev build (SWC strict ES5 + ES2020 modern, unminified, debug logs, inline sourcemaps)
npm run build:watch       # Incremental watch mode in dev mode
npm run build:mods        # Mods bundles only (respects AXOTUBE_PLATFORM / AXOTUBE_OUT_DIR)
npm run build:single      # Mods + dist/userScript.single.js
npm run build:service     # All 3 service bundles only
npm run build:standalone  # Samsung Tizen WGT staging (builds only web + tizen mods + needed services)
npm run build:webos       # LG webOS Homebrew staging (builds only web + webos mods + webos service)
```

## CLI Flags (`scripts/build.mjs`)

Pass flags directly with `node scripts/build.mjs <flags>` or through npm with `--`:

```sh
npm run build -- --only=modern,chunk:watch --dev
```

| Flag | Description |
| --- | --- |
| `--dev` | Fast dev mode: unminified SWC ES5 (`legacy`, `early`, `chunks`) and esbuild ES2020 (`modern`), `__AXOTUBE_DEBUG__` enabled, inline sourcemaps. Skips `single`, `web`, and `service` unless explicitly named in `--only`. |
| `--release` | Strict production mode (default). Forces strict ES5 via SWC and minification. |
| `--watch`, `-w` | Watch selected targets with Rollup incremental rebuilds. Does not exit on syntax errors. |
| `--only=<csv>` | Build only specific targets: `web`, `mods`, `legacy`, `modern`, `early`, `chunks`, `chunk:<name>`, `single`, `service`, `service:<service\|standalone\|webos>`. |
| `--platform=<name>` | Tree-shake platform adapters: `all` (default), `tizen`, `webos`, or `android`. |
| `--out-dir=<path>` | Override the output directory for `mods` bundles. |
| `--no-minify` | Disable minification while preserving target syntax (useful for readable strict ES5). |
| `--sourcemap[=<mode>]` | Emit sourcemaps: `inline` (default when bare), `external`, `true`, or `false`. |
| `--debug` | Enable compile-time `__AXOTUBE_DEBUG__` so `debugLog()` calls stay active without enabling full `--dev` mode. Tree-shaken out in normal production builds. |
| `--analyze` | Print raw size, gzip size, and the top 8 largest modules per bundle. |
| `--skip-web` | Skip `scripts/build-web-pages.cjs`. |
| `--skip-mods` | Skip `mods/` Rollup bundles. |
| `--skip-single` | Skip `scripts/build-single.cjs`. |
| `--skip-service` | Skip `service/` Rollup bundles. |
| `--mods-only` | Build only `mods` targets (used internally by `mods/package.json`). |
| `--service-only` | Build only `service` targets (used internally by `service/package.json`). |
| `--help`, `-h` | Print CLI usage and exit. |

Valid chunk names for `chunk:<name>` (from `shared/chunks.json`): `settings`, `watch`, `watch-playback`, `watch-extras`, `modals`, `audio-mode`, `live-chat`, `subtitles`, `gif-comments`, `no-translation`, `tv-enhancements`, `browse-extras`, `platform-webos`, `platform-android`, `idle-services`, `browse-ui`, `browse-feeds`.

Valid service names for `service:<name>`: `service`, `standalone`, `webos`.

## Debugging Recipes

### 1. Fast UI / Watch iteration in Chrome DevTools
Rebuilds only `userScript.modern.js` and the `watch` chunk on every save (~1-4s) with readable code, inline sourcemaps, and verbose `debugLog()` enabled:

```sh
npm run build:watch -- --only=modern,chunk:watch
```

### 2. Readable strict ES5 for real Tizen 4 / Chromium 47 debugging
Keeps strict ES5 compilation (SWC) so it runs on Tizen 4, but disables minification, enables `debugLog()`, and embeds inline sourcemaps:

```sh
npm run build -- --only=legacy,early,chunks --platform=tizen --no-minify --sourcemap=inline --debug
```

### 3. Inspect bundle bloat
Prints raw size, gzipped size, and the top 8 modules by rendered bytes for each selected bundle:

```sh
npm run build -- --only=modern,service:standalone --analyze
```

### 4. Rebuild only the standalone proxy service
Skips all browser bundles and rebuilds `standalone/service/dist/core.js` in ~1.2s:

```sh
npm run build -- --only=service:standalone
```

## Environment Variables

`scripts/build.mjs` translates CLI flags into environment variables read by `mods/rollup.config.js` and `service/rollup.config.mjs`. You can also set them directly if invoking Rollup or platform scripts manually:

- `AXOTUBE_DEV=1`: Enables dev mode (unminified SWC ES5 + ES2020 modern, inline sourcemaps, debug logs).
- `AXOTUBE_DEBUG=1`: Sets compile-time `__AXOTUBE_DEBUG__ = true` for `mods/shared/debugLog.js`.
- `AXOTUBE_NO_MINIFY=1`: Disables SWC and esbuild minification.
- `AXOTUBE_SOURCEMAP=inline|external|true|false`: Controls sourcemap output.
- `AXOTUBE_PLATFORM=all|tizen|webos|android`: Selects platform tree-shaking target.
- `AXOTUBE_OUT_DIR=<path>`: Overrides `mods` output directory.
- `AXOTUBE_ONLY=<csv>`: Filters `mods/rollup.config.js` targets.
- `AXOTUBE_SERVICE_TARGET=<csv>`: Filters `service/rollup.config.mjs` targets (`service`, `standalone`, `webos`).

## Single-Source Chunk Manifest & Auto Runtime Bridge

- All 17 on-demand browser chunks are declared in `shared/chunks.json` (`settings`, `watch`, `watch-playback`, `watch-extras`, `modals`, `audio-mode`, `live-chat`, `subtitles`, `gif-comments`, `no-translation`, `tv-enhancements`, `browse-extras`, `platform-webos`, `platform-android`, `idle-services`, `browse-ui`, `browse-feeds`).
- Build (`scripts/build.mjs`, `mods/rollup.config.js`), packaging (`scripts/build-standalone.js`, `scripts/build-webos.js`, `scripts/make-bundle-package.js`, `scripts/package-wgt-unsigned.py`), lint (`scripts/lint-invariants.mjs`), and jsDelivr cache purge workflows all read `shared/chunks.json`.
- `scripts/lib/runtime-bridge-plugin.mjs` automatically generates chunk bridge proxies from `mods/core/runtimeBridge.js` and `mods/core/runtimeState.js` via Acorn AST.
- `npm run build:dev` uses the same SWC ES5 compiler as production (unminified + inline sourcemaps) so local dev builds match TV runtime semantics.
