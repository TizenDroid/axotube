"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blankSyntax } = require("./support/module-source.cjs");

const ROOT = path.join(__dirname, "..");

const FEATURE_FILES = {
  mostReplayedHeatmap: path.join(ROOT, "mods/features/mostReplayedHeatmap.js"),
  qwertyKeyboard: path.join(ROOT, "mods/features/qwertyKeyboard.js"),
  continueWatchingShelf: path.join(ROOT, "mods/features/continueWatchingShelf.js"),
  fidelityMode: path.join(ROOT, "mods/features/fidelityMode.js"),
};

// Minimal DOM mock supporting attributes, children, styles, events, and basic selectors.
function createMockElement(tagName) {
  const listeners = {};
  const attrs = {};
  const el = {
    tagName: String(tagName || "DIV").toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    value: "",
    src: "",
    alt: "",
    href: "",
    style: {},
    children: [],
    parentNode: null,
    get firstChild() {
      return this.children.length ? this.children[0] : null;
    },
    setAttribute(k, v) {
      attrs[k] = String(v);
      if (k === "id") this.id = String(v);
      if (k === "class") this.className = String(v);
    },
    getAttribute(k) {
      if (k === "id" && this.id) return this.id;
      if (k === "class" && this.className) return this.className;
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    removeAttribute(k) {
      delete attrs[k];
    },
    appendChild(child) {
      if (child.parentNode && child.parentNode.removeChild) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode && child.parentNode.removeChild) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx === -1) this.children.push(child);
      else this.children.splice(idx, 0, child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners[type]) return;
      listeners[type] = listeners[type].filter((f) => f !== fn);
    },
    dispatchEvent(ev) {
      const list = listeners[ev.type] || [];
      list.slice().forEach((fn) => fn(ev));
      return true;
    },
    focus() {
      this._focused = true;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const selectors = sel.split(",").map((s) => s.trim()).filter(Boolean);
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (selectors.some((s) => matchesSimpleSelector(ch, s))) {
            out.push(ch);
          }
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
  };
  return el;
}

function matchesSimpleSelector(el, sel) {
  if (!el) return false;
  // Handle descendant selectors like "ytlr-search-text-box input[type=\"text\"]"
  if (sel.indexOf(" ") !== -1) {
    const parts = sel.split(/\s+/);
    const leaf = parts[parts.length - 1];
    if (!matchesSimpleSelector(el, leaf)) return false;
    let cur = el.parentNode;
    for (let i = parts.length - 2; i >= 0; i--) {
      let found = false;
      while (cur) {
        if (matchesSimpleSelector(cur, parts[i])) {
          found = true;
          cur = cur.parentNode;
          break;
        }
        cur = cur.parentNode;
      }
      if (!found) return false;
    }
    return true;
  }

  let rem = sel;
  // Attribute selector [k="v"] or [k*="v"] or [k]
  const attrMatches = [];
  rem = rem.replace(/\[([^\]=*]+)(?:(\*?)=["']?([^"'\]]*)["']?)?\]/g, (_, k, op, v) => {
    attrMatches.push({ k, op, v });
    return "";
  });

  // ID
  let reqId = null;
  rem = rem.replace(/#([a-zA-Z0-9_-]+)/g, (_, id) => {
    reqId = id;
    return "";
  });

  // Classes
  const reqClasses = [];
  rem = rem.replace(/\.([a-zA-Z0-9_-]+)/g, (_, cls) => {
    reqClasses.push(cls);
    return "";
  });

  const reqTag = rem.trim().toUpperCase();
  if (reqTag && el.tagName !== reqTag) return false;
  if (reqId && el.id !== reqId) return false;
  if (reqClasses.length) {
    const classes = String(el.className || "").split(/\s+/);
    for (const c of reqClasses) {
      if (classes.indexOf(c) === -1) return false;
    }
  }
  for (const a of attrMatches) {
    const val = el.getAttribute(a.k);
    if (val === null) return false;
    if (a.v !== undefined) {
      if (a.op === "*") {
        if (String(val).indexOf(a.v) === -1) return false;
      } else if (String(val) !== a.v) {
        return false;
      }
    }
  }
  return true;
}

