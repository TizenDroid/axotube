// Core v1.90.0 architectural invariants:
//   1. Modular settings/*.json assembles cleanly to settings-manifest.json with zero drift
//   2. Auto-generated runtime bridge covers runtimeBridge.js and runtimeState.js
//   3. Cross-chunk stateful import guard blocks chunk-to-chunk feature duplication
//   4. Built dist/ bundles + settings/audio-mode chunks boot in strict Chrome 47 realm
//      and reflect live Sleep Timer updates in-place in the Settings tree
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("modular settings/*.json assembles cleanly to settings-manifest.json with zero drift", () => {
  const { assemble } = require(path.join(ROOT, "scripts", "assemble-settings.cjs"));
  const assembled = assemble();
  const committed = JSON.parse(read("settings-manifest.json"));
  assert.deepEqual(assembled, committed, "settings-manifest.json must match settings/*.json");
  assert.ok(Object.keys(assembled.settings).length >= 200, "expected >= 200 settings");
  assert.equal(assembled.sections.length, 8, "expected 8 settings sections");
});

test("runtime-bridge-plugin auto-generates proxies for runtimeBridge and runtimeState without missing exports", async () => {
  const pluginUrl = pathToFileURL(path.join(ROOT, "scripts", "lib", "runtime-bridge-plugin.mjs")).href;
  const { generateBridgeModules } = await import(pluginUrl);
  const modules = generateBridgeModules(ROOT);

  // runtimeState.js bridged exports must match runtimeStateApi
  const rsBridge = modules["/mods/core/runtimeState.js"];
  assert.ok(rsBridge, "expected auto-generated /mods/core/runtimeState.js bridge");
  const rsFns = [...rsBridge.matchAll(/export function (\w+)\(/g)].map((m) => m[1]);
  assert.ok(rsFns.length >= 30, "expected >= 30 bridged runtimeState functions, got " + rsFns.length);
  const rsSrc = read("mods/core/runtimeState.js");
  const apiMatch = rsSrc.match(/export var runtimeStateApi = \{([\s\S]*?)\};/);
  assert.ok(apiMatch, "runtimeState.js must export runtimeStateApi");
  for (const fn of rsFns) {
    assert.ok(
      new RegExp("\\b" + fn + "\\s*:\\s*" + fn + "\\b").test(apiMatch[1]),
      "runtimeStateApi missing bridged function: " + fn,
    );
  }

  // Every bridged property referenced on window.__AXOTUBE_RUNTIME__ must exist in runtimeBridge or runtimeState
  const bridgeSrc = read("mods/core/runtimeBridge.js") + "\n" + rsSrc;
  const allCode = Object.values(modules).join("\n");
  const refs = new Set();
  for (const m of allCode.matchAll(/__AXOTUBE_RUNTIME__\.([A-Za-z0-9_$]+)/g)) refs.add(m[1]);
  for (const m of allCode.matchAll(/\br\.([A-Za-z0-9_$]+)/g)) refs.add(m[1]);
  assert.ok(refs.size >= 70, "expected >= 70 bridged runtime references, got " + refs.size);
  for (const prop of refs) {
    assert.ok(new RegExp("\\b" + prop + "\\s*:").test(bridgeSrc), "runtimeBridge missing property: " + prop);
  }
});

test("runtime-bridge-plugin blocks cross-chunk stateful feature imports at build time", async () => {
  const pluginUrl = pathToFileURL(path.join(ROOT, "scripts", "lib", "runtime-bridge-plugin.mjs")).href;
  const { createRuntimeBridgePlugin } = await import(pluginUrl);
  const plugin = createRuntimeBridgePlugin(ROOT, "settings");
  const importer = path.join(ROOT, "mods", "ui", "settings", "sections.js");

  assert.throws(
    () => plugin.resolveId("../../features/sleepTimer.js", importer),
    /Cross-chunk stateful import blocked/,
    "importing audio-mode's sleepTimer.js from settings chunk must be blocked",
  );
  // Importing its lazy stub is allowed (returns null or bridge virtual id, never throws)
  assert.doesNotThrow(() => plugin.resolveId("../../chunks/audioModeLazy.js", importer));
});

test("built dist/ legacy bundle + settings & audio-mode chunks boot in Chrome 47 realm and share live Sleep Timer state", () => {
  const noop = () => {};
  const makeEl = () => ({
    style: {},
    dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    getAttribute: () => null,
    removeAttribute: noop,
    appendChild(c) { return c; },
    removeChild(c) { return c; },
    insertBefore(c) { return c; },
    addEventListener: noop,
    removeEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementsByTagName: () => [],
    contains: () => false,
    focus: noop,
    blur: noop,
    children: [],
    childNodes: [],
  });
  const doc = {
    documentElement: makeEl(),
    head: makeEl(),
    body: makeEl(),
    readyState: "complete",
    visibilityState: "visible",
    hidden: false,
    createElement: makeEl,
    createElementNS: makeEl,
    createTextNode: () => ({}),
    createDocumentFragment: makeEl,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementsByTagName: () => [],
    addEventListener: noop,
    removeEventListener: noop,
  };
  const storage = Object.create(null);
  const localStorage = {
    getItem: (k) => (k in storage ? storage[k] : null),
    setItem: (k, v) => { storage[k] = String(v); },
    removeItem: (k) => { delete storage[k]; },
  };
  let nextTimer = 1;
  const ctx = chrome47.createContext({
    document: doc,
    location: { href: "https://www.youtube.com/tv#/", hash: "#/", hostname: "www.youtube.com", pathname: "/tv", origin: "https://www.youtube.com", search: "", protocol: "https:" },
    navigator: { userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 TV Safari/537.36", language: "en-US" },
    localStorage,
    sessionStorage: localStorage,
    console: { log: noop, warn: noop, error: noop, info: noop, debug: noop },
    setTimeout: () => nextTimer++,
    clearTimeout: noop,
    setInterval: () => nextTimer++,
    clearInterval: noop,
    requestAnimationFrame: () => nextTimer++,
    cancelAnimationFrame: noop,
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: noop,
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
    Event: function Event(type) { this.type = type; },
    MutationObserver: function MutationObserver() { this.observe = noop; this.disconnect = noop; },
    XMLHttpRequest: function XMLHttpRequest() { this.open = noop; this.send = noop; this.setRequestHeader = noop; },
    fetch: () => Promise.resolve({ ok: false, status: 503, text: () => Promise.resolve(""), json: () => Promise.resolve({}) }),
    getComputedStyle: () => ({}),
    matchMedia: () => ({ matches: false, addListener: noop, removeListener: noop }),
    __axotubeServiceUrl: "http://127.0.0.1:8090",
  });
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.top = ctx;

  for (const file of [
    "dist/early.js",
    "dist/userScript.legacy.js",
    "dist/chunks/settings.js",
    "dist/chunks/audio-mode.js",
  ]) {
    vm.runInContext(read(file), ctx, { filename: file });
  }

  assert.equal(vm.runInContext("typeof Proxy", ctx), "undefined");
  assert.ok(ctx.__AXOTUBE_RUNTIME__, "__AXOTUBE_RUNTIME__ must be initialized");
  const chunks = ctx.__AXOTUBE_CHUNKS__;
  assert.ok(chunks && chunks.settings && chunks["audio-mode"], "settings and audio-mode chunks must register");

  // Sleep Timer state in audio-mode chunk must reflect live in settings chunk's built tree
  chunks["audio-mode"].initSleepTimer();
  assert.equal(chunks["audio-mode"].getSleepTimerState().active, false);
  chunks["audio-mode"].cycleSleepTimer();
  assert.equal(chunks["audio-mode"].getSleepTimerState().active, true);
  const label = chunks["audio-mode"].getSleepTimerLabel(ctx.__AXOTUBE_RUNTIME__.t);
  assert.notEqual(label, "Off");
  const treeJson = JSON.stringify(chunks.settings.buildSettingsTree());
  assert.ok(treeJson.includes(label), "Settings tree must reflect live Sleep Timer label (" + label + ")");
  chunks["audio-mode"].cancelSleepTimer();
});
