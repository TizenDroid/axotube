# AxoTube runtime architecture

AxoTube enhances the YouTube TV application on Samsung Tizen, LG webOS (Homebrew),
and Android TV. The legacy browser bundle must remain compatible with older TV
runtimes (Chromium 38–47), while modern Chromium 88+ runtimes receive a smaller
ES2020 bundle without legacy polyfills. The Node service (and Android's Java
equivalents) provides pairing, phone configuration, remote commands, Smart Hub
preview caching, diagnostics, and DIAL; the standalone application packages these
alongside the browser bundles.

## Dual Browser Bundles (`legacy` & `modern`) & Per-Platform Tree-Shaking

`mods/rollup.config.js` emits two parallel browser bundles alongside the `userScript.js`
compatibility alias (byte-identical to `userScript.legacy.js`):

- `dist/userScript.legacy.js` — ES5 + legacy polyfills (`mods/entry.legacy.js`)
  for Chromium 38–47 (Samsung Tizen 4/5, older LG webOS).
- `dist/userScript.modern.js` — ES2020 (`mods/entry.modern.js`) with zero legacy
  polyfills for Chromium 88+ (modern Tizen, webOS 6+, Android TV WebView).

Compile-time platform tree-shaking (`AXOTUBE_PLATFORM=all|tizen|webos|android`)
injects `__AXOTUBE_PLATFORM__` and replaces non-target platform entrypoints via
`platformTreeShakePlugin`, producing smaller platform-specific bundles under
`dist/platforms/<platform>/` (`tizen`, `webos`, `android`) in addition to the
universal `dist/` bundles.

Both `service/proxy/bundleServe.js` (used by `service/proxy.js`) and
`android/.../LocalProxy.java` (`MainActivity.selectBundleForUserAgent`) select
`userScript.modern.js` when the request `User-Agent` reports Chrome/Chromium
major version >= 88, falling back to `userScript.legacy.js` otherwise.

## Staged Feature Registry & Crash-Loop Safe Mode (`mods/core/featureRegistry.js`)

`mods/userScript.js` imports `mods/core/runtimeBridge.js` and `mods/core/runtimeState.js` first (setting
`window.__AXOTUBE_REGISTRY_MANAGED__ = true` before any feature module evaluates),
then registers and boots all features in four ordered stages via `FeatureRegistry`:

1. `pre-boot` — `bootLoader`, `userAgentSpoofing`, `initActivePlatform`, `lowMemoryMode`, `youtubeTurbo`, `experimentalResolution`, `codecPreference`, `preStreamQualitySeed`.
2. `boot` — core UI, adblock, theme, `castReceiver`, `sessionStability`, plus lazy facades for `settings`, `browse-feeds`, `browse-ui`, `browse-extras`, and `tv-enhancements`.
3. `player` — `preferredVideoQuality`, `videoQueuing`, plus watch/route lazy facades (`watch`, `watch-playback`, `watch-extras`, `live-chat`, `gif-comments`, `no-translation`, `audio-mode`, `platform-webos`).
4. `idle` — deferred lazy facades (`idle-services`, `subtitles`, `modals`, `platform-android`) scheduled via `requestIdleCallback` / `setTimeout(150)`.

All 17 on-demand chunks are declared in `shared/chunks.json` and bridged via `mods/core/runtimeBridge.js` + `scripts/lib/runtime-bridge-plugin.mjs`.

Features with `enabledWhen` and `destroy` hooks react dynamically to `configChange`
events without reloading, and boot timings are exposed on `window.__AXOTUBE_BOOT_METRICS__`.

### Crash-Loop Safe Mode Watchdog

- **Client-side watchdog (`mods/ui/bootLoader.js`)**: Tracks consecutive failed
  or interrupted boots and publishes live state on `window.__AXOTUBE_BOOT_WATCHDOG__`
  (and `window.__AXOTUBE_SAFE_MODE__`). When Safe Mode triggers, `FeatureRegistry`
  only initializes features marked `safeModeEssential: true` (keeping settings,
  phone config sync, and diagnostics available) so the user can recover without
  reinstalling. `mods/features/standaloneDiagnostics.js` reads
  `window.__AXOTUBE_BOOT_WATCHDOG__` directly without importing `bootLoader.js`.
