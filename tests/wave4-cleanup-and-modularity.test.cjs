"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const vm = require("vm");
const acorn = require(path.join(__dirname, "..", "scripts", "lib", "load-acorn.cjs"))();

const ROOT = path.resolve(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripEsm(code) {
  return code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+\{[\s\S]*?\};?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "")
    .replace(/^\s*export\s+(?=(?:function|var|let|const)\b)/gm, "");
}

function createMockDoc(withHead, withNonceStyle) {
  const byId = Object.create(null);
  const headChildren = [];
  const nonceEl = withNonceStyle
    ? {
        tagName: "STYLE",
        textContent: "/* base-nonce */",
      }
    : null;
  const doc = {
    head: withHead
      ? {
          appendChild(el) {
            el.parentNode = this;
            headChildren.push(el);
            if (el.id) byId[el.id] = el;
          },
          removeChild(el) {
            const idx = headChildren.indexOf(el);
            if (idx !== -1) headChildren.splice(idx, 1);
            if (el.id && byId[el.id] === el) delete byId[el.id];
            el.parentNode = null;
          },
          children: headChildren,
        }
      : null,
    documentElement: null,
    getElementById(id) {
      return byId[id] || null;
    },
    querySelector(sel) {
      if (sel === "style[nonce]") return nonceEl;
      return null;
    },
    createElement(tag) {
      let text = "";
      let writes = 0;
      return {
        tagName: String(tag || "").toUpperCase(),
        id: "",
        parentNode: null,
        get textContent() {
          return text;
        },
        set textContent(v) {
          writes += 1;
          text = String(v);
        },
        get _writes() {
          return writes;
        },
      };
    },
    _nonceEl: nonceEl,
    _byId: byId,
  };
  return doc;
}

// ---------------------------------------------------------------------------
// 1. styleManager.js
// ---------------------------------------------------------------------------
test("Wave 4: styleManager.js is strict ES5, idempotent, safe without head, and supports nonce & clearAllStyles", () => {
  const src = read("mods/shared/styleManager.js");
  acorn.parse(stripEsm(src), { ecmaVersion: 5 });

  const ctx = vm.createContext({ window: {}, document: null, console });
  vm.runInContext(
    stripEsm(src) + "\n;this.__exports = { setStyle: setStyle, removeStyle: removeStyle, hasStyle: hasStyle, clearAllStyles: clearAllStyles };",
    ctx
  );
  const sm = ctx.__exports;

  // Safe when document.head and documentElement are absent
  const headlessDoc = createMockDoc(false, false);
  assert.equal(sm.setStyle("test-headless", "body{color:red}", headlessDoc), false);
  assert.equal(sm.hasStyle("test-headless", headlessDoc), false);

  // Idempotent writes on standard <style>
  const doc = createMockDoc(true, false);
  assert.equal(sm.setStyle("axo-a", ".a{color:red}", doc), true);
  assert.equal(sm.hasStyle("axo-a", doc), true);
  const el = doc.getElementById("axo-a");
  assert.equal(el._writes, 1);
  // Same CSS -> skip textContent write
  assert.equal(sm.setStyle("axo-a", ".a{color:red}", doc), true);
  assert.equal(el._writes, 1);
  // Changed CSS -> updates textContent
  assert.equal(sm.setStyle("axo-a", ".a{color:blue}", doc), true);
  assert.equal(el._writes, 2);

  // Nonce style block mode
  const nonceDoc = createMockDoc(true, true);
  assert.equal(sm.setStyle("axo-nonce", "#x{display:none}", { doc: nonceDoc, preferNonceStyle: true }), true);
  assert.equal(sm.hasStyle("axo-nonce", { doc: nonceDoc, preferNonceStyle: true }), true);
  assert.ok(nonceDoc._nonceEl.textContent.includes("#x{display:none}"));
  assert.equal(sm.removeStyle("axo-nonce", { doc: nonceDoc, preferNonceStyle: true }), true);
  assert.equal(sm.hasStyle("axo-nonce", { doc: nonceDoc, preferNonceStyle: true }), false);

  // clearAllStyles removes tracked styles
  assert.equal(sm.setStyle("axo-b", ".b{opacity:1}", doc), true);
  const cleared = sm.clearAllStyles(doc);
  assert.equal(cleared, 2);
  assert.equal(sm.hasStyle("axo-a", doc), false);
  assert.equal(sm.hasStyle("axo-b", doc), false);
});

