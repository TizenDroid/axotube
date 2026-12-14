"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function blankSyntax(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/\bexport\s+(?=(?:function|var|let|const)\b)/g, "");
}

function loadFeatureModule(relPath, extraGlobals, exportNames) {
  const fullPath = path.join(ROOT, relPath);
  const code = blankSyntax(fs.readFileSync(fullPath, "utf8"));
  const ctx = Object.assign(
    {
      console,
      Date,
      Math,
      JSON,
      Array,
      Object,
      Number,
      String,
      Boolean,
      RegExp,
      Error,
      Promise,
      encodeURIComponent,
      decodeURIComponent,
      isFinite,
      isNaN,
      setTimeout,
      clearTimeout,
      configRead: () => undefined,
      configChangeEmitter: null,
      nativeJSONParse: JSON.parse,
      nativeJSONStringify: JSON.stringify,
      registerResponseHook: () => () => {},
      PlayerController: { on: () => () => {} },
      getCurrentVideoId: () => null,
      getCurrentPlayer: () => null,
      getCurrentTime: () => 0,
      getDuration: () => 0,
      seekTo: () => {},
      setStyle: () => {},
      removeStyle: () => {},
      showToast: () => {},
      getSponsorBlock: () => null,
      getProxyUrl: () => "http://127.0.0.1:8081",
      scheduleTimeout: (fn) => {
        fn();
        return () => {};
      },
      subscribeRoute: () => () => {},
      registerKeyHandler: null,
      KEY_PRIORITIES: { OVERLAY_UI: 30 },
      tryDispatchNativeCommand: () => false,
    },
    extraGlobals || {}
  );
  const tail = "\n;globalThis.__exports = { " + exportNames.join(", ") + " };";
  vm.runInNewContext(code + tail, ctx, { filename: fullPath });
  return ctx.__exports;
}

function createMockApp() {
  const routes = {};
  return {
    get(routePath, handler) {
      routes["GET " + routePath] = handler;
    },
    post(routePath, ...handlers) {
      routes["POST " + routePath] = handlers[handlers.length - 1];
    },
    invoke(method, routePath, req) {
      return new Promise((resolve) => {
        const handler = routes[method + " " + routePath];
        assert.ok(handler, "Route not mounted: " + method + " " + routePath);
        const headers = {};
        let statusCode = 200;
        const res = {
          setHeader(k, v) {
            headers[k.toLowerCase()] = v;
          },
          status(code) {
            statusCode = code;
            return res;
          },
          json(body) {
            resolve({ status: statusCode, headers, body });
            return res;
          },
          send(body) {
            resolve({ status: statusCode, headers, body });
            return res;
          },
        };
        handler(req || {}, res);
      });
    },
  };
}

// =========================================================================
// 1. service/routes/heatmap.js
// =========================================================================