- **Service-side loader watchdog (`service/loader.js`)**: Verifies that a newly
  downloaded `core.js` update answers on `127.0.0.1:8081` before promoting it,
  automatically rolling back to the shipped `core.js` on load error, crash loop,
  or health-check timeout, and exposing watchdog counters through
  `service/diagnostics.js`.

## Native YouTube commands

`mods/shared/nativeCommand.js` owns discovery and caching of the native
`window._yttv` command resolver. Casting, phone control, playback UI, Smart Hub
deep links, and picture-in-picture dispatch through this module. The resolver
can appear late or be replaced after navigation.

- Dispatch a command **once** when a callable resolver is present.
- A resolver returning `undefined` can mean success; never retry based on its
  return value.
- The readiness helper distinguishes an unavailable resolver from a command
  actually invoked. The phone command queue ACKs only after invocation.
- `mods/resolveCommand.js` supplies AxoTube's custom-command patch. This
  patch must remain idempotent when the native resolver is rediscovered.
- The separate native action-router discovery in
  `mods/ui/customCommandExecution.js` serves a different purpose.

## YouTube response transformations (Single-Pass AST Visitor)

`mods/shared/responsePipeline.js` installs the single `JSON.parse` interception
and runs a **single-pass AST visitor engine** (`registerNodeVisitor(rendererTypes, fn, options)`)
so features share one bounded traversal instead of walking large YouTube JSON
payloads repeatedly:

- Visitors subscribe to specific renderer keys (e.g., `tileRenderer`,
  `videoRenderer`, `gridVideoRenderer`, or `*`) with optional `priority` and
  `shouldRun(root, meta)` endpoint filters.
- Returning `REMOVE_NODE` prunes the matched node and automatically cleans up
  empty single-key array wrappers without double-counting `removedCount`.
- Traversal enforces a `WeakSet` cycle guard, a `MAX_TRAVERSAL_DEPTH` cap (60),
  per-visitor error isolation, and publishes runtime counters to
  `window.__AXOTUBE_PIPELINE_METRICS__`.
- `mods/features/libraryTabHider.js` hides the Library tabs picked in
  `hiddenLibraryTabs` (none by default). It handles both shapes YouTube sends: a
  tab row, and tiles in a shelf. A shelf left empty is removed. In a tab row the
  open tab stays when no other tab carries content, or the page would be blank.
- `mods/shared/videoBadges.js` reads the badges of a video card (`readBadges`,
  `badgeCategories`) for any card type. `mods/features/badgedVideoHider.js` uses
  it to remove members-only videos (`hideMembersOnlyVideos`), videos to rent or
  buy (`hidePaidVideos`) and free films (`hideFreeWithAdsVideos`), all off by default, and
  rows that would be left empty. `mods/features/qualityBadgeHider.js`
  (`hideQualityBadges`, off by default) uses `removeBadges` to take the
  resolution and auto-dubbed badges off the card. It has a later priority, so
  filters that remove a video by its badge must stay below 60. Other badges are
  kept and logged once each in the `filters` log.
- Legacy non-tree-walk transforms remain supported through
  `registerResponseHook(fn, options)` and `installResponsePipeline(filters)`
  (including `mods/features/adblock.js` and `mods/ui/customGuideAction.js`).
- `mods/features/channelShelfHider.js` removes rows made mostly of channel tiles
  (`hideChannelShelves`, off by default). It checks where the tiles lead, not the
  translated title, and skips search results and channel grids.
- `mods/features/musicShelfHider.js` removes the YouTube Music row from Home only
  (`hideMusicShelf`, off by default). It looks for a link to the music section
  (`FEmusic*`, `FEtopics_music*`) in the row, not at the translated title.
