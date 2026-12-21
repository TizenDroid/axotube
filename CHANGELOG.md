# Changelog

All notable changes to AxoTube are documented in this file.

Each release tag (`vX.Y.Z`) automatically pulls its matching `## vX.Y.Z` section from this file into the GitHub Release body (below `TBI_METADATA` and above GitHub's auto-generated changelog).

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
