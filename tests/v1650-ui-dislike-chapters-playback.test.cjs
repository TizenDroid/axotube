"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function readRel(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripEsm(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?function|const|let|var|class)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

// 1. Modernized Settings Overlay UI (single elevated surface, zero double-box)
test("v1.65.0: Settings overlay removes double-box artifact in theme.js and ui.css", () => {
  const themeJs = readRel("mods/ui/theme.js");
  const uiCss = readRel("mods/ui/ui.css");

  assert.ok(
    themeJs.includes('ytlr-overlay-panel-renderer > div > div') && /background-color:\s*transparent\s*!important/.test(themeJs),
    "theme.js keeps overlay-content-container transparent",
  );
  assert.ok(
    uiCss.includes("ytlr-overlay-panel-renderer > div") &&
      /border-radius:\s*20px\s*!important/.test(uiCss) &&
      /0 (?:8px 20px|16px 48px) rgba\(0,\s*0,\s*0,\s*0\.(?:45|65)\)/.test(uiCss),
    "ui.css applies elevated 20px rounded surface to Settings overlay panel",
  );
  assert.ok(
    uiCss.includes('ytlr-overlay-panel-renderer > div > div'),
    "ui.css explicitly strips inner overlay container background/border",
  );
});

// 2. Modernized Toast UI and AxoTube brand casing
test("v1.65.0: Toast UI uses modern 16px pill styling and AxoTube title casing", () => {
  const uiCss = readRel("mods/ui/ui.css");
  const enJson = JSON.parse(readRel("mods/translations/resources/en.json"));
  const ytUiSrc = readRel("mods/ui/ytUI.js");

  assert.equal(enJson.app.name, "AxoTube", "en.json app.name uses AxoTube casing");
  assert.ok(/border-radius:\s*16px\s*!important/.test(uiCss), "toast uses 16px border radius");
  assert.ok(/border-radius:\s*8px\s*!important/.test(uiCss), "toast thumbnails use 8px border radius");
  assert.ok(/0 12px 32px rgba\(0,\s*0,\s*0,\s*0\.55\)/.test(uiCss), "toast uses soft elevation shadow");
  assert.ok(ytUiSrc.includes('title.trim().toLowerCase() === "axotube"'), "showToast normalizes lowercase axotube title");
});

// 3. Consistent Player Bar button surfaces with preserved focus & perf-ultra scoping
test("v1.65.0: Player bar normalizes translucent surfaces while preserving focus and perf-ultra scoping", () => {
  const uiCss = readRel("mods/ui/ui.css");
  assert.ok(
    uiCss.includes("ytlr-player-actions-container yt-focus-container"),
    "ui.css normalizes player bar pill group containers",
  );
  assert.ok(
    /background-color:\s*#ffffff\s*!important/.test(uiCss) &&
      /color:\s*#0f0f0f\s*!important/.test(uiCss),
    "ui.css preserves crisp solid white focus state",
  );
  const perfStart = uiCss.indexOf("/* Performance Mode: Medium");
  assert.ok(perfStart > 0, "perf section exists");
  const perfCss = uiCss.slice(perfStart);
  assert.equal(perfCss.includes("ytlr-player-actions-container"), false, "perf section does not touch player actions");
});

// 4. Full-bleed Watch-Next scrim and unclipped metadata
test("v1.65.0: Watch-Next uses full-bleed edge-to-edge gradient scrim and only clamps titles", () => {
  const uiCss = readRel("mods/ui/ui.css");
  assert.ok(uiCss.includes("ytlr-watch-next-shelf"), "Watch-Next is full width");
  assert.ok(uiCss.includes("ytlr-pivot-shelf-renderer"), "Watch-Next has zero horizontal margin");
  assert.ok(/overflow:\s*visible\s*!important/.test(uiCss), "Watch-Next does not clip 3rd card or bottom metadata");
  assert.ok(
    uiCss.includes('ytlr-watch-next-shelf ytlr-tile-metadata-renderer yt-formatted-string'),
    "2-line clamp is restricted to title elements",
  );
  assert.equal(uiCss.includes("width: calc(100% - 48px)"), false, "old cut-off calc width removed");
});