- `mods/features/specialPlaylistHider.js` removes the Watch Later and Liked Videos
  playlists as rows (`hiddenSpecialPlaylistShelves`) and as tiles
  (`hiddenSpecialPlaylistTiles`). Both lists are empty by default, and its visitors
  are skipped while they are.

`mods/features/subscriptionFilter.js` is a visitor for one page only: it removes
the videos of the channels in `subscriptionHiddenChannels` from Subscriptions
responses. A response is one when its `browse_id` tracking parameter says so, or
when it names no page and Subscriptions is open. Tiles are matched by the shown
name and by the uploader, which is looked up through oEmbed. Names are compared
without case and spaces, because YouTube translates channel names in some places
only ("Cloud Kid" on the tab, "CloudKid" on the tile). While the list is
empty its `shouldRun` returns false. The channel list in the settings is built by
`mods/ui/settings/subscriptionChannels.js` when that screen is opened, from the
channel tabs of the Subscriptions page. The phone page shows the same list: its
`GET /api/subscription-channels` makes the next `GET /api/command` answer carry
`wantsChannels`, and `mods/features/webConfig.js` then posts the list back. The
service keeps it in memory only. The drag list of the sidebar order works the same
way, with `/api/sidebar-entries` and `wantsSidebar`, and so does the state of the
sleep timer, with `/api/sleep-timer` and `wantsSleepTimer`.
- `mods/features/channelHider.js` removes the videos of the channels in
  `hiddenChannels` from every page, and any shelf that this empties. The long-press
  entry "Hide This Channel" fills the list. It matches names with
  `isCardOfChannels` from `subscriptionFilter.js`, but looks up no uploaders
  itself. While the list is empty its `shouldRun` returns false.
- `mods/features/homeReload.js` reloads Home with YouTube's `SOFT_RELOAD_PAGE`
  signal, because YouTube shows a loaded Home again without a request. After "Hide
  This Channel" the open browse page reloads at once; after a change to a setting in
  `HOME_FILTER_KEYS`, Home reloads when it opens next. A new setting that takes
  something off Home belongs in that list.
- `mods/features/viewCountHider.js` (`hideViewCounts`, off by default) removes the
  view count from tiles. It finds the count by the play icon, the spoken label or
  the field name, never by a translated word. Live viewer numbers stay.
- `mods/features/longPressMenu.js` adds AxoTube's long-press entries in two ways.
  Tiles that carry their menu get them while the page is parsed (`addLongPress`).
  Home tiles only point to the `PAcontext_menu` panel, which YouTube loads through
  `get_panel` on long press; a visitor on `engagementPanelSectionListRenderer`
  adds the entries to that answer.

`mods/features/playlistEndStopper.js` (`enableStopAtPlaylistEnd`) edits the
`/next` response of a playlist's last video. An autoplay set whose endpoint does
not carry the playlist's own id loses its `autoplayVideoRenderer`, so the app
stops, and the overlay keeps only the Replay card. `nextVideoRenderer` must stay:
without it the app leaves the player.

The original parser retains its native argument forwarding, reviver, receiver,
thrown syntax errors, and primitive results. Filters only operate on parsed
response objects, and a failed filter or visitor never stops later ones. YouTube
sometimes retains `JSON.parse` through `_yttv` module references; those
references are rebound to the same interception.

`JSON.stringify` is also intercepted to add a playback-context flag only
during serialization; caller-owned objects are restored afterwards.

## Player and media lifecycle (`PlayerController` Event Bus)

`mods/shared/playerLifecycle.js` exports the singleton **`PlayerController`**
event bus backed by **one** shared `MutationObserver` (for `<video>` mount/unmount
and overlay open/close transitions) and **one** shared `<video>` event listener
set, alongside backward-compatible `watchPlayer`, `watchVideo`, and
`watchVideoId` helpers.

- Events: `videoChange`, `play`, `pause`, `ended`, `timeTick` (throttled to
  250ms), `seek`, `rateChange`, `overlayOpen`, and `overlayClose`.
