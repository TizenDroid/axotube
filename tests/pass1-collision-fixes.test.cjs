"use strict";
const test = require("node:test");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const chrome47 = require("./support/chrome47.cjs");
const configPolicy = require(path.join(ROOT, "shared", "configPolicy.js"));

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripModuleSyntax(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

// ── Bug 1: Color-Key Defaults, Labels & v2 -> v3 Auto-Migration ──────────────

test("Bug 1: manifest defaults color keys to 'none' ('Default (Built-in)') and schemaVersion is 3", () => {
  const manifest = JSON.parse(read("settings-manifest.json"));
  const en = JSON.parse(read("mods/translations/resources/en.json"));

  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.storageKey, "axotube:config:v2");

  for (const key of ["remoteKeyRed", "remoteKeyGreen", "remoteKeyYellow", "remoteKeyBlue"]) {
    assert.equal(manifest.settings[key].default, "none", `${key} default must be "none"`);
    assert.equal(manifest.settings[key].options.none, "Default (Built-in)", `${key} none option label`);
  }
  assert.equal(en.settings.remoteShortcuts.actions.none, "Default (Built-in)");
});

test("Bug 1: v2 -> v3 auto-migration resets old colliding color-key defaults while preserving custom bindings", () => {
  const v2Buggy = {
    version: 2,
    updatedAt: "2026-11-29T00:00:00.000Z",
    data: {
      enableAdBlock: false,
      remoteKeyRed: "toggleSponsorBlock",
      remoteKeyGreen: "toggle2xSpeed",
      remoteKeyYellow: "openVideoDetails",
      remoteKeyBlue: "toggleForceEnglishSubtitles",
    },
  };
  const migrated = configPolicy.migrateConfigData(v2Buggy);
  assert.equal(migrated.version, 3);
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.data.enableAdBlock, false);
  assert.equal(migrated.data.remoteKeyRed, "none");
  assert.equal(migrated.data.remoteKeyGreen, "none");
  assert.equal(migrated.data.remoteKeyYellow, "none");
  assert.equal(migrated.data.remoteKeyBlue, "none");

  // Custom v2 choices are preserved
  const v2Custom = {
    version: 2,
    updatedAt: "2026-11-29T00:00:00.000Z",
    data: {
      remoteKeyRed: "toggleAudioMode",
      remoteKeyGreen: "toggle2xSpeed", // old buggy default -> migrated
    },
  };
  const migratedCustom = configPolicy.migrateConfigData(v2Custom);
  assert.equal(migratedCustom.data.remoteKeyRed, "toggleAudioMode");
  assert.equal(migratedCustom.data.remoteKeyGreen, "none");

  // Explicit v3 user choices are NEVER overwritten
  const v3Explicit = {
    version: 3,
    updatedAt: "2026-12-01T00:00:00.000Z",
    data: {
      remoteKeyRed: "toggleSponsorBlock",
      remoteKeyGreen: "toggle2xSpeed",
    },
  };
  const kept = configPolicy.migrateConfigData(v3Explicit);
  assert.equal(kept.migrated, false);
  assert.equal(kept.data.remoteKeyRed, "toggleSponsorBlock");
  assert.equal(kept.data.remoteKeyGreen, "toggle2xSpeed");
});

test("Bug 1: Tizen remoteShortcuts & webOS magicRemote ignore untrusted synthetic events and stopImmediatePropagation on custom override", () => {
  for (const file of ["mods/platforms/tizen/remoteShortcuts.js", "mods/platforms/webos/magicRemote.js"]) {
    const src = read(file);
    assert.ok(src.includes("event.isTrusted === false"), `${file} must ignore synthetic events`);
    assert.ok(src.includes("stopImmediatePropagation"), `${file} must call stopImmediatePropagation`);
  }

  // Runtime check on Tizen remoteShortcuts
  const listeners = {};
  const doc = {
    activeElement: null,
    addEventListener(type, fn, cap) {
      (listeners[type] = listeners[type] || []).push({ fn, cap });
    },
    removeEventListener() {},
  };
  const dispatched = [];
  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: {},
    document: doc,
    console,
    configRead: (k) => (k === "remoteKeyYellow" ? "openVideoDetails" : "none"),
    dispatchShortcutAction: (a) => dispatched.push(a),
    isTextInputFocused: () => false,
  }));
  vm.runInContext(
    stripModuleSyntax(read("mods/platforms/tizen/remoteShortcuts.js")) +
      "\n;globalThis.__exports = { initTizenRemoteShortcuts, destroyTizenRemoteShortcuts };",
    ctx,
  );
  ctx.__exports.initTizenRemoteShortcuts({
    window: {},
    document: doc,
    configRead: (k) => (k === "remoteKeyYellow" ? "openVideoDetails" : "none"),
    dispatchShortcutAction: (a) => dispatched.push(a),
  });

  // Untrusted synthetic Yellow (405) must be ignored
  let stopped = false;
  const syntheticEv = {
    keyCode: 405,
    isTrusted: false,
    preventDefault() { stopped = true; },
    stopImmediatePropagation() { stopped = true; },
    stopPropagation() { stopped = true; },
  };
  listeners.keydown[0].fn(syntheticEv);
  assert.equal(dispatched.length, 0, "synthetic Yellow key must not trigger shortcut");
  assert.equal(stopped, false);

  // Trusted Yellow (405) with custom override dispatches and calls stopImmediatePropagation
  let immStopped = false;
  const trustedEv = {
    keyCode: 405,
    isTrusted: true,
    preventDefault() {},
    stopImmediatePropagation() { immStopped = true; },
    stopPropagation() {},
  };
  listeners.keydown[0].fn(trustedEv);
  assert.deepEqual(dispatched, ["openVideoDetails"]);
  assert.equal(immStopped, true);
  ctx.__exports.destroyTizenRemoteShortcuts();
});