// 5. Return YouTube Dislike: response-level tooltip patch + focused DOM tooltip update
test("v1.65.0: returnDislike patches InnerTube /next tooltip and focused DOM tooltip without mutating children", () => {
  const src = stripEsm(readRel("mods/features/returnDislike.js"));
  assert.equal(src.includes("appendChild"), false, "returnDislike must never call appendChild");

  const sandbox = {
    console,
    Date,
    Math,
    Promise,
    setTimeout,
    clearTimeout,
    module: { exports: {} },
    configRead: (k) => k === "enableReturnDislike",
    configChangeEmitter: null,
    getJSON: () => ({ promise: Promise.resolve(null), abort() {} }),
    requestJsonWithRetry: () => ({ promise: Promise.resolve(null), abort() {} }),
    createBoundedCache: () => {
      const m = new Map();
      return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), delete: (k) => m.delete(k), clear: () => m.clear() };
    },
    watchVideoId: () => () => {},
    getCurrentVideoId: () => "abc12345678",
    subscribeDom: () => () => {},
    scheduleTimeout: () => () => {},
    registerResponseHook: () => {},
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { patchDislikeCountInResponse, applyDislikeCountToDom, clearDislikeDisplay };",
    sandbox,
  );
  const mod = sandbox.module.exports;

  // 5a. Response-level patch
  const nextResp = {
    currentVideoEndpoint: { watchEndpoint: { videoId: "abc12345678" } },
    contents: {
      singleColumnWatchNextResults: {
        actions: [
          {
            toggleButtonRenderer: {
              defaultIcon: { iconType: "DISLIKE" },
              tooltip: "Dislike",
              accessibilityData: { accessibilityData: { label: "Dislike this video" } },
            },
          },
        ],
      },
    },
  };
  const patched = mod.patchDislikeCountInResponse(nextResp, 4200, "abc12345678");
  assert.equal(patched, 1, "patches dislike toggleButtonRenderer in /next");
  const btnRenderer = nextResp.contents.singleColumnWatchNextResults.actions[0].toggleButtonRenderer;
  assert.equal(btnRenderer.tooltip, "4.2K");
  assert.equal(btnRenderer.defaultText.simpleText, "4.2K");
  assert.equal(btnRenderer.accessibilityData.accessibilityData.label, "Dislike (4.2K)");

  // Mismatched videoId must not patch
  const otherResp = {
    currentVideoEndpoint: { watchEndpoint: { videoId: "zzzzzzzzzzz" } },
    contents: {
      singleColumnWatchNextResults: {
        actions: [{ toggleButtonRenderer: { defaultIcon: { iconType: "DISLIKE" }, tooltip: "Dislike" } }],
      },
    },
  };
  assert.equal(mod.patchDislikeCountInResponse(otherResp, 4200, "abc12345678"), 0);

  // 5b. Live focused tooltip pill DOM update
  const iconChild = { tagName: "YT-ICON" };
  const dislikeBtn = {
    tagName: "YT-BUTTON-CONTAINER",
    className: "zylon-focus",
    children: [iconChild],
    attributes: { idomkey: "dislike-button", "aria-label": "Dislike", title: "Dislike" },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; },
    setAttribute(k, v) { this.attributes[k] = v; },
    removeAttribute(k) { delete this.attributes[k]; },
    querySelector() { return null; },
  };
  const tooltipText = {
    tagName: "YT-FORMATTED-STRING",
    textContent: "Dislike",
    attributes: {},
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; },
    setAttribute(k, v) { this.attributes[k] = v; },
    removeAttribute(k) { delete this.attributes[k]; },
  };
  const tooltipEl = {
    tagName: "YTLR-TOOLTIP",
    textContent: "Dislike",
    querySelector(sel) { return sel === "yt-formatted-string" ? tooltipText : null; },
  };
  const doc = {
    activeElement: dislikeBtn,
    querySelector(sel) { return sel.includes("dislike") || sel.includes("Dislike") ? dislikeBtn : null; },
    querySelectorAll(sel) {
      if (sel === "ytlr-tooltip") return [tooltipEl];
      if (sel === "[data-axotube-ryd-orig]") return "data-axotube-ryd-orig" in tooltipText.attributes ? [tooltipText] : [];
      if (sel === "[data-axotube-ryd-orig-aria]") return "data-axotube-ryd-orig-aria" in dislikeBtn.attributes ? [dislikeBtn] : [];
      if (sel === "[data-axotube-ryd-orig-title]") return "data-axotube-ryd-orig-title" in dislikeBtn.attributes ? [dislikeBtn] : [];
      return [];
    },
  };

  assert.equal(mod.applyDislikeCountToDom(4200, "abc12345678", doc), true);
  assert.equal(tooltipText.textContent, "4.2K", "focused tooltip pill updated to 4.2K");
  assert.equal(dislikeBtn.attributes["aria-label"], "Dislike (4.2K)");
  assert.equal(dislikeBtn.attributes.title, "4.2K");
  assert.equal(dislikeBtn.children.length, 1, "button child list untouched");

  mod.clearDislikeDisplay(doc);
  assert.equal(tooltipText.textContent, "Dislike", "tooltip text restored");
  assert.equal(dislikeBtn.attributes["aria-label"], "Dislike", "aria-label restored");
  assert.equal(dislikeBtn.attributes.title, "Dislike", "title restored");
});