- API: `on(event, handler)`, `off(event, handler)`, `getState()`,
  `notifyVideoChange(videoId)`, `notifyOverlayState(isOpen, source)`, `start()`,
  and `stop()`.
- Subscribers (playback speed, preferred quality, SponsorBlock, Live Tweaks,
  auto frame rate, playback recovery, OLED Audio-Only Mode, Tizen Smart Hub
  Preview, and Android Watch Next) still own their own feature policy. A
  replacement player releases listeners from its predecessor, and auto frame
  rate never resumes a different, viewer-paused, or newly navigated video after
  a delayed frame-rate switch.

### Centralized YouTube TV Selector Registry (`mods/shared/ytSelectors.js`)

`mods/shared/ytSelectors.js` is the ES5 / Chromium 38–47 safe single source of
truth for YouTube TV Leanback DOM selectors (`YT_SELECTORS`: video, player,
progress bar, overlays, tiles, live badges/chat), providing ordered fallback
resolution (`queryOne`, `queryAll`), overlay visibility/closing detection
(`isElementClosingOrHidden`, `hasOpenOverlayInDom`), and a non-throwing DOM
drift check (`checkSelectorHealth()`) published to
`window.__AXOTUBE_SELECTOR_HEALTH__` and surfaced by
`mods/features/standaloneDiagnostics.js`.

### SponsorBlock Modular Architecture (`mods/features/sponsorblock/`)

`mods/features/sponsorblock.js` is a thin orchestrator facade delegating to four
focused submodules:

- `mods/features/sponsorblock/fetcher.js` — Segment fetching with fallback API
  servers, bounded in-memory caching, `poi_highlight` / `full` sponsor segment
  extraction, and anonymous community voting (`voteOnSegment`).
- `mods/features/sponsorblock/skipper.js` — Segment matching, chained auto-skip
  calculation with keyframe retry margins, a **5-second Undo Skip** window
  (`UNDO_WALL_MS = 5000`, `enableSponsorBlockUndoSkip`) with per-video session
  exemption so undone segments are not re-skipped, and Jump-to-Highlight support.
- `mods/features/sponsorblock/hud.js` — Undo Skip toast and Left/Back key
  capture (suppressed when overlays are open), the Full-Sponsor video badge
  (`#axo-sb-full-badge`, `enableSponsorBlockFullBadge`), and TV segment
  upvote/downvote feedback.
- `mods/features/sponsorblock/controller.js` — `SponsorBlockHandler` playback
  lifecycle, seek retries, settle window, session undo exemption, and
  chapter-aware CSS progress-bar rendering.

### Live Stream Edge Sync & Compact Chat (`mods/features/liveTweaks.js`)

Subscribes to `PlayerController` to detect active live streams:

- Renders a subtle corner drift pill (`#axo-live-drift-pill`) when live edge
  drift exceeds `10` seconds (`enableLiveEdgeSync`) and exports
  `jumpToLiveEdge()` to snap back to the live edge.
- Applies live CSS body classes (`axo-compact-live-chat`,
  `axo-hide-live-superchats`, `axo-hide-live-polls`) driven by
  `enableCompactLiveChat`, `hideLiveSuperChats`, and `hideLivePolls`.

### OLED Screen-Off / Audio-Only Mode (`mods/features/audioMode.js`)

Audio-Only Mode mounts a pure `#000000` full-screen blackout overlay (`#axo-audio-mode-overlay`)
for OLED burn-in protection while audio playback continues:

- Optional dim anti-burn-in HUD (`#axo-audio-mode-hud`) displaying the clock and
  current title/channel, drifting every 45 seconds across 8 non-overlapping safe
  coordinates and updating live on `PlayerController` `videoChange` events.
- Optional bandwidth saver (`audioModeDropVideoQuality`) that drops video
  quality to `tiny`/`small` while blacked out and restores the previous quality
  (or `auto`) on the live player upon wake.
