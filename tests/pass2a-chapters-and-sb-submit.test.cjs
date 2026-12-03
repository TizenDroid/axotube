"use strict";
const test = require("node:test");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const esprima = require(path.join(__dirname, "..", "mods", "node_modules", "esprima"));
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function createMockDom() {
  const elementsById = new Map();
  function makeEl(tag) {
    const attrs = {};
    const listeners = {};
    const el = {
      tagName: String(tag || "DIV").toUpperCase(),
      _id: "",
      get id() { return this._id; },
      set id(v) {
        if (this._id && elementsById.get(this._id) === this) elementsById.delete(this._id);
        this._id = String(v || "");
        if (this._id) elementsById.set(this._id, this);
      },
      className: "",
      type: "",
      textContent: "",
      src: "",
      alt: "",
      style: {},
      children: [],
      parentNode: null,
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
      appendChild(child) {
        if (child.parentNode && child.parentNode.removeChild) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.children.push(child);
        if (child.id) elementsById.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
        child.parentNode = null;
        if (child.id && elementsById.get(child.id) === child) elementsById.delete(child.id);
        return child;
      },
      addEventListener(type, fn) {
        if (!listeners[type]) listeners[type] = [];
        listeners[type].push(fn);
      },
      removeEventListener(type, fn) {
        if (!listeners[type]) return;
        const idx = listeners[type].indexOf(fn);
        if (idx !== -1) listeners[type].splice(idx, 1);
      },
      dispatchEvent(ev) {
        const list = (listeners[ev.type] || []).slice();
        for (const fn of list) fn(ev);
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const c of node.children) {
            if (sel === "[data-chapter-index]" && c.getAttribute("data-chapter-index") !== null) out.push(c);
            else if (sel === "[data-sb-cat-idx]" && c.getAttribute("data-sb-cat-idx") !== null) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      scrollIntoView() {},
    };
    return el;
  }

  const body = makeEl("body");
  const doc = {
    body,
    documentElement: body,
    activeElement: null,
    createElement: makeEl,
    getElementById(id) { return elementsById.get(id) || null; },
    querySelectorAll() { return []; },
  };
  return doc;
}

function createMockWindow(doc, hash) {
  const listeners = {};
  return {
    document: doc,
    location: { hash: hash || "#/watch?v=dQw4w9WgXcQ" },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners[type]) return;
      const idx = listeners[type].indexOf(fn);
      if (idx !== -1) listeners[type].splice(idx, 1);
    },
    dispatchKey(keyCode, key, extra) {
      let prevented = false;
      let stopped = false;
      const ev = Object.assign(
        {
          type: "keydown",
          keyCode,
          key: key || "",
          isTrusted: true,
          preventDefault() { prevented = true; },
          stopPropagation() { stopped = true; },
          stopImmediatePropagation() { stopped = true; },
        },
        extra || {},
      );
      for (const fn of (listeners.keydown || []).slice()) fn(ev);
      return { ev, prevented, stopped };
    },
    triggerHashChange(newHash) {
      this.location.hash = newHash;
      for (const fn of (listeners.hashchange || []).slice()) fn({ type: "hashchange" });
    },
  };
}

function stripModule(src) {
  return src
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
}