// 6. Hide Chapters button in Three-Dots and player bar when 0 chapters exist
test("v1.65.0: Chapters button is omitted when hasChaptersForVideo() is false", () => {
  const parserSrc = stripEsm(readRel("mods/features/chapters/parser.js"));
  const parserSandbox = {
    module: { exports: {} },
    createBoundedCache: () => {
      const m = new Map();
      return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), clear: () => m.clear() };
    },
    getCurrentPlayer: () => null,
    getCurrentVideo: () => null,
    getPlayerVideoId: () => "vidNoChap01",
  };
  vm.runInNewContext(
    parserSrc + "\nmodule.exports = { captureChaptersFromResponse, hasChaptersForVideo, clearChapterCache };",
    parserSandbox,
  );
  const parserMod = parserSandbox.module.exports;
  assert.equal(parserMod.hasChaptersForVideo("vidNoChap01"), false, "returns false when no chapters");
  parserMod.captureChaptersFromResponse({
    videoDetails: { videoId: "vidWithCh01", shortDescription: "0:00 Intro\n1:30 Main\n4:00 End" },
  });
  assert.equal(parserMod.hasChaptersForVideo("vidWithCh01"), true, "returns true when chapters captured");

  // Check resolveCommand.js gates Chapters on hasChaptersForVideo
  const resolveSrc = stripEsm(readRel("mods/resolveCommand.js"));
  let hasCh = false;
  const resolveSandbox = {
    console,
    Date,
    setTimeout,
    clearTimeout,
    module: { exports: {} },
    setPipPlaying() {},
    getQueuedVideos: () => ({ videos: [] }),
    nativeHost: () => null,
    t: (k) => k,
    configRead: (k) => k === "enableChapterStrip",
    configWrite() {},
    enablePip() {},
    cleanupPipStyles() {},
    handleOverlayCommand() {},
    applyDeArrowPeek() {},
    showVideoDetailsModal() {},
    dismissVideoDetailsModal() {},
    VIDEO_DETAILS_MODAL_ID: "axo-video-details",
    openShareQrModal() {},
    dismissShareQrModal() {},
    toggleAudioMode() {},
    cycleSleepTimer() {},
    getSleepTimerLabel: () => "Off",
    jumpToHighlight() {},
    undoLastSkip() {},
    voteLastSkippedSegment() {},
    jumpToLiveEdge() {},
    cycleCinemaZoom() {},
    getCinemaZoomLabel: () => "Default",
    cycleLoopMode() {},
    getLoopButtonLabel: () => "Loop: Off",
    hasChaptersForVideo: () => hasCh,
    openChapterStrip() {},
    closeChapterStrip() {},
    jumpNextChapter() {},
    jumpPrevChapter() {},
    refreshFeedAction() {},
    clearSafeMode() {},
    restartCastReceiver() {},
    modernUI() {},
    handleSettingsAction() {},
    writeClientSetting() {},
    speedSettings() {},
    applySpeedToPlayer() {},
    isSpeedControlAllowed: () => true,
    isPlayerBarPatched: () => false,
    showToast() {},
    buttonItem: (meta, icon, cmds) => ({
      compactLinkRenderer: {
        title: { simpleText: meta.title },
        icon: icon ? { iconType: icon.icon } : undefined,
        serviceEndpoint: { commandExecutorCommand: { commands: cmds } },
      },
    }),
    checkForUpdates() {},
    applyUpdate() {},
    dispatchNativeCommand() {},
    registerNativeResolverPatcher: (fn) => fn,
    reportNonFatal() {},
  };
  vm.runInNewContext(resolveSrc + "\nmodule.exports = { patchNativeResolverInstance };", resolveSandbox);
  const inst = { resolveCommand: (c) => c };
  resolveSandbox.module.exports.patchNativeResolverInstance(inst);

  const makeCmd = () => ({
    openPopupAction: {
      uniqueId: "playback-settings",
      popup: {
        overlaySectionRenderer: {
          overlay: {
            overlayTwoPanelRenderer: {
              actionPanel: {
                overlayPanelRenderer: {
                  content: { overlayPanelItemListRenderer: { items: [] } },
                },
              },
            },
          },
        },
      },
    },
  });

  const c1 = makeCmd();
  inst.resolveCommand(c1);
  const a1 = c1.openPopupAction.popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer.actionPanel.overlayPanelRenderer.content.overlayPanelItemListRenderer.items.map((x) => x.__axoThreeDotId);
  assert.equal(a1.includes("AXO_OPEN_CHAPTER_STRIP"), false, "Chapters omitted when video has 0 chapters");

  hasCh = true;
  const c2 = makeCmd();
  inst.resolveCommand(c2);
  const a2 = c2.openPopupAction.popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer.actionPanel.overlayPanelRenderer.content.overlayPanelItemListRenderer.items.map((x) => x.__axoThreeDotId);
  assert.equal(a2.includes("AXO_OPEN_CHAPTER_STRIP"), true, "Chapters included when video has chapters");

  const customUiSrc = readRel("mods/ui/customUI.js");
  assert.ok(customUiSrc.includes("hasChaptersForVideo()"), "customUI.js gates player-bar Chapters button on hasChaptersForVideo()");
});

