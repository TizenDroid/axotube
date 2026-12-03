// Samsung Smart Hub Preview Suggestions & Tile Deep-Link coordinator (Tizen-only).
// Delegates tile extraction/payload building to ./smartHubExtractor.js and
// Tizen native bridge publishing/appcontrol to ./smartHubBridge.js.
// Strictly ES5 / Chromium 38-47 safe.
import {
  MAX_PREVIEW_TILES,
  extractPlaylistSuggestion,
  extractVideoSuggestion,
  isSubscriptionsOrLibraryResponse,
  buildSmartHubPreviewPayload,
  parseActionData,
} from "./smartHubExtractor.js";
import {
  PREVIEW_THROTTLE_MS,
  resolveDeps,
  setSmartHubActiveDeps,
  resetSmartHubPublishState,
  publishSmartHubPreviewWithState,
  navigateToVideo,
  handleSmartHubAppControl,
} from "./smartHubBridge.js";

import { scheduleTimeout } from "../../shared/scheduler.js";
export {
  MAX_PREVIEW_TILES,
  PREVIEW_THROTTLE_MS,
  extractPlaylistSuggestion,
  extractVideoSuggestion,
  buildSmartHubPreviewPayload,
  parseActionData,
  navigateToVideo,
  handleSmartHubAppControl,
};

var initialized = false;
var activeDeps = null;
var unregisterVisitor = null;
var unsubVideoChange = null;
var boundConfigEmitter = null;
var configListener = null;
var appControlTarget = null;
var appControlHandler = null;
var actionDataListener = null;
var collectedSuggestions = [];
var collectedIds = {};
var collectedSubscriptions = [];
var collectedSubscriptionIds = {};
var publishTimer = null;

export function publishSmartHubPreview(options, depsOverride) {
  return publishSmartHubPreviewWithState(options, depsOverride, {
    suggestions: collectedSuggestions,
    subscriptions: collectedSubscriptions,
  });
}

export function getCollectedSuggestions() {
  return collectedSuggestions.slice();
}

export function getCollectedSubscriptions() {
  return collectedSubscriptions.slice();
}

