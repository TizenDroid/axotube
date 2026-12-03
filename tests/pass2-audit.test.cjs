"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function stripModuleSyntax(src) {
  return src
    .replace(/^\s*import\s+[^;]+;\s*$/gm, "")
    .replace(/export\s+default\s+/g, "")
    .replace(/export\s+(?=(?:const|let|var|function|class)\s)/g, "")
    .replace(/export\s*\{[^}]*\}\s*;?/g, "");
}

test("Pass 2: all 12 Wave 2 platform settings are wired in mods/ui/settings.js and en.json", () => {
  const settingsSrc = [read("mods/ui/settings/manifestSettings.generated.js"), read("mods/ui/settings/treeBuilder.js"), read("mods/ui/settings/renderers.js"), read("mods/ui/settings/actions.js"), read("mods/ui/settings.js")].join("\n");
  const en = JSON.parse(read("mods/translations/resources/en.json"));
  const twelveKeys = [
    "remoteKeyRed",
    "remoteKeyGreen",
    "remoteKeyYellow",
    "remoteKeyBlue",
    "remoteKeyInfo",
    "remoteKeyChannelUp",
    "remoteKeyChannelDown",
    "enableTizenScreenWake",
    "enableAndroidSystemPip",
    "webosWheelAction",
    "enableWebosPointerAutoHide",
    "enableWebosNativeToasts",
  ];
  for (const key of twelveKeys) {
    assert.ok(settingsSrc.includes(`"${key}"`), `mods/ui/settings.js missing ${key}`);
  }
  // Verify translation keys exist in en.json
  assert.equal(typeof en.settings.playback.androidSystemPip, "string");
  assert.equal(typeof en.settings.system.tizenScreenWake, "string");
  assert.equal(typeof en.settings.remoteShortcuts.title, "string");
  assert.equal(typeof en.settings.remoteShortcuts.actions.toggleSponsorBlock, "string");
  assert.equal(typeof en.settings.webos.title, "string");
  assert.equal(typeof en.settings.webos.wheelOptions.seek, "string");
  assert.equal(typeof en.shortcuts.sponsorBlockEnabled, "string");
  assert.equal(typeof en.shortcuts.videoDetailsUnavailable, "string");
  assert.equal(typeof en.shortcuts.queueNext, "string");
  // Verify visible row index fix in settings.js
  assert.ok(settingsSrc.includes("rowFor(node, id, arrayKey, parentId, rows.length)"));
});

test("Pass 2: mods/config.js preserves browser enableFixedUI on partial v2 config and falls back from corrupt v2 to legacy", () => {
  const configPolicy = require(path.join(ROOT, "shared/configPolicy.js"));
  const settingsManifest = JSON.parse(read("settings-manifest.json"));
  const configSrc = stripModuleSyntax(read("mods/config.js"));

  function runConfig(initialStorage, isNative) {
    const store = Object.assign({}, initialStorage);
    const windowObj = { localStorage: store };
    const ctx = vm.createContext({
      window: windowObj,
      console: { warn() {}, error() {}, log() {} },
      EventTarget,
      CustomEvent: typeof CustomEvent === "function" ? CustomEvent : class CustomEvent extends Event { constructor(type, opts) { super(type); this.detail = opts && opts.detail; } },
      nativeHost: () => (isNative ? {} : null),
      settingsManifest,
      configPolicy,
    });
    vm.runInContext(
      configSrc + "\nthis.__api = { configRead, configWrite, configSnapshot };",
      ctx,
    );
    return { api: ctx.__api, store };
  }

  // 1. Browser (!nativeHost) with partial v2 config omitting enableFixedUI keeps enableFixedUI === true
  const partial = runConfig(
    {
      "axotube:config:v2": JSON.stringify({
        version: 2,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { enableAdBlock: false },
      }),
    },
    false,
  );
  assert.equal(partial.api.configRead("enableAdBlock"), false);
  assert.equal(partial.api.configRead("enableFixedUI"), true);

  // 2. Corrupt v2 JSON falls back cleanly to manifest defaults (v1 ytaf-configuration dropped)
  const fallback = runConfig(
    {
      "axotube:config:v2": "{corrupt-json",
    },
    true,
  );
  assert.equal(fallback.api.configRead("enableAdBlock"), true);
  assert.equal(fallback.api.configRead("enableSponsorBlock"), true);
});