// 7. Hide YouTube Update Reminder (manifest + InnerTube + DOM fallback)
test("v1.65.0: hideUpdateReminder strips InnerTube alerts and hides DOM wrapper", () => {
  const manifest = JSON.parse(readRel("settings-manifest.json"));
  assert.ok(manifest.settings.hideUpdateReminder, "hideUpdateReminder in settings-manifest.json");
  assert.equal(manifest.settings.hideUpdateReminder.default, true);
  assert.ok(manifest.settings.hideUpdateReminder.label.length <= 24);

  const adblockSrc = stripEsm(readRel("mods/features/adblock.js"));
  const adSandbox = {
    module: { exports: {} },
    configRead: () => true,
  };
  vm.runInNewContext(
    adblockSrc + "\nmodule.exports = { isUpdateReminderRenderer, stripUpdateReminderItems };",
    adSandbox,
  );
  const { stripUpdateReminderItems } = adSandbox.module.exports;

  const browseItems = [
    {
      alertWithActionsRenderer: {
        alertMessage: { simpleText: "This device no longer fully supports YouTube" },
        subtitle: { simpleText: "Use a newer device for the best experience" },
      },
    },
    { shelfRenderer: { title: { simpleText: "Recommended" } } },
  ];
  const filtered = stripUpdateReminderItems(browseItems, true);
  assert.equal(filtered.length, 1, "strips unsupported device alertWithActionsRenderer");
  assert.ok(filtered[0].shelfRenderer, "keeps regular shelf");
  assert.equal(stripUpdateReminderItems(browseItems, false).length, 2, "keeps alert when disabled");

  // DOM fallback check
  const domFallbackSrc = stripEsm(readRel("mods/features/ads/domFallback.js"));
  let hideFlag = true;
  const dfSandbox = {
    module: { exports: {} },
    configRead: (k) => (k === "hideUpdateReminder" ? hideFlag : true),
    configChangeEmitter: null,
    subscribeDom: () => () => {},
    subscribeBodyClass: () => () => {},
    setStyle() {},
    removeStyle() {},
    subscribeRoute: () => () => {},
    scheduleTimeout: () => () => {},
  };
  vm.runInNewContext(domFallbackSrc + "\nmodule.exports = { sweepUpdateReminders };", dfSandbox);

  const parentDiv = {
    tagName: "DIV",
    className: "TXB27d RuKowd B3hoEd",
    children: [],
    attributes: {},
    setAttribute(k, v) { this.attributes[k] = v; },
    removeAttribute(k) { delete this.attributes[k]; },
  };
  const alertEl = {
    textContent: "This device no longer fully supports YouTube. Use a newer device for the best experience",
    parentElement: parentDiv,
    attributes: {},
    getAttribute(k) { return this.attributes[k] || null; },
    setAttribute(k, v) { this.attributes[k] = v; },
    removeAttribute(k) { delete this.attributes[k]; },
  };
  parentDiv.children.push(alertEl);
  const bodyClasses = new Set();
  const mockDoc = {
    body: {
      classList: {
        add: (c) => bodyClasses.add(c),
        remove: (c) => bodyClasses.delete(c),
      },
    },
    querySelectorAll(sel) {
      if (sel === "ytlr-alert-with-actions-renderer") return [alertEl];
      if (sel === '[data-axotube-update-reminder="1"]') {
        return [alertEl, parentDiv].filter((n) => n.attributes["data-axotube-update-reminder"] === "1");
      }
      return [];
    },
  };

  assert.equal(dfSandbox.module.exports.sweepUpdateReminders(mockDoc), 1);
  assert.equal(bodyClasses.has("axotube-hide-update-reminder"), true);
  assert.equal(alertEl.attributes["data-axotube-update-reminder"], "1");
  assert.equal(parentDiv.attributes["data-axotube-update-reminder"], "1");

  hideFlag = false;
  assert.equal(dfSandbox.module.exports.sweepUpdateReminders(mockDoc), 0);
  assert.equal(bodyClasses.has("axotube-hide-update-reminder"), false);
  assert.equal(alertEl.attributes["data-axotube-update-reminder"], undefined);
  assert.equal(parentDiv.attributes["data-axotube-update-reminder"], undefined);
});

