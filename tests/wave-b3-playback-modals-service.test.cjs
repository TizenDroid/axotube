"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

const ROOT = path.resolve(__dirname, "..");

function readRel(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function stripEsm(src) {
  return src
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+(var|let|const|function)\s+/g, "$1 ")
    .replace(/export\s*\{[\s\S]*?\};?/g, "");
}

function importMod(relPath) {
  return import(pathToFileURL(path.join(ROOT, relPath)).href);
}

test("CORE-02: returnDislike.js subscribes watchVideoId on first boot and supports 2026 Leanback selectors", () => {
  const src = readRel("mods/features/returnDislike.js");

  const initFnMatch = src.match(/export function initReturnDislike\(\)[\s\S]*?\n\}/);
  assert.ok(initFnMatch, "initReturnDislike() should exist");
  const initBody = initFnMatch[0];
  const watchIdx = initBody.indexOf("watchVideoId(");
  const initGuardIdx = initBody.indexOf("if (initialized)");
  assert.ok(watchIdx !== -1, "initReturnDislike must call watchVideoId");
  assert.ok(initGuardIdx !== -1, "initReturnDislike must check initialized");
  assert.ok(watchIdx < initGuardIdx, "watchVideoId must run BEFORE the if (initialized) early return");

  // 2026 Leanback selectors without requiring dead .ytLr* Closure classes
  assert.match(src, /ytlr-player-actions-container\[idomkey="transport-controls"\]/);
  assert.match(src, /yt-button-container\[role="button"\]/);
  assert.match(src, /\[idomkey="text"\]/);
  assert.match(src, /function isDislikeCandidate\(/);
});

