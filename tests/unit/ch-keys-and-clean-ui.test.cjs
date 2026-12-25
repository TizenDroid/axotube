"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");

function stripEsm(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?function|const|let|var|class)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

function toPlain(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeBoundedCacheStub() {
  return {
    get() { return undefined; },
    set() {},
    has() { return false; },
    clear() {},
  };
}

function loadScriptModule(relPath, exportNames, globals) {
  const src = fs.readFileSync(path.join(ROOT, relPath), "utf8");
  const stripped = stripEsm(src);
  const exportsObj = exportNames.map((n) => `${n}: typeof ${n} !== "undefined" ? ${n} : undefined`).join(", ");
  const wrapped = `(function() {\n${stripped}\nreturn { ${exportsObj} };\n})()`;
  const ctx = vm.createContext(Object.assign({ console, Math, Date, Object, Array, String, Number, Boolean, RegExp, JSON, isFinite, parseFloat, parseInt, setTimeout, clearTimeout, setInterval, clearInterval, createBoundedCache: makeBoundedCacheStub }, globals || {}));
  return vm.runInContext(wrapped, ctx, { filename: relPath });
}

test("standalone/index.html registers Info, ChannelUp, and ChannelDown at boot", () => {
  const html = fs.readFileSync(path.join(ROOT, "standalone", "index.html"), "utf8");
  assert.match(html, /"Info"/);
  assert.match(html, /"ChannelUp"/);
  assert.match(html, /"ChannelDown"/);
});

test("remoteShortcuts intersects getSupportedKeys and keeps registering ChannelUp/ChannelDown when Info throws", () => {
  const mod = loadScriptModule("mods/platforms/tizen/remoteShortcuts.js", [
    "TIZEN_REMOTE_KEYS",
    "getSupportedRemoteKeys",
    "registerKeysOnDevice",
  ]);

  const registered = [];
  const win = {
    tizen: {
      tvinputdevice: {
        getSupportedKeys() {
          return [
            { name: "ColorF0Red" },
            { name: "Info" },
            { name: "ChannelUp" },
            { name: "ChannelDown" },
            { name: "ColorF3Blue" },
          ];
        },
        registerKey(key) {
          if (key === "Info" || key === "ColorF0Red") {
            throw new Error("Simulated unsupported key: " + key);
          }
          registered.push(key);
        },
        registerKeyBatch() {
          throw new Error("registerKeyBatch should not be used when registerKey exists");
        },
      },
    },
  };

  const supported = mod.getSupportedRemoteKeys(win.tizen.tvinputdevice);
  assert.deepEqual(toPlain(supported), ["ColorF0Red", "ColorF3Blue", "Info", "ChannelUp", "ChannelDown"]);

  const ok = mod.registerKeysOnDevice(win);
  assert.equal(ok, true);
  assert.ok(registered.includes("ChannelUp"), "ChannelUp must be registered");
  assert.ok(registered.includes("ChannelDown"), "ChannelDown must be registered");
  assert.ok(registered.includes("ColorF3Blue"), "ColorF3Blue must be registered");
  assert.ok(!registered.includes("ColorF1Green"), "unsupported ColorF1Green must not be registered");
  assert.ok(!registered.includes("Info"), "throwing Info must not prevent other keys");
});

test("remoteShortcuts falls back to registerKeyBatch only when registerKey is missing", () => {
  const mod = loadScriptModule("mods/platforms/tizen/remoteShortcuts.js", [
    "registerKeysOnDevice",
    "unregisterKeysOnDevice",
  ]);

  let batched = null;
  let unregistered = null;
  const win = {
    tizen: {
      tvinputdevice: {
        getSupportedKeys() {
          return [{ name: "ChannelUp" }, { name: "ChannelDown" }];
        },
        registerKeyBatch(keys, onSuccess) {
          batched = keys;
          onSuccess();
        },
        unregisterKeyBatch(keys) {
          unregistered = keys;
        },
      },
    },
  };

  assert.equal(mod.registerKeysOnDevice(win), true);
  assert.deepEqual(toPlain(batched), ["ChannelUp", "ChannelDown"]);
  mod.unregisterKeysOnDevice(win);
  assert.deepEqual(toPlain(unregistered), ["ChannelUp", "ChannelDown"]);
});

test("chapterStrip accepts PageUp (33) and PageDown (34) alongside ChannelUp/ChannelDown", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods/features/chapterStrip.js"), "utf8");
  assert.match(src, /code === 427 \|\| code === 33 \|\| key === "ChannelUp" \|\| key === "PageUp"/);
  assert.match(src, /code === 428 \|\| code === 34 \|\| key === "ChannelDown" \|\| key === "PageDown"/);
});

