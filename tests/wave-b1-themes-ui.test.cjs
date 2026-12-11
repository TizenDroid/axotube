"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { blankSyntax } = require("./support/module-source.cjs");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// ---- 1. Themes & Proper Backgrounds ----

function evalTheme(cfg) {
  const src =
    blankSyntax(read("mods/shared/scheduler.js")) +
    "\n" +
    blankSyntax(read("mods/shared/eventBus.js")) +
    "\n" +
    blankSyntax(read("mods/shared/styleManager.js")) +
    "\n" +
    blankSyntax(read("mods/ui/theme.js")).replace(/export default updateStyle;?/, "") +
    "\n;initTheme(); return { computeThemeTokens };";
  const made = [];
  const head = { children: [], appendChild(n) { this.children.push(n); } };
  const doc = {
    head,
    createElement: () => {
      const el = { textContent: "", id: "" };
      made.push(el);
      return el;
    },
    getElementById: () => null,
    querySelector: () => null,
  };
  const api = new Function("configRead", "document", "window", "getComputedStyle", "setTimeout", src)(
    (k) => cfg[k],
    doc,
    { addEventListener() {} },
    () => ({ color: "rgb(255,255,255)" }),
    () => 0,
  );
  return { css: made[0].textContent, api };
}

test("theme.js defines :root CSS custom properties derived from routeColor and styles 2026 Leanback containers", () => {
  const { css, api } = evalTheme({ useCustomBackground: false, routeColor: "#3b0505", textTheme: "blue" });
  const tokens = api.computeThemeTokens("#3b0505", "blue");
  assert.equal(tokens.bg, "#3b0505");
  assert.equal(tokens.surface, "#4d1717");
  assert.equal(tokens.surfaceElevated, "#592323");
  assert.equal(tokens.textPrimary, "#8ab4ff");

  assert.ok(/--axo-bg:\s*#3b0505/.test(css));
  assert.ok(/--axo-surface:\s*#4d1717/.test(css));
  assert.ok(/--axo-surface-elevated:\s*#592323/.test(css));
  assert.ok(css.indexOf("--axo-scrim:") !== -1);
  assert.ok(/--axo-text-primary:\s*#8ab4ff/.test(css));
  assert.ok(/--axo-text-secondary:\s*#6f96e8/.test(css));

  assert.ok(css.indexOf("ytlr-surface-page") !== -1);
  assert.ok(css.indexOf("ytlr-classic-search-page") !== -1);
  assert.ok(css.indexOf("ytlr-welcome-immersive-value-prop") !== -1);
  assert.ok(css.indexOf("ytlr-app-background-container::before") !== -1);
  assert.ok(css.indexOf("ytlr-animated-overlay") !== -1);
  assert.ok(css.indexOf("yt-overlay-toast-renderer") !== -1);
  assert.ok(css.indexOf("ytlr-ghost-box") !== -1);

  // Zero ephemeral DOM scraping classes
  assert.equal(css.indexOf(".zylon-focus"), -1);
  assert.equal(css.indexOf(".zylon-hidden"), -1);
  assert.ok(css.indexOf("yt-formatted-string") !== -1);
});

test("ui.js THEME_KEYS includes useCustomBackground so toggling custom background updates immediately", () => {
  const uiSrc = read("mods/ui/ui.js");
  assert.ok(/THEME_KEYS\s*=\s*\{[\s\S]*?useCustomBackground:\s*true/.test(uiSrc));
});

// ---- 2. UI Stylesheet (ui.css) ----

test("ui.css targets 2026 thumbnails, toasts, Watch pivot anti-nesting, theme vars, and has zero dead .ytLr* classes", () => {
  const uiCss = read("mods/ui/ui.css");
  assert.ok(uiCss.indexOf("body.axo-dim-thumbnails ytlr-thumbnail-details") !== -1);
  assert.ok(uiCss.indexOf("body.axo-dim-thumbnails .zylon-focus ytlr-thumbnail-details") !== -1);
  assert.ok(uiCss.indexOf("yt-overlay-toast-renderer") !== -1);
  assert.ok(uiCss.indexOf("ytlr-pivot ytlr-section-list-renderer") !== -1);
  assert.ok(uiCss.indexOf("var(--axo-surface") !== -1);
  assert.ok(uiCss.indexOf("ytlr-progress-bar") !== -1 && uiCss.indexOf("idomkey") === -1);
  assert.ok(uiCss.indexOf("ytlr-playhead") !== -1);
  assert.ok(uiCss.indexOf("ytlr-overlay-panel-header-renderer") !== -1);
  assert.equal(/\.ytLr[A-Z]/.test(uiCss), false, "no dead .ytLr* Closure class selectors");
});

// ---- 3. Custom Video Player UI ----

test("customUI.js uses single-pass DFS for minified 2026 container and hooks onWatchEnter", () => {
  const src = read("mods/ui/customUI.js");
  assert.equal(src.indexOf("deepFindContainer(20000, true)"), -1, "no dead strict=true double pass");
  assert.ok(src.indexOf("onWatchEnter") !== -1);

  let patched = false;
  function minifiedContainer() {
    var x = "TRANSPORT_CONTROLS_BUTTON_TYPE_FEATURED_ACTION";
    var y = "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS";
    return x + y;
  }
  const win = { _yttv: { fW: minifiedContainer }, addEventListener() {} };
  const doc = { readyState: "complete", querySelector: (s) => (s === "ytlr-player" ? {} : null) };
  const fn = new Function(
    "t",
    "extractAssignedFunctions",
    "configRead",
    "configChangeEmitter",
    "ButtonRenderer",
    "isSpeedControlAllowed",
    "getLoopButtonLabel",
    "scheduleTimeout",
    "onWatchEnter",
    "subscribeRoute",
    "window",
    "document",
    "location",
    blankSyntax(src) + "\ninitCustomUI(); return window._yttv.fW !== orig;",
  );
  // Verify container replacement works directly on minified key fW
  const res = new Function(
    "orig",
    "t",
    "extractAssignedFunctions",
    "configRead",
    "configChangeEmitter",
    "ButtonRenderer",
    "isSpeedControlAllowed",
    "getLoopButtonLabel",
    "scheduleTimeout",
    "onWatchEnter",
    "subscribeRoute",
    "window",
    "document",
    "location",
    blankSyntax(src) + "\ninitCustomUI(); return window._yttv.fW !== orig;",
  )(
    minifiedContainer,
    (k) => k,
    () => [],
    (k) => k === "enablePatchingVideoPlayer",
    { addEventListener() {} },
    () => ({}),
    () => true,
    () => "Loop",
    () => () => {},
    () => () => {},
    () => () => {},
    win,
    doc,
    { hash: "#/watch?v=abc" },
  );
  patched = res;
  assert.equal(patched, true);
});

// ---- 4. Panel Shrink ----

test("panelShrink.js passes preferNonceStyle and detects 2026 closing states (zylon-hidden, aria-hidden, opacity 0)", () => {
  const src = read("mods/features/panelShrink.js");
  assert.ok(src.indexOf("preferNonceStyle: true") !== -1);

  const api = new Function(
    "configRead",
    "configChangeEmitter",
    "queryOne",
    "isElementClosingOrHidden",
    "subscribeDom",
    "subscribeElement",
    "setStyle",
    "removeStyle",
    "subscribeRoute",
    "scheduleTimeout",
    "window",
    "document",
    "location",
    blankSyntax(src) + "\nreturn { engagementPanelOpen };",
  )(
    () => true,
    { addEventListener() {} },
    null,
    undefined,
    null,
    null,
    () => {},
    () => {},
    null,
    () => () => {},
    {},
    { body: null, getElementById: () => null, querySelector: () => null },
    { hash: "" },
  );

  const makePanel = (inner) => ({ querySelector: (s) => (s === "ytlr-animated-overlay" ? inner : null) });
  assert.equal(api.engagementPanelOpen(makePanel({ classList: { contains: (c) => c === "zylon-hidden" } })), false);
  assert.equal(api.engagementPanelOpen(makePanel({ getAttribute: (a) => (a === "aria-hidden" ? "true" : null) })), false);
  assert.equal(api.engagementPanelOpen(makePanel({ style: { opacity: "0" } })), false);
  assert.equal(api.engagementPanelOpen(makePanel({ style: { opacity: "1" } })), true);
});

// ---- 5. Clock ----

test("clock.js uses isPlayerControlsVisible and preferNonceStyle", () => {
  const src = read("mods/features/clock.js");
  assert.ok(src.indexOf("preferNonceStyle: true") !== -1);
  assert.equal(src.indexOf(".ytLrWatchDefaultControlsVisible"), -1);

  let controlsVisible = false;
  const api = new Function(
    "configRead",
    "configChangeEmitter",
    "subscribeDom",
    "getCurrentPlayer",
    "getCurrentVideo",
    "onWatchEnter",
    "onWatchLeave",
    "formatClock",
    "hasOpenOverlayInDom",
    "isPlayerControlsVisible",
    "setStyle",
    "removeStyle",
    "subscribeRoute",
    "scheduleTimeout",
    "document",
    "window",
    blankSyntax(src) + "\nreturn { isOverlayOrControlsVisible };",
  )(
    () => false,
    { addEventListener() {} },
    null,
    () => null,
    () => null,
    null,
    null,
    () => "12:00",
    () => false,
    () => controlsVisible,
    () => {},
    () => {},
    null,
    () => () => {},
    { querySelector: () => null },
    { location: { hash: "#/watch?v=abc" } },
  );

  assert.equal(api.isOverlayOrControlsVisible(), false);
  controlsVisible = true;
  assert.equal(api.isOverlayOrControlsVisible(), true);
});

// ---- 6. Thumbnail Fallback & HQ Focus Observer ----

test("thumbnailFallback.js supports vi_webp, i9.ytimg.com, and 2026 background-image step-down probing", () => {
  const shared = blankSyntax(read("mods/shared/hqThumbnails.js"));
  const src = blankSyntax(read("mods/features/thumbnailFallback.js"));
  const cache = new Function(blankSyntax(read("mods/shared/boundedCache.js")) + "\nreturn createBoundedCache;")();
  const api = new Function(
    "createBoundedCache",
    "subscribeDom",
    shared + "\n" + src + "\nreturn { onThumbnailImageEvent, probeBackgroundThumbnail, extractYtimgVideoId, extractYtimgFile };",
  )(cache, null);

  assert.equal(api.extractYtimgVideoId("https://i9.ytimg.com/vi_webp/dQw4w9WgXcQ/maxresdefault.webp"), "dQw4w9WgXcQ");
  assert.equal(api.extractYtimgFile("https://i9.ytimg.com/vi_webp/dQw4w9WgXcQ/maxresdefault.webp"), "maxresdefault.jpg");

  // Background-image 120x90 placeholder steps down from maxresdefault.webp to sddefault.jpg
  const el = {
    tagName: "YTLR-THUMBNAIL-DETAILS",
    isConnected: true,
    style: { backgroundImage: 'url("https://i.ytimg.com/vi_webp/dQw4w9WgXcQ/maxresdefault.webp")' },
  };
  const FakeImage = function () {
    const self = this;
    Object.defineProperty(this, "src", {
      set(val) {
        if (val.indexOf("maxresdefault") !== -1) {
          self.naturalWidth = 120;
          self.naturalHeight = 90;
          if (self.onload) self.onload.call(self);
        } else {
          self.naturalWidth = 640;
          self.naturalHeight = 480;
          if (self.onload) self.onload.call(self);
        }
      },
    });
  };
  assert.equal(api.probeBackgroundThumbnail(el, FakeImage), true);
  assert.equal(el.style.backgroundImage, 'url("https://i.ytimg.com/vi/dQw4w9WgXcQ/sddefault.jpg")');
});

// ---- 7. Avatar Quality ----

test("avatarQuality.js upgrades =wN-hN and -sN- tokens while leaving banners untouched", () => {
  const src = blankSyntax(read("mods/features/avatarQuality.js"));
  const api = new Function(src + "\nreturn { upgradeAvatarEntry };")();

  const wh = { url: "https://yt3.ggpht.com/abc=w88-h88-c-k-no", width: 88, height: 88 };
  api.upgradeAvatarEntry(wh);
  assert.equal(wh.url, "https://yt3.ggpht.com/abc=w176-h176-c-k-no");
  assert.equal(wh.width, 176);

  const dash = { url: "https://lh3.googleusercontent.com/xyz-s68-c-k", width: 68, height: 68 };
  api.upgradeAvatarEntry(dash);
  assert.equal(dash.url, "https://lh3.googleusercontent.com/xyz-s176-c-k");
  assert.equal(dash.height, 176);

  const banner = { url: "https://yt3.ggpht.com/banner=w1060-h200-fcrop64=1", width: 1060, height: 200 };
  api.upgradeAvatarEntry(banner);
  assert.equal(banner.url, "https://yt3.ggpht.com/banner=w1060-h200-fcrop64=1");
});

// ---- 8. Video Previews ----

test("videoPreviews.js preserves native startInlinePlaybackCommand.playbackEndpoint and patches muted/durationMs in place", () => {
  const src = blankSyntax(read("mods/features/videoPreviews.js"));
  const api = new Function(
    "configRead",
    "cloneJSON",
    "previewsEnabled",
    "isBootHeld",
    "location",
    src + "\nreturn { addPreviews };",
  )(
    (k) => (k === "previewLengthSeconds" ? 15 : k === "previewSound" ? true : false),
    (o) => JSON.parse(JSON.stringify(o)),
    () => true,
    () => false,
    { hash: "#/browse" },
  );

  const nativeCmd = {
    delayMs: 1200,
    muted: true,
    durationMs: 5000,
    playbackEndpoint: { watchEndpoint: { videoId: "vid123" } },
  };
  const items = [
    {
      tileRenderer: {
        onSelectCommand: { watchEndpoint: { videoId: "vid123" } },
        onFocusCommand: { startInlinePlaybackCommand: nativeCmd },
      },
    },
  ];
  api.addPreviews(items);
  assert.equal(items[0].tileRenderer.onFocusCommand.startInlinePlaybackCommand, nativeCmd, "not overwritten");
  assert.equal(nativeCmd.delayMs, 1200, "native delayMs preserved");
  assert.equal(nativeCmd.muted, false, "muted synced to previewSound");
  assert.equal(nativeCmd.durationMs, 15000, "durationMs synced");
});

// ---- 9. Hide / Dim Watched Videos ----

test("hideWatchedVideos.js retries syncWatchedDimMode once document.body becomes available after early boot", () => {
  const src = blankSyntax(read("mods/features/hideWatchedVideos.js"));
  const domListeners = {};
  const bodyClasses = new Set();
  const doc = {
    body: null,
    addEventListener(type, fn) {
      domListeners[type] = fn;
    },
    removeEventListener(type) {
      delete domListeners[type];
    },
    querySelectorAll: () => [],
  };
  const api = new Function(
    "configRead",
    "configChangeEmitter",
    "subscribeDom",
    "registerNodeVisitor",
    "REMOVE_NODE",
    "ShelfRenderer",
    "isAdItem",
    "subscribeRoute",
    "scheduleTimeout",
    "document",
    "location",
    src + "\nreturn { initWatchedVideosDimmer, destroyWatchedVideosDimmer };",
  )(
    (k) => (k === "watchedVideosMode" ? "dim" : k === "hideWatchedVideosThreshold" ? 80 : []),
    { addEventListener() {}, removeEventListener() {} },
    () => () => {},
    null,
    {},
    () => ({}),
    () => false,
    () => () => {},
    () => () => {},
    doc,
    { hash: "#/" },
  );

  api.initWatchedVideosDimmer();
  assert.ok(typeof domListeners.DOMContentLoaded === "function", "DOMContentLoaded listener registered");

  doc.body = {
    classList: {
      add: (c) => bodyClasses.add(c),
      remove: (c) => bodyClasses.delete(c),
      contains: (c) => bodyClasses.has(c),
    },
  };
  domListeners.DOMContentLoaded();
  assert.equal(bodyClasses.has("axo-dim-watched"), true);
  api.destroyWatchedVideosDimmer();
});

// ---- 10. Exact Upload Date ----

test("exactUploadDate.js targets 2026 ytlr-watch-metadata details-container", () => {
  const cache = new Function(blankSyntax(read("mods/shared/boundedCache.js")) + "\nreturn createBoundedCache;")();
  const src = blankSyntax(read("mods/features/exactUploadDate.js"));
  const appended = [];
  const detailsContainer = {
    textContent: "10K views",
    querySelector: () => null,
    appendChild(el) {
      appended.push(el);
    },
  };
  const doc = {
    querySelector: (sel) => (sel.includes("ytlr-watch-metadata") ? detailsContainer : null),
    querySelectorAll: () => [],
    createElement: () => ({ className: "", textContent: "", setAttribute() {} }),
  };
  const api = new Function(
    "configRead",
    "configChangeEmitter",
    "subscribeElement",
    "createBoundedCache",
    "registerResponseHook",
    "PlayerController",
    "getCurrentPlayer",
    "getPlayerVideoId",
    "onWatchEnter",
    "onWatchLeave",
    "onVideoChange",
    "isWatchPageActive",
    "subscribeRoute",
    "document",
    "window",
    src + "\nreturn { captureUploadDateFromResponse, renderExactUploadDate };",
  )(
    (k) => k === "enableExactUploadDate",
    { addEventListener() {} },
    null,
    cache,
    null,
    null,
    () => null,
    () => "aqz-KE-bpKQ",
    null,
    null,
    null,
    () => true,
    null,
    doc,
    {},
  );

  assert.equal(
    api.captureUploadDateFromResponse({
      videoDetails: { videoId: "aqz-KE-bpKQ" },
      microformat: { playerMicroformatRenderer: { publishDate: "2026-03-14" } },
    }),
    "Mar 14, 2026",
  );
  assert.equal(api.renderExactUploadDate("aqz-KE-bpKQ", doc), true);
  assert.equal(appended.length, 1);
  assert.ok(appended[0].textContent.indexOf("Mar 14, 2026") !== -1);
});

// ---- 11. Disable Forced Translations ----

test("noTranslation/domTitles.js targets 2026 ytlr-video-title-tray and ytlr-surface-page.zylon-focus", () => {
  const src = blankSyntax(read("mods/shared/ytSelectors.js")) + "\n" + blankSyntax(read("mods/features/noTranslation/domTitles.js"));
  const api = new Function(
    "configRead",
    "deArrowTitleFor",
    "getDeArrowData",
    src + "\nreturn { applyOriginalTitleToDom, findFocusedTile };",
  )(
    () => false,
    () => null,
    () => null,
  );

  const titleEl = { textContent: "Translated Title", attrs: {}, getAttribute(k) { return this.attrs[k] || null; }, setAttribute(k, v) { this.attrs[k] = v; } };
  const doc = {
    querySelector: (sel) => (sel === "ytlr-video-title-tray yt-formatted-string" ? titleEl : null),
  };
  assert.equal(api.applyOriginalTitleToDom("aqz-KE-bpKQ", "Original Title", doc), true);
  assert.equal(titleEl.textContent, "Original Title");

  const tile = { tagName: "YTLR-TILE-RENDERER" };
  const surfacePage = {
    querySelectorAll: () => [],
    querySelector: (sel) => (sel === "ytlr-tile-renderer.zylon-focus" ? tile : null),
  };
  const browseDoc = {
    querySelector: (sel) => (sel === "ytlr-surface-page.zylon-focus" ? surfacePage : null),
  };
  assert.equal(api.findFocusedTile(null, browseDoc), tile);
});

test("noTranslation.js subscribes to domBus for .zylon-focus class mutations", () => {
  const src = read("mods/features/noTranslation.js");
  assert.ok(src.indexOf("subscribeDom") !== -1);
  assert.ok(src.indexOf("zylon-focus") !== -1);
});

// ---- 12. Boot Loader ----

test("bootLoader.js uses configured routeColor from axotube:config:v2 on #ytaf-boot-overlay", () => {
  const src = blankSyntax(read("mods/ui/bootLoader.js"));
  const appended = [];
  const ls = {
    getItem: (k) => (k === "axotube:config:v2" ? JSON.stringify({ values: { routeColor: "#000000" } }) : null),
    setItem() {},
  };
  const loader = { style: { backgroundColor: "rgb(40, 40, 40)", backgroundImage: "url(logo)" } };
  const doc = {
    documentElement: { appendChild: (el) => appended.push(el) },
    body: { appendChild: (el) => appended.push(el) },
    getElementById: (id) => (id === "loader" ? loader : null),
    createElement: () => ({ id: "", style: {} }),
  };
  new Function(
    "getSafeMode",
    "setSafeMode",
    "setReleaseBootLoader",
    "setBootWatchdog",
    "setBootHeld",
    "scheduleTimeout",
    "document",
    "window",
    "localStorage",
    src + "\ninitBootLoader();",
  )(
    () => false,
    () => {},
    () => {},
    () => {},
    () => {},
    () => () => {},
    doc,
    { localStorage: ls, addEventListener() {} },
    ls,
  );
  assert.equal(appended.length, 1);
  assert.ok(appended[0].style.cssText.indexOf("background-color:#000000;") !== -1);
});

// ---- 13. Disable Who's Watching ----

test("disableWhosWatching.js initializes recurring_actions on cold start and recognizes 2026 ytlr-welcome", () => {
  const src = blankSyntax(read("mods/ui/disableWhosWatching.js"));
  const store = {};
  const api = new Function(
    "configChangeEmitter",
    "configRead",
    "extractLaunchParams",
    "hasLaunchTarget",
    "scheduleInterval",
    "scheduleTimeout",
    "localStorage",
    src + "\nreturn { disableWhosWatching, isAccountSelectorVisible };",
  )(
    { addEventListener() {} },
    () => false,
    () => ({}),
    () => false,
    () => () => {},
    () => () => {},
    store,
  );

  api.disableWhosWatching(false);
  const written = JSON.parse(store["yt.leanback.default::recurring_actions"]);
  assert.ok(written.data.data.whos_watching_fullscreen_zero_accounts.lastFired > Date.now());
  assert.ok(written.data.data["startup-screen-account-selector-with-guest"].lastFired > Date.now());
  assert.ok(written.data.data["startup-screen-signed-out-welcome-back"].lastFired > Date.now());

  const welcomeDoc = {
    body: { classList: { contains: () => false } },
    querySelector: (sel) => (sel.indexOf("ytlr-welcome") !== -1 ? {} : null),
  };
  assert.equal(api.isAccountSelectorVisible(welcomeDoc), true);
});