function loadChapterStripHarness(opts = {}) {
  const doc = createMockDom();
  const win = createMockWindow(doc, opts.hash || "#/watch?v=vidCh123456");
  const config = Object.assign({ enableChapterStrip: true }, opts.config || {});
  const toasts = [];
  const videoListeners = {};
  const video = {
    currentTime: 0,
    duration: 300,
    addEventListener(type, fn) {
      if (!videoListeners[type]) videoListeners[type] = [];
      videoListeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!videoListeners[type]) return;
      const idx = videoListeners[type].indexOf(fn);
      if (idx !== -1) videoListeners[type].splice(idx, 1);
    },
    emitTimeUpdate() {
      for (const fn of (videoListeners.timeupdate || []).slice()) fn({ type: "timeupdate" });
    },
  };
  let overlayOpen = false;
  let watchLeaveCbs = [];
  let watchEnterCbs = [];

  const boundedCacheSrc = stripModule(read("mods/shared/boundedCache.js"));
  const keyDispSrc = stripModule(read("mods/shared/keyDispatcher.js"));
  const chapterSrc = [read("mods/features/chapters/parser.js"), read("mods/features/chapters/overlay.js"), read("mods/features/chapterStrip.js")].map(stripModule).join("\n");

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    setTimeout,
    clearTimeout,
    configRead: (k) => config[k],
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    registerResponseHook: () => () => {},
    reportNonFatal: () => {},
    getCurrentPlayer: () => opts.player || { getVideoData: () => ({ video_id: "vidCh123456" }) },
    getCurrentVideo: () => video,
    getPlayerVideoId: (p) => (p && p.getVideoData ? p.getVideoData().video_id : "vidCh123456"),
    watchVideo: (cb) => { cb(video); return () => {}; },
    onWatchEnter: (cb) => { watchEnterCbs.push(cb); return () => {}; },
    onWatchLeave: (cb) => { watchLeaveCbs.push(cb); return () => {}; },
    onVideoChange: () => () => {},
    isWatchPageActive: (w) => /^#\/watch/.test(String((w || win).location.hash || "")),
    hasOpenOverlayInDom: () => overlayOpen,
    isTextInputActive: () => false,
    showToast: (title, msg) => toasts.push({ title, msg }),
    t: (k, fb) => (typeof fb === "string" ? fb : k),
  }));

  vm.runInContext(
    boundedCacheSrc +
      "\n" +
      keyDispSrc +
      "\n" +
      chapterSrc +
      "\n;globalThis.__api = { captureChaptersFromResponse, getChaptersForVideo, clearChapterCache, jumpNextChapter, jumpPrevChapter, openChapterStrip, closeChapterStrip, isChapterStripOpen, evaluateChapterPill, hideChapterPill, initChapterStrip, destroyChapterStrip, getRegisteredKeyHandlers, KEY_PRIORITIES };",
    ctx,
    { filename: "chapterStrip.js" },
  );

  return {
    api: ctx.__api,
    win,
    doc,
    video,
    config,
    toasts,
    setOverlayOpen: (v) => { overlayOpen = !!v; },
    triggerWatchLeave: () => {
      win.location.hash = "#/";
      for (const cb of watchLeaveCbs) cb();
    },
  };
}

function loadSubmitterHarness(opts = {}) {
  const doc = createMockDom();
  const win = createMockWindow(doc, opts.hash || "#/watch?v=vidSb123456");
  const config = Object.assign({ enableSponsorBlock: true, enableSponsorBlockSubmit: true }, opts.config || {});
  const toasts = [];
  const fetchCalls = [];
  const storageMap = new Map();
  const storage = {
    getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
    setItem(k, v) { storageMap.set(k, String(v)); },
  };
  const video = { currentTime: 10, duration: 300 };
  let overlayOpen = false;
  let watchLeaveCbs = [];

  const keyDispSrc = stripModule(read("mods/shared/keyDispatcher.js"));
  const subSrc = stripModule(read("mods/features/sponsorblock/submitterApi.js")) + "\n" + stripModule(read("mods/features/sponsorblock/submitterModal.js")) + "\n" + stripModule(read("mods/features/sponsorblock/submitter.js"));

  const mockFetch = (url, init) => {
    fetchCalls.push({ url, init, body: init && init.body ? JSON.parse(init.body) : null });
    return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve("OK") });
  };

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    localStorage: storage,
    fetch: mockFetch,
    console,
    setTimeout,
    clearTimeout,
    configRead: (k) => config[k],
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    reportNonFatal: () => {},
    getCurrentPlayer: () => ({ getVideoData: () => ({ video_id: "vidSb123456" }) }),
    getCurrentVideo: () => video,
    getPlayerVideoId: () => "vidSb123456",
    onWatchLeave: (cb) => { watchLeaveCbs.push(cb); return () => {}; },
    onVideoChange: () => () => {},
    isWatchPageActive: (w) => /^#\/watch/.test(String((w || win).location.hash || "")),
    hasOpenOverlayInDom: () => overlayOpen,
    isTextInputActive: () => false,
    showToast: (title, msg) => toasts.push({ title, msg }),
    t: (k, fb) => (typeof fb === "string" ? fb : k),
    getOrCreateSponsorBlockUserId: () => {
      let uid = storage.getItem("axotube:sb:uid");
      if (!uid) {
        uid = "0123456789abcdef0123456789abcdef";
        storage.setItem("axotube:sb:uid", uid);
      }
      return uid;
    },
  }));

  vm.runInContext(
    keyDispSrc +
      "\n" +
      subSrc +
      "\n;globalThis.__api = { markSegmentStart, markSegmentEnd, submitSponsorSegment, initSponsorBlockSubmitter, destroySponsorBlockSubmitter, closeSubmitModal, getSubmitterState, getRegisteredKeyHandlers, KEY_PRIORITIES, SB_SUBMIT_HUD_ID, SB_SUBMIT_MODAL_ID };",
    ctx,
    { filename: "submitter.js" },
  );

  return {
    api: ctx.__api,
    win,
    doc,
    video,
    config,
    toasts,
    fetchCalls,
    setOverlayOpen: (v) => { overlayOpen = !!v; },
    triggerWatchLeave: () => {
      win.location.hash = "#/";
      for (const cb of watchLeaveCbs) cb();
    },
  };
}