test("Pass 2: managed features have zero top-level auto-init shims and boot via FeatureRegistry", () => {
  const userScript = read("mods/userScript.js");
  assert.ok(!userScript.includes("registryManaged"), "registryManaged.js shim must be removed");
  assert.ok(userScript.includes("initConfig()"), "userScript.js must explicitly call initConfig()");
  for (const rel of [
    "mods/features/clock.js",
    "mods/features/focusPrefetch.js",
    "mods/features/onePressMode.js",
    "mods/features/pauseOnBlur.js",
    "mods/features/autoSubtitles.js",
    "mods/features/sponsorblock.js",
    "mods/features/returnDislike.js",
    "mods/features/remainingTime.js",
    "mods/features/standaloneDiagnostics.js",
    "mods/features/autoFrameRate.js",
  ]) {
    const src = read(rel);
    assert.ok(!src.includes("__AXOTUBE_REGISTRY_MANAGED__"), rel + " must not contain legacy shim");
  }
});

test("Pass 2: pictureInPicture.js avoids Chrome 38-47 !el.isConnected hazard", () => {
  const src = read("mods/features/pictureInPicture.js");
  assert.ok(!/!\s*\w+\.isConnected\b/.test(src), "Must not use !el.isConnected (undefined on Chrome 38-47)");
  assert.ok(src.includes("ytlrPlayer.isConnected === false"));
});

test("Pass 2: host protocol auth and revision parity across Node, Android Java, and nativeHost.js", () => {
  const serviceSrc = read("service/service.js") + "\n" + read("service/routes/config.js") + "\n" + read("service/routes/auth.js");
  assert.ok(
    serviceSrc.includes('app.use("/axotube/config", requireApiAuth)') || serviceSrc.includes('app.use("/axotube/config", auth.requireApiAuth)'),
    "service/service.js must require auth on /axotube/config",
  );

  const controlJava = read("android/app/src/main/java/org/axotube/tv/ControlServer.java");
  assert.ok(
    controlJava.includes('"/axotube/config".equals(path)) && !loopback && !tokenMatches(req)'),
    "ControlServer.java must require pairing auth on /axotube/config",
  );

  const proxyJava = read("android/app/src/main/java/org/axotube/tv/LocalProxy.java");
  assert.ok(
    proxyJava.includes('"/axotube/diagnostics.json".equals(path)'),
    "LocalProxy.java must serve /axotube/diagnostics.json alias",
  );

  const nativeHostSrc = read("mods/shared/nativeHost.js");
  assert.ok(
    nativeHostSrc.includes("payload.revision = baseRevision"),
    "nativeHost.js writeRemoteConfig must send `revision` field matching service/ControlServer",
  );
  assert.ok(
    !nativeHostSrc.includes("payload.baseRevision"),
    "nativeHost.js must not send mismatched `baseRevision` field",
  );
});

test("Pass 2: Tizen powerAndTuning, Android bridge, webOS magicRemote & lunaBridge clean up injected deps", () => {
  const powerSrc = read("mods/platforms/tizen/powerAndTuning.js");
  assert.ok(powerSrc.includes("boundEmitter.removeEventListener"));
  assert.ok(powerSrc.includes("overlayObserver()"));

  const bridgeSrc = read("mods/platforms/android/bridge.js");
  assert.ok(bridgeSrc.includes("boundEmitter.removeEventListener"));
  assert.ok(bridgeSrc.includes("boundRegHooks"));

  const magicSrc = read("mods/platforms/webos/magicRemote.js");
  assert.ok(magicSrc.includes("boundClearTimer"));
  const ytSelSrc = read("mods/shared/ytSelectors.js");
  assert.ok(magicSrc.includes("hasOpenOverlayInDom"));
  assert.ok(ytSelSrc.includes("ytlr-modal-overlay-renderer"));
  assert.ok(ytSelSrc.includes("ytlr-engagement-panel-section-list-renderer"));

  const lunaSrc = read("mods/platforms/webos/lunaBridge.js");
  assert.ok(lunaSrc.includes("boundRegHooks"));

  const mainJava = read("android/app/src/main/java/org/axotube/tv/MainActivity.java");
  assert.ok(mainJava.includes("Float.isNaN(fps) || Float.isInfinite(fps)"));
  assert.ok(mainJava.includes("if (!destroyed) {"));
  assert.ok(mainJava.includes("if (infos != null)"));
  assert.ok(mainJava.includes("if (types != null)"));
  assert.ok(mainJava.includes("safeAction"));
});
