import { string } from "rollup-plugin-string";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import json from "@rollup/plugin-json";
import replace from "@rollup/plugin-replace";
import { transform as swcTransform } from "@swc/core";
import { transform as esbuildTransform } from "esbuild";
import { readFileSync, copyFileSync, linkSync, unlinkSync, mkdirSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const MODS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(MODS_DIR, "..");

// Read the version from the root package.json so it's baked into the bundle
// at build time (shown in the welcome toast).
const rootPackage = JSON.parse(readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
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
    ? path.join(ROOT_DIR, "dist")
    : path.join(ROOT_DIR, "dist", "platforms", AXOTUBE_PLATFORM);

const IS_DEV = process.env.AXOTUBE_DEV === "1" || process.env.AXOTUBE_DEV === "true";
const IS_DEBUG =
  IS_DEV || process.env.AXOTUBE_DEBUG === "1" || process.env.AXOTUBE_DEBUG === "true";
const NO_MINIFY =
  IS_DEV || process.env.AXOTUBE_NO_MINIFY === "1" || process.env.AXOTUBE_NO_MINIFY === "true";

function parseSourcemapEnv() {
  const raw = String(process.env.AXOTUBE_SOURCEMAP || "").toLowerCase().trim();
  if (raw === "false" || raw === "0" || raw === "none" || raw === "off") return false;
  if (raw === "inline") return "inline";
  if (raw === "true" || raw === "1" || raw === "external") return true;
  return IS_DEV ? "inline" : false;
}

const SOURCEMAP_MODE = parseSourcemapEnv();

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(path.join(OUT_DIR, "chunks"), { recursive: true });

// Intercepts ../settings-manifest.json for mods/ bundles (leaving
// manifestSettings.generated.js untouched for the lazy settings chunk) and emits
// only the runtime config fields read by mods/config.js and shared/configPolicy.js.
const SETTINGS_MANIFEST_PATH = path.join(ROOT_DIR, "settings-manifest.json").replace(/\\/g, "/");
const SLIM_MANIFEST_FIELDS = ["default", "min", "max", "enum", "migratesFrom"];

function slimSettingsManifestPlugin() {
  return {
    name: "axotube-slim-settings-manifest",
    load(id) {
      if (!id) return null;
      const normalized = id.replace(/\\/g, "/");
      if (normalized !== SETTINGS_MANIFEST_PATH) return null;
      const raw = JSON.parse(readFileSync(SETTINGS_MANIFEST_PATH, "utf8"));
      const slimSettings = {};
      const settings = raw.settings || {};
      const keys = Object.keys(settings);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const src = settings[k];
        const entry = {};
        for (let j = 0; j < SLIM_MANIFEST_FIELDS.length; j++) {
          const field = SLIM_MANIFEST_FIELDS[j];
          if (src && src[field] !== undefined) {
            entry[field] = src[field];
          }
        }
        slimSettings[k] = entry;
      }
      const slim = {
        schemaVersion: raw.schemaVersion,
        storageKey: raw.storageKey,
        settings: slimSettings,
      };
      return JSON.stringify(slim);
    },
  };
}

// Compile-time platform tree-shaking plugin: when targeting a single platform
// ("tizen", "android", or "webos"), replace imports of the other two platform
// entrypoints with an empty virtual module so Rollup completely drops them.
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
    "/mods/core/runtimeState.js": [
      'function rs(){var r=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};return r.runtimeState||{};}',
      'export function getStateObject(){var s=rs();return typeof s.getStateObject==="function"?s.getStateObject():{};}',
      'export function getRuntimeState(k){var s=rs();return typeof s.getRuntimeState==="function"?s.getRuntimeState(k):undefined;}',
      'export function setRuntimeState(k,v){var s=rs();return typeof s.setRuntimeState==="function"?s.setRuntimeState(k,v):v;}',
      'export function resetRuntimeState(){var s=rs();return typeof s.resetRuntimeState==="function"?s.resetRuntimeState():{};}',
      'export function isPipPlaying(){var s=rs();return typeof s.isPipPlaying==="function"?s.isPipPlaying():false;}',
      'export function setPipPlaying(v){var s=rs();return typeof s.setPipPlaying==="function"?s.setPipPlaying(v):!!v;}',
      'export function isAndroidSystemPipActive(){var s=rs();return typeof s.isAndroidSystemPipActive==="function"?s.isAndroidSystemPipActive():false;}',
      'export function setAndroidSystemPipActive(v){var s=rs();return typeof s.setAndroidSystemPipActive==="function"?s.setAndroidSystemPipActive(v):!!v;}',
      'export function getQueuedVideos(){var s=rs();return typeof s.getQueuedVideos==="function"?s.getQueuedVideos():{videos:[],lastVideoId:null,currentIndex:-1};}',
      'export function setQueuedVideos(q){var s=rs();return typeof s.setQueuedVideos==="function"?s.setQueuedVideos(q):q;}',
      'export function getSponsorBlock(){var s=rs();return typeof s.getSponsorBlock==="function"?s.getSponsorBlock():null;}',
      'export function setSponsorBlock(h){var s=rs();return typeof s.setSponsorBlock==="function"?s.setSponsorBlock(h):h;}',
      'export function getPreferredVideoQualityHandler(){var s=rs();return typeof s.getPreferredVideoQualityHandler==="function"?s.getPreferredVideoQualityHandler():null;}',
      'export function setPreferredVideoQualityHandler(h){var s=rs();return typeof s.setPreferredVideoQualityHandler==="function"?s.setPreferredVideoQualityHandler(h):h;}',
      'export function getServiceUrl(w){var s=rs();return typeof s.getServiceUrl==="function"?s.getServiceUrl(w):null;}',
      'export function setServiceUrl(u){var s=rs();return typeof s.setServiceUrl==="function"?s.setServiceUrl(u):u;}',
      'export function getProxyUrl(w){var s=rs();return typeof s.getProxyUrl==="function"?s.getProxyUrl(w):null;}',
      'export function setProxyUrl(u){var s=rs();return typeof s.setProxyUrl==="function"?s.setProxyUrl(u):u;}',
      'export function getUserAgentState(){var s=rs();return typeof s.getUserAgentState==="function"?s.getUserAgentState():null;}',
      'export function setUserAgentState(v){var s=rs();return typeof s.setUserAgentState==="function"?s.setUserAgentState(v):v;}',
      'export function getDiagErrors(){var s=rs();return typeof s.getDiagErrors==="function"?s.getDiagErrors():[];}',
      'export function setDiagErrors(v){var s=rs();return typeof s.setDiagErrors==="function"?s.setDiagErrors(v):v;}',
      'export function getApiStats(){var s=rs();return typeof s.getApiStats==="function"?s.getApiStats():{};}',
      'export function setApiStats(v){var s=rs();return typeof s.setApiStats==="function"?s.setApiStats(v):v;}',
      'export function getAdblockStats(){var s=rs();return typeof s.getAdblockStats==="function"?s.getAdblockStats():{};}',
      'export function setAdblockStats(v){var s=rs();return typeof s.setAdblockStats==="function"?s.setAdblockStats(v):v;}',
      'export function isAdblockDebug(w){var s=rs();return typeof s.isAdblockDebug==="function"?s.isAdblockDebug(w):false;}',
      'export function setAdblockDebug(v){var s=rs();return typeof s.setAdblockDebug==="function"?s.setAdblockDebug(v):!!v;}',
      'export function getBootMetrics(){var s=rs();return typeof s.getBootMetrics==="function"?s.getBootMetrics():[];}',
      'export function setBootMetrics(v){var s=rs();return typeof s.setBootMetrics==="function"?s.setBootMetrics(v):v;}',
      'export function getSafeMode(w){var s=rs();return typeof s.getSafeMode==="function"?s.getSafeMode(w):false;}',
      'export function setSafeMode(v){var s=rs();return typeof s.setSafeMode==="function"?s.setSafeMode(v):!!v;}',
      'export function getReleaseBootLoader(){var s=rs();return typeof s.getReleaseBootLoader==="function"?s.getReleaseBootLoader():null;}',
      'export function setReleaseBootLoader(f){var s=rs();return typeof s.setReleaseBootLoader==="function"?s.setReleaseBootLoader(f):f;}',
      'export function getCycleWebosAudioOutput(){var s=rs();return typeof s.getCycleWebosAudioOutput==="function"?s.getCycleWebosAudioOutput():null;}',
      'export function setCycleWebosAudioOutput(f){var s=rs();return typeof s.setCycleWebosAudioOutput==="function"?s.setCycleWebosAudioOutput(f):f;}',
      'export function getDiagnosticsSummaryFn(){var s=rs();return typeof s.getDiagnosticsSummaryFn==="function"?s.getDiagnosticsSummaryFn():null;}',
      'export function setDiagnosticsSummaryFn(f){var s=rs();return typeof s.setDiagnosticsSummaryFn==="function"?s.setDiagnosticsSummaryFn(f):f;}',
      'export function getPipelineMetricsState(){var s=rs();return typeof s.getPipelineMetricsState==="function"?s.getPipelineMetricsState():null;}',
      'export function setPipelineMetricsState(v){var s=rs();return typeof s.setPipelineMetricsState==="function"?s.setPipelineMetricsState(v):v;}',
      'export function getSelectorHealthState(){var s=rs();return typeof s.getSelectorHealthState==="function"?s.getSelectorHealthState():null;}',
      'export function setSelectorHealthState(v){var s=rs();return typeof s.setSelectorHealthState==="function"?s.setSelectorHealthState(v):v;}',
      'export function getBootWatchdog(){var s=rs();return typeof s.getBootWatchdog==="function"?s.getBootWatchdog():null;}',
      'export function setBootWatchdog(v){var s=rs();return typeof s.setBootWatchdog==="function"?s.setBootWatchdog(v):v;}',
      'export function exposeDebugHandle(w){var s=rs();return typeof s.exposeDebugHandle==="function"?s.exposeDebugHandle(w):null;}',
    ].join("\n"),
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
      'export var KEY_PRIORITIES=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__&&window.__AXOTUBE_RUNTIME__.KEY_PRIORITIES)||{MODAL:10,AUDIO_MODE:20,OVERLAY_UI:30,RECOVERY:40,SHORTCUTS:50,PLAYER_WATCH:60};',
      'export function consumeKeyUp(){var r=rt();return typeof r.consumeKeyUp==="function"?r.consumeKeyUp.apply(null,arguments):undefined;}',
      'export function swallowNextKeyUp(){var r=rt();var fn=r.swallowNextKeyUp||r.consumeKeyUp;return typeof fn==="function"?fn.apply(null,arguments):undefined;}',
    ].join("\n"),
    "/mods/shared/ytSelectors.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export var YT_SELECTORS=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__&&(window.__AXOTUBE_RUNTIME__.YT_SELECTORS||(window.__AXOTUBE_RUNTIME__.ytSelectors&&window.__AXOTUBE_RUNTIME__.ytSelectors.YT_SELECTORS)))||{};',
      'export function isTextInputActive(){var r=rt();var fn=r.isTextInputActive||(r.ytSelectors&&r.ytSelectors.isTextInputActive);return typeof fn==="function"?fn.apply(null,arguments):false;}',
      'export function isWatchPageActive(){var r=rt();var fn=r.isWatchPageActive||(r.ytSelectors&&r.ytSelectors.isWatchPageActive);return typeof fn==="function"?fn.apply(null,arguments):false;}',
      'export function isInlinePreviewVideo(){var r=rt();var fn=r.isInlinePreviewVideo||(r.ytSelectors&&r.ytSelectors.isInlinePreviewVideo);return typeof fn==="function"?fn.apply(null,arguments):false;}',
      'export function hasOpenOverlayInDom(){var r=rt();var fn=r.hasOpenOverlayInDom||(r.ytSelectors&&r.ytSelectors.hasOpenOverlayInDom);return typeof fn==="function"?fn.apply(null,arguments):false;}',
      'export function isElementClosingOrHidden(){var r=rt();var fn=r.isElementClosingOrHidden||(r.ytSelectors&&r.ytSelectors.isElementClosingOrHidden);return typeof fn==="function"?fn.apply(null,arguments):false;}',
      'export function queryOne(){var r=rt();var fn=r.queryOne||(r.ytSelectors&&r.ytSelectors.queryOne);return typeof fn==="function"?fn.apply(null,arguments):null;}',
      'export function queryAll(){var r=rt();var fn=r.queryAll||(r.ytSelectors&&r.ytSelectors.queryAll);return typeof fn==="function"?fn.apply(null,arguments):[];}',
      'export function getActiveScopeRoot(){var r=rt();var fn=r.getActiveScopeRoot||(r.ytSelectors&&r.ytSelectors.getActiveScopeRoot);return typeof fn==="function"?fn.apply(null,arguments):null;}',
      'export function getFocusedLeaf(){var r=rt();var fn=r.getFocusedLeaf||(r.ytSelectors&&r.ytSelectors.getFocusedLeaf);return typeof fn==="function"?fn.apply(null,arguments):null;}',
      'export function isPlayerControlsVisible(){var r=rt();var fn=r.isPlayerControlsVisible||(r.ytSelectors&&r.ytSelectors.isPlayerControlsVisible);return typeof fn==="function"?fn.apply(null,arguments):false;}',
      'export function getPageType(){var r=rt();var fn=r.getPageType||(r.ytSelectors&&r.ytSelectors.getPageType);return typeof fn==="function"?fn.apply(null,arguments):"unknown";}',
      'export function findTileTitleElement(){var r=rt();var fn=r.findTileTitleElement||(r.ytSelectors&&r.ytSelectors.findTileTitleElement);return typeof fn==="function"?fn.apply(null,arguments):null;}',
      'export function isVirtualListWrapper(){var r=rt();var fn=r.isVirtualListWrapper||(r.ytSelectors&&r.ytSelectors.isVirtualListWrapper);return typeof fn==="function"?fn.apply(null,arguments):false;}',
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
      'export function seekPlayerVideo(){var r=rt();return typeof r.seekPlayerVideo==="function"?r.seekPlayerVideo.apply(null,arguments):false;}',
      'export function getPlayerCurrentTime(){var r=rt();return typeof r.getPlayerCurrentTime==="function"?r.getPlayerCurrentTime.apply(null,arguments):0;}',
      'export function getPlayerDuration(){var r=rt();return typeof r.getPlayerDuration==="function"?r.getPlayerDuration.apply(null,arguments):0;}',
      'export function isPlayerAdPlaying(){var r=rt();return typeof r.isPlayerAdPlaying==="function"?r.isPlayerAdPlaying.apply(null,arguments):false;}',
      'export function isPlayerErrorState(){var r=rt();return typeof r.isPlayerErrorState==="function"?r.isPlayerErrorState.apply(null,arguments):false;}',
    ].join("\n"),
    "/mods/shared/player/controller.js": [
      'function pc(){var r=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};return r.playerController||{};}',
      'export function getPlayer(){var c=pc();return typeof c.getPlayer==="function"?c.getPlayer.apply(null,arguments):null;}',
      'export function getVideo(){var c=pc();return typeof c.getVideo==="function"?c.getVideo.apply(null,arguments):null;}',
      'export function getVideoId(){var c=pc();return typeof c.getVideoId==="function"?c.getVideoId.apply(null,arguments):"";}',
      'export function getCurrentTime(){var c=pc();return typeof c.getCurrentTime==="function"?c.getCurrentTime.apply(null,arguments):0;}',
      'export function getDuration(){var c=pc();return typeof c.getDuration==="function"?c.getDuration.apply(null,arguments):0;}',
      'export function getPlaybackRate(){var c=pc();return typeof c.getPlaybackRate==="function"?c.getPlaybackRate.apply(null,arguments):1;}',
      'export function getPlayerState(){var c=pc();return typeof c.getPlayerState==="function"?c.getPlayerState.apply(null,arguments):null;}',
      'export function getPlayerStateObject(){var c=pc();return typeof c.getPlayerStateObject==="function"?c.getPlayerStateObject.apply(null,arguments):null;}',
      'export function isAdPlaying(){var c=pc();return typeof c.isAdPlaying==="function"?c.isAdPlaying.apply(null,arguments):false;}',
      'export function isLive(){var c=pc();return typeof c.isLive==="function"?c.isLive.apply(null,arguments):false;}',
      'export function isErrorState(){var c=pc();return typeof c.isErrorState==="function"?c.isErrorState.apply(null,arguments):false;}',
      'export function seekTo(){var c=pc();return typeof c.seekTo==="function"?c.seekTo.apply(null,arguments):false;}',
      'export function seekBy(){var c=pc();return typeof c.seekBy==="function"?c.seekBy.apply(null,arguments):false;}',
      'export function getAvailableQualityData(){var c=pc();return typeof c.getAvailableQualityData==="function"?c.getAvailableQualityData.apply(null,arguments):[];}',
      'export function qualityLevelToLabel(){var c=pc();return typeof c.qualityLevelToLabel==="function"?c.qualityLevelToLabel.apply(null,arguments):null;}',
      'export function getPlaybackQuality(){var c=pc();return typeof c.getPlaybackQuality==="function"?c.getPlaybackQuality.apply(null,arguments):null;}',
      'export function getMaxPlaybackQuality(){var c=pc();return typeof c.getMaxPlaybackQuality==="function"?c.getMaxPlaybackQuality.apply(null,arguments):null;}',
      'export function setQualityRange(){var c=pc();return typeof c.setQualityRange==="function"?c.setQualityRange.apply(null,arguments):false;}',
      'export function isLifaAdPlaying(){var c=pc();return typeof c.isLifaAdPlaying==="function"?c.isLifaAdPlaying.apply(null,arguments):false;}',
      'export function getNumberOfStoryboardLevels(){var c=pc();return typeof c.getNumberOfStoryboardLevels==="function"?c.getNumberOfStoryboardLevels.apply(null,arguments):0;}',
      'export function getStoryboardLevel(){var c=pc();return typeof c.getStoryboardLevel==="function"?c.getStoryboardLevel.apply(null,arguments):null;}',
      'export function getBestStoryboardLevel(){var c=pc();return typeof c.getBestStoryboardLevel==="function"?c.getBestStoryboardLevel.apply(null,arguments):null;}',
      'export function getStoryboardFrameAtTime(){var c=pc();return typeof c.getStoryboardFrameAtTime==="function"?c.getStoryboardFrameAtTime.apply(null,arguments):null;}',
      'export function getAvailableAudioTracks(){var c=pc();return typeof c.getAvailableAudioTracks==="function"?c.getAvailableAudioTracks.apply(null,arguments):[];}',
      'export function getAudioTrack(){var c=pc();return typeof c.getAudioTrack==="function"?c.getAudioTrack.apply(null,arguments):null;}',
      'export function setAudioTrack(){var c=pc();return typeof c.setAudioTrack==="function"?c.setAudioTrack.apply(null,arguments):false;}',
      'export function getVideoContentRect(){var c=pc();return typeof c.getVideoContentRect==="function"?c.getVideoContentRect.apply(null,arguments):null;}',
      'export function getBandwidthEstimate(){var c=pc();return typeof c.getBandwidthEstimate==="function"?c.getBandwidthEstimate.apply(null,arguments):null;}',
      'export function getAccumulatedWatchTime(){var c=pc();return typeof c.getAccumulatedWatchTime==="function"?c.getAccumulatedWatchTime.apply(null,arguments):null;}',
      'export function getSubtitlesUserSettings(){var c=pc();return typeof c.getSubtitlesUserSettings==="function"?c.getSubtitlesUserSettings.apply(null,arguments):null;}',
      'export function updateSubtitlesUserSettings(){var c=pc();return typeof c.updateSubtitlesUserSettings==="function"?c.updateSubtitlesUserSettings.apply(null,arguments):false;}',
    ].join("\n"),
    "/mods/shared/responsePipeline.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export var REMOVE_NODE=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__&&window.__AXOTUBE_RUNTIME__.REMOVE_NODE)||{__axotubeRemoveNode:true};',
      'export function registerResponseHook(){var r=rt();return typeof r.registerResponseHook==="function"?r.registerResponseHook.apply(null,arguments):function(){};}',
      'export function registerNodeVisitor(){var r=rt();return typeof r.registerNodeVisitor==="function"?r.registerNodeVisitor.apply(null,arguments):function(){};}',
      'export function registerResponseVisitor(){var r=rt();return typeof r.registerResponseVisitor==="function"?r.registerResponseVisitor.apply(null,arguments):function(){};}',
      'export function walkJsonTree(){var r=rt();return typeof r.walkJsonTree==="function"?r.walkJsonTree.apply(null,arguments):arguments[0];}',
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
    "/mods/shared/featureDeps.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function createDepResolver(){var r=rt();return typeof r.createDepResolver==="function"?r.createDepResolver.apply(null,arguments):function(d){return d||{};};}',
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
    "/mods/shared/styleManager.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function setStyle(){var r=rt();return typeof r.setStyle==="function"?r.setStyle.apply(null,arguments):false;}',
      'export function removeStyle(){var r=rt();return typeof r.removeStyle==="function"?r.removeStyle.apply(null,arguments):false;}',
      'export function hasStyle(){var r=rt();return typeof r.hasStyle==="function"?r.hasStyle.apply(null,arguments):false;}',
      'export function clearAllStyles(){var r=rt();return typeof r.clearAllStyles==="function"?r.clearAllStyles.apply(null,arguments):0;}',
    ].join("\n"),
    "/mods/shared/domBus.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function subscribeDom(){var r=rt();return typeof r.subscribeDom==="function"?r.subscribeDom.apply(null,arguments):function(){};}',
      'export function subscribeBodyClass(){var r=rt();return typeof r.subscribeBodyClass==="function"?r.subscribeBodyClass.apply(null,arguments):function(){};}',
      'export function subscribeElement(){var r=rt();return typeof r.subscribeElement==="function"?r.subscribeElement.apply(null,arguments):function(){};}',
      'export function observeDirectChildren(){var r=rt();return typeof r.observeDirectChildren==="function"?r.observeDirectChildren.apply(null,arguments):function(){};}',
      'export function resetDomBus(){var r=rt();return typeof r.resetDomBus==="function"?r.resetDomBus.apply(null,arguments):undefined;}',
    ].join("\n"),
    "/mods/shared/scheduler.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function scheduleInterval(){var r=rt();return typeof r.scheduleInterval==="function"?r.scheduleInterval.apply(null,arguments):function(){};}',
      'export function scheduleTimeout(){var r=rt();return typeof r.scheduleTimeout==="function"?r.scheduleTimeout.apply(null,arguments):function(){};}',
      'export function clearAllTimers(){var r=rt();return typeof r.clearAllTimers==="function"?r.clearAllTimers.apply(null,arguments):undefined;}',
      'export function getActiveTimeoutCount(){var r=rt();return typeof r.getActiveTimeoutCount==="function"?r.getActiveTimeoutCount.apply(null,arguments):0;}',
      'export function resetScheduler(){var r=rt();return typeof r.resetScheduler==="function"?r.resetScheduler.apply(null,arguments):undefined;}',
    ].join("\n"),
    "/mods/shared/eventBus.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function subscribeRoute(){var r=rt();return typeof r.subscribeRoute==="function"?r.subscribeRoute.apply(null,arguments):function(){};}',
      'export function subscribeVisibility(){var r=rt();return typeof r.subscribeVisibility==="function"?r.subscribeVisibility.apply(null,arguments):function(){};}',
      'export function subscribeKey(){var r=rt();return typeof r.subscribeKey==="function"?r.subscribeKey.apply(null,arguments):function(){};}',
      'export function getEventBusStats(){var r=rt();return typeof r.getEventBusStats==="function"?r.getEventBusStats.apply(null,arguments):{};}',
      'export function resetEventBus(){var r=rt();return typeof r.resetEventBus==="function"?r.resetEventBus.apply(null,arguments):undefined;}',
      'export var KEY_PRIORITIES=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__&&window.__AXOTUBE_RUNTIME__.KEY_PRIORITIES)||{MODAL:10,AUDIO_MODE:20,OVERLAY_UI:30,RECOVERY:40,SHORTCUTS:50,PLAYER_WATCH:60};',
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
    "/mods/features/preferredVideoQuality.js": [
      'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
      'export function getResolutionClampInfo(){var r=rt();return typeof r.getResolutionClampInfo==="function"?r.getResolutionClampInfo.apply(null,arguments):null;}',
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

// Strict ES5 output compiler + minifier powered by Rust SWC.
// Replaces both @rollup/plugin-babel and @rollup/plugin-terser for Tizen 4 / Chromium 38-47.
function swcEs5Plugin({ minify, sourcemap }) {
  return {
    name: "axotube-swc-es5",
    async renderChunk(code, chunk) {
      const result = await swcTransform(code, {
        filename: chunk.fileName || "bundle.js",
        sourceMaps: Boolean(sourcemap),
        minify: Boolean(minify),
        isModule: false,
        jsc: {
          parser: {
            syntax: "ecmascript",
          },
          target: "es5",
          externalHelpers: false,
          loose: false,
          minify: minify
            ? {
                compress: {
                  ecma: 5,
                  passes: 2,
                },
                mangle: {
                  reserved: ["h5vcc", "_yttv", "localStorage"],
                },
                format: {
                  asciiOnly: false,
                  ecma: 5,
                },
              }
            : undefined,
        },
      });
      return {
        code: result.code,
        map: result.map ? JSON.parse(result.map) : null,
      };
    },
  };
}

// Fast modern ES2020 / dev output compiler + minifier powered by esbuild.
function esbuildModernPlugin({ minify, sourcemap }) {
  return {
    name: "axotube-esbuild-modern",
    async renderChunk(code, chunk) {
      const result = await esbuildTransform(code, {
        sourcefile: chunk.fileName || "bundle.js",
        loader: "js",
        target: "es2020",
        minify: Boolean(minify),
        sourcemap: Boolean(sourcemap),
      });
      return {
        code: result.code,
        map: result.map ? JSON.parse(result.map) : null,
      };
    },
  };
}

const makePreReplacePlugin = () =>
  replace({
    preventAssignment: true,
    values: {
      __AXOTUBE_PLATFORM__: JSON.stringify(AXOTUBE_PLATFORM),
      __AXOTUBE_DEV__: JSON.stringify(IS_DEV),
      __AXOTUBE_DEBUG__: JSON.stringify(IS_DEBUG),
    },
  });

const makeBasePlugins = (prePlugins = []) => [
  ...prePlugins,
  slimSettingsManifestPlugin(),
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
  makePostReplacePlugin(),
  swcEs5Plugin({ minify: !NO_MINIFY, sourcemap: SOURCEMAP_MODE }),
  ...extraPlugins,
];

const makeModernPlugins = () => [
  ...makeBasePlugins(),
  makePostReplacePlugin(),
  esbuildModernPlugin({ minify: !NO_MINIFY, sourcemap: SOURCEMAP_MODE }),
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
    _axotubeTarget: `chunk:${chunkName}`,
    input: path.join(MODS_DIR, inputFile),
    output: {
      file: path.join(OUT_DIR, "chunks", `${chunkName}.js`),
      format: "iife",
      sourcemap: SOURCEMAP_MODE,
    },
    // In --dev mode, use esbuild for instant chunk rebuilds; in production, strict ES5 via SWC.
    plugins: IS_DEV
      ? [
          ...makeBasePlugins([runtimeBridgePlugin(chunkName)]),
          makePostReplacePlugin(),
          esbuildModernPlugin({ minify: false, sourcemap: SOURCEMAP_MODE }),
        ]
      : makeLegacyPlugins([], [runtimeBridgePlugin(chunkName)]),
  };
}