test("Bug 1: built-in color-key handlers yield when custom override is set", () => {
  const uiSrc = read("mods/ui/ui.js");
  const speedSrc = read("mods/ui/speedUI.js");
  const diagSrc = read("mods/features/standaloneDiagnostics.js");
  const recSrc = read("mods/features/playbackRecovery.js");

  assert.ok(uiSrc.includes('configRead("remoteKeyGreen")'), "ui.js checks remoteKeyGreen override");
  assert.ok(uiSrc.includes("isTextInputActive"), "ui.js guards text input on Green key");
  assert.ok(speedSrc.includes('configRead("remoteKeyBlue")'), "speedUI.js checks remoteKeyBlue override");
  assert.ok(diagSrc.includes('configRead("remoteKeyRed")'), "standaloneDiagnostics.js checks remoteKeyRed override");
  assert.ok(recSrc.includes("stopImmediatePropagation"), "playbackRecovery.js calls stopImmediatePropagation on Blue recovery");
});

// ── Bug 2: 2x Playback Mode Guards & Watch-Page-Only Speed ───────────────────

test("Bug 2: onePressMode OK_HOLD_MS is 650ms, hashchange clears 2x boost & badge, and yields to SponsorBlock Undo & Audio Mode", () => {
  let now = 500000;
  const timers = new Map();
  let nextId = 1;
  const winListeners = {};
  const video = { currentTime: 100, duration: 500, paused: false, playbackRate: 1 };
  video.pause = () => { video.paused = true; };
  video.play = () => { video.paused = false; };
  let badgeEl = null;
  const toasts = [];
  let audioActive = false;
  let sbUndoActive = false;

  const win = {
    location: { hash: "#/watch?v=test1234567" },
    sponsorblock: null,
    addEventListener(type, fn, cap) {
      (winListeners[type] = winListeners[type] || []).push({ fn, cap });
    },
    getComputedStyle: () => ({ display: "block", visibility: "hidden", opacity: "0" }),
  };
  const doc = {
    activeElement: null,
    body: {
      appendChild(el) {
        badgeEl = el;
        el.parentNode = {
          removeChild() {
            badgeRemoved = true;
            badgeEl = null;
          },
        };
      },
    },
    createElement() { return { style: {} }; },
    getElementById(id) { return badgeEl && badgeEl.id === id ? badgeEl : null; },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const player = { setPlaybackRate(r) { video.playbackRate = r; } };

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    configRead: (k) => k === "enableOnePressMode" || k === "enableSponsorBlock" || k === "enableSponsorBlockUndoSkip",
    getCurrentVideo: () => video,
    getCurrentPlayer: () => player,
    showToast: (title, sub) => { toasts.push({ title, sub }); },
    isWatchPageActive: () => true,
    hasOpenOverlayInDom: () => false,
    isTextInputActive: () => false,
    isAudioModeActive: () => audioActive,
    isWithinUndoWallWindow: () => sbUndoActive,
    Date: { now: () => now },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearInterval: (id) => timers.delete(id),
  }));
  ctx.window = win;
  vm.runInContext(
    stripModuleSyntax(read("mods/core/runtimeState.js")) + "\n" + stripModuleSyntax(read("mods/features/onePressMode.js")) +
      "\n;initOnePressMode();globalThis.__exports = { OK_HOLD_MS };",
    ctx,
  );

  assert.equal(ctx.__exports.OK_HOLD_MS, 650);

  function advance(ms) {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
      if (!next) break;
      now = next.t.at;
      timers.delete(next.id);
      next.t.fn();
    }
    now = end;
  }

  function fire(type, keyCode) {
    const ev = {
      keyCode,
      stopped: false,
      preventDefault() {},
      stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.stopped = true; },
    };
    for (const l of winListeners[type] || []) l.fn(ev);
    return ev;
  }

  // 400ms OK press does NOT trigger 2x speed (toggles pause on keyup)
  fire("keydown", 13);
  advance(400);
  assert.equal(video.playbackRate, 1, "400ms hold must NOT trigger 2x");
  fire("keyup", 13);
  assert.equal(video.paused, true, "400ms tap toggles pause");

  // Resume and hold 700ms -> 2x active via native toast (no custom floating DOM badge), hashchange restores rate
  video.paused = false;
  advance(200);
  fire("keydown", 13);
  advance(700);
  assert.equal(video.playbackRate, 2);
  assert.equal(badgeEl, null, "custom floating 2x DOM badge must not be created");
  assert.ok(toasts.some((t) => t.title === "2x"), "native 2x toast must be shown");
  for (const l of winListeners.hashchange || []) l.fn();
  assert.equal(video.playbackRate, 1, "hashchange must immediately restore playbackRate");

  // Bug 4: Left key yields when SponsorBlock undo window is active
  advance(200);
  ctx.setSponsorBlock({ lastSkippedSegment: { uuid: "u1", skippedAt: now } });
  sbUndoActive = true;
  const leftEv = fire("keydown", 37);
  assert.equal(leftEv.stopped, false, "onePressMode must yield Left key during SB undo window");
  assert.equal(video.currentTime, 100, "must not seek -10s during SB undo window");

  // Bug 4: Audio mode active -> onePressMode yields OK/Left/Right
  sbUndoActive = false;
  audioActive = true;
  const okDuringAudio = fire("keydown", 13);
  assert.equal(okDuringAudio.stopped, false, "onePressMode must yield when Audio Mode is active");
});