function createMockDocument() {
  const root = createMockElement("html");
  const head = createMockElement("head");
  const body = createMockElement("body");
  root.appendChild(head);
  root.appendChild(body);
  const docListeners = {};

  const doc = {
    documentElement: root,
    head,
    body,
    activeElement: null,
    createElement: (tag) => createMockElement(tag),
    createElementNS: (_ns, tag) => createMockElement(tag),
    getElementById(id) {
      const find = (node) => {
        if (node.id === id) return node;
        for (const ch of node.children) {
          const hit = find(ch);
          if (hit) return hit;
        }
        return null;
      };
      return find(root);
    },
    querySelector(sel) {
      return root.querySelector(sel);
    },
    querySelectorAll(sel) {
      return root.querySelectorAll(sel);
    },
    addEventListener(type, fn) {
      if (!docListeners[type]) docListeners[type] = [];
      docListeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners[type]) return;
      docListeners[type] = docListeners[type].filter((f) => f !== fn);
    },
    dispatchEvent(ev) {
      const list = docListeners[ev.type] || [];
      list.slice().forEach((fn) => fn(ev));
    },
  };
  return doc;
}

function createMockWindow(hash = "#/") {
  const listeners = {};
  const storageData = {};
  return {
    location: { hash },
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(storageData, k) ? storageData[k] : null),
      setItem: (k, v) => {
        storageData[k] = String(v);
      },
      removeItem: (k) => {
        delete storageData[k];
      },
      _data: storageData,
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners[type]) return;
      listeners[type] = listeners[type].filter((f) => f !== fn);
    },
    dispatchEvent(ev) {
      const list = listeners[ev.type] || [];
      list.slice().forEach((fn) => fn(ev));
    },
    _listeners: listeners,
  };
}

function createFakeTimers() {
  let nextId = 1;
  const tasks = new Map();
  let now = 1000;
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = nextId++;
      tasks.set(id, { fn, runAt: now + (ms || 0) });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
    advance(ms) {
      now += ms;
      const due = [];
      for (const [id, task] of tasks.entries()) {
        if (task.runAt <= now) due.push([id, task]);
      }
      due.sort((a, b) => a[1].runAt - b[1].runAt);
      for (const [id, task] of due) {
        if (!tasks.has(id)) continue;
        tasks.delete(id);
        task.fn();
      }
    },
    pendingCount: () => tasks.size,
  };
}

function loadFeatureModule(filePath, sandboxOverrides) {
  const source = blankSyntax(fs.readFileSync(filePath, "utf8"));
  const styles = {};
  const ctx = Object.assign(
    {
      console,
      Math,
      Date,
      JSON,
      Number,
      String,
      Array,
      Object,
      RegExp,
      encodeURIComponent,
      isFinite,
      isNaN,
      setTimeout,
      clearTimeout,
      Event: function Event(type) {
        this.type = type;
      },
      configRead: () => undefined,
      configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
      nativeJSONParse: JSON.parse,
      nativeJSONStringify: JSON.stringify,
      registerResponseHook: () => () => {},
      PlayerController: { on: () => () => {} },
      getCurrentVideoId: () => null,
      getCurrentVideo: () => null,
      getCurrentTime: () => 0,
      getDuration: () => 0,
      seekTo: () => {},
      setStyle: (id, css) => {
        styles[id] = css;
      },
      removeStyle: (id) => {
        delete styles[id];
      },
      showToast: () => {},
      getSponsorBlock: () => null,
      scheduleTimeout: (fn, ms) => {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      },
      subscribeRoute: () => () => {},
      registerKeyHandler: null,
      KEY_PRIORITIES: { MODAL: 80 },
      isPerformanceMode: () => false,
      isLowMemory: () => false,
      extractVideoIdFromThumbnailUrl: (url) => {
        const m = /\/vi(?:_webp)?\/([a-zA-Z0-9_-]{11})\//.exec(String(url || ""));
        return m ? m[1] : null;
      },
      _styles: styles,
    },
    sandboxOverrides || {}
  );
  vm.createContext(ctx);
  vm.runInContext(source, ctx, { filename: filePath });
  return ctx;
}

