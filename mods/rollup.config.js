import { string } from "rollup-plugin-string";
import terser from "@rollup/plugin-terser";
import getBabelOutputPlugin from "@rollup/plugin-babel";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import json from "@rollup/plugin-json";
import replace from "@rollup/plugin-replace";
import { readFileSync, copyFileSync, linkSync, unlinkSync, mkdirSync } from "fs";
import path from "path";

// Read the version from the root package.json so it's baked into the bundle
// at build time (shown in the welcome toast). mods/package.json has its own
// version, so we explicitly read the project root one. The build runs from
// the mods/ directory, so the root package.json is one level up.
const rootPackage = JSON.parse(readFileSync(`${process.cwd()}/../package.json`, "utf8"));
const AXOTUBE_VERSION = String(rootPackage.version);

const VALID_PLATFORMS = ["all", "tizen", "android", "webos"];
const rawPlatform = String(process.env.AXOTUBE_PLATFORM || "all").toLowerCase().trim();
if (VALID_PLATFORMS.indexOf(rawPlatform) === -1) {
  throw new Error(
    `Invalid AXOTUBE_PLATFORM="${rawPlatform}". Expected one of: ${VALID_PLATFORMS.join(", ")}`,
  );
}
const AXOTUBE_PLATFORM = rawPlatform;
const OUT_DIR = process.env.AXOTUBE_OUT_DIR
  ? path.resolve(process.cwd(), process.env.AXOTUBE_OUT_DIR)
  : AXOTUBE_PLATFORM === "all"
    ? path.resolve(process.cwd(), "../dist")
    : path.resolve(process.cwd(), `../dist/platforms/${AXOTUBE_PLATFORM}`);

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(path.join(OUT_DIR, "chunks"), { recursive: true });

// Compile-time platform tree-shaking plugin: when targeting a single platform
// ("tizen", "android", or "webos"), replace imports of the other two platform
// entrypoints with an empty virtual module so Rollup completely drops them
// (including all of their transitive dependencies like Luna, MagicRemote,
// Tizen powerAndTuning, AndroidBridge/MediaSession, etc.).
function platformTreeShakePlugin(targetPlatform) {
  const excluded = [];
  if (targetPlatform !== "all") {
    if (targetPlatform !== "tizen") excluded.push("tizen");
    if (targetPlatform !== "webos") excluded.push("webos");
    if (targetPlatform !== "android") excluded.push("android");
  }
  const VIRTUAL_EMPTY = "\0axotube-pruned-platform";
  return {
    name: "axotube-platform-tree-shake",
    resolveId(source, importer) {
      if (!excluded.length || !importer) return null;
      const normalizedImporter = importer.replace(/\\/g, "/");
      if (!normalizedImporter.endsWith("/platforms/index.js")) return null;
      for (let i = 0; i < excluded.length; i++) {
        const plat = excluded[i];
        if (source === `./${plat}/index.js` || source === `./${plat}`) {
          return VIRTUAL_EMPTY;
        }
      }
      return null;
    },
    load(id) {
      if (id === VIRTUAL_EMPTY) {
        return "export default null;\n";
      }
      return null;
    },
  };
}