test("Bug 2 & 3: speedUI guards non-1x speed to watch page and dispatches POPUP_BACK + 60ms delay from playback-settings", () => {
  let onWatch = false;
  let overlayOpen = false;
  const dispatched = [];
  const modals = [];
  const timers = [];
  const video = { playbackRate: 1, addEventListener() {}, removeEventListener() {} };

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: {},
    document: { readyState: "complete", addEventListener() {} },
    console,
    configRead: (k) => (k === "videoSpeed" ? 2 : k === "speedSettingsIncrement" ? 0.25 : "none"),
    configChangeEmitter: { addEventListener() {} },
    showModal: (title, content, id) => modals.push({ title, id }),
    buttonItem: (t, i, c) => ({ t, i, c }),
    overlayPanelItemListRenderer: (items, idx) => ({ items, idx }),
    dispatchNativeCommand: (cmd) => dispatched.push(cmd),
    getCurrentVideo: () => video,
    watchVideo: (cb) => cb(video),
    hasOpenOverlayInDom: () => overlayOpen,
    isWatchPageActive: () => onWatch,
    isTextInputActive: () => false,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
  }));
  vm.runInContext(
    stripModuleSyntax(read("mods/ui/speedUI.js")) +
      "\n;globalThis.__exports = { speedSettings, applyConfiguredSpeed };",
    ctx,
  );

  // Off watch page (Home preview): 2x must NOT be applied
  assert.equal(video.playbackRate, 1, "non-1x speed must not apply off watch page");

  // On watch page: 2x applies cleanly
  onWatch = true;
  ctx.__exports.applyConfiguredSpeed(video);
  assert.equal(video.playbackRate, 2);

  // From playback-settings: dispatches POPUP_BACK then opens modal after 60ms
  ctx.__exports.speedSettings({ fromPlaybackSettings: true });
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].signalAction.signal, "POPUP_BACK");
  assert.equal(modals.length, 0, "modal waits 60ms after POPUP_BACK");
  assert.equal(timers[0].ms, 60);
  timers[0].fn();
  assert.equal(modals.length, 1);
  assert.equal(modals[0].id, "axo-speed");

  // Direct call with no overlay: opens synchronously
  ctx.__exports.speedSettings();
  assert.equal(modals.length, 2);
});

// ── Bug 3: resolveCommand playback-settings Speed Item Injection ─────────────

test("Bug 3: resolveCommand patches SPEED/PLAYBACK_SPEED/SLOW_MOTION_VIDEO (deleting navigationEndpoint) and splices speed item when missing", () => {
  const src = read("mods/resolveCommand.js");
  assert.ok(src.includes('"SLOW_MOTION_VIDEO", "SPEED", "PLAYBACK_SPEED"'));
  assert.ok(src.includes("items[i] = buildAxoSpeedItem()") || src.includes("delete item.compactLinkRenderer.navigationEndpoint"));
  assert.ok(src.includes("fromPlaybackSettings: true"));
  assert.ok(src.includes('configRead("enableSpeedControlsButton") !== false'));
  assert.ok(src.includes("speedSettings(parameters)"));
});

// ── Bug 4: Audio Mode Overlay in ytSelectors ─────────────────────────────────

test("Bug 4: ytSelectors.OVERLAY_MODALS includes #axo-audio-mode-overlay", () => {
  const selSrc = read("mods/shared/ytSelectors.js");
  assert.ok(selSrc.includes("#axo-audio-mode-overlay"));
});

test("Three-Dots disabled native Speed item ('Not available on this device' with subtitle.runs & isDisabled: true) is replaced with enabled AxoTube Speed button", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods", "resolveCommand.js"), "utf8");
  assert.ok(src.includes("btn.compactLinkRenderer.isDisabled = false"), "explicitly enables replaced speed button");
  assert.ok(src.includes("items[i] = buildAxoSpeedItem()"), "replaces disabled native speed item in-place to clear subtitle.runs and isDisabled");
  assert.ok(src.includes('titleText === "speed" || titleText === "playback speed"'), "matches native Speed item even without SLOW_MOTION_VIDEO icon");
});
