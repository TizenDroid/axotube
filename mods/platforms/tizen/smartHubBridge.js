// Samsung Smart Hub Preview Tizen native bridge (webapis.preview, appcontrol deep-link navigation).
// Strictly ES5 / Chromium 38-47 safe.
import { configRead, configChangeEmitter } from "../../config.js";
import { registerNodeVisitor } from "../../shared/responsePipeline.js";
import { PlayerController, getCurrentPlayer } from "../../shared/playerLifecycle.js";
import { getHostBridge } from "../../shared/nativeHost.js";
import { dispatchNativeCommand } from "../../shared/nativeCommand.js";
import { createDepResolver } from "../../shared/featureDeps.js";
import {
  VIDEO_ID_RE,
  PLAYLIST_ID_RE,
  collectContinueWatching,
  buildSmartHubPreviewPayload,
  parseActionData,
} from "./smartHubExtractor.js";

export var PREVIEW_THROTTLE_MS = 10 * 60 * 1000;

var bridgeActiveDeps = null;
var lastPublishAt = 0;
var lastPublishedSignature = "";

export function setSmartHubActiveDeps(deps) {
  bridgeActiveDeps = deps || null;
}

export function resetSmartHubPublishState() {
  lastPublishAt = 0;
  lastPublishedSignature = "";
}

function getDefaultDeps() {
  return {
    window: typeof window !== "undefined" ? window : null,
    configRead: configRead,
    configChangeEmitter: configChangeEmitter,
    registerNodeVisitor: registerNodeVisitor,
    playerController: typeof PlayerController !== "undefined" ? PlayerController : null,
    getCurrentPlayer: getCurrentPlayer,
    getHostBridge: getHostBridge,
    dispatchCommand: dispatchNativeCommand,
    fetch: typeof fetch === "function" ? fetch : null,
    now: function () { return Date.now(); },
  };
}

var resolveDeps = createDepResolver(getDefaultDeps, function () { return bridgeActiveDeps; });

export function publishSmartHubPreviewWithState(options, depsOverride, stateLists) {
  var opts = options || {};
  var d = resolveDeps(depsOverride);
  if (d.configRead("enableTizenSmartHubPreview") === false) {
    return { published: false, reason: "disabled" };
  }

  var cw = opts.continueWatching !== undefined ? opts.continueWatching : collectContinueWatching(d);
  var subs =
    opts.subscriptionsAndPlaylists !== undefined
      ? opts.subscriptionsAndPlaylists
      : opts.subscriptions !== undefined
        ? opts.subscriptions
        : (stateLists && stateLists.subscriptions) || [];
  var list = opts.suggestions !== undefined ? opts.suggestions : (stateLists && stateLists.suggestions) || [];
  var payload = buildSmartHubPreviewPayload(list, cw, subs);
  if (!payload.sections.length) {
    return { published: false, reason: "empty" };
  }

  var serialized = JSON.stringify(payload);
  var nowTs = d.now();
  if (!opts.force && lastPublishAt > 0 && nowTs - lastPublishAt < PREVIEW_THROTTLE_MS) {
    return { published: false, reason: "throttled", payload: payload };
  }
  if (!opts.force && serialized === lastPublishedSignature && lastPublishAt > 0) {
    return { published: false, reason: "unchanged", payload: payload };
  }

  lastPublishAt = nowTs;
  lastPublishedSignature = serialized;

  var usedWebapis = false;
  var win = d.window;
  if (
    win &&
    win.webapis &&
    win.webapis.preview &&
    typeof win.webapis.preview.setPreviewData === "function"
  ) {
    try {
      win.webapis.preview.setPreviewData(
        serialized,
        function () {},
        function () {}
      );
      usedWebapis = true;
    } catch (e) {}
  }

  var postedControl = false;
  if (typeof d.fetch === "function") {
    var baseUrl = "http://127.0.0.1:8090";
    try {
      var bridge = typeof d.getHostBridge === "function" ? d.getHostBridge() : null;
      if (bridge && typeof bridge.getControlBaseUrl === "function") {
        baseUrl = bridge.getControlBaseUrl() || baseUrl;
      }
    } catch (e) {}
    try {
      var p = d.fetch(baseUrl + "/axotube/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      });
      if (p && typeof p.catch === "function") {
        p.catch(function () {});
      }
      postedControl = true;
    } catch (e) {}
  }

  return {
    published: true,
    usedWebapis: usedWebapis,
    postedControl: postedControl,
    payload: payload,
  };
}

export function navigateToVideo(target, deps) {
  var id = "";
  var pid = "";
  if (typeof target === "string") {
    id = String(target || "").trim();
  } else if (target && typeof target === "object") {
    if (typeof target.videoId === "string") id = target.videoId.trim();
    else if (typeof target.v === "string") id = target.v.trim();
    if (typeof target.playlistId === "string") pid = target.playlistId.trim();
    else if (typeof target.p === "string") pid = target.p.trim();
    else if (typeof target.list === "string") pid = target.list.trim();
  }

  var validVid = VIDEO_ID_RE.test(id) ? id : "";
  var validPid = PLAYLIST_ID_RE.test(pid) ? pid : "";
  if (!validVid && !validPid) return false;

  var d = deps || resolveDeps();
  var dispatched = false;
  if (typeof d.dispatchCommand === "function") {
    try {
      if (validVid) {
        var watchEp = { videoId: validVid };
        if (validPid) watchEp.playlistId = validPid;
        dispatched = !!d.dispatchCommand({ watchEndpoint: watchEp });
      } else {
        dispatched = !!d.dispatchCommand({ watchPlaylistEndpoint: { playlistId: validPid } });
      }
    } catch (e) {}
  }

  var win = d.window;
  if (win && win.location) {
    try {
      if (validVid && validPid) {
        win.location.hash = "#/watch?v=" + encodeURIComponent(validVid) + "&list=" + encodeURIComponent(validPid);
      } else if (validVid) {
        win.location.hash = "#/watch?v=" + encodeURIComponent(validVid);
      } else {
        win.location.hash = "#/watch?list=" + encodeURIComponent(validPid);
      }
    } catch (e) {}
  }

  return dispatched || !!(win && win.location);
}

export function handleSmartHubAppControl(depsOverride) {
  var d = resolveDeps(depsOverride);
  var win = d.window;
  if (
    !win ||
    !win.tizen ||
    !win.tizen.application ||
    typeof win.tizen.application.getCurrentApplication !== "function"
  ) {
    return null;
  }

  try {
    var app = win.tizen.application.getCurrentApplication();
    if (!app || typeof app.getRequestedAppControl !== "function") return null;
    var req = app.getRequestedAppControl();
    var appControl = req && req.appControl;
    var dataList = appControl && Array.isArray(appControl.data) ? appControl.data : null;
    if (!dataList) return null;

    for (var i = 0; i < dataList.length; i++) {
      var entry = dataList[i];
      if (!entry || !entry.key) continue;
      if (String(entry.key).toUpperCase() !== "PAYLOAD") continue;
      var vals = Array.isArray(entry.value) ? entry.value : [entry.value];
      for (var j = 0; j < vals.length; j++) {
        var parsed = parseActionData(vals[j]);
        if (parsed && (parsed.videoId || parsed.playlistId)) {
          navigateToVideo(parsed, d);
          return parsed.videoId || parsed.playlistId;
        }
      }
    }
  } catch (e) {}

  return null;
}

export { resolveDeps };