// Runtime-bridge alias plugin used ONLY for on-demand chunk builds.
// Redirects shared core module imports to tiny ES5 proxies reading from
// window.__AXOTUBE_RUNTIME__ (populated at boot by the main bundle) so chunks
// never re-bundle config, translations, ytUI, keyDispatcher, platforms, etc.
function runtimeBridgePlugin(chunkName) {
  const BRIDGE_MODULES = {
    "/mods/config.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function configRead(){var r=rt();return typeof r.configRead==="function"?r.configRead.apply(null,arguments):undefined;}',
      'export function configWrite(){var r=rt();return typeof r.configWrite==="function"?r.configWrite.apply(null,arguments):undefined;}',
      'export var configChangeEmitter=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__&&window.__AXOTUBE_RUNTIME__.configChangeEmitter)||{addEventListener:function(){},removeEventListener:function(){},dispatchEvent:function(){}};',
    ].join("\n"),
    "/mods/translations/t.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function t(){var r=rt();return typeof r.t==="function"?r.t.apply(null,arguments):arguments[0];}',
    ].join("\n"),
    "/mods/ui/ytUI.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function showToast(){var r=rt();return typeof r.showToast==="function"?r.showToast.apply(null,arguments):undefined;}',
      'export function showModal(){var r=rt();return typeof r.showModal==="function"?r.showModal.apply(null,arguments):undefined;}',
      'export function buttonItem(){var r=rt();return typeof r.buttonItem==="function"?r.buttonItem.apply(null,arguments):null;}',
      'export function overlayPanelItemListRenderer(){var r=rt();return typeof r.overlayPanelItemListRenderer==="function"?r.overlayPanelItemListRenderer.apply(null,arguments):null;}',
      'export function overlayMessageRenderer(){var r=rt();return typeof r.overlayMessageRenderer==="function"?r.overlayMessageRenderer.apply(null,arguments):null;}',
      'export function OverlayPanelHeaderRenderer(){var r=rt();return typeof r.OverlayPanelHeaderRenderer==="function"?r.OverlayPanelHeaderRenderer.apply(null,arguments):null;}',
      'export function QrCodeRenderer(){var r=rt();return typeof r.QrCodeRenderer==="function"?r.QrCodeRenderer.apply(null,arguments):null;}',
    ].join("\n"),
    "/mods/shared/keyDispatcher.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function registerKeyHandler(){var r=rt();return typeof r.registerKeyHandler==="function"?r.registerKeyHandler.apply(null,arguments):function(){};}',
      'export var KEY_PRIORITIES=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__&&window.__AXOTUBE_RUNTIME__.KEY_PRIORITIES)||{MODAL:10,AUDIO_MODE:20,OVERLAY_UI:30,SHORTCUTS:40};',
    ].join("\n"),
    "/mods/shared/ytSelectors.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export var YT_SELECTORS=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__&&(window.__AXOTUBE_RUNTIME__.YT_SELECTORS||(window.__AXOTUBE_RUNTIME__.ytSelectors&&window.__AXOTUBE_RUNTIME__.ytSelectors.YT_SELECTORS)))||{};',
      'export function isTextInputActive(){var r=rt();var fn=r.isTextInputActive||(r.ytSelectors&&r.ytSelectors.isTextInputActive);return typeof fn==="function"?fn.apply(null,arguments):false;}',
      'export function isWatchPageActive(){var r=rt();var fn=r.isWatchPageActive||(r.ytSelectors&&r.ytSelectors.isWatchPageActive);return typeof fn==="function"?fn.apply(null,arguments):false;}',
      'export function hasOpenOverlayInDom(){var r=rt();var fn=r.hasOpenOverlayInDom||(r.ytSelectors&&r.ytSelectors.hasOpenOverlayInDom);return typeof fn==="function"?fn.apply(null,arguments):false;}',
      'export function isElementClosingOrHidden(){var r=rt();var fn=r.isElementClosingOrHidden||(r.ytSelectors&&r.ytSelectors.isElementClosingOrHidden);return typeof fn==="function"?fn.apply(null,arguments):false;}',
      'export function queryOne(){var r=rt();var fn=r.queryOne||(r.ytSelectors&&r.ytSelectors.queryOne);return typeof fn==="function"?fn.apply(null,arguments):null;}',
      'export function queryAll(){var r=rt();var fn=r.queryAll||(r.ytSelectors&&r.ytSelectors.queryAll);return typeof fn==="function"?fn.apply(null,arguments):[];}',
    ].join("\n"),
    "/mods/platforms/index.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function getPlatformCapabilities(){var r=rt();return typeof r.getPlatformCapabilities==="function"?r.getPlatformCapabilities.apply(null,arguments):{};}',
      'export function getActivePlatformId(){var r=rt();return typeof r.getActivePlatformId==="function"?r.getActivePlatformId.apply(null,arguments):"browser";}',
    ].join("\n"),
    "/mods/shared/webos.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function isWebOS(){var r=rt();return typeof r.isWebOS==="function"?r.isWebOS.apply(null,arguments):false;}',
    ].join("\n"),
    "/mods/shared/playerLifecycle.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export var PlayerController=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__&&window.__AXOTUBE_RUNTIME__.PlayerController)||null;',
      'export function getCurrentPlayer(){var r=rt();return typeof r.getCurrentPlayer==="function"?r.getCurrentPlayer.apply(null,arguments):null;}',
      'export function getCurrentVideo(){var r=rt();return typeof r.getCurrentVideo==="function"?r.getCurrentVideo.apply(null,arguments):null;}',
      'export function getCurrentVideoId(){var r=rt();return typeof r.getCurrentVideoId==="function"?r.getCurrentVideoId.apply(null,arguments):null;}',
      'export function getPlayerVideoId(){var r=rt();return typeof r.getPlayerVideoId==="function"?r.getPlayerVideoId.apply(null,arguments):"";}',
      'export function watchPlayer(){var r=rt();return typeof r.watchPlayer==="function"?r.watchPlayer.apply(null,arguments):function(){};}',
      'export function watchVideo(){var r=rt();return typeof r.watchVideo==="function"?r.watchVideo.apply(null,arguments):function(){};}',
      'export function watchVideoId(){var r=rt();return typeof r.watchVideoId==="function"?r.watchVideoId.apply(null,arguments):function(){};}',
      'export function onWatchEnter(){var r=rt();return typeof r.onWatchEnter==="function"?r.onWatchEnter.apply(null,arguments):function(){};}',
      'export function onWatchLeave(){var r=rt();return typeof r.onWatchLeave==="function"?r.onWatchLeave.apply(null,arguments):function(){};}',
      'export function onVideoChange(){var r=rt();return typeof r.onVideoChange==="function"?r.onVideoChange.apply(null,arguments):function(){};}',
    ].join("\n"),
    "/mods/shared/responsePipeline.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function registerResponseHook(){var r=rt();return typeof r.registerResponseHook==="function"?r.registerResponseHook.apply(null,arguments):function(){};}',
      'export function registerNodeVisitor(){var r=rt();return typeof r.registerNodeVisitor==="function"?r.registerNodeVisitor.apply(null,arguments):function(){};}',
    ].join("\n"),
    "/mods/shared/fetch.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function fetchWithTimeout(){var r=rt();return typeof r.fetchWithTimeout==="function"?r.fetchWithTimeout.apply(null,arguments):Promise.reject(new Error("fetchWithTimeout unavailable"));}',
    ].join("\n"),
    "/mods/shared/getJSON.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function getJSON(){var r=rt();return typeof r.getJSON==="function"?r.getJSON.apply(null,arguments):{promise:Promise.resolve(null),abort:function(){}};}',
    ].join("\n"),
    "/mods/shared/apiClient.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function requestJsonWithRetry(){var r=rt();return typeof r.requestJsonWithRetry==="function"?r.requestJsonWithRetry.apply(null,arguments):{promise:Promise.resolve(null),abort:function(){}};}',
    ].join("\n"),
    "/mods/shared/boundedCache.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function createBoundedCache(){var r=rt();if(typeof r.createBoundedCache==="function")return r.createBoundedCache.apply(null,arguments);var m={};return{get:function(k){return m[k];},set:function(k,v){m[k]=v;},delete:function(k){delete m[k];},clear:function(){m={};}};}',
    ].join("\n"),
    "/mods/shared/nativeCommand.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function dispatchNativeCommand(){var r=rt();return typeof r.dispatchNativeCommand==="function"?r.dispatchNativeCommand.apply(null,arguments):false;}',
      'export function tryDispatchNativeCommand(){var r=rt();return typeof r.tryDispatchNativeCommand==="function"?r.tryDispatchNativeCommand.apply(null,arguments):{dispatched:false};}',
    ].join("\n"),
    "/mods/shared/nativeHost.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function nativeHost(){var r=rt();return typeof r.nativeHost==="function"?r.nativeHost.apply(null,arguments):null;}',
    ].join("\n"),
    "/mods/shared/clientSettings.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function writeClientSetting(){var r=rt();return typeof r.writeClientSetting==="function"?r.writeClientSetting.apply(null,arguments):false;}',
    ].join("\n"),
    "/mods/shared/pairingInfo.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function getPairingInfo(){var r=rt();return typeof r.getPairingInfo==="function"?r.getPairingInfo.apply(null,arguments):null;}',
      'export function setPairingInfo(){var r=rt();return typeof r.setPairingInfo==="function"?r.setPairingInfo.apply(null,arguments):undefined;}',
    ].join("\n"),
    "/mods/shared/clockFormat.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function formatClock(){var r=rt();return typeof r.formatClock==="function"?r.formatClock.apply(null,arguments):"";}',
    ].join("\n"),
    "/mods/shared/diagTelemetry.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function reportNonFatal(){var r=rt();return typeof r.reportNonFatal==="function"?r.reportNonFatal.apply(null,arguments):undefined;}',
    ].join("\n"),
    "/mods/ui/bootLoader.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function isSafeModeActive(){var r=rt();return typeof r.isSafeModeActive==="function"?r.isSafeModeActive.apply(null,arguments):false;}',
    ].join("\n"),
    "/mods/version.js": [
      'var v=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__&&window.__AXOTUBE_RUNTIME__.version)||"__AXOTUBE_VERSION__";',
      'export default v;',
    ].join("\n"),
    "/mods/features/deArrow.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function deArrowTitleFor(){var r=rt();return typeof r.deArrowTitleFor==="function"?r.deArrowTitleFor.apply(null,arguments):null;}',
      'export function getDeArrowData(){var r=rt();return typeof r.getDeArrowData==="function"?r.getDeArrowData.apply(null,arguments):null;}',
      'export function getOriginalTile(){var r=rt();return typeof r.getOriginalTile==="function"?r.getOriginalTile.apply(null,arguments):null;}',
    ].join("\n"),
  };

  if (chunkName !== "watch") {
    BRIDGE_MODULES["/mods/features/returnDislike.js"] = [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function formatDislikeCount(){var r=rt();return typeof r.formatDislikeCount==="function"?r.formatDislikeCount.apply(null,arguments):String(arguments[0]||0);}',
      'export function getCachedVoteData(){var r=rt();return typeof r.getCachedVoteData==="function"?r.getCachedVoteData.apply(null,arguments):undefined;}',
      'export function fetchVoteData(){var r=rt();return typeof r.fetchVoteData==="function"?r.fetchVoteData.apply(null,arguments):Promise.resolve(null);}',
    ].join("\n");
    BRIDGE_MODULES["/mods/features/sponsorblock.js"] = [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function getCachedSponsorBlockSegments(){var r=rt();return typeof r.getCachedSponsorBlockSegments==="function"?r.getCachedSponsorBlockSegments.apply(null,arguments):null;}',
      'export function fetchSponsorBlockSegments(){var r=rt();return typeof r.fetchSponsorBlockSegments==="function"?r.fetchSponsorBlockSegments.apply(null,arguments):Promise.resolve([]);}',
    ].join("\n");
  }

  if (chunkName === "settings") {
    BRIDGE_MODULES["/mods/features/sleepTimer.js"] = [
      'export function getSleepTimerLabel(translate){',
      '  var c=typeof window!=="undefined"&&window.__AXOTUBE_CHUNKS__&&window.__AXOTUBE_CHUNKS__["audio-mode"];',
      '  if(c&&typeof c.getSleepTimerLabel==="function")return c.getSleepTimerLabel(translate);',
      '  if(typeof translate==="function"){try{var v=translate("sleepTimer.off");if(typeof v==="string"&&v&&v!=="sleepTimer.off")return v;}catch(e){}}',
      '  return "Off";',
      '}',
    ].join("\n");
  }

  const PREFIX = "\0axotube-bridge:";
  return {
    name: "axotube-runtime-bridge",
    resolveId(source, importer) {
      if (!importer || !source || source.charAt(0) !== ".") return null;
      const resolved = path.resolve(path.dirname(importer), source).replace(/\\/g, "/");
      const keys = Object.keys(BRIDGE_MODULES);
      for (let i = 0; i < keys.length; i++) {
        if (resolved.endsWith(keys[i])) {
          return PREFIX + keys[i];
        }
      }
      return null;
    },
    load(id) {
      if (id.indexOf(PREFIX) === 0) {
        const key = id.slice(PREFIX.length);
        return BRIDGE_MODULES[key] || null;
      }
      return null;
    },
  };
}

