# Changelog

All notable changes to AxoTube are documented in this file.

Each release tag (`vX.Y.Z`) automatically pulls its matching `## vX.Y.Z` section from this file into the GitHub Release body (below `TBI_METADATA` and above GitHub's auto-generated changelog).

## Unreleased

### Browsing
- **Phone Page Pickers (`service/web/config.js`, `settings/browse.json`, `settings/ads.json`):** Hidden sidebar items, Watched Videos pages and SponsorBlock mute-only categories are now one labelled button per value; click to select or unselect. Startup page (under Advanced) is a drop-down instead of a JSON box.
- **Startup Page List (`mods/ui/settings/metadata.js`):** On the TV and the phone page the list leaves out pages hidden in the sidebar. Home and the current page always stay. Watched Videos pages on the TV gained History.
- **DeArrow Peek Fix (`mods/features/deArrowPeek.js`):** "View Original Title" and "View Original Thumbnail" no longer show up at the bottom of settings menus.
- **Hide Members-Only Videos (`badgedVideoHider.js`, `videoBadges.js`, `settings/browse.json`):** New **Members-only videos** switch (off by default) in the new **Hide Elements** menu under Home & Browsing removes videos that need a paid channel membership from rows and grids on every page, and rows left with no videos. Badges are read by a shared helper that finds them on tiles and lockups alike.
- **Hide Library Tabs (`libraryTabHider.js`, `settings/browse.json`):** New **Library tabs** list in the **Hide Elements** menu hides Music, Movies & Shows, Podcasts, My Videos, History, Watch Later or Playlists on the Library page. Nothing is hidden by default.

## v1.93.6

### Bug Fixes & Stability (Post-v1.93.5 Review)
- **Active Playback Timer Integrity (`mods/early.js`):** Restricted the `tv-player` 100 ms interval throttle strictly to paused (`500 ms`) and hidden (`1000 ms`) states so active playback runs unthrottled at 10 Hz.
- **Heatmap & Chapter Gaps Recovery (`mods/features/mostReplayedHeatmap.js`):** Replaced permanent hidden latches with a `1500 ms` timestamp throttle so controls reappearing re-measure cleanly; added Chromium 38–50 `isElConnected()` fallback.
- **Visibility & Overlay Accuracy (`mods/shared/ytSelectors.js`, `mods/features/scrollBoost.js`, `mods/features/playbackRecovery.js`, `mods/shared/playerLifecycle.js`):** Added Leanback wrapper tags plus `[active="false"]`, `zylon-inactive`, and `offscreen` checks to `isNodeHiddenInTree()`; dropped stale 250 ms `hasBlockingUi()` `false` caching; allowed `style` mutations in `hasErrorOverlayRelevantMutation()`; removed the `!OVERLAY_SENSITIVE_ATTRS` catch-all skip and scoped `"span"` style skips to playback containers with a Chromium 38–50 `isNodeStillConnected()` fallback.
- **Safe Teardown & Lookups (`mods/features/ads/domFallback.js`, `mods/ui/customUI.js`, `mods/features/focusPrefetch.js`):** Wrapped `setTimeout` fallback in a cancel closure; guarded `safeReadOwn()` with `hasOwnProperty`; searched both `shadowRoot` and light-DOM `container` in `focusPrefetch.js`.
- **Edge-Case Fixes (`mods/ui/ui.css`, `service/proxy/dnsCache.js`, `mods/ui/settings/renderers.js`, `mods/features/remainingTime.js`, `mods/features/liveChat.js`):** Switched `contain: layout style` → `contain: style` to avoid clipping tooltips/popups on Chromium 52–69; stored IPv4 DNS fallback results under `host` instead of `host|6`; added `#/shorts` guard to `pauseBackgroundInlinePreview()`; added wall-clock minute to `remainingTime` cache key when `showEndingTime` is on; and guarded `liveChat` non-live caching behind `readyState >= 3` / `currentTime >= 15`.

## v1.93.5

### Performance & Responsiveness (20×–25× CPU Verified)
- **Watch Page, Playback & Teardown (`watch-perf`):** Eliminated idle `getBoundingClientRect()` polling in `mostReplayedHeatmap.js` (`44–48× → 0×`) and deferred `/axotube/heatmap` until `readyState >= 2` / `overlayOpen` / 1.5s fallback; added zero-alloc fast paths and watch-route guards in `cdnResilience.js`, `playerLifecycle.js`, `remainingTime.js`, `returnDislike.js`, `playbackRecovery.js`, `preferredVideoQuality.js` (with storage-overwrite invalidation), `sponsorblock/controller.js`, `chapterStrip.js`, `chapters/overlay.js`, `liveChat.js`, `gifComments.js`, and `onePressMode.js`.
- **Navigation, Down Key & Overlays (`input-nav`):** Eliminated the 209 ms `playVideo` synchronous `window._yttv` BFS/prototype walk in `customUI.js`; added per-flush `WeakMap` `getComputedStyle` caching and O(1) tag fast-paths in `ytSelectors.js`; replaced `domBus.js` `.concat()` spikes with in-place pushes; widened `isNavBusy()` coverage (`360 ms` Up/Down, `450 ms` Enter/Back); tightened `scrollBoost.js` vertical queueing; stopped background inline preview behind AxoTube Settings (MDX/Cast & PiP safe); added bounded dedupe and Channel/History skip in `focusPrefetch.js`; and optimized `hideWatchedVideos.js`, `hqThumbnailsFocusObserver.js`, `deArrow.js`, `qwertyKeyboard.js`, `longPressMenu.js`, `continueWatchingShelf.js`, `hqThumbnails.js`, and `settings/{metadata,sections,renderers}.js`.
- **Response Pipeline, JSON & Node 4 Proxy (`service-net`):** Rewrote `responsePipeline.js` walk to bounded-depth zero-alloc recursion (`16.63 → 4.95 ms`, **3.36× faster**) with `acyclic` fast path; dropped wildcard from `adblockNodeVisitor` and added single-parse ad scan caching; added `WeakMap` caching and deferred route settle timer in `nativeCommand.js`; extended `yttvScanner.js` steady-state TTL to 30s (cold-boot fix preserved); optimized `service/proxy/adStrip.js` (`21.34 → 5.17 ms`, **4.13× faster**), `dnsCache.js` (in-flight dedupe + IPv6 key isolation), `rewrite.js`, `proxy.js`, `avatarQuality.js`, `ads/domFallback.js`, `playbackContextStringify.js`, `scheduler.js`, `sessionStability.js`, and `webConfig.js`.
- **YouTube Engine, Timers & CSS (`yt-engine`):** Added resilient `installMouseShakeTimerGate` (deferring YouTube's 40 Hz mouse-shake interval until real `mousemove`) and adaptive throttling of YouTube's 10 Hz `tv-player` interval (`4 Hz` mid-video, `10 Hz` last 3s / seeking, `2 Hz` paused, `1 Hz` hidden) in `early.js` (stays `< 96 KiB`); enabled safe `ENGINE_PERF_FLAGS` (`enable_faster_inline_styles`, `disable_pretty_print_innertube_responses`, `playback_preview_detach_on_unmount`, `render_watch_ui_after_playback_start_warm`, `enable_watch_perf_improvements`); added `img.src` fast-path in `corsShim.js`; fixed double-stacked thumbnail brightness filter and scoped `contain: layout style` in `ui.css`; and optimized `earlyFlags.js`, `featureTweaks.js`, `youtubeTurbo.js`, `theme.js`, and `ui.js`.

## v1.93.4

### Bug Fixes
- **Protected Picture-in-Picture from Preview Flush (`mods/features/videoPreviews.js`):** Guarded `isOutsideWatch()` and `flushActiveInlinePreview()` with `isPipPlaying()` so D-pad arrow or Back presses while browsing Home/Search never pause PiP playback or abort its `googlevideo.com/videoplayback` requests.
- **Fixed Cold-Boot `_yttv` Scanner Blind Spot (`mods/shared/yttvScanner.js`):** Only honor the 2-second TTL cache when `jsonModules.length > 0 && resolverEntry` is populated so an incomplete boot scan never blocks `bindNativeParsers()` from seeing newly loaded modules.
- **Restored MDX / Cast Protocol Flags (`mods/features/featureTweaks.js`, `mods/features/youtubeTurbo.js`):** Removed `addMdxContextToInnertubeRequests: false` and `skipBroadcastAfterHandoffRequest: true` so phone-to-TV Cast queue sync and playback handoff stay intact.
- **Fixed Focus Thumbnail Retry & Stale-Tile Guard (`mods/features/hqThumbnailsFocusObserver.js`):** Extracted `runSettleUpgrade()` so continued D-pad movement reschedules cleanly instead of dropping permanently, and re-checks the live `.zylon-focus` tile before upgrading.

### Minor Cleanups & Optimizations
- **Shorts & Hot-Path Cleanups (`mods/features/returnDislike.js`, `mods/features/deArrow.js`, `mods/features/videoPreviews.js`):** Allowed `#/shorts/...` in `returnDislike.isNonWatchRoute()`, switched expired `deArrowNotFoundCache` cleanup from `.set(videoId, 0)` to `.delete(videoId)`, deferred initial fetches inside `runDeArrowFetchQueued()` while `isNavBusy()` is true, and switched `collectVideos()` to `getElementsByTagName("video")`.

### Settings Cleanup & Consolidation (207 → 204 Settings)
- **Always-On Core Fixes:** Removed redundant toggles and made `commentsPanelFix`, `exitLifecycle`, `voiceCapability`, and `detachedMediaGuard` unconditionally enabled.
- **Legacy Alias Cleanup:** Dropped hidden aliases `enablePerformanceMode` and `enableHideWatchedVideos` (one-way migrations preserved in `shared/configPolicy.js` and `mods/shared/earlyFlags.js`).
- **Consolidated Menus & Subtitles:** Marked low-level performance/network knobs and SponsorBlock override fields as `tier: "advanced"`, tied `enableDwellPrefetch` and `enableThumbnailOverSpinner` to `dependsOn: ["enableFidelityMode"]`, and merged `autoSubtitleForceEnglishAuto` into `enableAutoSubtitles` + `autoSubtitleLanguage` + `autoSubtitleAllowAuto` (with automatic migration).
- **Separated Ad & UX Controls:** Split `hidePromoShelves` (default `true`) out of `enableAdBlock` (now **Block video ads**), tied `avatarQuality.js` to `enableHqThumbnails` (capping to `=s88` on `deviceBudget.tier === 0` TVs), and exposed `enableGridWatchNext`, `enablePremiumHbrSupport`, and `abortPendingPageRequests` as advanced settings.

## v1.93.3

### Bug Fixes & Preview Isolation
- **Fixed Broken Lazy `domBus` Subscriptions (`mods/chunks/liveChatLazy.js`, `mods/chunks/gifCommentsLazy.js`):** Removed the invalid string first argument passed to `subscribeDom(cb, opts)` (which previously returned a silent no-op unsubscribe) and switched `throttleMs` to `{ debounceMs, ignoreFocusClass: true }`, restoring dynamic Live Chat and GIF Comments lazy loading.
- **Isolated Home Inline Previews from Watch-Only Features (`mods/shared/playerLifecycle.js`, `mods/chunks/liveChatLazy.js`):** Resolved `videoId` to `null` outside `#/watch` in `refreshPlayerLifecycle()` and guarded `isLiveStreamActive()` with `isWatchPageActive()` so SponsorBlock, captions, ReturnDislike, chapters, heatmaps, exactUploadDate, Live Chat, and GIF Comments never wake up for Home inline previews.
- **Instant Inline Preview Flush & In-Flight Abort (`mods/features/videoPreviews.js`, `mods/features/preferredVideoQuality.js`):** Added `flushActiveInlinePreview()` to immediately stop/pause YouTube's persistent preview player (without detaching its `<video>` node), tear down separate preview `<video>` nodes, and abort in-flight `/youtubei/v1/player` and `googlevideo.com/videoplayback` preview `fetch`/`XMLHttpRequest` calls on D-pad arrow/Back presses outside `/watch`. Added a `2500 ms` preview delay floor and `360p` preview cap (`240p`/`360p` now supported) on `deviceBudget.tier === 0` TVs.

### Performance & TV Responsiveness (20×–25× CPU Verified)
- **Eliminated Rapid D-Pad Queue Lag & Overshoot (`mods/features/scrollBoost.js`):** Tightened rapid D-pad queueing (`MAX_QUEUE_LEN` `10 → 2`, `DRAIN_TICK_MS` `16 → 24`, `MAX_DRAIN_TICKS` `120 → 18`), added `350 ms` stale-event expiry, flushed queued taps immediately on direction change or non-arrow keys (fixing `+2,338 ms` post-tap overshoot at 20× CPU), and applied `"1.25"` list timings (`224/144 ms` + cancellable job deferral + deferred thumbnails on scroll) when `scrollSpeed === "1"` on `tier === 0` TVs.
- **Input-Priority Deferral & Service Poll Throttling (`mods/shared/keyDispatcher.js`, `mods/core/runtimeBridge.js`, `mods/features/deArrow.js`, `mods/shared/apiClient.js`, `mods/features/focusPrefetch.js`, `mods/features/hqThumbnailsFocusObserver.js`, `mods/features/webConfig.js`, `mods/features/standaloneDiagnostics.js`, `mods/features/sessionStability.js`):** Exposed `markNavBusy`/`isNavBusy`/`getNavBusyRemainingMs` on `runtimeBridge.js` (`navBusyUntil = now + 250 ms` on arrow keys) and deferred DeArrow DOM patches/queue drain, diagnostics POSTs (interval `3s → 30s`), focus prefetch (`750 ms` dwell on `tier === 0`), HQ focus upgrades, `/api/config` polls, `/api/dns-status` checks (with in-flight dedupe), and `/api/health` probes during active D-pad movement.
- **O(1) Overlay Detection & Hot-Path Cuts (`mods/shared/ytSelectors.js`, `mods/features/returnDislike.js`, `mods/features/qwertyKeyboard.js`, `mods/features/gifComments.js`, `mods/features/playbackContextStringify.js`):** Replaced the 19-loop `queryAll("overlayAll")` scan in `hasOpenOverlayInDom()` with O(1) `getElementById`/`getElementsByTagName`/`getElementsByClassName` live-collection lookups (`5.2 ms → 0.3 ms`), guarded `returnDislike` off-watch routes (`66 → 0` Home/Settings Dislike scans), added O(1) guards in `qwertyKeyboard.js` and `scrollBoost.js`, debounced `gifComments` DOM observer (`120 ms`, `ignoreFocusClass: true`), added `focusedLookupDone` batch caching in `hqThumbnailsFocusObserver.js`, and replaced `origStringify.apply(this, arguments)` with direct `.call()`.

### Network & YouTube Engine Flags
- **Reduced DeArrow 404 Storms (`mods/features/deArrow.js`):** Expanded `isLiveDeArrowItem()` to skip `LIVE` badges across `tileRenderer`, `lockupViewModel`, `playlistPanelVideoRenderer`, `compactVideoRenderer`, and `videoRenderer`, raised `deArrowNotFoundCache` `512 → 1024` with a `30 min` TTL, and capped `deArrowFetchQueue` at `64` jobs with clean cache placeholder eviction (`250 → 156` DeArrow 404s across a 13-phase signed-in audit).
- **Additional Non-Visual YouTube Telemetry, CSS Cleanup & Preview Flags (`mods/features/youtubeTurbo.js`, `mods/features/featureTweaks.js`):** Added live-verified `ytcfg.EXPERIMENT_FLAGS` and `tectonicConfig.featureSwitches` (disabling `html5_log_trigger_events_with_debug_data`, `web_enable_wiz_next_hover_logging`, `embeds_web_enable_fullscreen_conversion_ve_logging`, `att_web_record_metrics`, `web_fix_reused_component_impression_logging`, `log_heartbeat_with_lifecycles`, `enableMemoryTotalKbytesLogging`, `enable_active_view_display_ad_renderer_web_home`, `enableKeyPressLogging`, `enableCleanExitLogging`, `enableCobaltHangReporting`, `enableVisibilityLoggingForPartiallyVisibleItems`, `enableWatchdogPingMonitoring`, `enablePeriodicDeviceSnapshots`, `enableAdPlayerActionsContainer`, `enableNetworkCollectorForThumbnailLoading`, `enableAttentionLogging`, `enableAttentionLoggingExportToGel`, `enableGelSliLogging`, `logPlayerInSqueezeback`, `enableSignInStreamzLogging`, `addMdxContextToInnertubeRequests`; setting `log_window_onerror_fraction: 0`, `prefetch_coordinator_error_logging_sampling_rate: 0`, `initial_gel_batch_timeout: 30000`, `web_logging_max_batch: 60`, `enablePreloadMainCssCleanup: true`, `preloadWatchPageFromPreviewDelayMs: 4000`, `skipBroadcastAfterHandoffRequest: true`).

## v1.93.2

### Performance & CPU Optimization
- **Eliminated Home `_yttv` Scan Loops (`mods/ui/customUI.js`, `mods/features/pictureInPicture.js`, `mods/shared/yttvScanner.js`):** Gated `customUI.js` player-bar patching to `#/watch` with exponential backoff (eliminating `85.9 ms` of Home D-pad CPU time), added exponential backoff and a `16`-attempt cap to `pictureInPicture.js` (`43.2 ms` → `0.0 ms`), and introduced a shared single-pass cached `_yttv` scanner (`mods/shared/yttvScanner.js`) exposed through `runtimeBridge.js` and reused by `nativeCommand.js`, `responsePipeline.js`, and `pictureInPicture.js`.
- **Single-Pass Regex Ad Pre-Scan & Pipeline Fast Paths (`mods/features/ads/rules.js`, `mods/features/ads/responseAds.js`, `mods/shared/responsePipeline.js`, `mods/shared/scheduler.js`):** Replaced the 52-pass `indexOf()` loop in `textMayHaveAds()` with a single pre-compiled regex (`153.3 ms` → `41.4 ms`, −73%), added a fast length guard in `textMayHaveCommerceClutter()`, skipped `<8`-byte JSON strings and empty `registeredHooks.slice()` copies in `responsePipeline.js`, and upgraded `scheduler.js` timeout tracking from `O(n)` `indexOf`/`splice` to `O(1)` swap-and-pop.
- **Pre-Boot YouTube Telemetry Flags & Memoized Experiment Sanitizer (`mods/features/youtubeTurbo.js`, `mods/shared/earlyFlags.js`, `mods/features/hqThumbnailsFocusObserver.js`):** Moved the 14 safe non-visual YouTube telemetry, logging, page-cache, and left-nav debounce flags into `TURBO_TIER_A_FLAGS` so they apply pre-boot via `early.js`, memoized `sanitizeSerializedExperimentFlags()` (`early.js` `98.0 ms` → `1.0 ms`), and replaced `O(depth²)` `closest()` loops and empty `childList` scans in `hqThumbnailsFocusObserver.js`.

### Network & Background Cleanup
- **Dedicated DeArrow 404 Negative Cache (`mods/features/deArrow.js`):** Added a dedicated `512`-entry `deArrowNotFoundCache` (10-min TTL) so `tier: 0` TVs' `40`-entry payload cache no longer evicts `404` entries and re-fetches missing branding metadata repeatedly during long sessions.
- **Sequential SponsorBlock Failover (`mods/features/sponsorblock/fetcher.js`):** Changed `requestSegments()` from racing both primary mirrors simultaneously to sequential primary → mirror → fallback, stopping immediately on `404` (no segments) and cutting redundant background requests in half.
- **Repo Hygiene & Regression Tests (`.gitignore`, `tests/unit/dearrow-peek.test.cjs`, `tests/unit/sponsorblock.test.cjs`):** Ignored runtime-generated `service/preview-data.json` and added unit tests covering `deArrowNotFoundCache`, `yttvScanner`, and sequential SponsorBlock failover.

## v1.93.1

### Bug Fixes
- **DIAL `yumi` Self-Relaunch Boot Loop (`service/service.js`, `tests/unit/audit-regression-fixes.test.cjs`):** Checked `yumi` against `parseLaunchData(rawBody)` in `onLaunch` (since `dialServer.js` strips `yumi` from sanitized `parsedData`) so YouTube TV's boot self-registration `POST /dial/apps/YouTube` never triggers `launchYouTubeApp()`. Also gated standalone `tizenLaunchAppControl()` inside real cast launches (`videoId || playlistId || pairingCode`).

### Performance & TV Responsiveness
- **Respect YouTube Constrained-Device Flags (`mods/ui/ui.js`):** Added `isYouTubeDeviceConstrained()` so `syncFixedUI()` does not force `full-animation` / `enableAnimations` / `enableOnScrollLinearAnimation` / `enableListAnimations` when YouTube itself reports `isLimitedMemory: true` or `enable_animation: false`, even with `enableLowMemoryMode` turned off.
- **Reduced Background Polling & Prefetch Contention (`mods/features/webConfig.js`, `mods/features/hqThumbnails.js`):** Removed the global capture-phase `keydown` listener and stopped `pushNowPlaying()` from calling `noteCompanionActivity()` so companion polling backs off cleanly to `15s` during TV browsing/watching (phone commands and `axotube-poll-now` still wake immediately). Skipped background `warmThumbnails()` `new Image()` prefetching on `deviceBudget.tier === 0` TVs while keeping HQ thumbnails enabled.
- **Lighter Tile Compositor Layers & YouTube Telemetry Flags (`mods/ui/ui.css`, `mods/features/featureTweaks.js`):** Scoped `backface-visibility: hidden` to `.zylon-focus` instead of every unfocused tile. Disabled additional YouTube telemetry/logging switches (`enableListLatencyMeasurements`, `disableLifecycleLogging`, `disableMdxFlowLogging`, `enableIpValidationGelEvents`, `enableMdxShortsReporting`, `enableReportCastMisattribution`, `enableShortsReportingForPlaybackStart`, `enableUserFeedbackLogging`, `enableKabukiReminderForAudioLogging`, `interactionLatencyLogPct: 0`, `deviceSnapshotLoggingIntervalMs: 0`) and enabled `lrLoggingAvoidBlockingDuringNavigation`, `enablePageServiceCache`, and `leftNavDebounceAll`.

## v1.93.0

### Proxy, Service & Loader Fixes
- **GenerateIT Crash, Lounge Streaming & Timedtext Gunzip (`service/proxy.js`, `service/proxy/rewrite.js`, `service/proxy/timedtextFallback.js`):** Fixed missing `GENERATE_IT_DIAG_MAX_BYTES` import in `proxy.js`, rewrote JSON-escaped `/api/lounge` URLs while bypassing `/api/lounge/bc/bind` buffering so YouTube Lounge stays streaming, and handled gzipped `timedtext` fallback responses cleanly.
- **Diagnostics Auth, QR Overflow & DoH Propagation (`service/routes/auth.js`, `service/diagnostics.js`, `service/httpClient.js`):** Allowed unauthenticated LAN access to `/api/diagnostics/export` and `/api/diagnostics/qr`, added QR version step-up (`[6,"H"]` → `[10,"L"]`) so long LAN hostnames never overflow `qrcode-npm`, and wired `setDohFallbackEnabled()` through to `resilientDnsLookup`.
- **Shared Command Store & DIAL Deduplication (`service/routes/commands.js`, `service/service.js`, `service/dialServer.js`):** Hardened command `ack(rawId)` against `null`/`""`/boolean coercion, delegated `service.js`'s inline command/now-playing state to `service/routes/commands.js`, and deduplicated DIAL `POST /apps/YouTube` and `dial_data` body handling.
- **Unified Host-Protocol & Proxy Modules (`shared/host-protocol.json`, `service/proxy/*`):** Unified proxy/CORS host allowlists into `shared/host-protocol.json`, split proxy modules cleanly, and pruned unused `peer-ssdp`.

### Cast, CDP & Android TV Fixes
- **DIAL, FCast & CDP Launch Hardening (`service/dialServer.js`, `service/cdp/launcher.js`, `service/service.js`):** Exposed `screenId`/`loungeIdToken` in DIAL XML, preserved app state across `dial_data` updates, routed `/apps/*` in `service.js`, and preserved deep-link hashes plus LAN origin/token across `launcher.js` fallback URLs.
- **Android TV Parity & Protocol Schema (`android/`, `shared/host-protocol.json`):** Synced Android TV proxy/control parity and aligned `shared/host-protocol.json` with live health, launch, and session-info schemas.

### Client Mods, Polyfills & Teardown Fixes
- **Live Chat, Lazy Sleep Timer & QR Code (`mods/features/liveChat/`, `mods/ui/settings/actions.js`, `mods/shared/qrCode.js`):** Exported `clearNode`/`isArray` and restored all missing imports in `liveChat.js`, imported `cycleSleepTimer` from `audioModeLazy.js`, and fixed QR code overflow on URLs longer than 60 bytes.
- **Chromium 38–56 Polyfills, CORS Shim & Teardown Leaks (`mods/polyfills.js`, `mods/features/corsShim.js`, `mods/features/playerNotices.js`):** Made `Object.fromEntries`, `Array.from`, and `Promise.allSettled` work without `Symbol`, preserved `same-origin` credentials for cookie hosts in `fetch(Request, { credentials: "omit" })`, and fixed `destroyYouThereActivityKeepalive()` to invoke its unsubscribe closure.

### CI, Testing & Developer Ergonomics
- **Shared jsDelivr Purge & Leaner CI (`scripts/purge-jsdelivr.cjs`, `.github/workflows/`):** Extracted a single Node jsDelivr purge script shared by `ci.yml` and `purge-jsdelivr.yml`, removed the duplicate Android SDK compile step from `ci.yml` `build-and-test`, and dropped redundant Python/version steps in `release.yml`.
- **Consolidated Test Suite & ES5 Helper (`tests/`, `scripts/check-es5.cjs`, `AGENTS.md`):** Added regression tests for all audit fixes, trimmed redundant ES5/YAML-grep tests, unified fragmented unit/output test files (`96 → 77` unit files, `7 → 5` output files), added `npm run check:es5`, and updated `AGENTS.md` with current stats and local dev gotchas.

## v1.92.1

### Updater, CDP & Service Fixes
- **Visible Feedback on Manual Update Checks & Chunk Load Errors (`updater.js`, `chunkLoader.js`, `*Lazy.js`):** Manual **Check for updates** now shows an immediate `"Checking for updates…"` toast, and user-triggered lazy chunk failures (Settings, Updates, Cast restart, QR, Video Details, Audio-Only, Chapters, Continue Watching) surface a toast instead of failing silently.
- **Private Network Access Preflight (`service/proxy/authHeaders.js`):** Echoes `Access-Control-Allow-Private-Network: true` on `OPTIONS` preflights requesting it so Chromium 94+ (Tizen 7–9+) allows debugger-mode requests to `127.0.0.1:8081`.
- **CSP-Safe CDP Script Injection (`service/cdp/launcher.js`):** Embeds `early` and `main` directly inside the persistent CDP script instead of calling `(0, eval)(...)`, preventing `'unsafe-eval'` CSP blocks on Chromium 56/63 when `Page.setBypassCSP` is unavailable.
- **Serialized OTA Bundle Updates (`service/bundleUpdates.cjs`):** Serializes `apply()` after any in-flight `check()` and uses unique temp filenames in `writeAtomic()` to prevent `meta.json.tmp` rename/prune races.

### Playback, Settings & Lazy-Loading Fixes
- **Working `progressive360p` SABR Fallback (`playbackRecovery.js`, `streamFormats.js`, `settings/playback.json`):** Persists the one-shot `itag=18` fallback across reload via `sessionStorage` and consumes it in `streamFormats.js`; removed the unused `guestHandoff` option.
- **CDN Stall Guard (`cdnResilience.js`):** Keys stall strikes per episode so a single 14s stall cannot trigger two strikes and blacklist a healthy CDN, and tracks the active `/videoplayback` host for MSE/SABR (`blob:`) streams.
- **Settings, webOS & Lazy-Chunk Fixes (`settings/`, `watchLazy.js`, `browseFeedsLazy.js`, `resolveCommand.js`):** Imported `isWebOS` in `settings/metadata.js` and `sections.js`; stopped `closeChapterStrip` and `applyDeArrowPeek` from eagerly fetching chunks; awaited async Continue Watching removal before toasting/reloading; and preserved pressed `−`/`+` focus index on `SETTINGS_STEP`.

## v1.91.1

### Playback Fixes
- **SABR Pre-Stream Quality Lock Fix (`streamFormats.js`):** Guarded `applyPreStreamQualityLock()` behind `!isSabr` so SABR streams (`serverAbrStreamingUrl`) keep all adaptive video formats intact instead of stripping them down to a single format and forcing YouTube's TV player to fall back to progressive `itag=18` (which caused ~1-minute playback freezes with the QR error screen and seek failures past 3–4 minutes in both proxy and SDB modes).
- **Regression Test (`tests/unit/v191-native-feel-and-playback.test.cjs`):** Added unit coverage verifying `applyPreStreamQualityLock()` is skipped on SABR responses while continuing to lock quality on non-SABR streams.

## v1.91.0

### Native Samsung TV Feel & Playback
- **Native YouTube-Dark Splash (`standalone/index.html`):** Replaced the cyan progress bar and technical boot text with a clean `#0F0F0F` dark splash and centered logo, revealing diagnostic text only if boot exceeds 4 seconds or fails.
- **Live `appcontrol` & Warm Cast SPA Routing (`smartHubBridge.js`, `castReceiver.js`):** Added a live `window.addEventListener("appcontrol", ...)` handler so Smart Hub Preview tiles jump directly into the selected video on resume, paired with warm DIAL / FCast SPA routing to avoid cold reloads or "Who's watching?" prompts.
- **Smooth 60fps-like D-Pad & Thumbnail-over-Spinner Preload (`ui.css`, `fidelityMode.js`):** Replaced heavy focus repaints with GPU `translate3d` transitions and added instant thumbnail-over-spinner preload on video launch.
- **Pre-Stream Quality Lock & Optional 30fps Cap (`streamFormats.js`, `settings/playback.json`):** Locks target resolution before stream init so videos start sharp immediately instead of stepping up from 480p, with an opt-in 30fps cap toggle (`enableTizen4Cap30fps`, off by default).
- **Dolby 5.1 Passthrough & Voice Boost Filter (`streamFormats.js`, `xtagsDecoder.js`):** Prioritizes `ac-3` (itag 380) and `ec-3` (itag 328) over non-Dolby 5.1 tracks that Samsung TVs flatten to stereo over HDMI-ARC/optical, and adds an option to block `vb=1` Voice Boost tracks.

### Tier 1/2 Semantic Chunk Split & Lazy Gating
- **17 On-Demand Chunks (`shared/chunks.json`):** Split 7 additional semantic chunks (`watch-playback`, `browse-extras`, `platform-webos`, `platform-android`, `idle-services`, `browse-ui`, `browse-feeds`), cutting `userScript.modern.js` from `719.4 KB` to `484.8 KB` universal (`440.0 KB` Tizen WGT, `437.3 KB` webOS).
- **Smarter Default Gating (`userScript.js`, `liveChatLazy.js`, `gifCommentsLazy.js`):** Removed `settings` from idle prewarm, gated `fidelityMode` behind `enableFidelityMode`, and gated `live-chat` on live stream detection and `gif-comments` on comments panel rendering.
- **Clean Git Repo (`.gitignore`, `.github/workflows/ci.yml`):** Stopped committing built `dist/` artifacts to `main` (CI builds `dist/` fresh on every run for tests, installers, and npm publishing) and removed local agent config files (`CLAUDE.md`, `GEMINI.md`, `.gemini/`).

## v1.90.0

### Architecture, Build & Code Splitting (Breaking)
- **Single-Source Semantic Chunking (`shared/chunks.json`):** Replaced grab-bag chunk packing and hardcoded chunk lists across 8+ scripts with a single manifest defining 10 semantically pure chunks (`settings`, `watch`, `watch-extras`, `modals`, `audio-mode`, `live-chat`, `subtitles`, `gif-comments`, `no-translation`, `tv-enhancements`). `gif-comments` and `no-translation` now contain only their own features; heavy optional watch visuals moved to `watch-extras`, and TV resilience/scroll helpers moved to `tv-enhancements`.
- **Automated AST Runtime Bridge (`scripts/lib/runtime-bridge-plugin.mjs`):** Replaced 310 lines of hand-maintained inline ES5 proxy strings in `mods/rollup.config.js` with an Acorn AST generator reading `mods/core/runtimeBridge.js` and `mods/core/runtimeState.js`.
- **Unified npm Workspace & Dev/Prod Compiler Parity:** Consolidated 3 separate lockfiles into a single root npm workspace (`npm ci`), and updated `npm run build:dev` to use the same SWC ES5 compiler as production (unminified with inline sourcemaps).
- **Modular `settings/*.json` & Cross-Chunk Duplication Guard:** Split the 4,500-line `settings-manifest.json` into 9 clean per-section files under `settings/` assembled by `scripts/assemble-settings.cjs`, added a build-time guard blocking cross-chunk stateful imports (fixing a live cache duplication in `videoDetailsModal.js`), untracked 50 duplicate platform staging files (`dist/platforms/`, `webos/dist-service/`, `android/app/src/main/assets/chunks/`), and pruned 63 legacy sprint-receipt test files.
- **De-obfuscated `watchLazy.js`:** Restored clean, readable source code in `mods/chunks/watchLazy.js` and removed artificial `< 5 KB` source-size and em-dash (`U+2014`) lint rules.
- **Centralized Feature Utilities & Modularized Feature Monoliths:** Added `mods/shared/innertubeClient.js` (shared WEB `/youtubei/v1/*` client context & URL helper), centralized `extractVideoId`/`getCurrentVideoId` in `mods/shared/ytSelectors.js`, bridged `createBoundedLru` via `runtimeBridge.js`, migrated `webosNoReloadSpeed.js` onto `styleManager.js`, and split the 5 largest feature monoliths into clean submodules (`liveChat/`, `gifComments/`, `mostReplayedHeatmap/`, `sessionStability/`, `playbackRecovery/`).

### Tizen-First CI, Releases & Testing
- **Tizen-First CI & Carry-Forward Releases:** Made Samsung Tizen the primary gating target in CI and `release.yml`. Android and webOS steps run non-blocking in CI, and tagged releases automatically carry forward the previous release's Android `.apk` or webOS `.ipk` if either fails to build.
- **CI-Owned `dist/` & Fork Safety:** Removed the PR-blocking `dist/` diff check (`main` builds and commits `dist/` automatically) and guarded upstream publish/release jobs to `TizenDroid/axotube` so forks stay green.
- **4-Tier Test System:** Reorganized tests into `test:lint` (Tier 1, CI), `test:unit` + `test:output` + Node 4 checks (Tier 2, CI), `test:playwright` (Tier 3, local), and `test:tv` (`scripts/tv-smoke-check.cjs`, Tier 4, local physical TV LAN smoke test).
- **Multi-Locale Ready i18n (`en.json`):** Upgraded `mods/translations/t.js` to a multi-locale registry (shipping `en.json` only for now), wired manifest `labelKey`/`descriptionKey` lookups with fallback, and added `npm run check:i18n` for automatic future locale parity (e.g. `de.json`).
- **Updated AI & Contributor Docs:** Rewrote `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.gemini/settings.json`, `mods/AGENTS.md`, `service/AGENTS.md`, `CONTRIBUTING.md`, `docs/architecture.md`, and `docs/build-system.md` to eliminate doc drift and add `.github/dependabot.yml` with Node 4.4.4 major pins.
- **Formatted `mods/ui/ui.css` & Build-Time CSS Minification:** Unminified `mods/ui/ui.css` in source (930 readable lines) with build-time esbuild CSS minification in `mods/rollup.config.js`, decoupled brittle CSS tests from minified single-line strings, added Windows `EBUSY`/`EPERM`/`UNKNOWN` write retries in `scripts/build.mjs`, and added lint invariants verifying every `configRead(...)` key against `settings-manifest.json` and blocking broken Leanback icons.

### UI & Playback Audit Fixes (Migrated from v1.89.0)
- **Watch-Next HQ Thumbnails & Scrim (`hqThumbnails`, `hqThumbnailsFocusObserver`, `ui.css`):** Emit single preferred HQ entry in `buildHqThumbnails` so 2026 Leanback Watch-Next (`ytlr-pivot`) picks the upgraded image, allow focus-upgrade inside Watch-Next shelves while on `/watch`, and add a focus gradient scrim + badge contrast polish.
- **Badge-Safe Title Matching (`ytSelectors.js`):** Guard `findTileTitleElement()` with `TILE_NON_TITLE_ANCESTORS` so title replacement never overwrites `<yt-badge idomkey="label">` or metadata lines.
- **Responsive Like/Dislike Pill, Dynamic Heatmap & Performance Mode Fixes (`ui.css`, `mostReplayedHeatmap.js`, `theme.js`, `settings/`):** Sized Like/Dislike pill at responsive `3rem`, added dynamic heatmap height clearance (`12px–24px`), fixed stale `enableDimThumbnails` -> `enableReducedThumbnailBrightness` class sync, hid `ytlr-playback-preview` in `ultra` mode, hid legacy duplicate `enablePerformanceMode` row, removed checked-in Babel `_toConsumableArray` helpers and emoji from `Socials`, and replaced invalid Leanback icons (`FAST_FORWARD`, `LENS_BLACK`, `REFRESH` in `ButtonRenderer`).

## v1.88.0

### Playback, Scrolling & TV UI
- **Pre-stream Quality Lock (`preferredVideoQuality`):** Seeds `localStorage['yt-player-quality']` with a 30-day ceiling envelope at boot and on navigation, applies early `setPlaybackQualityRange('auto', named)` with 250ms polling and `nearestBelow` fallback, respects manual quality changes per `cpn`/`video_id`, and skips hover previews and Shorts.
- **3x Faster Scrolling & Rapid D-pad Queue (`scrollSpeed`, `enableRapidDpadQueue`):** Adds configurable Kabuki scroll speed presets (`1x` stock default up to `3x`) and queues rapid D-pad presses on `yt-virtual-list` (16ms drain tick when idle) so fast remote navigation never drops taps.
- **Chapter-Aligned SponsorBlock Progress Bar:** Aligns SponsorBlock segments cleanly inside YouTube TV's individual chapter segments using `__instance.props.chapter` ranges with matching rounded corners so colored blocks never spill across chapter gaps.
- **Creator-Hearted Comments (`enableCreatorHearts`):** Fetches creator-hearted comment state via signed-out `WEB` `/youtubei/v1/next` and annotates hearted comments in the TV comment panel.
- **Clean Watch Overlay (`enableCleanWatchOverlay`, off by default):** Optionally strips `app-quality-root` via `domBus` so older TVs render a translucent watch HUD instead of solid dark boxes.
- **Detached `<video>` Ghost-Audio Kill Switch (`enableDetachedMediaGuard`):** Tracks up to 20 media elements and force-pauses detached stragglers 1.2s after leaving the watch page.
- **TV Voice Search Capability Switch (`enableVoiceCapabilityFix`):** Enables `forceVoiceEnabled` on `tectonicConfig.featureSwitches` so the TV voice search button appears on supported Samsung TVs.

### Tizen Resilience, Low-RAM Optimization & Diagnostics
- **Failing Video-Server (GGC) Blacklist & Automatic Fallback (`enableCdnResilience`):** Persists failing `*.googlevideo.com` hosts across restarts (2-strike gate, 50-host cap) and automatically rewrites `mn=`/`fvip=`/`fallback_count` to a backup server on 7s stalls or HTTP 503 with 5-minute host pinning and POP code diagnostics.
- **Low-RAM `deviceBudget` & Adblock Fast-Paths (`enableDeviceBudget`):** Auto-classifies TVs (`lean`/`balanced`/`full`) to scale DeArrow and Creator Hearts caches/concurrency, and adds `WeakSet` payload deduplication, in-place `isInlinePlaybackNoAd` mutation, and URL-gated `Response.prototype.json` fast-paths in `adblock.js`.
- **Clean Back-Key Exit Lifecycle (`enableExitLifecycleFix`):** Cancels pending exit timers when backgrounded on Tizen multitasking and auto-dismisses zombie exit modals on resume.
- **1970 Cold-Boot TLS Guard, Bounded DNS & Server-Side JSON Ad Strip:** Prevents 1970 clock-skew cert persistence and allows hostname-verified upstream TLS during cold boot, caps DNS lookups at 2.5s with a 256-entry cache and `dns.resolve4` fallback, and strips InnerTube ads server-side in the local proxy.
- **UMP `STREAM_PROTECTION_STATUS` Diagnostics:** Parses part 58 from `/videoplayback` streams in the proxy and exposes bot-check status (`ok`/`pending`/`required`) in Diagnostics.
- **Tizen 5.0 `use.game.mode` Fix & WGT Release Audit (`scripts/audit-wgt.cjs`):** Removed `use.game.mode="true"` from `standalone/config.xml` (fixing Tizen 5.0 `<video>` `networkState = 0` hangs) and added an automated `.wgt` release audit script.

## v1.87.0

### Desktop Features Brought to YouTube TV
- **Desktop Live Chat & Replay overlay (`enableDesktopLiveChat`):** Brings live chat comments (and live chat replay for archived streams) back to YouTube TV with Top Chat / Live Chat switching, emojis, badges, SuperChats, memberships, pinned banners, 50-message ring buffer, `hideLivePolls` / `hideLiveSuperChats` / `enableCompactLiveChat` support, and TV remote D-pad / Blue-key / Channel-scroll navigation.
- **GIF Comments on normal videos (`enableGifComments`):** Hydrates animated WebP GIF comments inside the TV comments panel via lazy `WEB` continuation replay with aspect-ratio pre-sizing, `sortFilterSubMenuRenderer` fallback, a 6-decoder concurrency cap that re-hydrates on D-pad scroll, and full `img.src` teardown on panel close or video change.
- **Unified Desktop-style Like/Dislike segmented pill:** Redesigns the watch-page Like/Dislike buttons into YouTube Desktop's unified dark segmented pill showing both Like and Return YouTube Dislike counts permanently (`Like | Dislike`), with `aria-pressed="true"` active state styling, clean focus highlights, and live count refresh on toggle.

### TV Performance & Attestation Reliability
- **TV three-dot settings menu lag overhaul:** Eliminated hot-path forced reflows (`getComputedStyle`, `getClientRects`, `getBoundingClientRect`) during held D-pad navigation via `keyCode`-first guards, `keyDispatcher` event bucketing, `domBus` `attributeOldValue`-verified focus-class filtering, narrowed `panelShrink` observation, cached heatmap rects, and lighter default overlay shadows.
- **Tizen 5.5+ persisted UA auto-reset & unconditional attestation diagnostics:** Automatically clears stale persisted `Tizen 4.0` UA overrides on Tizen 5.5+ / Chromium 66+ under the `auto` profile and records BotGuard / InnerTube attestation endpoint statuses unconditionally in Diagnostics.
- **Multi-platform chunk parity:** Added `live-chat.js` and `gif-comments.js` lazy chunks across Tizen standalone/WGT packaging, webOS, Android TV, and jsDelivr CDN purge workflows.

## v1.86.4

### Proxy Mode & YouTube Attestation Fixes
- **Preserve real browser UA by default in Proxy Mode:** Disabled synthetic `userAgentSpoofing` (Cobalt UA spoofing) when running through the local proxy so BotGuard `GenerateIT` / PoToken attestation matches the TV's actual Chromium engine and avoids the ~1-minute QR / `ATTESTATION_REQUIRED` cutoff on Samsung Tizen 5.5 and 6.5.
- **Keep Google BotGuard interpreter URLs on HTTPS:** Updated proxy HTML/JS URL rewriting to leave `google.com/js/th/*`, `google.com/js/bg/*`, and `gstatic.com` BotGuard interpreter URLs on HTTPS instead of downgrading them to `http://` (which triggered 307 redirects and failed attestation).
- **Restore `__Secure-` / `__Host-` cookie visibility in `document.cookie`:** Updated `corsShim.js` and `service/proxy/authHeaders.js` so cookies stored as `__LocalSecure-` / `__LocalHost-` over plain HTTP on the LAN proxy are unprefixed back to `__Secure-` / `__Host-` when read by page scripts (`SAPISIDHASH` / `PAPISIDHASH` and BotGuard).
- **Strip mismatched `Sec-CH-UA*` Client Hints:** Stripped `sec-ch-ua*` headers whenever the proxy overrides `User-Agent`, preventing Client Hints vs. UA engine mismatches.
- **Hardened proxy HTTP client & DNS resilience:** Added IPv4-first DNS resolution (`family: 4` fallback), explicit request timeouts on BotGuard / InnerTube upstream calls, and a `/axotube/health` DNS status indicator.
- **Regression test coverage:** Added `tests/proxy-attestation-fixes.test.cjs` covering UA spoofing gating, HTTPS BotGuard URL preservation, cookie prefix round-tripping, Client Hints stripping, and proxy timeouts.