// 8. Playback fix, .well-known silence, and Node DEP0176 / DEP0190 fixes
test("v1.65.0: Proxy restores googlevideo rewrite, removes Cobalt/503 breakage, silences well-known, fixes DEP0176/DEP0190", () => {
  const authHeadersSrc = readRel("service/proxy/authHeaders.js");
  const rewriteMod = require(path.join(ROOT, "service/proxy/rewrite.js"));
  const proxySrc = readRel("service/proxy.js");
  const standaloneSrc = readRel("scripts/build-standalone.js");
  const webosSrc = readRel("scripts/build-webos.js");

  assert.equal(authHeadersSrc.includes("Cobalt/24.lts.2.1030519-gold"), false, "Cobalt UA override removed from authHeaders.js");
  assert.equal(proxySrc.includes("Onesie fallback"), false, "503 Onesie fallback removed from proxy.js");
  assert.ok(proxySrc.includes('"/.well-known/appspecific/*"') && proxySrc.includes("res.status(204).end()"), "silences DevTools .well-known 404 spam");
  assert.ok(proxySrc.includes('req.on("aborted"'), "keeps aborted listener fix from v1.64.1");
  assert.ok(proxySrc.includes('res.status(504).send("Upstream Timeout")'), "keeps AbortError 504 fix from v1.64.1");

  const samplePlayer = '{"url":"https://rr1---sn-abc.googlevideo.com/videoplayback?id=1"}';
  const rewritten = rewriteMod.rewriteTrustedText(samplePlayer, {
    port: 8081,
    origin: "http://127.0.0.1:8081",
    contentType: "application/json",
    isPlayerApi: true,
  });
  assert.ok(
    rewritten.includes("http://127.0.0.1:8081/cors-bypass/https://rr1---sn-abc.googlevideo.com/videoplayback"),
    "googlevideo.com URLs in player API are rewritten through /cors-bypass/ again",
  );

  for (const rel of [
    "service/launchSettings.js",
    "service/loader.js",
    "service/proxy.js",
    "service/routes/preview.js",
    "service/service.js",
  ]) {
    const content = readRel(rel);
    assert.ok(content.includes('fs["constants"].W_OK'), rel + " uses fs[\"constants\"].W_OK guard for DEP0176");
  }

  assert.equal(standaloneSrc.includes("shell: process.platform"), false, "build-standalone.js avoids DEP0190 shell:true");
  assert.equal(webosSrc.includes("shell: process.platform"), false, "build-webos.js avoids DEP0190 shell:true");
});