const makePreReplacePlugin = () =>
  replace({
    preventAssignment: true,
    values: {
      __AXOTUBE_PLATFORM__: JSON.stringify(AXOTUBE_PLATFORM),
    },
  });

const makeBasePlugins = (prePlugins = []) => [
  ...prePlugins,
  platformTreeShakePlugin(AXOTUBE_PLATFORM),
  makePreReplacePlugin(),
  json(),
  string({
    include: "**/*.css",
  }),
  nodeResolve({
    browser: true,
    preferBuiltins: false,
  }),
  commonjs({
    // Include node_modules, browser mods, and the cross-runtime config policy.
    include: [/node_modules/, /mods/, /shared\/configPolicy\.js$/],
    transformMixedEsModules: true,
  }),
];

const makePostReplacePlugin = () =>
  replace({
    preventAssignment: true,
    "\uFFFF": "\\ufffd",
    __AXOTUBE_VERSION__: AXOTUBE_VERSION,
  });

const makeLegacyPlugins = (extraPlugins = [], prePlugins = []) => [
  ...makeBasePlugins(prePlugins),
  getBabelOutputPlugin({
    babelHelpers: "bundled",
    presets: [
      [
        "@babel/preset-env",
        {
          // Target Tizen 4 (N5470) / Chromium 47. forceAllTransforms
          // is required: Chrome 47 already supports arrow functions, so
          // without it Babel left them (and other ES2015 syntax) in the
          // bundle. The ES5 check in tests/es5-output.test.cjs enforces this.
          forceAllTransforms: true,
          targets: {
            browsers: ["Chrome 47"],
          },
          modules: false,
          include: [
            "@babel/plugin-transform-async-to-generator",
            "@babel/plugin-transform-class-properties",
            "@babel/plugin-transform-for-of",
            "@babel/plugin-transform-object-rest-spread",
          ],
        },
      ],
    ],
    plugins: [
      "@babel/plugin-transform-optional-chaining",
      "@babel/plugin-transform-nullish-coalescing-operator",
      "@babel/plugin-transform-logical-assignment-operators",
      "@babel/plugin-transform-numeric-separator",
    ],
  }),
  terser({
    ecma: 5, // Output ES5 for maximum Tizen 4 compatibility
    mangle: {
      reserved: ["h5vcc", "_yttv", "localStorage"],
    },
    compress: {
      passes: 2,
    },
  }),
  makePostReplacePlugin(),
  ...extraPlugins,
];