- Capture-phase `keydown` listener that passes through Volume (`447`–`449`,
  `173`–`175`) and Play/Pause (`179`, `415`, `19`) keys without waking, and
  consumes any other key to wake cleanly.

### Sleep Timer (`mods/features/sleepTimer.js`)

One timer with the modes 10 to 1440 minutes and "end of video". It lives in the
`audio-mode` chunk, next to Audio-Only Mode:

- `sleepTimer/picker.js`: the time picker (Settings row and the player's three-dot
  menu, action `AXO_SLEEP_TIMER_SHOW`). Up/Down changes the time in 10-minute
  steps; the last time is kept in the setting `sleepTimerMinutes`. The remote
  shortcut `cycleSleepTimer` still steps through `SLEEP_TIMER_MODES`; only this
  one shows the new time in a toast.
- The phone page draws the same picker for `sleepTimerMinutes` (control
  `sleepTimer`). Its buttons send the command `sleepTimer` with a `mode` at once,
  without Save changes. The service drops the command when YouTube does not take it
  within 40 seconds, so no timer starts later by surprise. Tizen and webOS only:
  the Android control server has no such route.
- `sleepTimer/dialog.js`: the full-screen dialog with a row of buttons, used by
  the picker and by the end screen (Keep watching / Leave YouTube). Videos cannot
  start while the end screen is open. `sleepTimerExitApp` skips the end screen.
- The clock is checked every minute. A timer that ran out more than two minutes
  ago, because the TV was asleep, is dropped.
- A running timer survives a page reload (`sessionStorage`); then
  `audioModeLazy.js` loads the chunk at startup. Closing the app ends it.

## Sidebar (`mods/ui/customGuideAction.js`, `mods/features/sidebarLayout.js`)

- `customGuideAction.js` hides entries and channels in the guide response, and
  reloads the guide when a sidebar setting changes.
- `sidebarLayout.js` is a response hook, so it runs after that filter: it adds the
  pinned channels, sorts the first section, removes the account row from `topbar`,
  and adds the pin button to channel pages. Pinned channels therefore stay when
  *Hide sidebar channels* is on. With the default settings it changes nothing.
- `sidebarContentsOrder` holds page ids (or the icon name for entries without a
  page). Entries it does not name follow at the end. `sidebarPinnedChannels` holds
  `<channel id>|<name>`, because list settings can only store strings.
- `mods/ui/settings/sidebarOrder.js` draws *Sort sidebar* from the last guide seen.

## Modular Node 4 Service, Proxy & Hardened SDB/CDP Injection (`service/`)

All non-vendor `service/**/*.js` files are strictly **Node 4 ES5** (verified by
`acorn` `ecmaVersion: 5`) and bundled into `dist/service.js` and
`standalone/service/dist/core.js`:

- **`service/routes/`** — Modular Express route mounts wired by `service/service.js`:
  `auth.js` (QR/6-digit pairing & token validation), `config.js` (revisioned
  compare-and-swap config API), `diagnostics.js` (TV/phone diagnostics, text
  export, QR GIF, and third-party API latency telemetry), `preview.js` (Samsung
  Smart Hub preview cache), and `updates.js` (bundle & service self-updater status).
- **`service/devAccess.js`** — Developer access: a paired computer runs JavaScript in
  the YouTube page and gets the answer back (`scripts/tv-eval.cjs`). Off by default,
  in memory only, and off again after two hours, after standby and at every start of
  the standalone app (a TizenBrew module start is not noticed). The phone page
  can only ask; the TV page turns it on (loopback plus its `Origin`), and a run always
  needs the pairing token. Runs use the launcher's debugger session, or the page
  itself (`mods/features/devAccess.js`) when there is none.
- **`service/proxy/`** — Modular content proxy helpers wired by `service/proxy.js`:
  `authHeaders.js` (auth/origin/CORS header management), `bundleServe.js`
  (UA-aware `userScript.modern.js` vs. `userScript.legacy.js` selection and
  serving), and `rewrite.js` (HTML/CSP rewriting and script tag injection).