test("CORE-04: videoDetailsModal.js dispatches POPUP_BACK on Back, swallows trailing keyup, and falls back cleanly", () => {
  const src = stripEsm(readRel("mods/features/videoDetailsModal.js"));
  const handlers = [];
  const dispatched = [];

  const docEl = {
    children: [],
    appendChild(el) {
      this.children.push(el);
      el.parentNode = this;
      return el;
    },
    removeChild(el) {
      this.children = this.children.filter((c) => c !== el);
      el.parentNode = null;
      return el;
    },
  };

  function makeEl(tag) {
    return {
      tagName: String(tag || "div").toUpperCase(),
      id: "",
      style: {},
      textContent: "",
      children: [],
      parentNode: null,
      setAttribute() {},
      getAttribute() { return null; },
      appendChild(c) {
        this.children.push(c);
        c.parentNode = this;
        return c;
      },
      remove() {
        if (this.parentNode && this.parentNode.removeChild) {
          this.parentNode.removeChild(this);
        }
      },
    };
  }

  const fakeDoc = {
    body: docEl,
    head: docEl,
    documentElement: docEl,
    createElement: makeEl,
    getElementById(id) {
      return docEl.children.find((c) => c.id === id) || null;
    },
    querySelector() { return null; },
  };

  const sandbox = {
    module: { exports: {} },
    console,
    document: fakeDoc,
    window: { document: fakeDoc, addEventListener() {}, removeEventListener() {} },
    t: (k) => k,
    KEY_PRIORITIES: { MODAL: 10 },
    registerKeyHandler(opts) {
      handlers.push(opts);
      return () => {
        const idx = handlers.indexOf(opts);
        if (idx !== -1) handlers.splice(idx, 1);
      };
    },
    tryDispatchNativeCommand(cmd) {
      dispatched.push(cmd);
      return true;
    },
    scheduleTimeout() {
      return () => {};
    },
    OverlayPanelHeaderRenderer: (title, subtitle) => ({ title, subtitle }),
    overlayPanelItemListRenderer: (items) => ({ items }),
    buttonItem: (label, opts) => ({ label, opts }),
    isTextInputActive: () => false,
    deArrowTitleFor: () => null,
    getDeArrowData: () => null,
    getOriginalTile: () => null,
    formatDislikeCount: (n) => String(n),
    getCachedVoteData: () => null,
    fetchVoteData: () => Promise.resolve(null),
    getCachedSponsorBlockSegments: () => null,
    fetchSponsorBlockSegments: () => Promise.resolve([]),
    subscribeRoute: () => () => {},
    showModal() {},
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { showVideoDetailsModal, dismissVideoDetailsModal };",
    sandbox
  );
  const mod = sandbox.module.exports;

  // Case 1: native POPUP_BACK succeeds -> swallows keydown and matching trailing keyup
  mod.showVideoDetailsModal(
    { videoId: "dQw4w9WgXcQ", title: "Test Video", channel: "Test Channel" },
    {
      showModal() {},
      dispatchNativeCommand(cmd) {
        dispatched.push(cmd);
        return true;
      },
    }
  );
  assert.equal(handlers.length, 1);
  assert.deepEqual(Array.from(handlers[0].events), ["keydown", "keyup"]);

  let prevented = false;
  let stopped = false;
  const kdEvent = {
    type: "keydown",
    key: "Escape",
    keyCode: 27,
    preventDefault() { prevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() { stopped = true; },
  };
  const handledDown = handlers[0].handler(kdEvent);
  assert.equal(handledDown && handledDown.handled, true);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].signalAction.signal, "POPUP_BACK");
  assert.equal(prevented, true);
  assert.equal(stopped, true);

  // Trailing keyup for Escape (27) should be swallowed cleanly
  let kuPrevented = false;
  let kuStopped = false;
  const kuEvent = {
    type: "keyup",
    key: "Escape",
    keyCode: 27,
    preventDefault() { kuPrevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() { kuStopped = true; },
  };
  const handledUp = handlers[0].handler(kuEvent);
  assert.equal(handledUp && handledUp.handled, true);
  assert.equal(kuPrevented, true);
  assert.equal(kuStopped, true);

  // Case 2: native resolver unavailable -> dismisses modal but does NOT swallow Back
  mod.showVideoDetailsModal(
    { videoId: "dQw4w9WgXcQ", title: "Test Video 2" },
    {
      showModal() {},
      dispatchNativeCommand() { return false; },
    }
  );
  assert.equal(handlers.length, 1);

  let kd2Prevented = false;
  const kd2 = {
    type: "keydown",
    key: "Backspace",
    keyCode: 8,
    preventDefault() { kd2Prevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
  };
  const handled2 = handlers[0].handler(kd2);
  assert.equal(handled2, false, "Should not swallow Back when native POPUP_BACK is unavailable");
  assert.equal(kd2Prevented, false);
});

test("shareQrModal.js uses dynamic getServiceUrl, defaults to pure-JS QR, and traps D-pad + trailing keyup", () => {
  const src = readRel("mods/features/shareQrModal.js");
  const stripped = stripEsm(src);
  const sandbox = {
    module: { exports: {} },
    console,
    encodeURIComponent,
    getServiceUrl(w) {
      return w && w.__axotubeServiceUrl ? w.__axotubeServiceUrl : undefined;
    },
    t: (k) => k,
    KEY_PRIORITIES: { MODAL: 10 },
    registerKeyHandler() { return () => {}; },
    scheduleTimeout() { return () => {}; },
    generateQRCode(url) { return "data:image/svg+xml," + encodeURIComponent(url); },
  };

  vm.runInNewContext(
    stripped + "\nmodule.exports = { buildServiceQrEndpoint, buildCleanShareUrl };",
    sandbox
  );
  const mod = sandbox.module.exports;

  assert.equal(mod.buildCleanShareUrl("dQw4w9WgXcQ"), "https://youtu.be/dQw4w9WgXcQ");
  const customUrl = mod.buildServiceQrEndpoint("https://youtu.be/dQw4w9WgXcQ", {
    __axotubeServiceUrl: "http://192.168.1.50:9090/",
  });
  assert.equal(
    customUrl,
    "http://192.168.1.50:9090/api/qr?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ"
  );

  // Verify D-pad trap, keyup swallow, and pure-JS default in source
  assert.match(src, /ArrowUp/);
  assert.match(src, /ArrowLeft/);
  assert.match(src, /pendingDismissCode/);
  assert.match(src, /events:\s*\["keydown",\s*"keyup"\]/);
  assert.match(src, /generateQRCode\(cleanUrl\)/);
});

test("remainingTime.js finds 2026 ytlr-time-counter and legacy time-label selectors", () => {
  const src = stripEsm(readRel("mods/features/remainingTime.js"));
  const sandbox = {
    module: { exports: {} },
    console,
    document: { querySelector() { return null; } },
    configRead() { return false; },
    configChangeEmitter: null,
    subscribeTimer() { return () => {}; },
    onWatchEnter() { return () => {}; },
    onWatchLeave() { return () => {}; },
  };
  vm.runInNewContext(src + "\nmodule.exports = { findLabel };", sandbox);
  const mod = sandbox.module.exports;
  assert.equal(typeof mod.findLabel, "function");

  const modernEl = { tagName: "YTLR-TIME-COUNTER", textContent: "1:23 / 5:00" };
  const docModern = {
    querySelector(sel) {
      if (sel === 'ytlr-time-counter[idomkey="time-counter"]') return modernEl;
      return null;
    },
  };
  assert.equal(mod.findLabel(docModern), modernEl);

  const legacyParent = { tagName: "DIV", idomkey: "time-label" };
  const legacyElapsed = { tagName: "SPAN", textContent: "1:23", parentElement: legacyParent };
  const docLegacy = {
    querySelector(sel) {
      if (sel === '[idomkey="time-label"] > [idomkey="elapsedTime"]') return legacyElapsed;
      return null;
    },
  };
  assert.equal(mod.findLabel(docLegacy), legacyParent);
});

test("chapterStrip.js & chapters/overlay.js fix configRead/state bugs, remove Tizen 4 flex gap, and trap Up/Down", () => {
  const stripSrc = readRel("mods/features/chapterStrip.js");
  const overlaySrc = readRel("mods/features/chapters/overlay.js");

  assert.match(stripSrc, /import\s*\{[^}]*configRead[^}]*\}\s*from\s*"\.\.\/config\.js"/);
  assert.doesNotMatch(stripSrc, /\blastPillChapterIdx\s*=/);
  assert.doesNotMatch(stripSrc, /\blastPillVideoId\s*=/);
  assert.match(stripSrc, /resetChapterPillState\(\)/);

  // Tizen 4 Chromium 56 does not support CSS flex gap
  assert.doesNotMatch(overlaySrc, /\bgap\s*:\s*["']/);
  assert.match(overlaySrc, /ArrowUp/);
  assert.match(overlaySrc, /ArrowDown/);
});

test("audioMode.js imports clearTimers/keyDispatcher and has no undeclared hardwareScreenOffRequested", () => {
  const src = readRel("mods/features/audioMode.js");
  assert.match(src, /import\s*\{[^}]*clearTimers[^}]*\}\s*from\s*"\.\/audioMode\/overlay\.js"/);
  assert.match(src, /import\s*\{[^}]*registerKeyHandler[^}]*KEY_PRIORITIES[^}]*\}\s*from\s*"\.\.\/shared\/keyDispatcher\.js"/);
  assert.doesNotMatch(src, /\bhardwareScreenOffRequested\b/);
  assert.match(src, /resetAudioModePlatformState\(\)/);
});