// ---- Chapter Strip & Jump Tests -------------------------------------------

test("chapterStrip extracts chapters from /player and /next payloads and caps cache at 50", () => {
  const h = loadChapterStripHarness();
  const payload = {
    videoDetails: { videoId: "vidCh123456" },
    playerOverlays: {
      decoratedPlayerBarRenderer: {
        playerBar: {
          multiMarkersPlayerBarRenderer: {
            markersMap: [
              {
                value: {
                  chapters: [
                    { chapterRenderer: { title: { simpleText: "Intro" }, timeRangeStartMillis: 0, thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/1.jpg" }] } } },
                    { macroMarkersListItemRenderer: { title: { runs: [{ text: "Main Topic" }] }, timeRangeStartMillis: 65000, thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/2.jpg" }] } } },
                    { macroMarkersListItemRenderer: { title: { simpleText: "Summary" }, timeRangeStartMillis: 190000, thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/3.jpg" }] } } },
                  ],
                },
              },
            ],
          },
        },
      },
    },
  };
  const extracted = h.api.captureChaptersFromResponse(payload);
  assert.equal(extracted.length, 3);
  assert.equal(extracted[0].title, "Intro");
  assert.equal(extracted[1].startTime, 65);
  assert.equal(extracted[1].thumbnailUrl, "https://i.ytimg.com/2.jpg");
  assert.equal(extracted[2].startTime, 190);

  // Bounded 50-entry cache check: inserting 55 videos evicts the oldest ones
  for (let i = 0; i < 55; i++) {
    h.api.captureChaptersFromResponse({
      videoDetails: { videoId: "cacheVid_" + i },
      chapters: [{ chapterRenderer: { title: { simpleText: "Ch " + i }, timeRangeStartMillis: 0 } }],
    });
  }
  assert.equal(h.api.getChaptersForVideo("cacheVid_0").length, 0);
  assert.equal(h.api.getChaptersForVideo("cacheVid_54").length, 1);
  h.api.destroyChapterStrip();
});

test("chapterStrip jumpNextChapter and jumpPrevChapter seek and show crisp toast", () => {
  const h = loadChapterStripHarness();
  h.api.captureChaptersFromResponse({
    videoDetails: { videoId: "vidCh123456" },
    chapters: [
      { chapterRenderer: { title: { simpleText: "Intro" }, timeRangeStartMillis: 0 } },
      { chapterRenderer: { title: { simpleText: "Setup" }, timeRangeStartMillis: 65000 } },
      { chapterRenderer: { title: { simpleText: "Demo" }, timeRangeStartMillis: 150000 } },
    ],
  });

  h.video.currentTime = 10;
  assert.equal(h.api.jumpNextChapter(), true);
  assert.equal(h.video.currentTime, 65);
  assert.equal(h.toasts[h.toasts.length - 1].msg, "Chapter: Setup (1:05)");

  assert.equal(h.api.jumpNextChapter(), true);
  assert.equal(h.video.currentTime, 150);
  assert.equal(h.toasts[h.toasts.length - 1].msg, "Chapter: Demo (2:30)");

  assert.equal(h.api.jumpPrevChapter(), true);
  assert.equal(h.video.currentTime, 65);
  assert.equal(h.toasts[h.toasts.length - 1].msg, "Chapter: Setup (1:05)");
  h.api.destroyChapterStrip();
});

test("chapterStrip shows +/- 5s chapter pill on boundary and respects overlays and auto-hide", async () => {
  const h = loadChapterStripHarness();
  h.api.initChapterStrip();
  h.api.captureChaptersFromResponse({
    videoDetails: { videoId: "vidCh123456" },
    chapters: [
      { chapterRenderer: { title: { simpleText: "Intro" }, timeRangeStartMillis: 0 } },
      { chapterRenderer: { title: { simpleText: "Deep Dive" }, timeRangeStartMillis: 60000 } },
    ],
  });

  // When an overlay is open, pill must NOT appear
  h.setOverlayOpen(true);
  h.video.currentTime = 61;
  assert.equal(h.api.evaluateChapterPill(h.video, { pillDurationMs: 40 }), false);
  assert.equal(h.doc.getElementById("axo-chapter-pill"), null);

  // When overlay closes, pill appears within +/- 5s
  h.setOverlayOpen(false);
  assert.equal(h.api.evaluateChapterPill(h.video, { pillDurationMs: 40 }), true);
  const pill = h.doc.getElementById("axo-chapter-pill");
  assert.ok(pill, "chapter pill mounted");
  assert.ok(pill.children[0].textContent.includes("Deep Dive"));
  assert.ok(pill.children[1].textContent.includes("Press OK for Chapters"));

  // Auto-hides cleanly after duration
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(h.doc.getElementById("axo-chapter-pill"), null);
  h.api.destroyChapterStrip();
});

test("chapterStrip visual modal navigates with Left/Right + OK to seek and Back to dismiss at KEY_PRIORITIES.MODAL", () => {
  const h = loadChapterStripHarness();
  h.api.captureChaptersFromResponse({
    videoDetails: { videoId: "vidCh123456" },
    chapters: [
      { chapterRenderer: { title: { simpleText: "Intro" }, timeRangeStartMillis: 0, thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/a.jpg" }] } } },
      { chapterRenderer: { title: { simpleText: "Part 2" }, timeRangeStartMillis: 90000, thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/b.jpg" }] } } },
      { chapterRenderer: { title: { simpleText: "Outro" }, timeRangeStartMillis: 200000, thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/c.jpg" }] } } },
    ],
  });

  h.video.currentTime = 5;
  assert.equal(h.api.openChapterStrip(), true);
  assert.equal(h.api.isChapterStripOpen(), true);
  assert.ok(h.doc.getElementById("axo-chapter-strip"), "chapter strip overlay exists");

  const modalHandler = h.api.getRegisteredKeyHandlers().find((x) => x.id === "chapterStripModal");
  assert.ok(modalHandler);
  assert.equal(modalHandler.priority, h.api.KEY_PRIORITIES.MODAL);

  // Move Right twice -> Outro, then Left once -> Part 2, then OK -> seeks to 90s and closes
  h.win.dispatchKey(39, "ArrowRight");
  h.win.dispatchKey(39, "ArrowRight");
  h.win.dispatchKey(37, "ArrowLeft");
  h.win.dispatchKey(13, "Enter");
  assert.equal(h.video.currentTime, 90);
  assert.equal(h.api.isChapterStripOpen(), false);
  assert.equal(h.doc.getElementById("axo-chapter-strip"), null);

  // Open again and dismiss with Back (27)
  assert.equal(h.api.openChapterStrip(), true);
  h.win.dispatchKey(27, "Escape");
  assert.equal(h.api.isChapterStripOpen(), false);
  assert.equal(h.doc.getElementById("axo-chapter-strip"), null);
  h.api.destroyChapterStrip();
});

// ---- SponsorBlock TV Submitter Tests --------------------------------------

test("sponsorBlock submitter Channel+ marks Start, Channel- opens picker at MODAL priority, and submits valid payload", async () => {
  const h = loadSubmitterHarness();
  h.api.initSponsorBlockSubmitter();

  // Channel + (427) marks Start at 15s
  h.video.currentTime = 15;
  const r1 = h.win.dispatchKey(427, "ChannelUp");
  assert.equal(r1.prevented, true);
  const hud = h.doc.getElementById("axo-sb-submit-hud");
  assert.ok(hud, "HUD shown on Start mark");
  assert.ok(hud.textContent.includes("0:15"));
  assert.ok(hud.textContent.includes("Ch- to mark End"));

  // Channel - (428) marks End at 45s and opens category picker modal at KEY_PRIORITIES.MODAL
  h.video.currentTime = 45;
  const r2 = h.win.dispatchKey(428, "ChannelDown");
  assert.equal(r2.prevented, true);
  const modal = h.doc.getElementById("axo-sb-submit-modal");
  assert.ok(modal, "Category picker modal opened");
  const modalReg = h.api.getRegisteredKeyHandlers().find((x) => x.id === "sponsorBlockSubmitModal");
  assert.ok(modalReg);
  assert.equal(modalReg.priority, h.api.KEY_PRIORITIES.MODAL);

  // Press Down once (sponsor -> intro), then Enter to submit
  h.win.dispatchKey(40, "ArrowDown");
  h.win.dispatchKey(13, "Enter");
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.fetchCalls[0].url, "https://sponsor.ajay.app/api/skipSegments");
  assert.equal(h.fetchCalls[0].init.method, "POST");
  assert.equal(h.fetchCalls[0].body.videoID, "vidSb123456");
  assert.match(h.fetchCalls[0].body.userID, /^[0-9a-f]{32}$/);
  assert.deepEqual(h.fetchCalls[0].body.segments[0].segment, [15, 45]);
  assert.equal(h.fetchCalls[0].body.segments[0].category, "intro");

  // Markers & HUD reset cleanly
  assert.equal(h.api.getSubmitterState().startTime, null);
  assert.equal(h.doc.getElementById("axo-sb-submit-hud"), null);
  assert.equal(h.doc.getElementById("axo-sb-submit-modal"), null);
  h.api.destroySponsorBlockSubmitter();
});

test("sponsorBlock submitter respects enableSponsorBlockSubmit toggle and cleans up on watch leave / destroy", () => {
  const h = loadSubmitterHarness({ config: { enableSponsorBlock: true, enableSponsorBlockSubmit: false } });
  h.api.initSponsorBlockSubmitter();

  // Disabled -> ignores Channel +
  h.video.currentTime = 20;
  const rDisabled = h.win.dispatchKey(427, "ChannelUp");
  assert.equal(rDisabled.prevented, false);
  assert.equal(h.doc.getElementById("axo-sb-submit-hud"), null);

  // Enable -> marks Start, then watch leave cleans up HUD and markers
  h.config.enableSponsorBlockSubmit = true;
  h.win.dispatchKey(427, "ChannelUp");
  assert.ok(h.doc.getElementById("axo-sb-submit-hud"));

  h.triggerWatchLeave();
  assert.equal(h.doc.getElementById("axo-sb-submit-hud"), null);
  assert.equal(h.api.getSubmitterState().startTime, null);

  h.api.destroySponsorBlockSubmitter();
  assert.equal(h.api.getSubmitterState().initialized, false);
});

// ---- Phone Web Config Companion Submission Tests --------------------------

test("Phone Web Config companion SponsorBlock submission UI exists, is strict ES5, and has zero em-dashes", () => {
  const renderSrc = read("service/web/config/render.js");
  const actionsSrc = read("service/web/config/actions.js");
  const builtConfigJs = read("service/web/config.js");

  assert.ok(renderSrc.includes("Submit SponsorBlock Segment"));
  assert.ok(renderSrc.includes("sbMarkStartBtn"));
  assert.ok(renderSrc.includes("sbMarkEndBtn"));
  assert.ok(actionsSrc.includes("https://sponsor.ajay.app/api/skipSegments"));
  assert.ok(builtConfigJs.includes("Submit SponsorBlock Segment"));
  assert.ok(!renderSrc.includes("\u2014"), "render.js has no em-dashes");
  assert.ok(!actionsSrc.includes("\u2014"), "actions.js has no em-dashes");
  assert.ok(!builtConfigJs.includes("\u2014"), "built service/web/config.js has no em-dashes");

  // Strict ES5 parse check via esprima (ES5 mode rejects let/const/arrows/classes/templates)
  assert.doesNotThrow(() => {
    esprima.parseScript(builtConfigJs);
  }, "service/web/config.js parses cleanly");
  assert.equal(/\b(let|const|class)\b|=>|`/.test(actionsSrc), false, "actions.js uses strict ES5 syntax");
  assert.equal(/\b(let|const|class)\b|=>|`/.test(renderSrc), false, "render.js uses strict ES5 syntax");
});

// ---- Settings Manifest, Icons, Shortcuts & ResolveCommand Wiring Tests ----

test("all 4 Pass 2 manifest settings have <= 24 char labels, zero em-dashes, and verified icons", () => {
  const manifest = JSON.parse(read("settings-manifest.json"));
  const verifiedIcons = new Set(JSON.parse(read("tests/fixtures/ytContribIconNames.json")));
  const expected = [
    { key: "enableChapterStrip", default: true, section: "playback", group: "Video Behavior", label: "Chapter strip & jump", icon: "PLAYLISTS" },
    { key: "enableSponsorBlockSubmit", default: false, section: "ads", group: "SponsorBlock", label: "Submit SB segments", icon: "FLAG", dependsOn: ["enableSponsorBlock"] },
    { key: "enableWebosHardwareScreenOff", default: true, section: "system", group: "TV Extras", label: "OLED hardware off", icon: "POWER_SETTINGS_NEW", platforms: ["webos"] },
    { key: "enableAndroidBackgroundAudio", default: false, section: "system", group: "TV Extras", label: "Background audio", icon: "HEADSET", platforms: ["android"] },
  ];

  for (const exp of expected) {
    const s = manifest.settings[exp.key];
    assert.ok(s, exp.key + " exists in settings-manifest.json");
    assert.equal(s.type, "boolean");
    assert.equal(s.default, exp.default);
    assert.equal(s.section, exp.section);
    assert.equal(s.group, exp.group);
    assert.equal(s.label, exp.label);
    assert.ok(s.label.length <= 24, exp.key + " label <= 24 chars");
    assert.ok(!s.label.includes("\u2014") && !s.description.includes("\u2014"), exp.key + " has no em-dashes");
    assert.equal(s.icon, exp.icon);
    assert.ok(verifiedIcons.has(s.icon), exp.icon + " is a verified YouTube TV icon");
    if (exp.dependsOn) assert.deepEqual(s.dependsOn, exp.dependsOn);
    if (exp.platforms) assert.deepEqual(s.platforms, exp.platforms);
  }

  // Remote shortcut actions & resolveCommand wiring
  const remoteSrc = read("mods/platforms/shared/remoteShortcuts.js");
  for (const act of ["openChapterStrip", "nextChapter", "prevChapter", "cycleWebosAudioOutput"]) {
    assert.ok(remoteSrc.includes('"' + act + '"'), act + " in remoteShortcuts.js");
    assert.ok(manifest.settings.remoteKeyRed.enum.includes(act), act + " in manifest remoteKeyRed enum");
  }

  const resolveSrc = read("mods/resolveCommand.js");
  assert.ok(resolveSrc.includes("AXO_OPEN_CHAPTER_STRIP"));
  assert.ok(resolveSrc.includes("AXO_NEXT_CHAPTER"));
  assert.ok(resolveSrc.includes("AXO_PREV_CHAPTER"));
  assert.ok(resolveSrc.includes('"Chapters"'));
});
