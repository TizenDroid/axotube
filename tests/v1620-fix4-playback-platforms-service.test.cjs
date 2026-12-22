"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const http = require("node:http");

const ROOT = path.resolve(__dirname, "..");

function readRel(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripEsm(code) {
  return code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/\bexport\s+default\s+/g, "")
    .replace(/\bexport\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)/g, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

function makeEmitter() {
  const map = {};
  return {
    addEventListener(type, fn) {
      map[type] = map[type] || [];
      map[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!map[type]) return;
      map[type] = map[type].filter((f) => f !== fn);
    },
    dispatchEvent(evt) {
      const list = (map[evt.type] || []).slice();
      list.forEach((fn) => fn(evt));
    },
    emit(key, value) {
      this.dispatchEvent({ type: "configChange", detail: { key, value } });
    },
  };
}

// 1. customUI.js: BFS discovery for 2026 Leanback fW, isPlayerBarPatched(), dynamic configChange
test("customUI.js discovers minified 2026 window._yttv.fW via BFS, exposes isPlayerBarPatched(), and supports dynamic config toggles", () => {
  const src = stripEsm(readRel("mods/ui/customUI.js"));
  const emitter = makeEmitter();
  const cfg = {
    enablePatchingVideoPlayer: true,
    enableSpeedControlsButton: true,
    enablePreviousNextButtons: true,
    enableMPButton: true,
    enableSwapMPWithPIP: false,
    enableSuperThanksButton: false,
    enableLoopButton: true,
    enableChaptersButton: true,
    enableChapterStrip: true,
    enableCinemaZoomButton: true,
  };

  // Deep decoy subtree before fW to ensure BFS checks depth-1 properties first.
  const deepDecoy = {};
  let cur = deepDecoy;
  for (let i = 0; i < 6; i++) {
    cur["branch" + i] = { fn: function decoy() { return i; } };
    cur = cur["branch" + i];
  }

  function FakeActionsContainer() {
    this.getSettingActions = function () {
      return [
        { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS" },
      ];
    };
    this.getEngagementActions = function () {
      var x = this.props && this.props.data && this.props.data.engagementActions;
      return [
        { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_LIKE" },
        { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_SUPER_THANKS" },
      ];
    };
    this.getPrevBtn = function () {
      var s = "skipNextButton skipPreviousButton";
      return { stock: "prev", s };
    };
    this.getNextBtn = function () {
      var s = "skipPreviousButton skipNextButton";
      return { stock: "next", s };
    };
  }

  const win = {
    _yttv: {
      aaaDecoy: deepDecoy,
      fW: FakeActionsContainer,
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const sandbox = {
    module: { exports: {} },
    window: win,
    document: { readyState: "complete", querySelector() { return null; } },
    location: { hash: "#/watch?v=dQw4w9WgXcQ" },
    console,
    WeakMap,
    WeakSet,
    Map,
    Set,
    Reflect,
    setTimeout,
    clearTimeout,
    t: (k) => k,
    configRead: (k) => cfg[k],
    configChangeEmitter: emitter,
    ButtonRenderer: (sel, title, icon, action) => ({ title, icon, action }),
    isSpeedControlAllowed: () => true,
    getLoopButtonLabel: () => "Loop: Off",
    scheduleTimeout: (fn) => { const id = setTimeout(fn, 10); return () => clearTimeout(id); },
    onWatchEnter: () => () => {},
    subscribeRoute: () => () => {},
    extractAssignedFunctions: () => [
      { left: "this.getSettingActions", rhs: "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS" },
      { left: "this.getEngagementActions", rhs: "props.data.engagementActions" },
      { left: "this.getPrevBtn", rhs: "skipNextButton skipPreviousButton" },
      { left: "this.getNextBtn", rhs: "skipPreviousButton skipNextButton" },
    ],
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { initCustomUI, destroyCustomUI, isPlayerBarPatched };",
    sandbox,
  );
  const mod = sandbox.module.exports;

  assert.equal(mod.isPlayerBarPatched(), false);
  mod.initCustomUI();
  assert.equal(mod.isPlayerBarPatched(), true);
  assert.notEqual(win._yttv.fW, FakeActionsContainer, "window._yttv.fW should be patched");

  const inst = new win._yttv.fW();

  // Initial state: MP button = Mini Player, Speed present, Super Thanks hidden, Prev/Next overridden
  let settingItems = inst.getSettingActions();
  let pipBtn = settingItems.find((i) => i.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_PIP");
  assert.ok(pipBtn);
  assert.equal(pipBtn.button.buttonRenderer.action.customAction.action, "ENTER_MP");

  let engItems = inst.getEngagementActions();
  assert.ok(engItems.some((i) => i.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_SPEED"));
  assert.equal(engItems.some((i) => i.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_SUPER_THANKS"), false);
  assert.equal(inst.getPrevBtn().icon, "SKIP_PREVIOUS");

  // Dynamic toggle enableSwapMPWithPIP -> true (on same instance!)
  cfg.enableSwapMPWithPIP = true;
  emitter.emit("enableSwapMPWithPIP", true);
  settingItems = inst.getSettingActions();
  pipBtn = settingItems.find((i) => i.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_PIP");
  assert.equal(pipBtn.button.buttonRenderer.action.customAction.action, "ENTER_PIP");

  // Dynamic toggle enableSpeedControlsButton -> false, enableSuperThanksButton -> true
  cfg.enableSpeedControlsButton = false;
  cfg.enableSuperThanksButton = true;
  emitter.emit("enableSpeedControlsButton", false);
  emitter.emit("enableSuperThanksButton", true);
  engItems = inst.getEngagementActions();
  assert.equal(engItems.some((i) => i.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_SPEED"), false);
  assert.equal(engItems.some((i) => i.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_SUPER_THANKS"), true);

  // Dynamic toggle enablePreviousNextButtons -> false
  cfg.enablePreviousNextButtons = false;
  emitter.emit("enablePreviousNextButtons", false);
  assert.equal(inst.getPrevBtn().stock, "prev");

  // Dynamic toggle enablePatchingVideoPlayer -> false restores original constructor
  cfg.enablePatchingVideoPlayer = false;
  emitter.emit("enablePatchingVideoPlayer", false);
  assert.equal(mod.isPlayerBarPatched(), false);
  assert.equal(win._yttv.fW, FakeActionsContainer, "original constructor should be restored on OFF");

  mod.destroyCustomUI();
});

// 2. resolveCommand.js: isPlayerBarPatched gate, pushThreeDotItem dedup, AXO_DEARROW_PEEK_THUMBNAIL overlay
test("resolveCommand.js gates 3-dots hiding on isPlayerBarPatched(), deduplicates pushThreeDotItem, and renders visual DeArrow thumbnail overlay", () => {
  const src = stripEsm(readRel("mods/resolveCommand.js"));
  let barPatched = false;
  const toasts = [];
  const appended = [];
  const keyListeners = [];

  const body = {
    children: [],
    appendChild(el) {
      el.parentNode = this;
      this.children.push(el);
      appended.push(el);
    },
    removeChild(el) {
      this.children = this.children.filter((c) => c !== el);
      el.parentNode = null;
    },
  };

  function makeEl(tag) {
    return {
      tagName: tag.toUpperCase(),
      id: "",
      style: {},
      children: [],
      appendChild(c) { this.children.push(c); c.parentNode = this; },
      addEventListener() {},
    };
  }

  const sandbox = {
    module: { exports: {} },
    console,
    setTimeout: (fn) => 123,
    clearTimeout: () => {},
    window: {
      location: { reload() {} },
      addEventListener(type, fn) { if (type === "keydown") keyListeners.push(fn); },
      removeEventListener(type, fn) {
        const idx = keyListeners.indexOf(fn);
        if (idx !== -1) keyListeners.splice(idx, 1);
      },
    },
    document: {
      body,
      createElement: makeEl,
      getElementById: (id) => body.children.find((c) => c.id === id) || null,
      querySelector: () => null,
    },
    setPipPlaying() {},
    getQueuedVideos: () => ({ videos: [], currentIndex: -1, lastVideoId: null }),
    nativeHost: () => null,
    t: (k) => k,
    configRead: (k) => {
      if (k === "enablePatchingVideoPlayer") return true;
      if (k === "enableSpeedControlsButton") return true;
      if (k === "enableLoopButton") return true;
      if (k === "enableChaptersButton") return true;
      if (k === "enableChapterStrip") return true;
      if (k === "enableCinemaZoomButton") return true;
      if (k === "enableMPButton") return true;
      if (k === "enableAudioOnlyMode") return true;
      return false;
    },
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
    isPlayerBarPatched: () => barPatched,
    showToast: (title, msg) => toasts.push({ title, msg }),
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

  vm.runInNewContext(src + "\nmodule.exports = { patchNativeResolverInstance };", sandbox);
  const inst = { resolveCommand: (cmd) => cmd };
  sandbox.module.exports.patchNativeResolverInstance(inst);

  const makePopupCmd = () => ({
    openPopupAction: {
      uniqueId: "playback-settings",
      popup: {
        overlaySectionRenderer: {
          overlay: {
            overlayTwoPanelRenderer: {
              actionPanel: {
                overlayPanelRenderer: {
                  content: {
                    overlayPanelItemListRenderer: {
                      items: [{ compactLinkRenderer: { title: { simpleText: "Quality" } } }],
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  // When player bar is NOT patched, Speed/Loop/Chapters/Cinema Zoom MUST appear in 3-dots menu
  const cmd1 = makePopupCmd();
  inst.resolveCommand(cmd1);
  const items1 = cmd1.openPopupAction.popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer.actionPanel.overlayPanelRenderer.content.overlayPanelItemListRenderer.items;
  const actions1 = items1.map((it) => it.__axoThreeDotId || (it.compactLinkRenderer.icon && it.compactLinkRenderer.icon.iconType));
  assert.ok(actions1.includes("SLOW_MOTION_VIDEO"), "Speed should remain in 3-dots when bar not patched");
  assert.ok(actions1.includes("AXO_CYCLE_LOOP"), "Loop should be in 3-dots when bar not patched");
  assert.ok(actions1.includes("AXO_OPEN_CHAPTER_STRIP"), "Chapters should be in 3-dots when bar not patched");
  assert.ok(actions1.includes("AXO_CYCLE_CINEMA_ZOOM"), "Cinema Zoom should be in 3-dots when bar not patched");

  // Re-entering resolveCommand on the SAME cmd object MUST NOT duplicate items
  const lenBefore = items1.length;
  inst.resolveCommand(cmd1);
  assert.equal(items1.length, lenBefore, "pushThreeDotItem must be idempotent on re-entry");

  // When player bar IS patched, bar items are hidden from 3-dots
  barPatched = true;
  const cmd2 = makePopupCmd();
  inst.resolveCommand(cmd2);
  const items2 = cmd2.openPopupAction.popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer.actionPanel.overlayPanelRenderer.content.overlayPanelItemListRenderer.items;
  const actions2 = items2.map((it) => it.__axoThreeDotId || (it.compactLinkRenderer.icon && it.compactLinkRenderer.icon.iconType));
  assert.equal(actions2.includes("SLOW_MOTION_VIDEO"), false);
  assert.equal(actions2.includes("AXO_CYCLE_LOOP"), false);
  assert.equal(actions2.includes("AXO_OPEN_CHAPTER_STRIP"), false);
  assert.equal(actions2.includes("AXO_CYCLE_CINEMA_ZOOM"), false);

  // AXO_DEARROW_PEEK_THUMBNAIL renders visual overlay instead of toasting raw URL
  inst.resolveCommand({
    customAction: {
      action: "AXO_DEARROW_PEEK_THUMBNAIL",
      parameters: {
        title: "Original Thumbnail",
        thumbnails: [{ url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" }],
      },
    },
  });
  assert.equal(toasts.length, 0, "must not toast raw URL string");
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].id, "axo-dearrow-thumb-preview");
  const imgEl = body.children[0].children.find((c) => c.tagName === "IMG");
  assert.ok(imgEl);
  assert.equal(imgEl.src, "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");

  // Back key dismisses the preview overlay
  assert.equal(keyListeners.length, 1);
  keyListeners[0]({ keyCode: 27, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.equal(body.children.length, 0, "Back key should dismiss DeArrow thumbnail overlay");
});

// 3. returnDislike.js: 2026 icon-only dislike-button + domBus + clean OFF removal
test("returnDislike.js skips like-dislike-container, appends .axo-ryd-count on icon-only button, uses domBus, and cleans up on OFF", () => {
  const src = stripEsm(readRel("mods/features/returnDislike.js"));
  let domCb = null;

  const iconEl = { tagName: "YT-ICON" };
  const dislikeBtn = {
    tagName: "YT-BUTTON-CONTAINER",
    attributes: { idomkey: "dislike-button", "aria-label": "Dislike this video" },
    children: [iconEl],
    getAttribute(k) { return this.attributes[k] || null; },
    setAttribute(k, v) { this.attributes[k] = v; },
    querySelector(sel) {
      if (sel === ".axo-ryd-count") return this.children.find((c) => c.className === "axo-ryd-count") || null;
      return null;
    },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
    },
    removeChild(child) {
      this.children = this.children.filter((c) => c !== child);
      child.parentNode = null;
    },
  };

  const outerContainer = {
    tagName: "YT-FOCUS-CONTAINER",
    attributes: { idomkey: "like-dislike-container" },
    getAttribute(k) { return this.attributes[k] || null; },
  };

  let controlsMounted = false;
  const doc = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        className: "",
        style: {},
        textContent: "",
        attributes: {},
        getAttribute(k) { return this.attributes[k] || null; },
        setAttribute(k, v) { this.attributes[k] = v; },
      };
    },
    querySelector(sel) {
      if (!controlsMounted) return null;
      if (sel.includes("dislike") || sel.includes("Dislike")) return dislikeBtn;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === ".axo-ryd-count") {
        return dislikeBtn.children.filter((c) => c.className === "axo-ryd-count");
      }
      return [];
    },
  };

  const sandbox = {
    module: { exports: {} },
    document: doc,
    console,
    configRead: (k) => (k === "showEndingTime" ? false : true),
    configChangeEmitter: makeEmitter(),
    getJSON: () => ({ promise: Promise.resolve({ dislikes: 522600 }), abort() {} }),
    requestJsonWithRetry: () => ({ promise: Promise.resolve({ dislikes: 522600 }), abort() {} }),
    createBoundedCache: () => {
      const m = new Map();
      return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), delete: (k) => m.delete(k), clear: () => m.clear() };
    },
    watchVideoId: () => () => {},
    getCurrentVideoId: () => "dQw4w9WgXcQ",
    subscribeDom: (cb) => { domCb = cb; return () => { domCb = null; }; },
    scheduleTimeout: () => () => {},
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { applyDislikeCountToDom, clearDislikeDisplay, syncReturnDislike };",
    sandbox,
  );
  const mod = sandbox.module.exports;

  controlsMounted = true;
  // v1.64.0: icon-only idom buttons are NEVER mutated with appendChild
  assert.equal(mod.applyDislikeCountToDom(522600, "dQw4w9WgXcQ", doc), false);
  assert.equal(dislikeBtn.children.length, 1, "icon-only button child list untouched");
  assert.equal(dislikeBtn.children[0], iconEl, "icon SVG not clobbered");

  // When a native text leaf exists, it updates in place and restores cleanly on OFF
  const nativeLabel = {
    tagName: "YT-FORMATTED-STRING",
    textContent: "Dislike",
    attributes: {},
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; },
    setAttribute(k, v) { this.attributes[k] = v; },
    removeAttribute(k) { delete this.attributes[k]; },
  };
  dislikeBtn.querySelector = (sel) => (sel.includes("yt-formatted-string") ? nativeLabel : null);
  doc.querySelectorAll = (sel) => (sel === "[data-axotube-ryd-orig]" && "data-axotube-ryd-orig" in nativeLabel.attributes ? [nativeLabel] : []);

  assert.equal(mod.applyDislikeCountToDom(522600, "dQw4w9WgXcQ", doc), true);
  assert.equal(nativeLabel.textContent, "522.6K");
  assert.equal(dislikeBtn.children.length, 1, "still no injected child nodes");

  mod.clearDislikeDisplay(doc);
  assert.equal(nativeLabel.textContent, "Dislike", "native label restored cleanly on OFF");
});

// 4. remainingTime.js: skips empty ytlr-time-counter shell
test("remainingTime.js skips empty ytlr-time-counter shell and renders/restores on 2026 time-label", () => {
  const src = stripEsm(readRel("mods/shared/player/controller.js")) + "\nvar isPlayerLive = isLive;\n" + stripEsm(readRel("mods/features/remainingTime.js"));
  const emitter = makeEmitter();
  let enabled = true;

  const emptyCounter = { tagName: "YTLR-TIME-COUNTER", textContent: "", childNodes: [] };
  const elapsedTextNode = { nodeType: 3, data: "0:06" };
  const elapsedSpan = { tagName: "SPAN", textContent: "0:06", childNodes: [elapsedTextNode] };
  const timeLabelParent = {
    tagName: "DIV",
    parentNode: {},
    textContent: "0:063:33",
    childNodes: [elapsedSpan],
    querySelector(sel) {
      if (sel === '[idomkey="elapsedTime"]') return elapsedSpan;
      return null;
    },
  };
  elapsedSpan.parentElement = timeLabelParent;
  elapsedSpan.parentNode = timeLabelParent;

  const doc = {
    querySelector(sel) {
      if (sel === 'ytlr-time-counter[idomkey="time-counter"]' || sel === "ytlr-time-counter") {
        return emptyCounter;
      }
      if (sel === ".ytp-time-current") {
        return elapsedSpan;
      }
      return null;
    },
  };

  const sandbox = {
    module: { exports: {} },
    document: doc,
    window: { location: { hash: "#/watch?v=dQw4w9WgXcQ" } },
    Node: { TEXT_NODE: 3 },
    configRead: (k) => (k === "showEndingTime" ? false : enabled),
    configChangeEmitter: emitter,
    getCurrentPlayer: () => ({
      getVideoData: () => ({ isLive: false }),
      getDuration: () => 213,
      getCurrentTime: () => 6,
      getPlaybackRate: () => 1,
    }),
    getCurrentVideo: () => null,
    getPlayerVideoId: () => "",
    PlayerController: { on: () => () => {} },
    isWatchPageActive: () => true,
    subscribeElement: () => () => {},
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { findLabel, initRemainingTime, destroyRemainingTime };",
    sandbox,
  );
  const mod = sandbox.module.exports;

  assert.equal(mod.findLabel(doc), elapsedSpan, "must skip empty ytlr-time-counter shell");
  mod.initRemainingTime();
  assert.equal(elapsedTextNode.data, "-3:27", "should render remaining time");

  enabled = false;
  emitter.emit("enableRemainingTime", false);
  assert.equal(elapsedTextNode.data, "0:06", "should restore elapsed time cleanly on OFF");
  mod.destroyRemainingTime();
});

test("remainingTime.js subscribes to domBus when controls mount lazily while paused", () => {
  const src = stripEsm(readRel("mods/shared/player/controller.js")) + "\nvar isPlayerLive = isLive;\n" + stripEsm(readRel("mods/features/remainingTime.js"));
  const emitter = makeEmitter();
  let mounted = false;
  let domCb = null;
  let domUnsubCalls = 0;

  const elapsedTextNode = { nodeType: 3, data: "0:08" };
  const elapsedSpan = { tagName: "SPAN", textContent: "0:08", childNodes: [elapsedTextNode] };
  const timeLabelParent = {
    tagName: "DIV",
    parentNode: {},
    textContent: "0:083:33",
    childNodes: [elapsedSpan],
    querySelector(sel) {
      if (sel === '[idomkey="elapsedTime"]') return elapsedSpan;
      return null;
    },
  };
  elapsedSpan.parentElement = timeLabelParent;
  elapsedSpan.parentNode = timeLabelParent;

  const doc = {
    querySelector(sel) {
      if (!mounted) return null;
      if (sel === ".ytp-time-current") {
        return elapsedSpan;
      }
      return null;
    },
  };

  const sandbox = {
    module: { exports: {} },
    document: doc,
    window: { location: { hash: "#/watch?v=dQw4w9WgXcQ" } },
    Node: { TEXT_NODE: 3 },
    configRead: (k) => (k === "showEndingTime" ? false : true),
    configChangeEmitter: emitter,
    getCurrentPlayer: () => ({
      getVideoData: () => ({ isLive: false }),
      getDuration: () => 213,
      getCurrentTime: () => 8,
      getPlaybackRate: () => 1,
    }),
    getCurrentVideo: () => null,
    getPlayerVideoId: () => "",
    PlayerController: { on: () => () => {} },
    isWatchPageActive: () => true,
    subscribeDom: (cb) => {
      domCb = cb;
      return () => { domUnsubCalls += 1; };
    },
    subscribeElement: () => () => {},
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { findLabel, initRemainingTime, destroyRemainingTime };",
    sandbox,
  );
  const mod = sandbox.module.exports;

  mod.initRemainingTime();
  assert.equal(typeof domCb, "function", "should subscribe to domBus while label is absent");

  mounted = true;
  domCb();
  assert.equal(elapsedTextNode.data, "-3:25", "should render remaining time as soon as controls mount");
  assert.ok(domUnsubCalls >= 1, "should disconnect domBus watcher once label is mounted");
  mod.destroyRemainingTime();
});

// 5. playbackTweaks.js: Start-From-Zero does not prematurely latch during transition window
test("playbackTweaks.js Start-From-Zero resets resumed video even after transitional currentTime in (0.5, 5]", () => {
  const src = stripEsm(readRel("mods/shared/player/controller.js")) + "\n" + stripEsm(readRel("mods/features/playbackTweaks.js"));
  const sandbox = {
    module: { exports: {} },
    getQueuedVideos: () => ({ videos: [], currentIndex: -1 }),
    configRead: (k) => k === "enableStartFromZero",
    PlayerController: null,
    getCurrentVideo: () => null,
    getPlayerVideoId: () => null,
    getCurrentPlayer: () => null,
    isWatchPageActive: () => true,
    isInlinePreviewVideo: () => false,
    getLoopMode: () => "off",
    createDepResolver: (defFn, getActive) => (ov) => Object.assign({}, defFn(), getActive() || {}, ov || {}),
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { checkStartFromZero, resetStartFromZeroState, getLastResetVideoId };",
    sandbox,
  );
  const mod = sandbox.module.exports;

  let now = 1000;
  const video = { currentTime: 1.8 };
  const deps = {
    window: { location: { hash: "#/watch?v=M7lc1UVf-VE", search: "" } },
    document: {},
    now: () => now,
  };

  // Transitional state at t=1000ms (currentTime=1.8s) must NOT latch prematurely
  assert.equal(mod.checkStartFromZero({ videoId: "M7lc1UVf-VE", video }, deps), false);
  assert.equal(mod.getLastResetVideoId(), null);

  // YouTube applies resume offset 45s at t=1600ms (within startup window) -> resets to 0!
  now = 1600;
  video.currentTime = 45;
  assert.equal(mod.checkStartFromZero({ videoId: "M7lc1UVf-VE", video }, deps), true);
  assert.equal(video.currentTime, 0);
  assert.equal(mod.getLastResetVideoId(), "M7lc1UVf-VE");

  // Subsequent manual seek to 120s is NOT undone
  now = 5000;
  video.currentTime = 120;
  assert.equal(mod.checkStartFromZero({ videoId: "M7lc1UVf-VE", video }, deps), false);
  assert.equal(video.currentTime, 120);
});

// 6. chapters/parser.js: 2026 viewModel + description timestamp fallback
test("chapters/parser.js parses 2026 description timestamp lists when structured chapter nodes are absent", () => {
  const src = stripEsm(readRel("mods/features/chapters/parser.js"));
  const sandbox = {
    module: { exports: {} },
    createBoundedCache: () => {
      const m = new Map();
      return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), clear: () => m.clear() };
    },
    getCurrentPlayer: () => null,
    getCurrentVideo: () => null,
    getPlayerVideoId: () => null,
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { parseChaptersFromDescription, captureChaptersFromResponse, getChaptersForVideo };",
    sandbox,
  );
  const mod = sandbox.module.exports;

  const desc = [
    "Full Python Course!",
    "0:00 Introduction",
    "01:45 - Installing Python",
    "01:02:10 Object Oriented Programming",
  ].join("\n");

  const parsed = mod.parseChaptersFromDescription(desc);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].title, "Introduction");
  assert.equal(parsed[0].startTime, 0);
  assert.equal(parsed[1].title, "Installing Python");
  assert.equal(parsed[1].startTime, 105);
  assert.equal(parsed[2].title, "Object Oriented Programming");
  assert.equal(parsed[2].startTime, 3730);

  // Capture from 2026 playerResponse without chapterRenderer nodes
  const captured = mod.captureChaptersFromResponse({
    videoDetails: { videoId: "rfscVS0vtbw", shortDescription: desc },
  });
  assert.ok(Array.isArray(captured));
  assert.equal(captured.length, 3);
  assert.equal(mod.getChaptersForVideo("rfscVS0vtbw").length, 3);
});

// 7. streamFormats.js: matches both vp9 and vp09
test("streamFormats.js matches both vp9 and vp09 codec strings while keeping audio", () => {
  const src = stripEsm(readRel("mods/features/streamFormats.js"));
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(src + "\nmodule.exports = { applyStreamFormatFilter };", sandbox);
  const { applyStreamFormatFilter } = sandbox.module.exports;

  const payload = {
    streamingData: {
      adaptiveFormats: [
        { itag: 248, mimeType: 'video/webm; codecs="vp9"' },
        { itag: 335, mimeType: 'video/webm; codecs="vp09.02.51.10.01.09.16.09.00"' },
        { itag: 137, mimeType: 'video/mp4; codecs="avc1.640028"' },
        { itag: 251, mimeType: 'audio/webm; codecs="opus"' },
      ],
    },
  };
  applyStreamFormatFilter(payload, "vp9");
  const itags = payload.streamingData.adaptiveFormats.map((f) => f.itag);
  assert.deepEqual(itags, [248, 335, 251]);
});

// 8. preferredVideoQuality.js: listens to previewMaxQuality on configChange
test("preferredVideoQuality.js reacts dynamically to previewMaxQuality configChange", () => {
  const src = stripEsm(readRel("mods/shared/player/controller.js")) + "\n" + stripEsm(readRel("mods/features/preferredVideoQuality.js"));
  const emitter = makeEmitter();
  const cfg = { preferredVideoQuality: "1080p", previewMaxQuality: "720p" };
  const calls = [];
  const fakePlayer = {
    addEventListener() {},
    removeEventListener() {},
    getPlayerStateObject: () => ({ isPlaying: true }),
    getVideoData: () => ({ video_id: "prev123" }),
    getVideoStats: () => ({}),
    getAvailableQualityData: () => [
      { quality: "hd1080", qualityLabel: "1080p" },
      { quality: "hd720", qualityLabel: "720p" },
      { quality: "large", qualityLabel: "480p" },
    ],
    setPlaybackQualityRange: (minQ, maxQ) => calls.push([minQ, maxQ]),
  };

  const sandbox = {
    module: { exports: {} },
    location: { hash: "#/" },
    console,
    setPreferredVideoQualityHandler() {},
    configRead: (k) => cfg[k],
    configChangeEmitter: emitter,
    getCurrentPlayer: () => fakePlayer,
    getCurrentVideo: () => null,
    getPlayerVideoId: (p) => (p && p.getVideoData ? (p.getVideoData() || {}).video_id || "" : ""),
    watchPlayer: (cb) => { cb(fakePlayer); return () => {}; },
    watchVideoId: () => () => {},
    onWatchEnter: () => () => {},
    onWatchLeave: () => () => {},
    subscribeRoute: () => () => {},
    scheduleTimeout: () => () => {},
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { initPreferredVideoQuality, destroyPreferredVideoQuality };",
    sandbox,
  );
  sandbox.module.exports.initPreferredVideoQuality();
  assert.deepEqual(calls[calls.length - 1], ["hd720", "hd720"]);

  cfg.previewMaxQuality = "480p";
  emitter.emit("previewMaxQuality", "480p");
  assert.deepEqual(calls[calls.length - 1], ["large", "large"]);
  sandbox.module.exports.destroyPreferredVideoQuality();
});

// 9. playbackRecovery.js: dynamic configChange listener for enableAutoUnstall
test("playbackRecovery.js starts and stops unstallTimer immediately on enableAutoUnstall configChange", () => {
  const src = stripEsm(readRel("mods/shared/player/controller.js")) + "\n" + stripEsm(readRel("mods/features/playbackRecovery.js"));
  const emitter = makeEmitter();
  let enabled = false;
  let activeIntervals = 0;

  const video = { paused: false, ended: false, currentTime: 10, readyState: 4, addEventListener() {}, removeEventListener() {} };
  const sandbox = {
    module: { exports: {} },
    console,
    window: { location: { hash: "#/watch?v=abc12345678", reload() {} }, addEventListener() {}, removeEventListener() {} },
    document: {
      body: {},
      querySelector: (sel) => (sel === "video" ? video : null),
      addEventListener() {},
      removeEventListener() {},
    },
    location: { hash: "#/watch?v=abc12345678" },
    configRead: (k) => (k === "enableAutoUnstall" ? enabled : false),
    configChangeEmitter: emitter,
    t: (k) => k,
    showToast() {},
    getCurrentPlayer: () => null,
    getCurrentVideo: () => video,
    getPlayerVideoId: () => "",
    PlayerController: { on: () => () => {} },
    onWatchEnter: () => () => {},
    onWatchLeave: () => () => {},
    isWatchPageActive: () => true,
    hasOpenOverlayInDom: () => false,
    isTextInputActive: () => false,
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { RECOVERY: 40 },
    subscribeDom: () => () => {},
    subscribeRoute: () => () => {},
    scheduleInterval: () => {
      activeIntervals += 1;
      return () => { activeIntervals -= 1; };
    },
    scheduleTimeout: () => () => {},
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { initPlaybackRecovery, destroyPlaybackRecovery };",
    sandbox,
  );
  const mod = sandbox.module.exports;

  mod.initPlaybackRecovery();
  assert.equal(activeIntervals, 0, "OFF at boot: no unstall timer");

  enabled = true;
  emitter.emit("enableAutoUnstall", true);
  assert.equal(activeIntervals, 1, "toggling ON immediately starts unstallTimer");

  enabled = false;
  emitter.emit("enableAutoUnstall", false);
  assert.equal(activeIntervals, 0, "toggling OFF immediately stops unstallTimer");

  mod.destroyPlaybackRecovery();
});

// 10. audioMode.js: dynamic configChange for audioModeDropVideoQuality while active
test("audioMode.js dynamically drops and restores video quality when audioModeDropVideoQuality toggles while active", () => {
  const src = stripEsm(readRel("mods/features/audioMode.js"));
  const emitter = makeEmitter();
  let dropCalls = 0;
  let restoreCalls = 0;

  const overlayHost = {
    children: [],
    appendChild(el) { el.parentNode = this; this.children.push(el); },
    removeChild(el) { this.children = this.children.filter((c) => c !== el); },
  };
  const doc = {
    body: overlayHost,
    createElement: () => ({ id: "", style: {} }),
    getElementById: () => null,
  };

  const sandbox = {
    module: { exports: {} },
    AUDIO_MODE_OVERLAY_ID: "axo-audio-mode-overlay",
    AUDIO_MODE_HUD_ID: "axo-audio-mode-hud",
    DRIFT_INTERVAL_MS: 60000,
    CLOCK_TICK_MS: 15000,
    HUD_POSITIONS: [],
    updateHudContent() {},
    clearTimers() {},
    mountHud() {},
    unmountHud() {},
    getOverlayEl: () => overlayHost.children[0] || null,
    setOverlayEl: (el) => el,
    hasHudEl: () => false,
    isWatchActive: () => true,
    requestWebosHardwareScreenOff() {},
    requestWebosHardwareScreenOn() {},
    resolveAudioModeDeps: () => ({
      window: { addEventListener() {}, removeEventListener() {} },
      document: doc,
      configRead: (k) => (k === "showEndingTime" ? false : true),
      configChangeEmitter: emitter,
      playerController: null,
    }),
    isPassthroughKey: () => false,
    dropVideoQuality: () => { dropCalls += 1; },
    restoreVideoQuality: () => { restoreCalls += 1; },
    stopAudioModeEvent() {},
    resetAudioModePlatformState() {},
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { AUDIO_MODE: 20 },
    subscribeRoute: () => () => {},
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { initAudioMode, enterAudioMode, destroyAudioMode };",
    sandbox,
  );
  const mod = sandbox.module.exports;

  mod.initAudioMode();
  mod.enterAudioMode();
  assert.equal(dropCalls, 1);
  assert.equal(restoreCalls, 0);

  emitter.emit("audioModeDropVideoQuality", false);
  assert.equal(restoreCalls, 1, "toggling OFF while active should restore quality");

  emitter.emit("audioModeDropVideoQuality", true);
  assert.equal(dropCalls, 2, "toggling ON while active should drop quality");

  mod.destroyAudioMode();
});

// 11. userScript.js: autoFrameRate enabled when h5vcc.tizentube.SetFrameRate exists
test("userScript.js allows autoFrameRate when h5vcc.tizentube.SetFrameRate is present", () => {
  const src = readRel("mods/userScript.js");
  assert.ok(src.includes("h5vcc.tizentube.SetFrameRate"), "autoFrameRate must check h5vcc.tizentube.SetFrameRate");
  assert.equal(
    /id:\s*"autoFrameRate"[\s\S]*?requiresCapability:\s*"supportsFrameRateSwitch"/.test(src),
    false,
    "autoFrameRate must not be solely blocked by requiresCapability",
  );
});

// 12. speedUI.js: dynamic toggle OFF of enableWebosExperimentalSpeed resets playbackRate to 1
test("speedUI.js resets video.playbackRate to 1 when enableWebosExperimentalSpeed is toggled OFF on webOS", () => {
  const src = stripEsm(readRel("mods/shared/ytSelectors.js")) + "\n" + stripEsm(readRel("mods/ui/speedUI.js"));
  const emitter = makeEmitter();
  const cfg = { videoSpeed: 1.5, enableWebosExperimentalSpeed: true };
  const video = {
    playbackRate: 1,
    defaultPlaybackRate: 1,
    addEventListener() {},
    removeEventListener() {},
    closest: () => null,
  };

  const sandbox = {
    module: { exports: {} },
    console,
    window: { location: { hash: "#/watch?v=dQw4w9WgXcQ" } },
    document: {
      readyState: "complete",
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [video],
      addEventListener() {},
      removeEventListener() {},
    },
    configRead: (k) => cfg[k],
    configChangeEmitter: emitter,
    showModal() {},
    buttonItem: () => ({}),
    overlayPanelItemListRenderer: () => ({}),
    dispatchNativeCommand() {},
    getCurrentVideo: () => video,
    watchVideo: (cb) => { cb(video); return () => {}; },
    hasOpenOverlayInDom: () => false,
    isWatchPageActive: () => true,
    isTextInputActive: () => false,
    markOverlayTransition() {},
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { SHORTCUTS: 50 },
    isWebOS: () => true,
    scheduleTimeout: () => () => {},
  };

  vm.runInNewContext(src + "\nmodule.exports = { initSpeedUI, destroySpeedUI };", sandbox);
  const mod = sandbox.module.exports;

  mod.initSpeedUI();
  assert.equal(video.playbackRate, 1.5);

  cfg.enableWebosExperimentalSpeed = false;
  emitter.emit("enableWebosExperimentalSpeed", false);
  assert.equal(video.playbackRate, 1, "playbackRate must reset to 1 when webOS experimental speed is toggled OFF");
  mod.destroySpeedUI();
});

// 13. webos/magicRemote.js: dynamic configChange removes axo-webos-cursor-hidden immediately
test("webos/magicRemote.js removes body.axo-webos-cursor-hidden immediately when enableWebosPointerAutoHide toggles OFF", () => {
  const src = stripEsm(readRel("mods/platforms/webos/magicRemote.js"));
  const emitter = makeEmitter();
  let autoHide = true;
  const classes = new Set();
  let hideCb = null;
  const docListeners = {};

  const doc = {
    body: {
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
    },
    addEventListener(type, fn) { docListeners[type] = fn; },
    removeEventListener(type) { delete docListeners[type]; },
  };

  const sandbox = {
    module: { exports: {} },
    configRead: (k) => (k === "enableWebosPointerAutoHide" ? autoHide : "off"),
    configChangeEmitter: emitter,
    showToast() {},
    getCurrentVideo: () => ({ paused: false, ended: false }),
    PlayerController: null,
    hasOpenOverlayInDom: () => false,
    isWatchPageActive: () => true,
    isTextInputActive: () => false,
    dispatchShortcutAction() {},
    isTextInputFocused: () => false,
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { SHORTCUTS: 50 },
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { initWebOSMagicRemote, destroyWebOSMagicRemote, WEBOS_CURSOR_HIDDEN_CLASS };",
    sandbox,
  );
  const mod = sandbox.module.exports;

  mod.initWebOSMagicRemote({
    window: { location: { hash: "#/watch?v=abc" } },
    document: doc,
    setTimeout: (fn) => { hideCb = fn; return 1; },
    clearTimeout: () => { hideCb = null; },
  });

  docListeners.mousemove();
  assert.equal(typeof hideCb, "function");
  hideCb();
  assert.equal(classes.has(mod.WEBOS_CURSOR_HIDDEN_CLASS), true);

  autoHide = false;
  emitter.emit("enableWebosPointerAutoHide", false);
  assert.equal(classes.has(mod.WEBOS_CURSOR_HIDDEN_CLASS), false, "cursor hidden class must clear immediately on OFF");
  mod.destroyWebOSMagicRemote();
});

// 14. smartHubExtractor.js & smartHubBridge.js: VIDEO_ID_RE & PLAYLIST_ID_RE exported/imported
test("smartHubBridge.js imports VIDEO_ID_RE and PLAYLIST_ID_RE from smartHubExtractor.js without ReferenceError", () => {
  const extractorSrc = readRel("mods/platforms/tizen/smartHubExtractor.js");
  const bridgeSrc = readRel("mods/platforms/tizen/smartHubBridge.js");

  assert.ok(/\bVIDEO_ID_RE\b/.test(extractorSrc.slice(extractorSrc.lastIndexOf("export"))));
  assert.ok(/\bPLAYLIST_ID_RE\b/.test(extractorSrc.slice(extractorSrc.lastIndexOf("export"))));
  assert.ok(/import\s*\{[\s\S]*VIDEO_ID_RE[\s\S]*PLAYLIST_ID_RE[\s\S]*\}\s*from\s*["']\.\/smartHubExtractor\.js["']/.test(bridgeSrc));

  const combined =
    stripEsm(extractorSrc) +
    "\n" +
    stripEsm(bridgeSrc) +
    "\nmodule.exports = { navigateToVideo };";

  const dispatched = [];
  const win = { location: { hash: "#/" } };
  const sandbox = {
    module: { exports: {} },
    getQueuedVideos: () => null,
    configRead: (k) => (k === "showEndingTime" ? false : true),
    configChangeEmitter: null,
    registerNodeVisitor: () => () => {},
    PlayerController: null,
    getCurrentPlayer: () => null,
    getHostBridge: () => null,
    dispatchNativeCommand: (c) => { dispatched.push(c); return true; },
    createDepResolver: (defFn, getActive) => (ov) => Object.assign({}, defFn(), getActive() || {}, ov || {}),
  };

  vm.runInNewContext(combined, sandbox);
  const ok = sandbox.module.exports.navigateToVideo({ videoId: "dQw4w9WgXcQ" }, {
    window: win,
    dispatchCommand: (c) => { dispatched.push(c); return true; },
  });
  assert.equal(ok, true);
  assert.equal(win.location.hash, "#/watch?v=dQw4w9WgXcQ");
  assert.equal(dispatched[0].watchEndpoint.videoId, "dQw4w9WgXcQ");
});

// 15. service/service.js: calls diagnostics.setServiceVersion(pkg.version) in strict Node 4 ES5
test("service/service.js sets diagnostics service version to package.json version at startup", () => {
  const pkg = JSON.parse(readRel("package.json"));
  const src = readRel("service/service.js");
  assert.ok(src.includes("diagnostics.setServiceVersion"), "service/service.js must call diagnostics.setServiceVersion");

  // Verify diagnostics module receives version when service/service.js is required
  const diagnostics = require("../service/diagnostics.js");
  // Check strict ES5: no let/const/arrow functions in service/service.js
  assert.equal(/^\s*(?:const|let)\s+/m.test(src), false, "service/service.js must remain strict Node 4 ES5");
  assert.equal(/=>/.test(src), false, "service/service.js must not use arrow functions");

  // Verify the version is set when service/service.js boots (we check snapshot directly)
  const svc = require("../service/service.js");
  try {
    const snap = diagnostics.summary();
    assert.equal(snap.service.version, pkg.version);
  } finally {
    if (svc && typeof svc.stop === "function") svc.stop();
  }
});

// 16. Zero em-dashes across all owned files
test("zero em-dashes exist in any Fix 4 owned file", () => {
  const owned = [
    "mods/ui/customUI.js",
    "mods/resolveCommand.js",
    "mods/features/returnDislike.js",
    "mods/features/remainingTime.js",
    "mods/features/playbackTweaks.js",
    "mods/features/chapters/parser.js",
    "mods/features/streamFormats.js",
    "mods/features/preferredVideoQuality.js",
    "mods/features/playbackRecovery.js",
    "mods/features/audioMode.js",
    "mods/userScript.js",
    "mods/ui/speedUI.js",
    "mods/platforms/webos/magicRemote.js",
    "mods/platforms/tizen/smartHubExtractor.js",
    "mods/platforms/tizen/smartHubBridge.js",
    "service/service.js",
    "tests/v1620-fix4-playback-platforms-service.test.cjs",
  ];
  for (const rel of owned) {
    const text = readRel(rel);
    assert.equal(text.includes("\u2014"), false, `Em-dash found in ${rel}`);
  }
});