// 9. Client-side YouTube TV Onesie disablement in mods/early.js
test("v1.65.0: early.js strips onesieHotConfig and disables Onesie flags on initial ytcfg.d() and subsequent ytcfg.set()", () => {
  const earlySrc = stripEsm(readRel("mods/shared/earlyFlags.js")) + "\n" + stripEsm(readRel("mods/early.js"));

  function createMockYtcfg(initialData) {
    const data = initialData || {};
    return {
      d() {
        return data;
      },
      get(k, fallback) {
        return k in data ? data[k] : fallback;
      },
      set() {
        if (arguments.length > 1) {
          data[arguments[0]] = arguments[1];
        } else if (arguments[0] && typeof arguments[0] === "object") {
          for (const k of Object.keys(arguments[0])) {
            data[k] = arguments[0][k];
          }
        }
      },
    };
  }

  function loadEarlyIntoWindow(win) {
    const sandbox = {
      window: win,
      Object,
      Array,
      String,
      installCorsShim() {},
      installEarlyYoutubeTurbo() {},
      module: { exports: {} },
    };
    vm.runInNewContext(earlySrc + "\nmodule.exports = { installEarlyFlags };", sandbox);
    return sandbox.module.exports;
  }

  // 9a. Initial ytcfg.d() already populated before early.js runs
  const preExistingWin = {
    ytcfg: createMockYtcfg({
      onesieHotConfig: { clientKey: "top-level" },
      EXPERIMENT_FLAGS: {
        html5_onesie: true,
        html5_onesie_use_hot_config: true,
        html5_onesie_prewarm_with_host: true,
        html5_onesie_defer_content_loader_ms: 2000,
        unrelated_flag: true,
      },
      WEB_PLAYER_CONTEXT_CONFIGS: {
        WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH: {
          onesieHotConfig: { clientKey: "abc", onesieUstreamerConfig: "xyz" },
          serializedExperimentFlags:
            "foo=bar&html5_onesie=true&html5_onesie_defer_content_loader_ms=2000&html5_onesie_live=true&html5_onesie_live_ttl_secs=8&html5_onesie_player_config=true&onesie_enable_innertube_encrypted_service_conversion=true",
        },
      },
    }),
  };

  const earlyMod = loadEarlyIntoWindow(preExistingWin);
  const preData = preExistingWin.ytcfg.d();
  const preWatchCfg = preData.WEB_PLAYER_CONTEXT_CONFIGS.WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH;

  assert.equal(preExistingWin.ytcfg.__axoEarlyFlagsSetWrapped, true, "marks ytcfg with __axoEarlyFlagsSetWrapped");
  assert.equal("onesieHotConfig" in preData, false, "strips top-level onesieHotConfig from initial ytcfg.d()");
  assert.equal("onesieHotConfig" in preWatchCfg, false, "strips WEB_PLAYER_CONTEXT_CONFIGS onesieHotConfig from initial ytcfg.d()");
  assert.equal(preData.EXPERIMENT_FLAGS.html5_onesie, false);
  assert.equal(preData.EXPERIMENT_FLAGS.html5_onesie_use_hot_config, false);
  assert.equal(preData.EXPERIMENT_FLAGS.html5_onesie_prewarm_with_host, false);
  assert.equal(preData.EXPERIMENT_FLAGS.html5_onesie_defer_content_loader_ms, 0);
  assert.equal(preData.EXPERIMENT_FLAGS.unrelated_flag, true, "preserves non-Onesie EXPERIMENT_FLAGS");

  const preFlagsMap = new Map(preWatchCfg.serializedExperimentFlags.split("&").map((s) => s.split("=")));
  assert.equal(preFlagsMap.get("foo"), "bar", "preserves unrelated serialized flags");
  assert.equal(preFlagsMap.get("html5_onesie"), "false");
  assert.equal(preFlagsMap.get("html5_onesie_defer_content_loader_ms"), "0");
  assert.equal(preFlagsMap.get("html5_onesie_live"), "false");
  assert.equal(preFlagsMap.get("html5_onesie_live_ttl_secs"), "0");
  assert.equal(preFlagsMap.get("html5_onesie_player_config"), "false");
  assert.equal(preFlagsMap.get("onesie_enable_innertube_encrypted_service_conversion"), "false");

  // Idempotent re-install does not double-wrap ytcfg.set
  const wrappedRef = preExistingWin.ytcfg.set;
  earlyMod.installEarlyFlags(preExistingWin);
  assert.equal(preExistingWin.ytcfg.set, wrappedRef, "installEarlyFlags is idempotent");

  // 9b. Pre-boot hook when window.ytcfg is assigned later and ytcfg.set() is called
  const bootWin = {};
  loadEarlyIntoWindow(bootWin);
  bootWin.ytcfg = createMockYtcfg({});
  assert.equal(bootWin.ytcfg.__axoEarlyFlagsSetWrapped, true, "hooks ytcfg synchronously when assigned on window");

  bootWin.ytcfg.set({
    EXPERIMENT_FLAGS: { html5_onesie: true, html5_onesie_host_racing: true, keep_me: "yes" },
    WEB_PLAYER_CONTEXT_CONFIGS: {
      WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH: {
        onesieHotConfig: { clientKey: "late-key" },
        serializedExperimentFlags: "alpha=1&html5_onesie=true&html5_onesie_host_probing=true&html5_onesie_defer_content_loader_ms=2000",
      },
    },
  });

  // Also test 2-argument ytcfg.set(key, val)
  bootWin.ytcfg.set("onesieHotConfig", { clientKey: "direct-set" });
  bootWin.ytcfg.set("html5_onesie", true);

  const bootData = bootWin.ytcfg.d();
  const bootWatchCfg = bootData.WEB_PLAYER_CONTEXT_CONFIGS.WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH;
  assert.equal("onesieHotConfig" in bootData, false, "ignores 2-arg onesieHotConfig set");
  assert.equal("onesieHotConfig" in bootWatchCfg, false, "strips onesieHotConfig in subsequent ytcfg.set(obj)");
  assert.equal(bootData.html5_onesie, false, "forces 2-arg html5_onesie to false");
  assert.equal(bootData.EXPERIMENT_FLAGS.html5_onesie, false);
  assert.equal(bootData.EXPERIMENT_FLAGS.html5_onesie_host_racing, false);
  assert.equal(bootData.EXPERIMENT_FLAGS.keep_me, "yes");

  const bootFlagsMap = new Map(bootWatchCfg.serializedExperimentFlags.split("&").map((s) => s.split("=")));
  assert.equal(bootFlagsMap.get("alpha"), "1");
  assert.equal(bootFlagsMap.get("html5_onesie"), "false");
  assert.equal(bootFlagsMap.get("html5_onesie_host_probing"), "false");
  assert.equal(bootFlagsMap.get("html5_onesie_defer_content_loader_ms"), "0");

  // 9c. Direct post-boot mutation of ytcfg.d().WEB_PLAYER_CONTEXT_CONFIGS and
  // EXPERIMENT_FLAGS (as done by YouTube TV kabuki bypassing ytcfg.set())
  bootData.WEB_PLAYER_CONTEXT_CONFIGS = {
    WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH: {
      onesieHotConfig: { clientKey: "kabuki-refresh" },
      serializedExperimentFlags: "foo=1&html5_onesie=true&html5_onesie_use_hot_config=true",
    },
  };
  const refreshedLr = bootData.WEB_PLAYER_CONTEXT_CONFIGS.WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH;
  assert.equal("onesieHotConfig" in refreshedLr, false, "strips onesieHotConfig on direct WEB_PLAYER_CONTEXT_CONFIGS assignment");
  assert.equal(typeof refreshedLr.onesieHotConfig, "undefined");
  assert.ok(/(?:^|&)html5_onesie=false(?:&|$)/.test(refreshedLr.serializedExperimentFlags), "sets html5_onesie=false on direct assignment");
  assert.equal(/(?:^|&)html5_onesie=true(?:&|$)/.test(refreshedLr.serializedExperimentFlags), false);

  bootData.WEB_PLAYER_CONTEXT_CONFIGS.WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH = {
    onesieHotConfig: { clientKey: "direct-entry-replace" },
    serializedExperimentFlags: "html5_onesie=true",
  };
  const replacedLr = bootData.WEB_PLAYER_CONTEXT_CONFIGS.WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH;
  assert.equal("onesieHotConfig" in replacedLr, false, "strips onesieHotConfig on direct entry replacement");
  assert.ok(/(?:^|&)html5_onesie=false(?:&|$)/.test(replacedLr.serializedExperimentFlags));

  bootData.EXPERIMENT_FLAGS = { html5_onesie: true, keep_flag: 42 };
  assert.equal(bootData.EXPERIMENT_FLAGS.html5_onesie, false, "disables html5_onesie on direct EXPERIMENT_FLAGS assignment");
  assert.equal(bootData.EXPERIMENT_FLAGS.keep_flag, 42);
});