export function initTizenSmartHubPreview(deps) {
  if (initialized) return false;
  var d = resolveDeps(deps);
  activeDeps = d;
  setSmartHubActiveDeps(d);
  initialized = true;
  collectedSuggestions = [];
  collectedIds = {};
  collectedSubscriptions = [];
  collectedSubscriptionIds = {};
  resetSmartHubPublishState();
  if (publishTimer) {
    if (typeof publishTimer === "function") publishTimer();
    publishTimer = null;
  }

  // 1. Register lightweight single-pass responsePipeline visitor
  if (typeof d.registerNodeVisitor === "function") {
    function schedulePublish() {
      if (collectedSuggestions.length >= MAX_PREVIEW_TILES || collectedSubscriptions.length >= MAX_PREVIEW_TILES) {
        if (typeof publishTimer === "function") { publishTimer(); publishTimer = null; }
        publishSmartHubPreview({}, d);
        return;
      }
      if (publishTimer) return;
      publishTimer = scheduleTimeout(function () {
        publishTimer = null;
        if (!initialized) return;
        publishSmartHubPreview({}, d);
      }, 400);
    }
    unregisterVisitor = d.registerNodeVisitor(
      [
        "tileRenderer",
        "videoRenderer",
        "gridVideoRenderer",
        "lockupViewModel",
        "playlistRenderer",
        "gridPlaylistRenderer",
      ],
      function visitPreviewTile(node, ctx) {
        if (d.configRead("enableTizenSmartHubPreview") === false) return;
        var typeKey = ctx && ctx.key;
        var isSubFeed = isSubscriptionsOrLibraryResponse(ctx);
        var isPlaylistType = typeKey === "playlistRenderer" || typeKey === "gridPlaylistRenderer";

        var playlistItem = extractPlaylistSuggestion(node, typeKey);
        if (playlistItem && (isPlaylistType || isSubFeed || !extractVideoSuggestion(node, typeKey))) {
          if (collectedSubscriptions.length < MAX_PREVIEW_TILES) {
            var pKey = "p:" + playlistItem.playlistId;
            if (!collectedSubscriptionIds[pKey]) {
              collectedSubscriptionIds[pKey] = true;
              collectedSubscriptions.push(playlistItem);
              schedulePublish();
            }
          }
          return;
        }

        var item = extractVideoSuggestion(node, typeKey);
        if (!item) return;

        if (isSubFeed) {
          if (collectedSubscriptions.length >= MAX_PREVIEW_TILES) return;
          var vSubKey = "v:" + item.videoId;
          if (collectedSubscriptionIds[vSubKey]) return;
          collectedSubscriptionIds[vSubKey] = true;
          collectedSubscriptions.push(item);
          schedulePublish();
          return;
        }

        if (collectedSuggestions.length >= MAX_PREVIEW_TILES) return;
        if (collectedIds[item.videoId]) return;
        collectedIds[item.videoId] = true;
        collectedSuggestions.push(item);
        schedulePublish();
      },
      {
        name: "tizenSmartHubPreview",
        priority: 50,
        shouldRun: function (root, meta) {
          if (d.configRead("enableTizenSmartHubPreview") === false) return false;
          var ep = meta && meta.endpoint;
          return ep === "browse" || ep === "continuation" || ep === "unknown";
        },
      }
    );
  }

  // 2. Refresh Continue Watching when active video changes
  if (d.playerController && typeof d.playerController.on === "function") {
    try {
      unsubVideoChange = d.playerController.on("videoChange", function () {
        if (d.configRead("enableTizenSmartHubPreview") === false) return;
        publishSmartHubPreview({}, d);
      });
    } catch (e) {
      unsubVideoChange = null;
    }
  }

  // 3. Handle Smart Hub tile deep links on startup and on appcontrol event
  handleSmartHubAppControl(d);

  var win = d.window;
  if (win && typeof win.addEventListener === "function") {
    appControlTarget = win;
    appControlHandler = function () {
      handleSmartHubAppControl(d);
    };
    win.addEventListener("appcontrol", appControlHandler);
  }

  // 4. Register webapis.preview.setActionDataEventListener if available
  if (
    win &&
    win.webapis &&
    win.webapis.preview &&
    typeof win.webapis.preview.setActionDataEventListener === "function"
  ) {
    actionDataListener = function (rawActionData) {
      var parsed = parseActionData(rawActionData);
      if (parsed && (parsed.videoId || parsed.playlistId)) {
        navigateToVideo(parsed, d);
      }
    };
    try {
      win.webapis.preview.setActionDataEventListener(actionDataListener);
    } catch (e) {}
  }

  // 5. React to config toggle
  if (d.configChangeEmitter && typeof d.configChangeEmitter.addEventListener === "function") {
    boundConfigEmitter = d.configChangeEmitter;
    configListener = function (evt) {
      var detail = evt && evt.detail;
      if (detail && detail.key === "enableTizenSmartHubPreview" && detail.value) {
        publishSmartHubPreview({ force: true }, d);
      }
    };
    boundConfigEmitter.addEventListener("configChange", configListener);
  }

  return true;
}

export function destroyTizenSmartHubPreview() {
  if (!initialized) return false;

  if (publishTimer) {
    if (typeof publishTimer === "function") publishTimer();
    publishTimer = null;
  }

  if (typeof unregisterVisitor === "function") {
    try {
      unregisterVisitor();
    } catch (e) {}
  }
  unregisterVisitor = null;

  if (typeof unsubVideoChange === "function") {
    try {
      unsubVideoChange();
    } catch (e) {}
  }
  unsubVideoChange = null;

  if (appControlTarget && appControlHandler && typeof appControlTarget.removeEventListener === "function") {
    try {
      appControlTarget.removeEventListener("appcontrol", appControlHandler);
    } catch (e) {}
  }
  appControlTarget = null;
  appControlHandler = null;

  var win = activeDeps && activeDeps.window;
  if (actionDataListener && win && win.webapis && win.webapis.preview) {
    try {
      if (typeof win.webapis.preview.unsetActionDataEventListener === "function") {
        win.webapis.preview.unsetActionDataEventListener();
      } else if (typeof win.webapis.preview.setActionDataEventListener === "function") {
        win.webapis.preview.setActionDataEventListener(null);
      }
    } catch (e) {}
  }
  actionDataListener = null;

  if (
    boundConfigEmitter &&
    configListener &&
    typeof boundConfigEmitter.removeEventListener === "function"
  ) {
    try {
      boundConfigEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }
  boundConfigEmitter = null;
  configListener = null;

  collectedSuggestions = [];
  collectedIds = {};
  collectedSubscriptions = [];
  collectedSubscriptionIds = {};
  resetSmartHubPublishState();
  activeDeps = null;
  setSmartHubActiveDeps(null);
  initialized = false;
  return true;
}