const makeModernPlugins = () => [
  ...makeBasePlugins(),
  getBabelOutputPlugin({
    babelHelpers: "bundled",
    presets: [
      [
        "@babel/preset-env",
        {
          // Target ES2020 (Chromium 88+): keep ES2015-ES2020 syntax native,
          // only downlevel ES2022+ features like #private fields so acorn ecmaVersion: 2020 passes.
          targets: {
            browsers: ["Chrome 80"],
          },
          modules: false,
        },
      ],
    ],
    plugins: [
      "@babel/plugin-transform-class-properties",
    ],
  }),
  terser({
    ecma: 2020, // Modern ES2020 output for Chromium 88+
    mangle: {
      reserved: ["h5vcc", "_yttv", "localStorage"],
    },
    compress: {
      passes: 2,
    },
  }),
  makePostReplacePlugin(),
];

function linkLegacyToCompat() {
  return {
    name: "link-legacy-to-compat",
    writeBundle() {
      const src = path.join(OUT_DIR, "userScript.legacy.js");
      const dst = path.join(OUT_DIR, "userScript.js");
      try {
        unlinkSync(dst);
      } catch (e) {}
      try {
        linkSync(src, dst);
      } catch (e) {
        copyFileSync(src, dst);
      }
    },
  };
}

function makeChunkConfig(chunkName, inputFile) {
  return {
    input: inputFile,
    output: {
      file: path.join(OUT_DIR, "chunks", `${chunkName}.js`),
      format: "iife",
    },
    plugins: makeLegacyPlugins([], [runtimeBridgePlugin(chunkName)]),
  };
}