test("1a. heatmap route: validates videoId and extracts from both entityBatchUpdate and markersMap", () => {
  const heatmapRoutes = require(path.join(ROOT, "service/routes/heatmap.js"));

  assert.equal(heatmapRoutes.isValidVideoId("7hl7fTCKE5s"), true);
  assert.equal(heatmapRoutes.isValidVideoId("j0wJBEZdwLs"), true);
  assert.equal(heatmapRoutes.isValidVideoId(""), false);
  assert.equal(heatmapRoutes.isValidVideoId("abc"), false);
  assert.equal(heatmapRoutes.isValidVideoId("bad!id#1234"), false);

  const entityPayload = {
    frameworkUpdates: {
      entityBatchUpdate: {
        mutations: [
          {
            payload: {
              macroMarkersListEntity: {
                markersList: {
                  markerType: "MARKER_TYPE_HEATMAP",
                  markers: [
                    { startMillis: "20000", durationMillis: "10000", intensityScoreNormalized: 1.5 },
                    { startMillis: "0", durationMillis: "10000", intensityScoreNormalized: 0.25 },
                    { startMillis: "10000", durationMillis: "10000", intensityScoreNormalized: -0.2 },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };
  const extracted1 = heatmapRoutes.extractHeatmapFromNext(entityPayload);
  assert.equal(extracted1.markers.length, 3);
  assert.equal(extracted1.markers[0].startMillis, 0);
  assert.equal(extracted1.markers[0].intensity, 0.25);
  assert.equal(extracted1.markers[1].intensity, 0);
  assert.equal(extracted1.markers[2].intensity, 1);
  assert.equal(extracted1.duration, 30);

  const legacyPayload = {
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
                            {
                              heatMarkerRenderer: {
                                timeRangeStartMillis: 0,
                                markerDurationMillis: 5000,
                                heatMarkerIntensityScoreNormalized: 0.4,
                              },
                            },
                            {
                              heatMarkerRenderer: {
                                timeRangeStartMillis: 5000,
                                markerDurationMillis: 5000,
                                heatMarkerIntensityScoreNormalized: 0.9,
                              },
                            },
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
  const extracted2 = heatmapRoutes.extractHeatmapFromNext(legacyPayload);
  assert.equal(extracted2.markers.length, 2);
  assert.equal(extracted2.markers[1].intensity, 0.9);
  assert.equal(extracted2.duration, 10);
});

test("1b. heatmap route: fetches Desktop WEB /next, caches hits, deduplicates in-flight, handles errors", async () => {
  const heatmapRoutes = require(path.join(ROOT, "service/routes/heatmap.js"));
  const app = createMockApp();
  let fetchCalls = 0;
  let nowMs = 100000;
  let nextResolver = null;

  heatmapRoutes.mountHeatmapRoutes(app, {
    now: () => nowMs,
    hitTtlMs: 60000,
    emptyTtlMs: 10000,
    fetch: (url, opts) => {
      fetchCalls++;
      assert.match(url, /youtubei\/v1\/next/);
      assert.equal(opts.method, "POST");
      assert.equal(opts.headers["X-YouTube-Client-Name"], "1");
      const parsedBody = JSON.parse(opts.body);
      assert.equal(parsedBody.context.client.clientName, "WEB");

      if (parsedBody.videoId === "failVideo01") {
        return Promise.reject(new Error("network down"));
      }
      if (parsedBody.videoId === "emptyVid001") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ frameworkUpdates: { entityBatchUpdate: { mutations: [] } } }),
        });
      }
      return new Promise((resolve) => {
        nextResolver = () =>
          resolve({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve({
                frameworkUpdates: {
                  entityBatchUpdate: {
                    mutations: [
                      {
                        payload: {
                          macroMarkersListEntity: {
                            markersList: {
                              markerType: "MARKER_TYPE_HEATMAP",
                              markers: [
                                { startMillis: "0", durationMillis: "10000", intensityScoreNormalized: 0.3 },
                                { startMillis: "10000", durationMillis: "10000", intensityScoreNormalized: 0.95 },
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              }),
          });
      });
    },
  });

  // Invalid videoId -> 400
  const badRes = await app.invoke("GET", "/axotube/heatmap", { query: { v: "bad!" } });
  assert.equal(badRes.status, 400);
  assert.equal(badRes.body.ok, false);

  // Two concurrent requests for 7hl7fTCKE5s -> 1 upstream fetch
  const p1 = app.invoke("GET", "/axotube/heatmap", { query: { v: "7hl7fTCKE5s" } });
  const p2 = app.invoke("GET", "/axotube/heatmap", { query: { v: "7hl7fTCKE5s" } });
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls, 1);
  nextResolver();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, 200);
  assert.equal(r1.body.ok, true);
  assert.equal(r1.body.markers.length, 2);
  assert.equal(r2.body.markers.length, 2);

  // Subsequent request hits cache
  const r3 = await app.invoke("GET", "/axotube/heatmap", { query: { v: "7hl7fTCKE5s" } });
  assert.equal(r3.status, 200);
  assert.equal(r3.body.cached, true);
  assert.equal(fetchCalls, 1);

  // Empty result is cached
  const e1 = await app.invoke("GET", "/axotube/heatmap", { query: { v: "emptyVid001" } });
  assert.equal(e1.status, 200);
  assert.deepEqual(e1.body.markers, []);
  const e2 = await app.invoke("GET", "/axotube/heatmap", { query: { v: "emptyVid001" } });
  assert.equal(e2.body.cached, true);
  assert.equal(fetchCalls, 2);

  // Upstream error returns 502 and is NOT cached
  const f1 = await app.invoke("GET", "/axotube/heatmap", { query: { v: "failVideo01" } });
  assert.equal(f1.status, 502);
  const f2 = await app.invoke("GET", "/axotube/heatmap", { query: { v: "failVideo01" } });
  assert.equal(f2.status, 502);
  assert.equal(fetchCalls, 4);
});

// =========================================================================
// 2. mods/features/mostReplayedHeatmap.js
// =========================================================================

test("2. mostReplayedHeatmap: fetches /axotube/heatmap fallback and sets overflow visible on anchor & parent", async () => {
  const parentNode = { style: { overflow: "hidden" } };
  const children = [];
  const anchor = {
    style: { position: "", overflow: "hidden" },
    parentNode,
    appendChild(el) {
      el.parentNode = anchor;
      children.push(el);
      return el;
    },
    removeChild(el) {
      const idx = children.indexOf(el);
      if (idx !== -1) children.splice(idx, 1);
    },
  };
  let createdOverlay = null;
  const progressBar = {
    tagName: "YTLR-PROGRESS-BAR",
    style: { position: "relative", overflow: "hidden" },
    parentNode,
    querySelector: (s) => (s === "div.dySudf.MheVmd" ? anchor : null),
    appendChild(el) {
      el.parentNode = progressBar;
      children.push(el);
      return el;
    },
    removeChild(el) {
      const idx = children.indexOf(el);
      if (idx !== -1) children.splice(idx, 1);
    },
  };
  const fakeDoc = {
    querySelector(sel) {
      if (sel === "ytlr-progress-bar") return progressBar;
      return null;
    },
    getElementById(id) {
      return createdOverlay && createdOverlay.id === id ? createdOverlay : null;
    },
    createElement(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        id: "",
        className: "",
        style: {},
        children: [],
        get firstChild() {
          return this.children[0] || null;
        },
        appendChild(c) {
          this.children.push(c);
          return c;
        },
        removeChild(c) {
          const idx = this.children.indexOf(c);
          if (idx !== -1) this.children.splice(idx, 1);
        },
        setAttribute() {},
      };
      if (tag === "div" && !createdOverlay) createdOverlay = el;
      return el;
    },
    createElementNS(_ns, tag) {
      return fakeDoc.createElement(tag);
    },
  };

  let fetchedUrl = "";
  const mod = loadFeatureModule(
    "mods/features/mostReplayedHeatmap.js",
    {
      getCurrentVideoId: () => "7hl7fTCKE5s",
      getDuration: () => 200,
      getProxyUrl: () => "http://127.0.0.1:8081",
      fetch: (url) => {
        fetchedUrl = url;
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              ok: true,
              videoId: "7hl7fTCKE5s",
              duration: 200,
              markers: [
                { startMillis: 0, durationMillis: 100000, intensity: 0.2 },
                { startMillis: 100000, durationMillis: 100000, intensity: 0.95 },
              ],
            }),
        });
      },
    },
    ["fetchHeatmapFromService", "getCachedHeatMarkers", "renderHeatmapOverlay", "HEATMAP_OVERLAY_ID"]
  );

  const rec = await mod.fetchHeatmapFromService("7hl7fTCKE5s", {
    document: fakeDoc,
    window: { location: { origin: "http://127.0.0.1:8081" } },
  });
  assert.equal(fetchedUrl, "http://127.0.0.1:8081/axotube/heatmap?v=7hl7fTCKE5s");
  assert.ok(rec);
  assert.equal(rec.markers.length, 2);
  // Mounts on ytlr-progress-bar without mutating div.dySudf.MheVmd's overflow or position
  assert.equal(progressBar.style.overflow, "visible");
  assert.equal(anchor.style.overflow, "hidden");
  assert.ok(createdOverlay && createdOverlay.id === mod.HEATMAP_OVERLAY_ID);
  assert.equal(createdOverlay.parentNode, progressBar);
});

// =========================================================================
// 3. mods/features/continueWatchingShelf.js
// =========================================================================

test("3. continueWatchingShelf: resolves real title/channel, preserves metadata, uses native watchEndpoint on resume", () => {
  const dispatchedCommands = [];
  const storage = {};
  const mod = loadFeatureModule(
    "mods/features/continueWatchingShelf.js",
    {
      getCurrentPlayer: () => ({
        getVideoData: () => ({
          video_id: "vidPlayer01",
          title: "Player API Title",
          author: "Player API Channel",
        }),
      }),
      tryDispatchNativeCommand: (cmd) => {
        dispatchedCommands.push(cmd);
        return true;
      },
    },
    [
      "cacheVideoMetadata",
      "readCurrentWatchMetadata",
      "recordWatchProgress",
      "getContinueWatchingList",
      "injectContinueWatchingShelf",
      "buildContinueWatchingTile",
    ]
  );

  // /player cache takes priority
  mod.cacheVideoMetadata("vidCache001", "Cached Title", "Cached Channel");
  const fromCache = mod.readCurrentWatchMetadata(null, "vidCache001");
  assert.equal(fromCache.title, "Cached Title");
  assert.equal(fromCache.channel, "Cached Channel");

  // getCurrentPlayer().getVideoData() fallback
  const fromPlayer = mod.readCurrentWatchMetadata(null, "vidPlayer01");
  assert.equal(fromPlayer.title, "Player API Title");
  assert.equal(fromPlayer.channel, "Player API Channel");

  // Live DOM selectors fallback
  const fakeDoc = {
    querySelector(sel) {
      if (sel.includes("XGffTd.WVWtef")) return { textContent: "  Live DOM Title  " };
      if (sel.includes("XGffTd.y98TDb")) return { textContent: "  Live DOM Channel  " };
      return null;
    },
  };
  const fromDom = mod.readCurrentWatchMetadata(fakeDoc, "vidDom00001");
  assert.equal(fromDom.title, "Live DOM Title");
  assert.equal(fromDom.channel, "Live DOM Channel");

  // recordWatchProgress preserves existing title/channel against empty or "Untitled Video"
  mod.recordWatchProgress(
    { videoId: "7hl7fTCKE5s", title: "Real Video Title", channel: "Real Channel", currentTime: 60, duration: 300 },
    storage
  );
  mod.recordWatchProgress(
    { videoId: "7hl7fTCKE5s", title: "Untitled Video", channel: "", currentTime: 120, duration: 300 },
    storage
  );
  const list = mod.getContinueWatchingList(storage);
  assert.equal(list.length, 1);
  assert.equal(list[0].title, "Real Video Title");
  assert.equal(list[0].channel, "Real Channel");
  assert.equal(list[0].currentTime, 120);

  // Injecting native Home shelf wires native watchEndpoint + long-press Remove/Clear
  const nonHomeShelves = [];
  assert.equal(
    mod.injectContinueWatchingShelf(nonHomeShelves, { contents: {} }, { storage, configRead: () => true }),
    false
  );
  assert.equal(nonHomeShelves.length, 0);

  const homeShelves = [];
  const homeResp = {
    contents: { tvBrowseRenderer: {} },
    responseContext: { serviceTrackingParams: [{ params: [{ key: "browse_id", value: "FEwhat_to_watch" }] }] },
  };
  assert.equal(
    mod.injectContinueWatchingShelf(homeShelves, homeResp, { storage, configRead: () => true }),
    true
  );
  assert.equal(homeShelves.length, 1);
  const tile = homeShelves[0].shelfRenderer.content.horizontalListRenderer.items[0].tileRenderer;
  assert.deepEqual(JSON.parse(JSON.stringify(tile.onSelectCommand.watchEndpoint)), {
    videoId: "7hl7fTCKE5s",
    startTimeSeconds: 120,
  });
  const menuItems = tile.onLongPressCommand.showMenuCommand.menu.menuRenderer.items;
  assert.ok(
    menuItems.some((m) => m.menuServiceItemRenderer && m.menuServiceItemRenderer.serviceEndpoint.signalAction && m.menuServiceItemRenderer.serviceEndpoint.signalAction.customAction.action === "REMOVE_CONTINUE_WATCHING")
  );
  assert.ok(
    menuItems.some((m) => m.menuServiceItemRenderer && m.menuServiceItemRenderer.serviceEndpoint.signalAction && m.menuServiceItemRenderer.serviceEndpoint.signalAction.customAction.action === "CLEAR_CONTINUE_WATCHING")
  );
  // Reject Channel (UC*) and sub-topic (FEtopics_music) browse responses
  const chanShelves = [];
  assert.equal(
    mod.injectContinueWatchingShelf(
      chanShelves,
      { contents: { tvBrowseRenderer: {} }, responseContext: { serviceTrackingParams: [{ params: [{ key: "browse_id", value: "UC_x5XG1OV2P6uZZ5FSM9Ttw" }] }] } },
      { storage, configRead: () => true, window: { location: { hash: "#/browse?c=UC_x5XG1OV2P6uZZ5FSM9Ttw" } } }
    ),
    false
  );
  assert.equal(
    mod.injectContinueWatchingShelf(
      chanShelves,
      { contents: { tvBrowseRenderer: {} }, responseContext: { serviceTrackingParams: [{ params: [{ key: "browse_id", value: "FEtopics_music" }] }] } },
      { storage, configRead: () => true, window: { location: { hash: "#/browse?c=FEtopics_music" } } }
    ),
    false
  );
});

// =========================================================================
// 4. mods/features/qwertyKeyboard.js
// =========================================================================

test("4. qwertyKeyboard: registers with id/events/allowInTextInput, ignores empty overlay stage, uses native searchEndpoint", () => {
  let registeredCfg = null;
  const dispatchedCommands = [];
  const searchWin = { location: { hash: "#/search" } };

  // Empty yt-unified-overlay-stage (no active overlay panels inside)
  const searchDoc = {
    activeElement: null,
    querySelector(sel) {
      if (sel.includes("ytlr-search-text-box") && !sel.includes("input")) {
        return { tagName: "YTLR-SEARCH-TEXT-BOX", textContent: "", dispatchEvent() {} };
      }
      if (sel === "yt-unified-overlay-stage") {
        return { style: {} };
      }
      return null;
    },
    getElementById: () => null,
  };

  const mod = loadFeatureModule(
    "mods/features/qwertyKeyboard.js",
    {
      window: searchWin,
      document: searchDoc,
      configRead: (k) => (k === "enableSystemKeyboard" ? true : false),
      registerKeyHandler: (cfg) => {
        registeredCfg = cfg;
        return () => {};
      },
      tryDispatchNativeCommand: (cmd) => {
        dispatchedCommands.push(cmd);
        return true;
      },
    },
    [
      "initQwertyKeyboard",
      "destroyQwertyKeyboard",
      "shouldIgnoreKeyboardEvent",
      "isSearchScreenActive",
      "syncSearchInput",
      "syncQwertyVisibility",
      "getQwertyState",
    ]
  );

  // Empty yt-unified-overlay-stage must NOT block typing
  assert.equal(mod.shouldIgnoreKeyboardEvent({ key: "a" }, searchDoc, searchWin), false);

  // Active overlay panel inside yt-unified-overlay-stage MUST block typing
  const activeOverlayDoc = {
    querySelector(sel) {
      if (sel.includes("ytlr-overlay-panel-renderer")) return { style: {} };
      return null;
    },
  };
  assert.equal(mod.shouldIgnoreKeyboardEvent({ key: "a" }, activeOverlayDoc, searchWin), true);

  // Init registers proper keyDispatcher options
  mod.initQwertyKeyboard();
  assert.ok(registeredCfg);
  assert.equal(registeredCfg.id, "qwertyKeyboard");
  assert.deepEqual(JSON.parse(JSON.stringify(registeredCfg.events)), ["keydown"]);
  assert.equal(registeredCfg.allowInTextInput, true);

  // Typing via registered handler returns swallowKeyUp: true
  const typeRes = registeredCfg.handler({ type: "keydown", key: "l", keyCode: 76 });
  assert.deepEqual(JSON.parse(JSON.stringify(typeRes)), { handled: true, swallowKeyUp: true });
  assert.equal(mod.getQwertyState().text, "l");

  // Submitting uses tryDispatchNativeCommand searchEndpoint
  const submitRes = registeredCfg.handler({ type: "keydown", key: "Enter", keyCode: 13 });
  assert.deepEqual(JSON.parse(JSON.stringify(submitRes)), { handled: true, swallowKeyUp: true });
  assert.deepEqual(JSON.parse(JSON.stringify(dispatchedCommands)), [{ searchEndpoint: { query: "l" } }]);

  // Leaving search clears state.text
  mod.syncQwertyVisibility({ querySelector: () => null, getElementById: () => null }, { location: { hash: "#/" } });
  assert.equal(mod.getQwertyState().text, "");

  mod.destroyQwertyKeyboard();
});

// =========================================================================
// 5. service/routes/preview.js
// =========================================================================

test("5. preview route: logs non-Tizen launchAppControl message only once per process", async () => {
  const os = require("node:os");
  const previewPath = require.resolve(path.join(ROOT, "service/routes/preview.js"));
  delete require.cache[previewPath];
  const preview = require(previewPath);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-preview-test-"));
  const app = createMockApp();
  const store = preview.createPreviewStore(tmpDir);
  preview.mountPreviewRoutes(app, store, (_req, _res, next) => next());

  const origLog = console.log;
  const logs = [];
  console.log = function () {
    logs.push(Array.prototype.slice.call(arguments).join(" "));
  };
  try {
    const payload = {
      body: {
        sections: [
          {
            title: "Home",
            tiles: [
              {
                title: "Test",
                image_url: "https://i.ytimg.com/vi/7hl7fTCKE5s/hqdefault.jpg",
                action_data: "7hl7fTCKE5s",
              },
            ],
          },
        ],
      },
    };
    const r1 = await app.invoke("POST", "/axotube/preview", payload);
    const r2 = await app.invoke("POST", "/axotube/preview", payload);
    const r3 = await app.invoke("POST", "/axotube/preview", payload);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);
  } finally {
    console.log = origLog;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const nonTizenLogs = logs.filter((line) => line.includes("tizen.application.launchAppControl unavailable"));
  assert.equal(nonTizenLogs.length, 1);
});


test("1c. heatmap route: extracts Desktop WEB chapters alongside heatmap markers", () => {
  const { extractHeatmapFromNext } = require("../service/routes/heatmap.js");
  const payload = {
    playerOverlays: {
      playerOverlayRenderer: {
        decoratedPlayerBarRenderer: {
          decoratedPlayerBarRenderer: {
            playerBar: {
              multiMarkersPlayerBarRenderer: {
                markersMap: [
                  {
                    key: "DESCRIPTION_CHAPTERS",
                    value: {
                      chapters: [
                        { chapterRenderer: { title: { simpleText: "Intro" }, timeRangeStartMillis: 0 } },
                        { chapterRenderer: { title: { simpleText: "Rasterization" }, timeRangeStartMillis: 407000 } },
                        { chapterRenderer: { title: { simpleText: "Ray Tracing" }, timeRangeStartMillis: 850000 } },
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
    frameworkUpdates: {
      entityBatchUpdate: {
        mutations: [
          {
            payload: {
              macroMarkersListEntity: {
                markersList: {
                  markerType: "MARKER_TYPE_HEATMAP",
                  markers: [
                    { startMillis: 0, durationMillis: 600000, intensityScoreNormalized: 0.4 },
                    { startMillis: 600000, durationMillis: 660000, intensityScoreNormalized: 0.95 },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };
  const out = extractHeatmapFromNext(payload);
  assert.equal(out.markers.length, 2);
  assert.equal(out.chapters.length, 3);
  assert.equal(out.chapters[1].title, "Rasterization");
  assert.equal(out.chapters[1].startSec, 407);
});