test("parseChaptersFromDescription rejects stray timestamps without 0:00 start", () => {
  const mod = loadScriptModule("mods/features/chapters/parser.js", [
    "parseChaptersFromDescription",
  ]);

  assert.deepEqual(
    toPlain(mod.parseChaptersFromDescription("0:15 First point\n1:30 Second point\n3:00 Third point", 300)),
    []
  );
  assert.deepEqual(
    toPlain(mod.parseChaptersFromDescription("0:03 Almost start\n1:30 Second point", 300)),
    []
  );
  assert.deepEqual(
    toPlain(mod.parseChaptersFromDescription("0:00 Intro", 300)),
    []
  );

  const valid = mod.parseChaptersFromDescription("0:00 Intro\n1:00 Main\n2:30 Outro", 300);
  assert.equal(valid.length, 3);
  assert.equal(valid[0].startTime, 0);
  assert.equal(valid[0].title, "Intro");

  const validTwoAtZero = mod.parseChaptersFromDescription("0:00 Intro\n1:00 Rest", 300);
  assert.equal(validTwoAtZero.length, 2);
  assert.equal(validTwoAtZero[0].startTime, 0);
});

test("collectChaptersFromObject ignores related/recommended video descriptions", () => {
  const mod = loadScriptModule("mods/features/chapters/parser.js", [
    "collectChaptersFromObject",
  ]);

  const payload = {
    contents: {
      twoColumnWatchNextResults: {
        secondaryResults: {
          results: [
            {
              compactVideoRenderer: {
                shortDescription: "0:00 Related Intro\n1:00 Related Topic\n2:00 Related Outro",
              },
            },
          ],
        },
        lockupViewModel: {
          attributedDescription: {
            content: "0:00 Lockup Intro\n1:00 Lockup Topic\n2:00 Lockup Outro",
          },
        },
      },
    },
  };
  assert.deepEqual(toPlain(mod.collectChaptersFromObject(payload)), []);

  const activeVideoPayload = {
    videoDetails: {
      shortDescription: "0:00 Active Intro\n1:00 Active Topic\n2:00 Active Outro",
    },
  };
  const extracted = mod.collectChaptersFromObject(activeVideoPayload);
  assert.equal(extracted.length, 3);
  assert.equal(extracted[0].title, "Active Intro");

  const secondaryInfoPayload = {
    videoSecondaryInfoRenderer: {
      attributedDescription: {
        content: "0:00 Renderer Intro\n0:45 Renderer Part 2\n1:30 Renderer End",
      },
    },
  };
  const fromRenderer = mod.collectChaptersFromObject(secondaryInfoPayload);
  assert.equal(fromRenderer.length, 3);
  assert.equal(fromRenderer[0].title, "Renderer Intro");
});