// ---------------------------------------------------------------------------
// 2. Global consolidation into runtimeState.js
// ---------------------------------------------------------------------------
test("Wave 4: pipelineMetrics, selectorHealth, and bootWatchdog consolidated into runtimeState.js under window.__AXOTUBE__", () => {
  const rsSrc = read("mods/core/runtimeState.js");
  acorn.parse(stripEsm(rsSrc), { ecmaVersion: 5 });

  const win = {};
  const ctx = vm.createContext({ window: win, console });
  vm.runInContext(
    stripEsm(rsSrc) + "\n;this.__rs = runtimeStateApi;",
    ctx
  );
  const rs = ctx.__rs;
  rs.exposeDebugHandle(win);

  const pm = { passCount: 2, removedCount: 5 };
  const sh = { okCount: 5, totalCount: 5, missingKeys: [] };
  const bw = { isSafeModeActive: function () { return false; } };

  rs.setPipelineMetricsState(pm);
  rs.setSelectorHealthState(sh);
  rs.setBootWatchdog(bw);

  assert.strictEqual(rs.getPipelineMetricsState(), pm);
  assert.strictEqual(rs.getSelectorHealthState(), sh);
  assert.strictEqual(rs.getBootWatchdog(), bw);
  assert.strictEqual(win.__AXOTUBE__.pipelineMetrics, pm);
  assert.strictEqual(win.__AXOTUBE__.selectorHealth, sh);
  assert.strictEqual(win.__AXOTUBE__.bootWatchdog, bw);

  // Static audit: zero legacy internal writes to those 3 globals anywhere in mods/
  const files = [
    "mods/shared/responsePipeline.js",
    "mods/shared/ytSelectors.js",
    "mods/ui/bootLoader.js",
    "mods/features/standaloneDiagnostics.js",
  ];
  for (const rel of files) {
    const src = read(rel);
    assert.ok(!src.includes("window.__AXOTUBE_PIPELINE_METRICS__"), rel + " must not write window.__AXOTUBE_PIPELINE_METRICS__");
    assert.ok(!src.includes("window.__AXOTUBE_SELECTOR_HEALTH__"), rel + " must not write window.__AXOTUBE_SELECTOR_HEALTH__");
    assert.ok(!src.includes("window.__AXOTUBE_BOOT_WATCHDOG__"), rel + " must not write window.__AXOTUBE_BOOT_WATCHDOG__");
  }
});

// ---------------------------------------------------------------------------
// 3. service/shared/{fsUtils,httpUtils,semver}.cjs
// ---------------------------------------------------------------------------
test("Wave 4: service/shared/{fsUtils,httpUtils,semver}.cjs are Node 4 / ES5 safe and behave accurately", () => {
  for (const rel of [
    "service/shared/fsUtils.cjs",
    "service/shared/httpUtils.cjs",
    "service/shared/semver.cjs",
    "webos/service/httpHelpers.cjs",
  ]) {
    acorn.parse(read(rel), { ecmaVersion: 5 });
  }

  const fsUtils = require(path.join(ROOT, "service/shared/fsUtils.cjs"));
  const httpUtils = require(path.join(ROOT, "service/shared/httpUtils.cjs"));
  const semver = require(path.join(ROOT, "service/shared/semver.cjs"));

  // fsUtils: mkdirp + readJson
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-w4-"));
  try {
    const nested = path.join(tmpBase, "a", "b", "c");
    fsUtils.mkdirp(nested);
    assert.equal(fs.existsSync(nested), true);
    const jsonFile = path.join(nested, "sample.json");
    fs.writeFileSync(jsonFile, JSON.stringify({ ok: true, n: 42 }), "utf8");
    assert.deepEqual(fsUtils.readJson(jsonFile), { ok: true, n: 42 });
    assert.equal(fsUtils.readJson(path.join(nested, "missing.json")), null);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }

  // httpUtils: toBuffer + CORS_HEADERS + applyCorsHeaders
  const buf = httpUtils.toBuffer("hello");
  assert.equal(Buffer.isBuffer(buf), true);
  assert.equal(buf.toString("utf8"), "hello");
  assert.strictEqual(httpUtils.toBuffer(buf), buf);
  assert.equal(httpUtils.CORS_HEADERS.ORIGIN, "Access-Control-Allow-Origin");

  const headers = {};
  const mockRes = { setHeader(k, v) { headers[k] = v; } };
  httpUtils.applyCorsHeaders(mockRes, {
    origin: "https://www.youtube.com",
    methods: "GET, POST",
    headers: "Content-Type",
    exposeHeaders: "Content-Length",
    credentials: true,
    varyOrigin: true,
  });
  assert.equal(headers["Access-Control-Allow-Origin"], "https://www.youtube.com");
  assert.equal(headers["Access-Control-Allow-Methods"], "GET, POST");
  assert.equal(headers["Access-Control-Allow-Headers"], "Content-Type");
  assert.equal(headers["Access-Control-Expose-Headers"], "Content-Length");
  assert.equal(headers["Access-Control-Allow-Credentials"], "true");
  assert.equal(headers["Vary"], "Origin");

  // semver: compareSemver
  assert.equal(semver.compareSemver("1.59.3", "1.59.2"), 1);
  assert.equal(semver.compareSemver("1.59.3", "1.59.3"), 0);
  assert.equal(semver.compareSemver("1.58.9", "1.59.0"), -1);
  assert.equal(semver.compareSemver("2.0.0-beta.1", "1.99.99"), 1);
});