// Dual-target bundles + strict-ES5 on-demand chunks:
//   - userScript.legacy.js (ES5 + polyfills, Chromium 38-87)
//   - userScript.js        (byte-identical copy of legacy for backward compatibility)
//   - userScript.modern.js (ES2020, zero legacy polyfills, Chromium 88+)
//   - early.js             (ES5, injected at the start of <head>)
//   - chunks/{settings,subtitles,modals,audio-mode}.js (strict ES5, shared by legacy & modern)
export default [
  {
    input: "entry.legacy.js",
    output: { file: path.join(OUT_DIR, "userScript.legacy.js"), format: "iife" },
    plugins: makeLegacyPlugins([linkLegacyToCompat()]),
  },
  {
    input: "entry.modern.js",
    output: { file: path.join(OUT_DIR, "userScript.modern.js"), format: "iife" },
    plugins: makeModernPlugins(),
  },
  {
    input: "early.js",
    output: {
      file:
        AXOTUBE_PLATFORM === "all" && !process.env.AXOTUBE_OUT_DIR
          ? "../dist/early.js"
          : path.join(OUT_DIR, "early.js"),
      format: "iife",
    },
    plugins: makeLegacyPlugins(),
  },
  makeChunkConfig("settings", "chunks/settings.entry.js"),
  makeChunkConfig("subtitles", "chunks/subtitles.entry.js"),
  makeChunkConfig("modals", "chunks/modals.entry.js"),
  makeChunkConfig("audio-mode", "chunks/audioMode.entry.js"),
  makeChunkConfig("watch", "chunks/watch.entry.js"),
  makeChunkConfig("no-translation", "chunks/noTranslation.entry.js"),
];