test("getFallbackPlayerChapters ignores unlabeled progress bar divs and accepts labeled ones", () => {
  const mod = loadScriptModule("mods/features/chapters/parser.js", [
    "getFallbackPlayerChapters",
  ]);

  const makeDoc = (pieces) => ({
    querySelectorAll() {
      return pieces;
    },
  });

  const unlabeledPieces = [
    { style: { width: "30%" }, getAttribute: () => "" },
    { style: { width: "40%" }, getAttribute: () => "" },
    { style: { width: "30%" }, getAttribute: () => "" },
  ];
  assert.deepEqual(toPlain(mod.getFallbackPlayerChapters(null, { duration: 100 }, makeDoc(unlabeledPieces))), []);

  const duplicateLabelPieces = [
    { style: { width: "50%" }, getAttribute: () => "Progress" },
    { style: { width: "50%" }, getAttribute: () => "Progress" },
  ];
  assert.deepEqual(toPlain(mod.getFallbackPlayerChapters(null, { duration: 100 }, makeDoc(duplicateLabelPieces))), []);

  const labeledPieces = [
    { style: { width: "25%" }, getAttribute: (name) => (name === "aria-label" ? "Intro" : "") },
    { style: { width: "75%" }, getAttribute: (name) => (name === "title" ? "Main" : "") },
  ];
  const chapters = mod.getFallbackPlayerChapters(null, { duration: 200 }, makeDoc(labeledPieces));
  assert.equal(chapters.length, 2);
  assert.equal(chapters[0].title, "Intro");
  assert.equal(chapters[0].startTime, 0);
  assert.equal(chapters[1].title, "Main");
  assert.equal(chapters[1].startTime, 50);
});

test("chapters overlay removes slop pills/hints and routes chapter HUD to native showToast", () => {
  const toasts = [];
  const removed = [];
  const makeFakeEl = (id) => ({
    id,
    parentNode: {
      removeChild(el) {
        removed.push(el.id);
      },
    },
  });
  const doc = {
    getElementById(id) {
      if (id === "axo-chapter-ch-hint" || id === "axo-chapter-pill") return makeFakeEl(id);
      return null;
    },
  };

  const mod = loadScriptModule(
    "mods/features/chapters/overlay.js",
    ["syncChapterChannelHint", "evaluateChapterPill", "showChapterHud"],
    {
      document: doc,
      showToast: (title, msg) => toasts.push({ title, msg }),
      t: (_k, fb) => fb,
    }
  );

  assert.equal(mod.syncChapterChannelHint({ doc }), false);
  assert.ok(removed.includes("axo-chapter-ch-hint"));

  assert.equal(mod.evaluateChapterPill({ currentTime: 10 }, { doc }), false);
  assert.ok(removed.includes("axo-chapter-pill"));

  mod.showChapterHud("Intro", { doc });
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].msg, "Intro");

  const src = fs.readFileSync(path.join(ROOT, "mods/features/chapters/overlay.js"), "utf8");
  assert.doesNotMatch(src, /axo-chapter-ch-hints/);
  assert.doesNotMatch(src, /createKeycapBadge/);
});

test("GIF comments remove stamped corner badge CSS and DOM", () => {
  const gifJs = fs.readFileSync(path.join(ROOT, "mods/features/gifComments.js"), "utf8");
  const gifCss = fs.readFileSync(path.join(ROOT, "mods/features/gifComments/styles.js"), "utf8");
  assert.doesNotMatch(gifJs, /badge\.textContent\s*=\s*"GIF"/);
  assert.doesNotMatch(gifCss, /"\."\s*\+\s*BADGE_CLASS/);
});

test("webosNoReloadSpeed, androidTvUpgrades, onePressMode, and sponsorblock/hud route pills through showToast", () => {
  const webos = fs.readFileSync(path.join(ROOT, "mods/features/webosNoReloadSpeed.js"), "utf8");
  const androidTv = fs.readFileSync(path.join(ROOT, "mods/features/androidTvUpgrades.js"), "utf8");
  const onePress = fs.readFileSync(path.join(ROOT, "mods/features/onePressMode.js"), "utf8");
  const sbHud = fs.readFileSync(path.join(ROOT, "mods/features/sponsorblock/hud.js"), "utf8");

  assert.match(webos, /showToast/);
  assert.match(androidTv, /showToast/);
  assert.match(onePress, /showActionToast|showToast/);
  assert.match(sbHud, /hideMutePill\(doc\)/);
  assert.match(sbHud, /showToast\(/);
});