- **`service/cdp/`** — Hardened direct-injection pipeline for Samsung Tizen
  (`sdb.js`, `websocket.js`, `cdp.js`, `launcher.js`) supporting binary `sdbd`
  on port `26101`, `maxdata`/`A_OKAY` pacing, Chromium 47–108+ CDP fallback,
  idempotent re-injection watchers, and structured launch telemetry exposed via
  `service/diagnostics.js`. See [docs/sdb-injection.md](sdb-injection.md) for the
  full protocol and state-machine details.

## Settings Manifest, Config Policy & Host Protocol

- `settings/*.json` (assembled into `settings-manifest.json` by `scripts/assemble-settings.cjs`) is the single source of truth for all **225 settings**
  (defaults, types, enums, ranges, UI sections/groups, capability gates, and
  migrations). `scripts/build-web-pages.cjs` generates `config-schema.json`
  and `service/web/config-ui.json` from it, and `scripts/build-web-pages.cjs`
  syncs `service/webConfigPage.js` and `service/diagnosticsPage.js`.
- `shared/configPolicy.js` validates settings for both bundled browser and Node
  runtimes; browser-side storage is in `mods/config.js`, and on-device stores live
  in `service/service.js` and `android/.../ConfigStore.java`.
- `shared/host-protocol.json` defines the shared HTTP protocol contract (ports
  `8081` proxy and `8090` control server, pairing/auth headers, config endpoints,
  commands, diagnostics, and DIAL endpoints) enforced across Node and Android.
- `mods/ui/settings.js` is a thin native TV Settings facade delegating
  manifest-driven tree construction to `mods/ui/settings/treeBuilder.js`,
  row/modal/stepper rendering to `mods/ui/settings/renderers.js`, and
  `SETTINGS_*` action dispatch to `mods/ui/settings/actions.js`.
- `mods/features/webConfig.js` and `mods/shared/nativeHost.js` handle TV/phone
  synchronization and host bridge calls.

The control server treats config revisions as compare-and-swap tokens:

- An accepted changed config advances the revision and is persisted before
  success is returned; an identical snapshot does not advance it.
- A stale revision is rejected with HTTP 409, rather than acknowledging a
  discarded overwrite.
- The TV preserves locally edited keys when it reloads a newer server
  revision, then attempts a new write with that revision.
- A phone page using the revision-aware request reloads settings on conflict.
  The plain-object `/api/config` request is retained for older clients.
- `/api/*`, `/axotube/config`, and `POST /axotube/preview` allow loopback TV
  requests directly and require a paired bearer/header token for LAN clients.
  Pairing and DIAL are independent of these revision rules.

### Persistence & Storage Key Registry

| Store | Key / File | Purpose |
| --- | --- | --- |
| `localStorage` | `axotube:config:v2` | Revisioned user settings envelope (225 settings, migrated by `shared/configPolicy.js`). |
| `localStorage` / `sessionStorage` | `axotube:boot:watchdog` | Consecutive boot-failure counter used by `mods/ui/bootLoader.js` to trigger Crash-Loop Safe Mode. |
| `localStorage` | `axotube:video-uploaders:v1` | Channel names of up to 800 videos, looked up for the Subscriptions filter (`subscriptionFilter.js`). |
| `sessionStorage` | `axotube:sleepTimer` | Running sleep timer (mode and end time), so a page reload does not lose it (`sleepTimer.js`). |
| `localStorage` | `yt-player-quality` | Pre-stream preferred resolution seed read by YouTube's player at boot (`preferredVideoQuality.js`). |
| `localStorage` | `tt-problem-cdns-v1` | Persistent journal of failing `*.googlevideo.com` CDN hosts (`cdnResilience.js`). |
| Service disk | `axotube-launch.json` | Persisted standalone launch/injection mode settings (`service/launchSettings.js`). |
| Service disk | `service-core.json` | Active self-updated `core.js` manifest and rollback metadata (`service/loader.js`, `service/serviceUpdater.cjs`). |
| Service disk | `axotube-leaf-cert.json` | Cached local TLS leaf certificate managed by `service/shared/certGuard.cjs`. |