// ---------------------------------------------------------------------------
// 4. Modularized top 3 oversized mods/ files
// ---------------------------------------------------------------------------
test("Wave 4: noTranslation, sponsorblock/submitter, and remoteShortcuts are modularized, ES5-safe, and free of em-dashes", () => {
  const splitFiles = [
    "mods/features/noTranslation.js",
    "mods/features/noTranslation/cache.js",
    "mods/features/noTranslation/audioTrack.js",
    "mods/features/noTranslation/domTitles.js",
    "mods/features/sponsorblock/submitter.js",
    "mods/features/sponsorblock/submitterApi.js",
    "mods/features/sponsorblock/submitterModal.js",
    "mods/platforms/shared/remoteShortcuts.js",
    "mods/platforms/shared/remoteShortcuts/helpers.js",
    "mods/platforms/shared/remoteShortcuts/handlers.js",
    "mods/shared/styleManager.js",
    "service/shared/fsUtils.cjs",
    "service/shared/httpUtils.cjs",
    "service/shared/semver.cjs",
    "webos/service/httpHelpers.cjs",
  ];

  for (const rel of splitFiles) {
    const src = read(rel);
    assert.ok(!src.includes("\u2014"), rel + " must not contain em-dash characters");
    acorn.parse(stripEsm(src), { ecmaVersion: 5 });
  }

  // Coordinators must be significantly smaller than their original 628-709 line monoliths
  assert.ok(read("mods/features/noTranslation.js").split("\n").length < 300);
  assert.ok(read("mods/features/sponsorblock/submitter.js").split("\n").length < 300);
  assert.ok(read("mods/platforms/shared/remoteShortcuts.js").split("\n").length < 180);
});

// ---------------------------------------------------------------------------
// 5. Pass 2 audit regression tests (styleManager mode switch, theme color fallback, teardown)
// ---------------------------------------------------------------------------
test("Wave 4 Pass 2: styleManager removes stale fallback <style> when transitioning to style[nonce]", () => {
  const src = read("mods/shared/styleManager.js");
  const ctx = vm.createContext({ window: {}, document: null, console });
  vm.runInContext(
    stripEsm(src) + "\n;this.__exports = { setStyle: setStyle, removeStyle: removeStyle, hasStyle: hasStyle };",
    ctx
  );
  const sm = ctx.__exports;

  // Start without style[nonce], then mount style[nonce] later
  const doc = createMockDoc(true, false);
  assert.equal(sm.setStyle("axo-theme", "#container{color:#fff}", { doc, preferNonceStyle: true }), true);
  assert.ok(doc.getElementById("axo-theme"), "fallback style element created before nonce style exists");

  const lateNonce = { tagName: "STYLE", textContent: "/* yt */" };
  doc.querySelector = (sel) => (sel === "style[nonce]" ? lateNonce : null);

  assert.equal(sm.setStyle("axo-theme", "#container{color:#000}", { doc, preferNonceStyle: true }), true);
  assert.equal(doc.getElementById("axo-theme"), null, "stale fallback style element removed once nonce style is used");
  assert.ok(lateNonce.textContent.includes("#container{color:#000}"));
});

test("Wave 4 Pass 2: theme.js, panelShrink.js, and ui.js clean up styles on teardown", () => {
  const themeSrc = read("mods/ui/theme.js");
  assert.ok(themeSrc.includes("removeStyle(THEME_STYLE_ID)"), "destroyTheme must remove theme style");
  assert.ok(themeSrc.includes('if (lum === null && typeof getComputedStyle === "function")'), "theme.js must fall back to getComputedStyle for non-rgb inline colors");

  const psSrc = read("mods/features/panelShrink.js");
  assert.ok(psSrc.includes("removeStyle(STYLE_ID)"), "destroyPanelShrink must remove panel shrink style");
  assert.ok(psSrc.includes("syncContainerObserver(false)"), "destroyPanelShrink must unsubscribe containerObserver");
  assert.ok(psSrc.includes("attachRootObserver(null)"), "destroyPanelShrink must unsubscribe rootObserver via attachRootObserver(null)");
  assert.ok(!psSrc.includes("rootObserver.disconnect()"), "destroyPanelShrink must not call .disconnect() on an unsubscribe function");

  const uiSrc = read("mods/ui/ui.js");
  assert.ok(uiSrc.includes('removeStyle("axotube-ui-style")'), "destroyUI must remove axotube-ui-style");
});