// ============================================================================
// 1. Most Replayed Heatmap + Jump-to-Peak + SponsorBlock Highlight Jump
// ============================================================================
test("Task 3.1: heatmap extraction from both InnerTube shapes, normalization, and bounded 30-video cache", () => {
  const win = createMockWindow("#/watch?v=vidA1234567");
  const mod = loadFeatureModule(FEATURE_FILES.mostReplayedHeatmap, { window: win, document: createMockDocument() });

  // Shape 1: frameworkUpdates.entityBatchUpdate.mutations[*].payload.macroMarkersListEntity
  const nextPayload = {
    videoDetails: { videoId: "vidA1234567", lengthSeconds: "100" },
    frameworkUpdates: {
      entityBatchUpdate: {
        mutations: [
          {
            payload: {
              macroMarkersListEntity: {
                markersList: {
                  markerType: "MARKER_TYPE_HEATMAP",
                  markers: [
                    { startMillis: "0", durationMillis: "10000", intensityScoreNormalized: 0.2 },
                    { startMillis: "10000", durationMillis: "10000", intensityScoreNormalized: 0.85 },
                    { startMillis: "20000", durationMillis: "10000", intensityScoreNormalized: 0.4 },
                    { startMillis: "50000", durationMillis: "10000", intensityScoreNormalized: 1.0 },
                    { startMillis: "80000", durationMillis: "10000", intensityScoreNormalized: 0.8 },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };

  const rec = mod.extractHeatMarkersFromResponse(nextPayload, null, win);
  assert.ok(rec);
  assert.equal(rec.videoId, "vidA1234567");
  assert.equal(rec.markers.length, 5);
  assert.equal(rec.peak.peakTimeSec, 55);
  assert.equal(rec.peak.intensity, 1.0);
  assert.equal(rec.secondaryPeaks.length, 2);
  assert.equal(rec.secondaryPeaks[0].peakTimeSec, 15);
  assert.equal(rec.secondaryPeaks[1].peakTimeSec, 85);
  assert.ok(win.__axotubeHeatMarkers["vidA1234567"]);

  // Shape 2: heatMarkerRenderer inside markersMap with >1 raw scores requiring normalization
  const playerPayload = {
    videoDetails: { videoId: "vidB1234567", lengthSeconds: "60" },
    playerOverlays: {
      playerOverlayRenderer: {
        decoratedPlayerBarRenderer: {
          decoratedPlayerBarRenderer: {
            playerBar: {
              multiMarkersPlayerBarRenderer: {
                markersMap: [
                  {
                    key: "HEATSEEKER",
                    value: {
                      heatmap: {
                        heatmapRenderer: {
                          heatMarkers: [
                            { heatMarkerRenderer: { timeRangeStartMillis: 0, markerDurationMillis: 20000, heatMarkerIntensityScoreNormalized: 2 } },
                            { heatMarkerRenderer: { timeRangeStartMillis: 20000, markerDurationMillis: 20000, heatMarkerIntensityScoreNormalized: 4 } },
                            { heatMarkerRenderer: { timeRangeStartMillis: 40000, markerDurationMillis: 20000, heatMarkerIntensityScoreNormalized: 1 } },
                          ],
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
  };

  const rec2 = mod.extractHeatMarkersFromResponse(playerPayload, null, win);
  assert.ok(rec2);
  assert.equal(rec2.markers[1].intensity, 1);
  assert.equal(rec2.markers[0].intensity, 0.5);
  assert.equal(rec2.peak.peakTimeSec, 30);

  // Bounded to 30 videos
  for (let i = 0; i < 35; i++) {
    mod.setCachedHeatMarkers("v_" + i, { markers: [], peak: null }, win);
  }
  assert.equal(Object.keys(win.__axotubeHeatMarkers).length, 30);
  assert.equal(win.__axotubeHeatMarkers["v_0"], undefined);
  assert.ok(win.__axotubeHeatMarkers["v_34"]);
});

test("Task 3.1: translucent SVG overlay rendering, Kabuki track anchor, and Multiview hiding", () => {
  const doc = createMockDocument();
  const win = createMockWindow("#/watch?v=vidA1234567");
  const progressBar = doc.createElement("ytlr-progress-bar");
  const track = doc.createElement("div");
  track.className = "dySudf MheVmd";
  progressBar.appendChild(track);
  doc.body.appendChild(progressBar);

  const mod = loadFeatureModule(FEATURE_FILES.mostReplayedHeatmap, { window: win, document: doc });
  const markers = [
    { startSec: 0, endSec: 20, intensity: 0.2 },
    { startSec: 20, endSec: 40, intensity: 0.95 },
    { startSec: 40, endSec: 60, intensity: 0.3 },
  ];

  const overlay = mod.renderHeatmapOverlay(markers, 60, doc, { window: win });
  assert.ok(overlay);
  assert.equal(overlay.id, "axotube-most-replayed-heatmap");
  // Mounts directly on ytlr-progress-bar (sibling to track) so YouTube Incremental DOM never clips/flickers it
  assert.equal(overlay.parentNode, progressBar);
  assert.equal(overlay.style.pointerEvents, "none");

  const paths = overlay.querySelectorAll("path");
  assert.equal(paths.length, 2);
  assert.equal(paths[0].getAttribute("fill"), "url(#axotube-heatmap-fill-grad)");
  assert.equal(paths[1].getAttribute("stroke"), "rgba(255,255,255,0.88)");
  assert.equal(paths[1].getAttribute("vector-effect"), "non-scaling-stroke");
  assert.ok(paths[0].getAttribute("d").includes("C "));
  // No distorted SVG circle inside preserveAspectRatio="none" SVG
  assert.equal(overlay.querySelector("circle"), null);

  // Multiview 2x2 active hides the overlay
  win.__axotubeMultiviewActive = true;
  const hidden = mod.renderHeatmapOverlay(markers, 60, doc, { window: win });
  assert.equal(hidden, null);
  assert.equal(doc.getElementById("axotube-most-replayed-heatmap"), null);
});

test("Task 3.1: BOTH Jump-to-Peak AND SponsorBlock Highlight Jump + smart cycling + Premium Jump Ahead hiding", () => {
  const doc = createMockDocument();
  const win = createMockWindow("#/watch?v=vidC1234567");
  const seeks = [];
  const toasts = [];
  let currentTime = 5;

  const mod = loadFeatureModule(FEATURE_FILES.mostReplayedHeatmap, {
    window: win,
    document: doc,
    seekTo: (t) => {
      seeks.push(t);
      currentTime = t;
    },
    getCurrentTime: () => currentTime,
    getDuration: () => 200,
    getCurrentVideoId: () => "vidC1234567",
    showToast: (_title, msg) => toasts.push(msg),
  });

  const markers = [
    { startSec: 0, endSec: 10, intensity: 0.1 },
    { startSec: 40, endSec: 50, intensity: 1.0 }, // primary peak at 45s
    { startSec: 120, endSec: 130, intensity: 0.82 }, // secondary peak at 125s
  ];
  win.__axotubeSponsorBlockHighlight = [{ category: "poi_highlight", segment: [90, 90] }];

  // 1. Direct Jump-to-Peak -> jumps to primary peak (45s), then next peak (125s) when already past primary
  const p1 = mod.jumpToMostReplayedPeak({ markers, duration: 200, currentTime: 10 });
  assert.equal(p1.jumped, true);
  assert.equal(p1.time, 45);
  assert.equal(toasts[toasts.length - 1], "Jumped to Most Replayed (0:45)");

  const p2 = mod.jumpToMostReplayedPeak({ markers, duration: 200, currentTime: 50 });
  assert.equal(p2.jumped, true);
  assert.equal(p2.time, 125);
  assert.equal(toasts[toasts.length - 1], "Jumped to Most Replayed (2:05)");

  // 2. Direct SponsorBlock Highlight Jump -> jumps to 90s (1:30)
  const h1 = mod.jumpToSponsorBlockHighlight({ window: win });
  assert.equal(h1.jumped, true);
  assert.equal(h1.time, 90);
  assert.equal(toasts[toasts.length - 1], "Jumped to Highlight (1:30)");

  // 3. Unified jumpAheadSmart() prefers SponsorBlock Highlight first, then cycles to Most Replayed Peak on second press!
  currentTime = 5;
  const s1 = mod.jumpAheadSmart({ videoId: "vidC1234567", markers, duration: 200, currentTime: 5, window: win });
  assert.equal(s1.kind, "sponsorblock_highlight");
  assert.equal(s1.time, 90);

  const s2 = mod.jumpAheadSmart({ videoId: "vidC1234567", markers, duration: 200, currentTime: 5, window: win });
  assert.equal(s2.kind, "most_replayed");
  assert.equal(s2.time, 45);

  const s3 = mod.jumpAheadSmart({ videoId: "vidC1234567", markers, duration: 200, currentTime: 5, window: win });
  assert.equal(s3.kind, "sponsorblock_highlight");

  // 4. Premium Jump Ahead hiding hides native upsell but NEVER hides AxoTube's own button
  const premiumBtn = doc.createElement("ytlr-jump-ahead-button-renderer");
  premiumBtn.setAttribute("aria-label", "Jump ahead with Premium");
  const axoBtn = doc.createElement("ytlr-jump-ahead-button-renderer");
  axoBtn.setAttribute("data-axotube-jump-ahead", "true");
  doc.body.appendChild(premiumBtn);
  doc.body.appendChild(axoBtn);

  const count = mod.hidePremiumJumpAheadElements(doc);
  assert.equal(count, 1);
  assert.equal(premiumBtn.style.display, "none");
  assert.notEqual(axoBtn.style.display, "none");

  // Clean init/destroy lifecycle
  mod.init();
  assert.ok(win.__axotubeJumpAhead);
  mod.destroy();
  assert.equal(win.__axotubeJumpAhead, undefined);
});

// ============================================================================
// 2. Full QWERTY On-Screen Keyboard & System Keyboard Support
// ============================================================================
test("Task 3.2: QWERTY grid wrap-around, Shift, Symbols, Backspace, Clear, Submit, and Close", () => {
  const doc = createMockDocument();
  const win = createMockWindow("#/search");
  const input = doc.createElement("input");
  input.setAttribute("type", "text");
  doc.body.appendChild(input);

  const mod = loadFeatureModule(FEATURE_FILES.qwertyKeyboard, { window: win, document: doc });
  const st = mod.createQwertyState("");
  st.visible = true;
  st.row = 1;
  st.col = 0; // 'q'

  // Wrap left from col 0 -> last key 'p' (col 9)
  mod.moveQwertyFocus(st, "left");
  assert.equal(mod.getFocusedKey(st), "p");
  // Wrap right from col 9 -> col 0 'q'
  mod.moveQwertyFocus(st, "right");
  assert.equal(mod.getFocusedKey(st), "q");

  // Type 'q'
  mod.activateQwertyKey(st);
  assert.equal(st.text, "q");

  // Move to Shift (row 3, col 0) and toggle upper case
  st.row = 3;
  st.col = 0;
  assert.equal(mod.getFocusedKey(st), "Shift");
  mod.activateQwertyKey(st);
  assert.equal(st.mode, "upper");

  // Type 'W' (row 1, col 1)
  st.row = 1;
  st.col = 1;
  mod.activateQwertyKey(st);
  assert.equal(st.text, "qW");

  // Toggle Symbols (row 4, col 0) and type '!' (row 0, col 0)
  st.row = 4;
  st.col = 0;
  mod.activateQwertyKey(st);
  assert.equal(st.mode, "symbols");
  st.row = 0;
  st.col = 0;
  mod.activateQwertyKey(st);
  assert.equal(st.text, "qW!");

  // Backspace (row 3, col 8)
  st.row = 3;
  st.col = 8;
  mod.activateQwertyKey(st);
  assert.equal(st.text, "qW");

  // Clear (row 4, col 2)
  st.row = 4;
  st.col = 2;
  mod.activateQwertyKey(st);
  assert.equal(st.text, "");

  // Submit via handleSearchKeyDown
  st.text = "axotube";
  st.row = 4;
  st.col = 3; // Search
  const submitRes = mod.handleSearchKeyDown(
    { keyCode: 13, key: "Enter", preventDefault() {}, stopPropagation() {} },
    { document: doc, window: win, state: st, configRead: (k) => (k === "enableQwertyKeyboard" ? true : true) }
  );
  assert.equal(submitRes.handled, true);
  assert.equal(submitRes.action, "submit");
  assert.equal(win.location.hash, "#/search?q=axotube");
  assert.equal(st.visible, false);
});

test("Task 3.2: System keyboard routes keys on Search screen, ignores non-Search and modal inputs", () => {
  const doc = createMockDocument();
  const win = createMockWindow("#/search");
  const input = doc.createElement("input");
  input.setAttribute("type", "text");
  let inputEvents = 0;
  input.addEventListener("input", () => inputEvents++);
  doc.body.appendChild(input);

  const mod = loadFeatureModule(FEATURE_FILES.qwertyKeyboard, { window: win, document: doc });
  const st = mod.createQwertyState("");
  const cfg = (k) => (k === "enableSystemKeyboard" ? true : false);

  // Type 'l', 'o', 'f', 'i'
  for (const ch of ["l", "o", "f", "i"]) {
    const res = mod.handleSearchKeyDown(
      { key: ch, keyCode: ch.charCodeAt(0), preventDefault() {}, stopPropagation() {} },
      { document: doc, window: win, state: st, configRead: cfg }
    );
    assert.equal(res.handled, true);
    assert.equal(res.action, "system_type");
  }
  assert.equal(input.value, "lofi");
  assert.equal(inputEvents, 4);

  // Backspace removes 'i'
  const bk = mod.handleSearchKeyDown(
    { key: "Backspace", keyCode: 8, preventDefault() {}, stopPropagation() {} },
    { document: doc, window: win, state: st, configRead: cfg }
  );
  assert.equal(bk.handled, true);
  assert.equal(input.value, "lof");

  // Modal open -> MUST NOT hijack keys
  const modal = doc.createElement("div");
  modal.id = "axo-settings-root";
  doc.body.appendChild(modal);
  const blockedModal = mod.handleSearchKeyDown(
    { key: "a", keyCode: 65 },
    { document: doc, window: win, state: st, configRead: cfg }
  );
  assert.equal(blockedModal.handled, false);
  doc.body.removeChild(modal);

  // Outside Search screen (#/watch) -> MUST NOT hijack keys
  win.location.hash = "#/watch?v=abc12345678";
  const blockedWatch = mod.handleSearchKeyDown(
    { key: "a", keyCode: 65 },
    { document: doc, window: win, state: st, configRead: cfg }
  );
  assert.equal(blockedWatch.handled, false);
});

// ============================================================================
// 3. Continue Watching Shelf
// ============================================================================
test("Task 3.3a: Continue Watching 5%-92% bounds, auto-prune >92%, max 20 LRU, persistence, and shelf DOM", () => {
  const doc = createMockDocument();
  const win = createMockWindow("#/");
  const browse = doc.createElement("ytlr-browse-renderer");
  const existingRow = doc.createElement("div");
  browse.appendChild(existingRow);
  doc.body.appendChild(browse);

  const mod = loadFeatureModule(FEATURE_FILES.continueWatchingShelf, { window: win, document: doc });
  const storage = win.localStorage;

  // Reject Shorts (< 90s)
  const shortRes = mod.recordWatchProgress({ videoId: "short123456", title: "Short", currentTime: 30, duration: 60 }, storage);
  assert.equal(shortRes.action, "ignored_short_or_invalid");
  assert.equal(mod.getContinueWatchingList(storage).length, 0);

  // Reject < 5%
  const earlyRes = mod.recordWatchProgress({ videoId: "vid00000001", title: "Too Early", currentTime: 4, duration: 100 }, storage);
  assert.equal(earlyRes.action, "ignored_too_early");

  // Accept 5%..92%
  const okRes = mod.recordWatchProgress(
    { videoId: "vid00000001", title: "Deep Dive", channel: "AxoDev", currentTime: 300, duration: 600, updatedAt: 1000 },
    storage
  );
  assert.equal(okRes.action, "recorded");
  assert.equal(mod.getContinueWatchingList(storage).length, 1);

  // Auto-prune when >= 92%
  const doneRes = mod.recordWatchProgress(
    { videoId: "vid00000001", title: "Deep Dive", currentTime: 560, duration: 600, updatedAt: 2000 },
    storage
  );
  assert.equal(doneRes.action, "removed_completed");
  assert.equal(mod.getContinueWatchingList(storage).length, 0);

  // Bounded max 20 LRU
  for (let i = 1; i <= 25; i++) {
    mod.recordWatchProgress(
      {
        videoId: "vid_" + String(i).padStart(7, "0"),
        title: "Video " + i,
        channel: "Channel " + i,
        currentTime: 100,
        duration: 400,
        updatedAt: 1000 + i,
      },
      storage
    );
  }
  const list = mod.getContinueWatchingList(storage);
  assert.equal(list.length, 20);
  assert.equal(list[0].videoId, "vid_0000025"); // newest first
  assert.equal(list[19].videoId, "vid_0000006"); // oldest 5 evicted

  // Inject native shelfRenderer at top of Home browse feed (zero floating HTML DOM)
  const homeShelves = [{ shelfRenderer: { shelfHeaderRenderer: { title: { simpleText: "Recommended" } } } }];
  const homeResp = {
    contents: { tvBrowseRenderer: {} },
    responseContext: { serviceTrackingParams: [{ params: [{ key: "browse_id", value: "FEwhat_to_watch" }] }] },
  };
  assert.equal(mod.injectContinueWatchingShelf(homeShelves, homeResp, { storage, window: win }), true);
  assert.equal(homeShelves.length, 2);
  assert.equal(doc.getElementById("axotube-continue-watching-shelf"), null, "must NOT create floating DOM overlay");

  const cwShelf = homeShelves[0].shelfRenderer;
  assert.equal(cwShelf.shelfHeaderRenderer.title.simpleText, "Continue Watching");
  const items = cwShelf.content.horizontalListRenderer.items;
  assert.equal(items.length, 20);
  const firstTile = items[0].tileRenderer;
  assert.equal(firstTile.contentId, "vid_0000025");
  assert.equal(firstTile.onSelectCommand.watchEndpoint.videoId, "vid_0000025");
  assert.equal(firstTile.onSelectCommand.watchEndpoint.startTimeSeconds, 100);
  assert.equal(firstTile.header.tileHeaderRenderer.thumbnailOverlays[0].thumbnailOverlayResumePlaybackRenderer.percentDurationWatched, 25);

  // Must NOT inject on non-Home browse feeds (e.g. Subscriptions or profile picker)
  const subShelves = [];
  const subResp = {
    contents: { tvBrowseRenderer: {} },
    responseContext: { serviceTrackingParams: [{ params: [{ key: "browse_id", value: "FEsubscriptions" }] }] },
  };
  assert.equal(mod.injectContinueWatchingShelf(subShelves, subResp, { storage, window: win }), false);
  assert.equal(subShelves.length, 0);

  // Clear removes all entries
  mod.clearContinueWatching(storage);
  assert.equal(mod.getContinueWatchingList(storage).length, 0);
});

// ============================================================================
// 4. Separate Fidelity Mode (Dwell Prefetch & Thumbnail-Over-Spinner)
// ============================================================================
test("Task 3.3b: Fidelity Mode is OFF by default; dwell timer cancels on fast D-pad move; thumbnail-over-spinner dismisses on playing and safety timeout", () => {
  const doc = createMockDocument();
  const win = createMockWindow("#/");
  const timers = createFakeTimers();
  const fetchedUrls = [];
  const loadedImages = [];

  function MockImage() {
    const img = {
      naturalWidth: 1280,
      set src(url) {
        loadedImages.push(url);
        if (typeof this.onload === "function") this.onload();
      },
    };
    return img;
  }

  const mod = loadFeatureModule(FEATURE_FILES.fidelityMode, {
    window: win,
    document: doc,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  });

  // Off by default when enableFidelityMode is undefined/false
  assert.equal(mod.isFidelityModeActive(() => undefined), false);
  assert.equal(mod.isDwellPrefetchAllowed(() => undefined), false);
  assert.equal(mod.isThumbnailOverSpinnerAllowed(() => undefined), false);

  const fidelityOn = (k) => {
    if (k === "enableFidelityMode") return true;
    return undefined; // sub-toggles default to true
  };
  assert.equal(mod.isFidelityModeActive(fidelityOn), true);
  assert.equal(mod.isDwellPrefetchAllowed(fidelityOn, { isLowMemory: () => false, isPerformanceMode: () => false }), true);
  // Disabled in low-memory / performance mode
  assert.equal(mod.isDwellPrefetchAllowed(fidelityOn, { isLowMemory: () => true, isPerformanceMode: () => false }), false);

  const dwell = mod.createDwellPrefetcher({
    document: doc,
    window: win,
    configRead: fidelityOn,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    now: timers.now,
    Image: MockImage,
    fetch: (url, opts) => {
      fetchedUrls.push({ url, body: opts.body });
      return Promise.resolve({ ok: true });
    },
    isLowMemory: () => false,
    isPerformanceMode: () => false,
  });

  // Fast D-pad move cancels dwell timer before 450ms -> ZERO prefetch calls!
  const tile1 = doc.createElement("div");
  tile1.setAttribute("data-video-id", "tile1111111");
  const tile2 = doc.createElement("div");
  tile2.setAttribute("data-video-id", "tile2222222");

  dwell.onFocusTile(tile1);
  timers.advance(200);
  dwell.onFocusTile(tile2); // cancels tile1!
  timers.advance(300); // only 300ms on tile2 so far
  assert.equal(loadedImages.length, 0);
  assert.equal(fetchedUrls.length, 0);

  // Dwell completes at >= 450ms on tile2 -> prefetches thumbnail + warms /youtubei/v1/player
  timers.advance(200);
  assert.equal(loadedImages.length, 1);
  assert.ok(loadedImages[0].includes("tile2222222/maxresdefault.jpg"));
  assert.equal(fetchedUrls.length, 1);
  assert.equal(fetchedUrls[0].url, "/youtubei/v1/player");
  assert.equal(mod.prefetchedThumbnails.get("tile2222222"), "https://i.ytimg.com/vi/tile2222222/maxresdefault.jpg");
  dwell.destroy();

  // Thumbnail-Over-Spinner: mounts cover, dismisses on <video> playing with readyState >= 2
  const coverCtrl = mod.createThumbnailCoverController({
    document: doc,
    configRead: fidelityOn,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    safetyTimeoutMs: 4500,
    fadeMs: 200,
  });

  const mockVideo = createMockElement("video");
  mockVideo.readyState = 0;
  mockVideo.paused = true;

  const cover = coverCtrl.mount("tile2222222", mockVideo);
  assert.ok(cover);
  assert.equal(doc.getElementById("axo-fidelity-thumb-cover"), cover);
  assert.equal(cover.querySelector("img").src, "https://i.ytimg.com/vi/tile2222222/maxresdefault.jpg");

  mockVideo.readyState = 3;
  mockVideo.dispatchEvent({ type: "playing" });
  assert.equal(cover.style.opacity, "0");
  timers.advance(220);
  assert.equal(doc.getElementById("axo-fidelity-thumb-cover"), null);

  // Safety timeout dismiss (4500ms) when <video> never fires playing
  const stuckVideo = createMockElement("video");
  stuckVideo.readyState = 0;
  const cover2 = coverCtrl.mount("tile1111111", stuckVideo);
  assert.ok(cover2);
  timers.advance(4400);
  assert.ok(doc.getElementById("axo-fidelity-thumb-cover"));
  timers.advance(200); // crosses 4500ms
  assert.equal(cover2.style.opacity, "0");
  timers.advance(220); // fade completes
  assert.equal(doc.getElementById("axo-fidelity-thumb-cover"), null);
  coverCtrl.destroy();
});

// ============================================================================
// 5. CSS & Chromium 47+ Invariant Check across all 4 new files
// ============================================================================
test("CSS & Chromium 47+ invariants: zero inset, gap, clamp(), backdrop-filter, or unpinned CDN URLs", () => {
  const forbiddenPatterns = [
    { name: "CSS inset", re: /(?:^|[\s{;])inset(?:-block|-inline)?\s*:/m },
    { name: "CSS flex/grid gap", re: /(?:^|[\s{;])(?:row-|column-)?gap\s*:/m },
    { name: "CSS clamp()", re: /\bclamp\s*\(/m },
    { name: "CSS backdrop-filter", re: /backdrop-filter\s*:/m },
    { name: "unpinned CDN URL", re: /https?:\/\/(?:cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)/i },
  ];

  for (const [name, filePath] of Object.entries(FEATURE_FILES)) {
    const content = fs.readFileSync(filePath, "utf8");
    for (const rule of forbiddenPatterns) {
      assert.equal(
        rule.re.test(content),
        false,
        `${name} must not contain ${rule.name}`
      );
    }
  }
});


test("Task 3.1b: YouTube Desktop chapter-segmented heatmap mask and progress-bar chapter dividers", () => {
  const doc = createMockDocument();
  const win = createMockWindow("#/watch?v=C8YtdC8mxTU");
  const progressBar = doc.createElement("ytlr-progress-bar");
  const track = doc.createElement("div");
  track.className = "dySudf MheVmd";
  progressBar.appendChild(track);
  doc.body.appendChild(progressBar);

  const mod = loadFeatureModule(FEATURE_FILES.mostReplayedHeatmap, { window: win, document: doc });
  const markers = [
    { startSec: 0, endSec: 300, intensity: 0.4 },
    { startSec: 300, endSec: 600, intensity: 0.9 },
    { startSec: 600, endSec: 900, intensity: 0.5 },
    { startSec: 900, endSec: 1200, intensity: 0.2 },
  ];
  const chapters = [
    { startSec: 0, title: "Intro" },
    { startSec: 300, title: "Rasterization" },
    { startSec: 600, title: "Shaders" },
    { startSec: 900, title: "Lighting" },
  ];

  const overlay = mod.renderHeatmapOverlay(markers, 1200, doc, { window: win, chapters });
  assert.ok(overlay);
  const mask = overlay.querySelector("mask");
  assert.ok(mask, "expected SVG <mask> for chapter gaps");
  assert.equal(mask.getAttribute("id"), "axotube-heatmap-chapter-mask");
  const rects = mask.querySelectorAll("rect");
  // 1 base white rect + 3 chapter boundary gap rects (300s, 600s, 900s)
  assert.equal(rects.length, 4);
  const group = overlay.querySelector("g");
  assert.ok(group && group.getAttribute("mask") === "url(#axotube-heatmap-chapter-mask)");

  const gaps = doc.getElementById("axotube-chapter-bar-gaps");
  assert.ok(gaps, "expected matching chapter divider ticks on progress bar");
  assert.equal(gaps.children.length, 3);

  mod.clearHeatmapOverlay(doc);
  assert.equal(doc.getElementById("axotube-most-replayed-heatmap"), null);
  assert.equal(doc.getElementById("axotube-chapter-bar-gaps"), null);
});