// 10. Composition between early.js Onesie hook and youtubeTurbo.js flag save/restore
test("v1.65.0: youtubeTurbo.js composes cleanly with early.js Onesie hook and restores its own flags", () => {
  const earlySrc = stripEsm(readRel("mods/shared/earlyFlags.js")) + "\n" + stripEsm(readRel("mods/early.js"));
  const turboSrc = stripEsm(readRel("mods/features/youtubeTurbo.js"));

  let currentPerfMode = "balanced";
  const storageMap = new Map([
    ["axotube:config:v2", JSON.stringify({ data: { performanceMode: "balanced" } })],
  ]);
  const win = {
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    },
  };

  // Load youtubeTurbo into a sandbox
  const turboSandbox = {
    window: win,
    Object,
    Array,
    String,
    JSON,
    configChangeEmitter: null,
    getPerformanceMode: () => currentPerfMode,
    subscribeBodyClass: () => () => {},
    module: { exports: {} },
  };
  vm.runInNewContext(
    turboSrc +
      "\nmodule.exports = { installEarlyYoutubeTurbo, applyYoutubeTurbo, destroyYoutubeTurbo };",
    turboSandbox,
  );
  const turboMod = turboSandbox.module.exports;

  // Boot early.js (installs Onesie hook, then calls installEarlyYoutubeTurbo)
  const earlySandbox = {
    window: win,
    Object,
    Array,
    String,
    installCorsShim() {},
    installEarlyYoutubeTurbo: turboMod.installEarlyYoutubeTurbo,
    module: { exports: {} },
  };
  vm.runInNewContext(earlySrc, earlySandbox);

  // YouTube initializes ytcfg and calls ytcfg.set(...)
  const data = {};
  win.ytcfg = {
    d() {
      return data;
    },
    get(k, fallback) {
      return k in data ? data[k] : fallback;
    },
    set() {
      if (arguments.length > 1) data[arguments[0]] = arguments[1];
      else if (arguments[0] && typeof arguments[0] === "object") {
        for (const k of Object.keys(arguments[0])) data[k] = arguments[0][k];
      }
    },
  };

  assert.equal(win.ytcfg.__axoEarlyFlagsSetWrapped, true, "early.js Onesie marker set on ytcfg");
  assert.ok(win.ytcfg.__axoTurboSetWrapped === true || (win.__axotubeEarlyFlags && typeof win.__axotubeEarlyFlags.registerConsumer === "function"), "youtubeTurbo composes cleanly with earlyFlags");

  win.ytcfg.set({
    enable_animation: true,
    EXPERIMENT_FLAGS: {
      enable_animation: true,
      web_attention_logging_enabled: true,
      html5_onesie: true,
      html5_onesie_player_config: true,
    },
    WEB_PLAYER_CONTEXT_CONFIGS: {
      WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH: {
        onesieHotConfig: { clientKey: "combo-key" },
        serializedExperimentFlags: "html5_onesie=true&html5_onesie_defer_content_loader_ms=2000",
      },
    },
  });

  // Both turbo overrides and Onesie disablement are active
  assert.equal(data.enable_animation, false, "youtubeTurbo overrides enable_animation while active");
  assert.equal(data.EXPERIMENT_FLAGS.web_attention_logging_enabled, false, "youtubeTurbo overrides telemetry flag");
  assert.equal(data.EXPERIMENT_FLAGS.html5_onesie, false, "early.js disables html5_onesie");
  assert.equal(data.EXPERIMENT_FLAGS.html5_onesie_player_config, false, "early.js disables html5_onesie_player_config");
  assert.equal(
    "onesieHotConfig" in data.WEB_PLAYER_CONTEXT_CONFIGS.WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH,
    false,
    "early.js strips onesieHotConfig",
  );

  // Disable performanceMode -> youtubeTurbo restores its own flags cleanly, while Onesie stays disabled
  currentPerfMode = "off";
  turboMod.applyYoutubeTurbo(win, null);

  assert.equal(data.enable_animation, true, "youtubeTurbo restores original enable_animation");
  assert.equal(data.EXPERIMENT_FLAGS.enable_animation, true, "youtubeTurbo restores EXPERIMENT_FLAGS.enable_animation");
  assert.equal(data.EXPERIMENT_FLAGS.web_attention_logging_enabled, false, "earlyFlags keeps heavy telemetry disabled");
  assert.equal(data.EXPERIMENT_FLAGS.html5_onesie, false, "Onesie remains disabled after youtubeTurbo restore");
  assert.equal(
    "onesieHotConfig" in data.WEB_PLAYER_CONTEXT_CONFIGS.WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH,
    false,
    "onesieHotConfig remains stripped after youtubeTurbo restore",
  );

  // Subsequent ytcfg.set after turbo is off still strips Onesie
  win.ytcfg.set({
    WEB_PLAYER_CONTEXT_CONFIGS: {
      WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH: {
        onesieHotConfig: { clientKey: "post-restore" },
        serializedExperimentFlags: "html5_onesie=true",
      },
    },
  });
  const watchAfter = data.WEB_PLAYER_CONTEXT_CONFIGS.WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH;
  assert.equal("onesieHotConfig" in watchAfter, false, "Onesie hook stays active after turbo disabled");
  assert.ok(watchAfter.serializedExperimentFlags.includes("html5_onesie=false"), "serializedExperimentFlags stays sanitized");
});