test("moreSubtitles.js removes .html5-video-player gate, wires onWatchEnter, and avoids Intl.Locale / Object.entries", () => {
  const src = readRel("mods/features/moreSubtitles.js");
  assert.doesNotMatch(src, /document\.querySelector\(["']\.html5-video-player["']\)/);
  assert.match(src, /onWatchEnter/);
  assert.match(src, /COUNTRY_LANGUAGE_MAP/);
  assert.doesNotMatch(src, /Object\.entries\(/);
});

test("preferredVideoQuality.js implements complete destroy() cleanup for all subscriptions", () => {
  const src = readRel("mods/features/preferredVideoQuality.js");
  assert.match(src, /destroy\(\)\s*\{/);
  assert.match(src, /this\.#trackUnsub\(onWatchEnter\(/);
  assert.match(src, /this\.#trackUnsub\(onWatchLeave\(/);
  assert.match(src, /this\.#trackUnsub\(subscribeRoute\(/);
  assert.match(src, /this\.#trackUnsub\(watchPlayer\(/);
  assert.match(src, /this\.#trackUnsub\(\s*watchVideoId\(/);
  assert.match(src, /removeEventListener\(EVENTS\.CONFIG_CHANGE,\s*this\.#configListener\)/);
  assert.match(src, /this\.#unsubscribers\[i\]\(\)/);
});

test("ads/domFallback.js restores body class via subscribeBodyClass and ads/player.js uses $root instead of wildcard *", () => {
  const fallbackSrc = readRel("mods/features/ads/domFallback.js");
  const playerSrc = readRel("mods/features/ads/player.js");

  assert.match(fallbackSrc, /subscribeBodyClass/);
  assert.match(fallbackSrc, /ytlr-surface-page\.zylon-focus/);
  assert.match(fallbackSrc, /yt-unified-overlay-stage/);

  assert.match(playerSrc, /registerResponseVisitor\(\s*\["playerResponse",\s*"\$root"\]/);
  assert.doesNotMatch(playerSrc, /registerResponseVisitor\(\s*\["playerResponse",\s*"\*"\]/);
  assert.doesNotMatch(playerSrc, /types:\s*\["\*"\]/);
});

test("webConfig.js & castDiscovery.js use dynamic getServiceUrl and implement exponential backoff + circuit breaker", () => {
  const wcSrc = readRel("mods/features/webConfig.js");
  const cdSrc = readRel("mods/features/castDiscovery.js");

  // webConfig.js
  assert.match(wcSrc, /function serviceBaseUrl\(\)/);
  assert.match(wcSrc, /MAX_POLL_INTERVAL_MS\s*=\s*300000/);
  assert.match(wcSrc, /MAX_CONSECUTIVE_FAILURES\s*=\s*5/);
  assert.match(wcSrc, /circuitOpen\s*=\s*true/);
  assert.match(wcSrc, /if\s*\(\s*pollFailures\s*===\s*0\s*\)/);
  assert.match(wcSrc, /ytlr-video-title-tray/);

  // castDiscovery.js
  assert.match(cdSrc, /function serviceBaseUrl\(\)/);
  assert.match(cdSrc, /MAX_FOCUS_FAILURES/);
  assert.match(cdSrc, /if\s*\(\s*!serviceHost\(\)\s*\)\s*return;/);
  assert.match(cdSrc, /if\s*\(\s*focusFailures\s*>=\s*MAX_FOCUS_FAILURES\s*\)\s*return;/);
});

test("corsShim.js rewrites on localhost, 127.0.0.1, and marked non-YouTube proxy origins, but never on youtube.com", async () => {
  const { rewriteForProxy } = await importMod("mods/features/corsShim.js");

  function makeWin(hostname, origin, extras) {
    return Object.assign(
      {
        location: { hostname, origin, protocol: origin.split("//")[0], host: origin.split("//")[1] },
        document: {
          createElement() {
            return {
              _href: "",
              set href(v) { this._href = v; },
              get href() { return this._href; },
            };
          },
        },
      },
      extras || {}
    );
  }

  const target = "https://www.gstatic.com/youtube/img/icons/test.svg";

  // localhost
  const localWin = makeWin("localhost", "http://localhost:8081");
  assert.equal(
    rewriteForProxy(localWin, target),
    "http://localhost:8081/cors-bypass/" + target
  );

  // Marked HTTPS proxy origin
  const httpsProxyWin = makeWin("tv.example.com", "https://tv.example.com", {
    __axotubeProxyOrigin: "https://tv.example.com",
  });
  assert.equal(
    rewriteForProxy(httpsProxyWin, target),
    "https://tv.example.com/cors-bypass/" + target
  );

  // Unmarked third-party origin -> null
  const unmarkedWin = makeWin("tv.example.com", "https://tv.example.com");
  assert.equal(rewriteForProxy(unmarkedWin, target), null);

  // youtube.com even if marked -> null
  const ytWin = makeWin("www.youtube.com", "https://www.youtube.com", {
    __axotubeProxyOrigin: "https://www.youtube.com",
  });
  assert.equal(rewriteForProxy(ytWin, target), null);
});

test("service/proxy/rewrite.js supports HTTPS origins, avoids mixed content, emits root-relative bundles, and is Node 4 ES5", () => {
  const rewrite = require("../service/proxy/rewrite.js");
  const src = readRel("service/proxy/rewrite.js");

  // 1. HTTPS custom origin rewrite
  const sample = 'var a="https://s.youtube.com/api/stats/watchtime";this.scheme="https";var b="https://www.gstatic.com/x.js";';
  const httpsOut = rewrite.rewriteTrustedText(sample, {
    origin: "https://tv.example.com",
    isHttps: true,
  });
  assert.ok(httpsOut.includes("https://tv.example.com/cors-bypass/https://s.youtube.com/api/stats/watchtime"));
  assert.ok(httpsOut.includes("https://tv.example.com/cors-bypass/https://www.gstatic.com/x.js"));
  assert.ok(httpsOut.includes('this.scheme="https"'), "HTTPS proxy must not downgrade this.scheme to http");
  assert.equal(
    rewrite.rewriteTrustedText(httpsOut, { origin: "https://tv.example.com", isHttps: true }),
    httpsOut,
    "HTTPS rewrite must be idempotent"
  );

  // 2. Numeric port rewrite preserves runtime HTTPS scheme safety
  const localOut = rewrite.rewriteTrustedText(sample, 8081);
  assert.ok(localOut.includes("http://localhost:8081/cors-bypass/https://s.youtube.com/api/stats/watchtime"));
  assert.ok(localOut.includes('location.protocol==="https:"?"https":"http"'));

  // 3. injectPageBundles emits root-relative script tags & guards __axotubeServiceUrl on localhost
  const injected = rewrite.injectPageBundles("<html><head></head><body></body></html>", {
    port: 8081,
    selectedBundle: "userScript.modern.js",
    safeMode: true,
  });
  assert.ok(injected.includes('<script src="/axotube/early.js"></script>'));
  assert.ok(injected.includes('<script src="/axotube/userScript.modern.js"></script>'));
  assert.ok(!injected.includes("http://localhost:8081/axotube/"), "Bundle tags must be root-relative");
  assert.ok(injected.includes("window.__axotubeProxyOrigin=location.origin;"));
  assert.ok(injected.includes('location.hostname==="localhost"||location.hostname==="127.0.0.1"'));
  assert.ok(injected.includes("window.__AXOTUBE_SAFE_MODE__=true;"));

  // 4. Node 4 ES5 syntax guard (no const/let/arrow/template literals)
  assert.doesNotMatch(src, /\b(const|let)\s+[A-Za-z_$]/);
  assert.doesNotMatch(src, /=>/);
  assert.doesNotMatch(src, /`/);
});

test("zero em-dashes exist in any Wave B3 edited file", () => {
  const editedFiles = [
    "mods/features/returnDislike.js",
    "mods/features/videoDetailsModal.js",
    "mods/features/shareQrModal.js",
    "mods/features/remainingTime.js",
    "mods/features/chapterStrip.js",
    "mods/features/chapters/overlay.js",
    "mods/features/audioMode.js",
    "mods/features/moreSubtitles.js",
    "mods/features/preferredVideoQuality.js",
    "mods/features/ads/domFallback.js",
    "mods/features/ads/player.js",
    "mods/features/webConfig.js",
    "mods/features/castDiscovery.js",
    "mods/features/corsShim.js",
    "service/proxy/rewrite.js",
    "tests/wave-b3-playback-modals-service.test.cjs",
  ];
  for (const file of editedFiles) {
    const content = readRel(file);
    assert.equal(content.indexOf("\u2014"), -1, `${file} must not contain em-dashes`);
  }
});
