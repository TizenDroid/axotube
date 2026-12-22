# `mods/` — TV Browser Client Guide

Code in `mods/` runs inside YouTube TV's browser WebView on Samsung Tizen (Chromium 38–108), LG webOS, and Android TV.

## Runtime Rules

- **Strict ES5 output for legacy TVs**: Rollup + SWC compiles `userScript.legacy.js`, `early.js`, and all `chunks/*.js` to strict ES5 in both dev (`npm run build:dev`) and production (`npm run build`). Avoid ES6+ syntax in lazy stub files (`mods/chunks/*Lazy.js`) and avoid unpolyfilled DOM/JS APIs (`Proxy`, `ResizeObserver`, `AbortController`, etc.) without feature checks.
- **No top-level side effects in `mods/features/` or `mods/ui/`**: Features must initialize cleanly inside their `init*()` function and clean up timers/listeners in `destroy*()`.
- **Shared buses & centralized utilities**:
  - Use `mods/shared/domBus.js`, `mods/shared/eventBus.js`, `mods/shared/scheduler.js`, `mods/shared/styleManager.js`, and `mods/shared/responsePipeline.js` instead of raw `MutationObserver`, `setInterval`, `document.createElement("style")`, or standalone `JSON.parse` hooks.
  - Use `mods/shared/innertubeClient.js` (`buildWebContext`, `resolveInnertubeUrl`, `postWebInnertube`, `WEB_CLIENT_VERSION`) for WEB `/youtubei/v1/*` requests instead of duplicating client context blobs across features.
  - Use `mods/shared/ytSelectors.js` (`extractVideoId`, `getCurrentVideoId`) and `mods/shared/boundedLru.js` (`createBoundedLru`) instead of local regex copies or ad-hoc caches.
- **Detailed logs**: a feature logs its own work with `debugLog("<category>", ...)` from `mods/shared/debugLog.js`. The categories are the `options` of `logCategories` in `settings/system.json`; the lint rejects unknown ones. Warnings and errors go to `console.warn` / `console.error` and are always logged.
- **Modular feature directories**: Keep large features split cleanly into `<feature>.js` (controller & public facade exports) plus focused submodules under `mods/features/<feature>/` (for example `liveChat/`, `gifComments/`, `mostReplayedHeatmap/`, `sessionStability/`, `playbackRecovery/`).

## Chunks & Code Splitting

- All 17 chunks are declared in `shared/chunks.json` with per-chunk size budgets (`budgetKiB`).
- Keep chunks semantically grouped (for example, `gif-comments` holds only GIF comments; `watch-extras` holds optional heavy watch visuals like heatmaps and creator hearts; `tv-enhancements` holds optional Tizen/TV resilience and scroll helpers).
- **Adding a chunk**:
  1. Add an entry to `shared/chunks.json`.
  2. Create `mods/chunks/<name>.entry.js` (registers onto `window.__AXOTUBE_CHUNKS__["<id>"]`) and a lightweight `mods/chunks/<name>Lazy.js` stub.
  3. Wire the stub in `mods/userScript.js`.
  4. Run `npm run build && npm run test:lint && npm run test:output`.
- **Sharing runtime helpers with chunks**: Export the helper from `mods/core/runtimeBridge.js` (or `mods/core/runtimeState.js`). `scripts/lib/runtime-bridge-plugin.mjs` automatically generates the Rollup virtual bridge proxies for all chunks.

## Translations (i18n)

- Use `t("key.path", vars)` from `mods/translations/t.js` for user-facing strings.
- Add new English keys to `mods/translations/resources/en.json` and verify with `npm run check:i18n`.
- Settings in `settings-manifest.json` automatically expose `labelKey` / `descriptionKey` (`settingsManifest.<key>.label` / `.description`) and fall back to `label` / `description` when a key is not overridden in a locale file.