## Platform modularization (`mods/platforms/`)

Platform detection, capability flags, and platform-specific feature packs are
isolated under `mods/platforms/` and tree-shaken per build target via
`__AXOTUBE_PLATFORM__`:

- `mods/platforms/tizen/` — Samsung Tizen (`window.tizen`): UA override and app
  exit (`index.js`), customizable remote shortcuts for ColorF0–F3, Info, and
  Channel Up/Down (`remoteShortcuts.js`), `tizen.power` screen-wake plus
  Tizen 4/5 hardware auto-tuning (`powerAndTuning.js`), and Samsung Smart Hub
  Preview Suggestions & tile deep-link handler (`smartHubPreview.js`, using
  `registerNodeVisitor`, `webapis.preview.setPreviewData`, `POST /axotube/preview`,
  `appcontrol`, and `webapis.preview.setActionDataEventListener`).
- `mods/platforms/webos/` — LG webOS (`webOSSystem` / `PalmSystem` / `Web0S` UA):
  platform entrypoint (`index.js`), webOS 25+ cast wake-up blocker
  (`castBlock.js`), `webOSRelaunch` deep-link handler (`relaunch.js`),
  screensaver keep-alive fix (`screensaverFix.js`), Magic Remote wheel
  seek/volume, pointer auto-hide, middle-click Video Details, and LG color keys
  (`magicRemote.js`), and Luna Service Bridge hardware profiling plus optional
  native LG toasts (`lunaBridge.js`).
- `mods/platforms/android/` — Android TV (`Android` UA, `h5vcc.tizentube`, or
  `AndroidBridge`): `window.AndroidBridge` wrapper for native Auto Frame Rate,
  system Picture-in-Picture, and hardware codec/HDR detection (`bridge.js`),
  Android `MediaSession` metadata and transport control sync (`mediaSession.js`),
  and Android TV Home Screen Channels & Watch Next publisher (`homeChannel.js`,
  `enableAndroidHomeChannel`). Paired with native `MainActivity.java`,
  `ControlServer.java`, `DialServer.java`, `LocalProxy.java`, `BundleStore.java`,
  and `SmartChannelPublisher.java`.
- `mods/platforms/shared/remoteShortcuts.js` — Shared shortcut dispatcher used
  by both Tizen and webOS remote handlers.
- `mods/platforms/index.js` — Unified registry exporting `PLATFORMS`,
  `detectPlatform()`, `getPlatform()`, `getPlatformCapabilities()`,
  `isTizen()`, `isWebOS()`, `isAndroid()`, and `initActivePlatform()`, with a
  `browser` fallback when no TV runtime is detected.

`mods/userScript.js` runs `initActivePlatform()` during `pre-boot` so only the
active platform's hooks run, and `mods/ui/settings.js` reads
`getPlatformCapabilities()` to gate platform- and service-specific menus.

## Release Pipeline & Verification

- **Unified Release Workflow (`.github/workflows/release.yml`)**: Triggered on
  `v*` tags (or manual dispatch), builds and attaches the Samsung Tizen `.wgt`,
  npm/CDN bundle tarball, LG webOS `.ipk` + `org.axotube.tv.manifest.json`,
  Android TV `.apk`, and a verified `SHA256SUMS.txt` checksum manifest.
- **Local Verification**: `npm test` runs the full regression suite (`tests/unit/`, `tests/output/`, plus local `tests/playwright/`)
  including browser/Node runtime fixtures, ES5/ES2020 Acorn syntax checks, SDB/CDP
  injection simulations, and webOS IPK tests. Use `npm run build` for universal
  and platform bundles, `npm run build:standalone` for standalone WGT artifacts
  (`AXOTUBE_PLATFORM=tizen`), and `npm run build:webos` for LG webOS artifacts
  (`AXOTUBE_PLATFORM=webos`).

Only real TV hardware can establish final performance and compatibility with
the actual native `_yttv` runtime.