const ALL_CONFIGS = [
  {
    _axotubeTarget: "legacy",
    input: path.join(MODS_DIR, "entry.legacy.js"),
    output: {
      file: path.join(OUT_DIR, "userScript.legacy.js"),
      format: "iife",
      sourcemap: SOURCEMAP_MODE,
    },
    plugins: makeLegacyPlugins([linkLegacyToCompat()]),
  },
  {
    _axotubeTarget: "modern",
    input: path.join(MODS_DIR, "entry.modern.js"),
    output: {
      file: path.join(OUT_DIR, "userScript.modern.js"),
      format: "iife",
      sourcemap: SOURCEMAP_MODE,
    },
    plugins: makeModernPlugins(),
  },
  {
    _axotubeTarget: "early",
    input: path.join(MODS_DIR, "early.js"),
    output: {
      file:
        AXOTUBE_PLATFORM === "all" && !process.env.AXOTUBE_OUT_DIR
          ? path.join(ROOT_DIR, "dist", "early.js")
          : path.join(OUT_DIR, "early.js"),
      format: "iife",
      sourcemap: SOURCEMAP_MODE,
    },
    plugins: IS_DEV
      ? [
          ...makeBasePlugins(),
          makePostReplacePlugin(),
          esbuildModernPlugin({ minify: false, sourcemap: SOURCEMAP_MODE }),
        ]
      : makeLegacyPlugins(),
  },
  makeChunkConfig("settings", "chunks/settings.entry.js"),
  makeChunkConfig("subtitles", "chunks/subtitles.entry.js"),
  makeChunkConfig("modals", "chunks/modals.entry.js"),
  makeChunkConfig("audio-mode", "chunks/audioMode.entry.js"),
  makeChunkConfig("watch", "chunks/watch.entry.js"),
  makeChunkConfig("no-translation", "chunks/noTranslation.entry.js"),
  makeChunkConfig("live-chat", "chunks/liveChat.entry.js"),
  makeChunkConfig("gif-comments", "chunks/gifComments.entry.js"),
];

function filterConfigs(configs) {
  const onlyRaw = String(process.env.AXOTUBE_ONLY || "").trim();
  if (!onlyRaw) return configs;
  const wanted = new Set(
    onlyRaw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  return configs.filter((cfg) => {
    const t = cfg._axotubeTarget;
    if (wanted.has(t)) return true;
    if (t.startsWith("chunk:") && wanted.has("chunks")) return true;
    return false;
  });
}

// Dual-target hybrid bundles + strict-ES5 on-demand chunks:
//   - userScript.legacy.js (SWC strict ES5 + polyfills, Chromium 38-87)
//   - userScript.js        (byte-identical copy of legacy for backward compatibility)
//   - userScript.modern.js (esbuild ES2020, zero legacy polyfills, Chromium 88+)
//   - early.js             (SWC strict ES5 in prod, esbuild in --dev)
//   - chunks/*.js          (SWC strict ES5 in prod, esbuild in --dev)
export default filterConfigs(ALL_CONFIGS);
