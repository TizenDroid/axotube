import { subscribeRoute } from "../shared/eventBus.js";
// Video previews (inline playback on focus) + Tizen 5.0 hover-preview <video> teardown.
import { configRead, cloneJSON } from "../config.js";
import { previewsEnabled } from "../shared/performanceMode.js";
import { isBootHeld } from "../shared/bootState.js";
import { getLockupInlinePlayback } from "../shared/lockupHelper.js";
import { getDeviceBudget } from "../core/deviceBudget.js";
import { getCurrentPlayer } from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { isPipPlaying } from "../core/runtimeState.js";

var MIN_LEAN_PREVIEW_DELAY_MS = 2500;

function getPreviewDelayFloorMs() {
  try {
    var budget = typeof getDeviceBudget === "function" ? getDeviceBudget() : null;
    if (budget && budget.tier === 0) return MIN_LEAN_PREVIEW_DELAY_MS;
  } catch (e) {}
  return 0;
}

// A preview plays muted unless "Preview sound" is on: audio decode runs on every browse page.

// Watch-page suggestions (including the continuation pages loaded while you
// scroll) must not preview: a preview starting over the suggestions takes over
// the video that is still playing.
function onWatchPage(win) {
  var loc = (win && win.location) || (typeof location !== "undefined" ? location : null);
  return /#\/watch/.test((loc && loc.hash) || "");
}

var initialFocusHandled = false;

export function addPreviews(items) {
  if (!Array.isArray(items)) return;
  if (!previewsEnabled()) {
    for (var i = 0; i < items.length; i++) {
      var offItem = items[i];
      if (!offItem || typeof offItem !== "object") continue;

      var lv = offItem.lockupViewModel;
      if (lv && typeof lv === "object") {
        if (lv.itemPlayback && typeof lv.itemPlayback === "object") {
          if (lv.itemPlayback.playbackCommand) {
            if (lv.itemPlayback.playbackCommand.startInlinePlaybackCommand) {
              delete lv.itemPlayback.playbackCommand.startInlinePlaybackCommand;
              if (Object.keys(lv.itemPlayback.playbackCommand).length === 0) {
                delete lv.itemPlayback.playbackCommand;
              }
            } else {
              delete lv.itemPlayback.playbackCommand;
            }
          }
          if (Object.keys(lv.itemPlayback).length === 0) {
            delete lv.itemPlayback;
          }
        }
        continue;
      }

      var tr = offItem.tileRenderer;
      if (!tr) continue;
      if (tr.onFocusCommand && tr.onFocusCommand.startInlinePlaybackCommand) {
        delete tr.onFocusCommand.startInlinePlaybackCommand;
        if (Object.keys(tr.onFocusCommand).length === 0) {
          delete tr.onFocusCommand;
        }
      }
      if (tr.inlinePlaybackEndpoint) {
        delete tr.inlinePlaybackEndpoint;
      }
    }
    return;
  }
  if (onWatchPage()) return;
  // The tile that holds focus when the first screen appears (the first tile of the first batch,
  // while the splash is up) gets no preview. Its 3 s timer would otherwise run during the splash
  // and fire as soon as the splash clears. Every other tile keeps its preview.
  var initialFocusTile = isBootHeld() && !initialFocusHandled;
  var durationMs = configRead("previewLengthSeconds") * 1000; // read once, not per item
  var muted = !configRead("previewSound");
  var delayFloorMs = getPreviewDelayFloorMs();
  for (var j = 0; j < items.length; j++) {
    var item = items[j];
    if (!item || typeof item !== "object") continue;

    if (item.lockupViewModel && typeof item.lockupViewModel === "object") {
      var pbCmd = getLockupInlinePlayback(item.lockupViewModel);
      if (pbCmd) {
        var inlineTarget = pbCmd.startInlinePlaybackCommand || pbCmd;
        inlineTarget.muted = muted;
        if (durationMs > 0) inlineTarget.durationMs = durationMs;
        if (delayFloorMs > 0 && (!inlineTarget.delayMs || inlineTarget.delayMs < delayFloorMs)) {
          inlineTarget.delayMs = delayFloorMs;
        }
      }
      continue;
    }

    if (!item.tileRenderer) continue;
    var watchEndpoint = item.tileRenderer.onSelectCommand && item.tileRenderer.onSelectCommand.watchEndpoint;
    if (!watchEndpoint) continue;
    if (item.tileRenderer.onFocusCommand && item.tileRenderer.onFocusCommand.playbackEndpoint) continue;
    if (item.tileRenderer.onFocusCommand && item.tileRenderer.onFocusCommand.commandExecutorCommand) continue;
    var existingInline =
      item.tileRenderer.onFocusCommand && item.tileRenderer.onFocusCommand.startInlinePlaybackCommand;
    if (existingInline && existingInline.playbackEndpoint) {
      // Preserve YouTube's native inline playback command; only sync muted/duration and floor delay on lean TVs.
      existingInline.muted = muted;
      if (durationMs > 0) existingInline.durationMs = durationMs;
      if (delayFloorMs > 0 && (!existingInline.delayMs || existingInline.delayMs < delayFloorMs)) {
        existingInline.delayMs = delayFloorMs;
      }
      continue;
    }
    if (initialFocusTile) {
      initialFocusTile = false;
      initialFocusHandled = true;
      continue;
    }

    var copiedEndpoint = cloneJSON({ watchEndpoint: watchEndpoint });
    item.tileRenderer.onFocusCommand = {
      startInlinePlaybackCommand: {
        blockAdoption: true,
        caption: false,
        delayMs: 3000,
        durationMs: durationMs,
        muted: muted,
        restartPlaybackBeforeSeconds: 10,
        resumeVideo: true,
        playbackEndpoint: copiedEndpoint,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Tizen 5.0 Hover-Preview <video> Teardown
// On Tizen (especially Tizen 5.0), leaving 4-5 hover-preview <video> elements
// alive exhausts the hardware video decoder pool. Forcibly reclaim preview
// <video> elements on focus blur, tile leave, and route navigation.
// ---------------------------------------------------------------------------

var PREVIEW_TILE_SELECTOR =
  "ytlr-tile-renderer, ytlr-lockup-view-model, ytlr-inline-playback-renderer, [data-video-id], [data-axo-preview]";
var teardownInitialized = false;
var teardownDoc = null;
var teardownWin = null;
var onFocusOutHandler = null;
var onFocusInHandler = null;
var onRouteHandler = null;
var onPreviewKeyDownHandler = null;
var unsubscribeRoute = null;
var unregisterPreviewKeys = null;
var lastFocusedTile = null;
var trackedPreviewVideos = [];
var totalPrevsTornDown = 0;
var PREVIEW_REQ_RE = /\/youtubei\/v1\/player|googlevideo\.com\/videoplayback/i;
var inFlightPreviewControllers = [];
var inFlightPreviewXhrs = [];
var previewNetPatched = false;
var previewNetWin = null;
var origPreviewFetch = null;
var origPreviewXhrOpen = null;
var origPreviewXhrSend = null;

function isPreviewRequestUrl(url) {
  return typeof url === "string" && PREVIEW_REQ_RE.test(url);
}

function isOutsideWatch(w, d) {
  if (typeof isPipPlaying === "function" && isPipPlaying()) return false;
  if (onWatchPage(w)) return false;
  if (typeof isWatchPageActive === "function") {
    try {
      if (isWatchPageActive(w, d)) return false;
    } catch (e) {}
  }
  return true;
}

function removeFromList(list, item) {
  var idx = list.indexOf(item);
  if (idx !== -1) list.splice(idx, 1);
}

function abortInFlightPreviewRequests() {
  var ctrls = inFlightPreviewControllers.slice();
  inFlightPreviewControllers.length = 0;
  var aborted = 0;
  for (var i = 0; i < ctrls.length; i++) {
    try {
      ctrls[i].abort();
      aborted++;
    } catch (e) {}
  }
  var xhrs = inFlightPreviewXhrs.slice();
  inFlightPreviewXhrs.length = 0;
  for (var j = 0; j < xhrs.length; j++) {
    try {
      xhrs[j].abort();
      aborted++;
    } catch (e2) {}
  }
  return aborted;
}

function installPreviewNetworkTracker(w, d) {
  if (previewNetPatched || !w) return;
  previewNetPatched = true;
  previewNetWin = w;
  if (typeof w.fetch === "function" && typeof w.AbortController === "function") {
    origPreviewFetch = w.fetch;
    w.fetch = function (input, init) {
      var url = typeof input === "string" ? input : (input && input.url) || "";
      if (
        !isPreviewRequestUrl(url) ||
        !isOutsideWatch(w, d) ||
        (init && init.signal)
      ) {
        return origPreviewFetch.apply(this, arguments);
      }
      var ctrl = null;
      try {
        ctrl = new w.AbortController();
      } catch (e) {
        return origPreviewFetch.apply(this, arguments);
      }
      inFlightPreviewControllers.push(ctrl);
      var opts = {};
      if (init && typeof init === "object") {
        var keys = Object.keys(init);
        for (var k = 0; k < keys.length; k++) opts[keys[k]] = init[keys[k]];
      }
      opts.signal = ctrl.signal;
      var p;
      try {
        p = origPreviewFetch.call(this, input, opts);
      } catch (err) {
        removeFromList(inFlightPreviewControllers, ctrl);
        throw err;
      }
      if (p && typeof p.then === "function") {
        p.then(
          function () { removeFromList(inFlightPreviewControllers, ctrl); },
          function () { removeFromList(inFlightPreviewControllers, ctrl); }
        );
      } else {
        removeFromList(inFlightPreviewControllers, ctrl);
      }
      return p;
    };
  }
  if (w.XMLHttpRequest && w.XMLHttpRequest.prototype) {
    var proto = w.XMLHttpRequest.prototype;
    if (typeof proto.open === "function" && typeof proto.send === "function") {
      origPreviewXhrOpen = proto.open;
      origPreviewXhrSend = proto.send;
      proto.open = function (method, url) {
        try {
          this.__axoPreviewTrack = isPreviewRequestUrl(String(url || "")) && isOutsideWatch(w, d);
        } catch (e) {
          this.__axoPreviewTrack = false;
        }
        return origPreviewXhrOpen.apply(this, arguments);
      };
      proto.send = function () {
        var self = this;
        if (self.__axoPreviewTrack) {
          inFlightPreviewXhrs.push(self);
          var cleanup = function () {
            removeFromList(inFlightPreviewXhrs, self);
            try { self.removeEventListener("loadend", cleanup); } catch (e) {}
          };
          try { self.addEventListener("loadend", cleanup); } catch (e2) {}
        }
        return origPreviewXhrSend.apply(this, arguments);
      };
    }
  }
}

function uninstallPreviewNetworkTracker() {
  if (!previewNetPatched) return;
  previewNetPatched = false;
  var w = previewNetWin;
  previewNetWin = null;
  if (w) {
    if (origPreviewFetch) {
      try { w.fetch = origPreviewFetch; } catch (e) {}
    }
    if (w.XMLHttpRequest && w.XMLHttpRequest.prototype) {
      if (origPreviewXhrOpen) {
        try { w.XMLHttpRequest.prototype.open = origPreviewXhrOpen; } catch (e2) {}
      }
      if (origPreviewXhrSend) {
        try { w.XMLHttpRequest.prototype.send = origPreviewXhrSend; } catch (e3) {}
      }
    }
  }
  origPreviewFetch = null;
  origPreviewXhrOpen = null;
  origPreviewXhrSend = null;
  inFlightPreviewControllers.length = 0;
  inFlightPreviewXhrs.length = 0;
}

var PREVIEW_FLUSH_KEYS = {
  27: true,    // Escape / Back
  37: true,    // ArrowLeft
  38: true,    // ArrowUp
  39: true,    // ArrowRight
  40: true,    // ArrowDown
  461: true,   // webOS Back
  10009: true, // Tizen Return
};

export function flushActiveInlinePreview(doc, win) {
  if (typeof isPipPlaying === "function" && isPipPlaying()) return false;
  var w = win || teardownWin || (typeof window !== "undefined" ? window : null);
  var d = doc || teardownDoc || (w && w.document) || (typeof document !== "undefined" ? document : null);
  if (onWatchPage(w)) return false;
  if (typeof isWatchPageActive === "function") {
    try {
      if (isWatchPageActive(w, d)) return false;
    } catch (eWatch) {}
  }

  var flushed = false;
  if (abortInFlightPreviewRequests() > 0) {
    flushed = true;
  }
  // Flush YouTube's persistent inline preview player via its API without detaching its <video> node.
  if (typeof getCurrentPlayer === "function") {
    try {
      var player = getCurrentPlayer();
      if (player) {
        var st = typeof player.getPlayerState === "function" ? player.getPlayerState() : null;
        if (st === 1 || st === 3 || st === null) {
          if (typeof player.stopVideo === "function") {
            player.stopVideo();
            flushed = true;
          } else if (typeof player.pauseVideo === "function") {
            player.pauseVideo();
            flushed = true;
          }
        }
      }
    } catch (ePlayer) {}
  }

  if (d) {
    var vids = collectVideos(d);
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      if (!v) continue;
      if (hasMainPlayerAncestor(v)) {
        try {
          if (v.paused === false && typeof v.pause === "function") {
            v.pause();
            flushed = true;
          }
        } catch (ePause) {}
      } else if (teardownPreviewVideo(v, { win: w })) {
        flushed = true;
      }
    }
  }

  if (trackedPreviewVideos.length > 0 && teardownAllPreviewVideos(d, { win: w }) > 0) {
    flushed = true;
  }
  return flushed;
}

export function isTizenPreviewTeardownTarget(win, opts) {
  if (opts && opts.force === true) return true;
  var w = win || (typeof window !== "undefined" ? window : null);
  var ua = "";
  try {
    ua = String((w && w.navigator && w.navigator.userAgent) || "");
  } catch (e) {}
  if (/Tizen|Web0S|webOS|NetCast/i.test(ua)) return true;
  try {
    if (w && typeof w.tizen !== "undefined" && w.tizen) return true;
    if (w && typeof w.webOS !== "undefined" && w.webOS) return true;
    if (w && typeof w.PalmSystem !== "undefined" && w.PalmSystem) return true;
  } catch (e2) {}
  return false;
}

function isInsideElement(ancestor, node) {
  if (!ancestor || !node) return false;
  if (ancestor === node) return true;
  if (typeof ancestor.contains === "function") {
    try {
      return !!ancestor.contains(node);
    } catch (e) {}
  }
  var cur = node;
  var guard = 0;
  while (cur && guard < 40) {
    if (cur === ancestor) return true;
    cur = cur.parentNode || cur.parentElement || null;
    guard++;
  }
  return false;
}

function hasPreviewAncestor(node) {
  var cur = node;
  var guard = 0;
  while (cur && guard < 20) {
    var tag = String(cur.tagName || "").toUpperCase();
    var cls = String(cur.className || "");
    if (
      tag === "YTLR-TILE-RENDERER" ||
      tag === "YTLR-LOCKUP-VIEW-MODEL" ||
      tag === "YTLR-INLINE-PLAYBACK-RENDERER" ||
      tag === "YTLR-THUMBNAIL-DETAILS-RENDERER" ||
      cls.indexOf("inline-preview") !== -1 ||
      cls.indexOf("hover-preview") !== -1 ||
      (typeof cur.getAttribute === "function" && cur.getAttribute("data-axo-preview") !== null)
    ) {
      return true;
    }
    cur = cur.parentNode || cur.parentElement || null;
    guard++;
  }
  return false;
}

function hasMainPlayerAncestor(node) {
  var cur = node;
  var guard = 0;
  while (cur && guard < 25) {
    var id = String(cur.id || "");
    var tag = String(cur.tagName || "").toUpperCase();
    var cls = String(cur.className || "");
    if (
      id === "movie_player" ||
      cls.indexOf("html5-main-video") !== -1 ||
      cls.indexOf("html5-video-player") !== -1 ||
      cls.indexOf("html5-video-container") !== -1 ||
      tag === "YTLR-PLAYER" ||
      tag === "YTLR-WATCH-PAGE" ||
      tag === "YTLR-PLAYER-MICROFORMAT-RENDERER"
    ) {
      return true;
    }
    cur = cur.parentNode || cur.parentElement || null;
    guard++;
  }
  return false;
}

function isMainWatchVideo(video, win) {
  if (!video) return false;
  // Never tear down YouTube TV's persistent main player <video> element on ANY
  // route (including while leaving #/watch or browsing Home): detaching it
  // causes audio-only playback with a black screen on subsequent videos.
  if (hasMainPlayerAncestor(video)) return true;
  // Only allow teardown for <video> nodes explicitly inside a preview container.
  if (!hasPreviewAncestor(video)) return true;
  return false;
}

function findTileRoot(node) {
  if (!node) return null;
  if (typeof node.closest === "function") {
    try {
      var found = node.closest(PREVIEW_TILE_SELECTOR);
      if (found) return found;
    } catch (e) {}
  }
  var cur = node;
  var guard = 0;
  while (cur && guard < 15) {
    var tag = String(cur.tagName || "").toUpperCase();
    if (
      tag === "YTLR-TILE-RENDERER" ||
      tag === "YTLR-LOCKUP-VIEW-MODEL" ||
      tag === "YTLR-INLINE-PLAYBACK-RENDERER" ||
      (typeof cur.getAttribute === "function" &&
        (cur.getAttribute("data-video-id") !== null || cur.getAttribute("data-axo-preview") !== null))
    ) {
      return cur;
    }
    cur = cur.parentNode || cur.parentElement || null;
    guard++;
  }
  return null;
}

function removeTrackedVideo(video) {
  var idx = trackedPreviewVideos.indexOf(video);
  if (idx !== -1) {
    trackedPreviewVideos.splice(idx, 1);
  }
}

export function teardownPreviewVideo(video, opts) {
  if (!video || typeof video !== "object") return false;
  var options = opts || {};
  if (!options.force && isMainWatchVideo(video, options.win || teardownWin)) {
    return false;
  }

  try {
    if (typeof video.pause === "function") video.pause();
  } catch (e) {}

  try {
    if (typeof video.removeAttribute === "function") video.removeAttribute("src");
  } catch (e2) {}

  try {
    if ("srcObject" in video && video.srcObject !== null) {
      video.srcObject = null;
    }
  } catch (e3) {}

  // Clear all <source> child elements so no decoder stream reference lingers.
  var sources = [];
  try {
    if (typeof video.querySelectorAll === "function") {
      var list = video.querySelectorAll("source");
      if (list && list.length) {
        for (var i = 0; i < list.length; i++) sources.push(list[i]);
      }
    } else if (video.childNodes && video.childNodes.length) {
      for (var j = 0; j < video.childNodes.length; j++) {
        var child = video.childNodes[j];
        if (child && String(child.tagName || "").toUpperCase() === "SOURCE") {
          sources.push(child);
        }
      }
    }
  } catch (e4) {}

  for (var k = 0; k < sources.length; k++) {
    var srcEl = sources[k];
    try {
      if (typeof srcEl.removeAttribute === "function") srcEl.removeAttribute("src");
      if (srcEl.parentNode && typeof srcEl.parentNode.removeChild === "function") {
        srcEl.parentNode.removeChild(srcEl);
      } else if (typeof video.removeChild === "function") {
        video.removeChild(srcEl);
      }
    } catch (e5) {}
  }

  try {
    if (typeof video.load === "function") video.load();
  } catch (e6) {}

  if (options.detach !== false) {
    try {
      if (video.parentNode && typeof video.parentNode.removeChild === "function") {
        video.parentNode.removeChild(video);
      }
    } catch (e7) {}
  }

  removeTrackedVideo(video);
  totalPrevsTornDown++;
  return true;
}

function collectVideos(root) {
  var out = [];
  if (!root) return out;
  if (String(root.tagName || "").toUpperCase() === "VIDEO") {
    out.push(root);
  }
  if (typeof root.getElementsByTagName === "function") {
    try {
      var list = root.getElementsByTagName("video");
      if (list && list.length) {
        for (var i = 0; i < list.length; i++) {
          if (out.indexOf(list[i]) === -1) out.push(list[i]);
        }
      }
      return out;
    } catch (e) {}
  }
  if (typeof root.querySelectorAll === "function") {
    try {
      var qList = root.querySelectorAll("video");
      if (qList && qList.length) {
        for (var j = 0; j < qList.length; j++) {
          if (out.indexOf(qList[j]) === -1) out.push(qList[j]);
        }
      }
    } catch (e2) {}
  }
  return out;
}

export function teardownPreviewVideosInNode(root, opts) {
  var options = opts || {};
  var videos = collectVideos(root);
  var count = 0;
  for (var i = 0; i < videos.length; i++) {
    var v = videos[i];
    if (options.excludeRoot && isInsideElement(options.excludeRoot, v)) continue;
    if (teardownPreviewVideo(v, options)) count++;
  }
  return count;
}

export function teardownAllPreviewVideos(doc, opts) {
  var d = doc || teardownDoc || (typeof document !== "undefined" ? document : null);
  var options = opts || {};
  var count = 0;
  var seen = [];

  if (d) {
    var domVideos = collectVideos(d);
    for (var i = 0; i < domVideos.length; i++) {
      var dv = domVideos[i];
      if (options.excludeRoot && isInsideElement(options.excludeRoot, dv)) continue;
      seen.push(dv);
      if (teardownPreviewVideo(dv, options)) count++;
    }
  }

  // Also reclaim any previously tracked preview <video> references.
  var snapshot = trackedPreviewVideos.slice();
  for (var j = 0; j < snapshot.length; j++) {
    var tv = snapshot[j];
    if (seen.indexOf(tv) !== -1) continue;
    if (options.excludeRoot && isInsideElement(options.excludeRoot, tv)) continue;
    if (teardownPreviewVideo(tv, options)) count++;
  }

  return count;
}

export function getPreviewTeardownStats() {
  return {
    initialized: teardownInitialized,
    trackedCount: trackedPreviewVideos.length,
    totalTornDown: totalPrevsTornDown,
  };
}

export function initPreviewTeardown(opts) {
  if (teardownInitialized) return true;
  var options = opts || {};
  var w = options.window || (typeof window !== "undefined" ? window : null);
  var d = options.document || (w && w.document) || (typeof document !== "undefined" ? document : null);
  if (!w || !d) return false;
  if (!isTizenPreviewTeardownTarget(w, options)) return false;

  teardownInitialized = true;
  teardownWin = w;
  teardownDoc = d;
  lastFocusedTile = null;
  if (typeof window !== "undefined" && w === window) {
    installPreviewNetworkTracker(w, d);
  }

  onFocusOutHandler = function (event) {
    if (!teardownInitialized) return;
    if (trackedPreviewVideos.length === 0 && (onWatchPage(w) || !previewsEnabled())) return;
    var target = event && event.target;
    var related = event && event.relatedTarget;
    var leavingTile = findTileRoot(target) || lastFocusedTile;
    if (leavingTile && related && isInsideElement(leavingTile, related)) {
      return;
    }
    if (leavingTile) {
      teardownPreviewVideosInNode(leavingTile, { win: w, excludeRoot: findTileRoot(related) });
    }
    // Reclaim any lingering tracked preview videos outside the newly focused tile.
    var nextTile = findTileRoot(related);
    if (trackedPreviewVideos.length > 0) {
      teardownAllPreviewVideos(d, { win: w, excludeRoot: nextTile });
    }
  };

  onFocusInHandler = function (event) {
    if (!teardownInitialized) return;
    if (trackedPreviewVideos.length === 0 && (onWatchPage(w) || !previewsEnabled())) return;
    var target = event && event.target;
    var nextTile = findTileRoot(target);
    if (lastFocusedTile && lastFocusedTile !== nextTile) {
      teardownPreviewVideosInNode(lastFocusedTile, { win: w, excludeRoot: nextTile });
    }
    lastFocusedTile = nextTile;
    if (nextTile) {
      var vids = collectVideos(nextTile);
      for (var i = 0; i < vids.length; i++) {
        if (trackedPreviewVideos.indexOf(vids[i]) === -1) {
          trackedPreviewVideos.push(vids[i]);
        }
      }
    }
  };

  onRouteHandler = function () {
    if (!teardownInitialized) return;
    lastFocusedTile = null;
    teardownAllPreviewVideos(d, { win: w });
  };

  onPreviewKeyDownHandler = function (event) {
    if (!teardownInitialized || !event) return false;
    if (event.type && event.type !== "keydown") return false;
    var kc = event.keyCode || event.which || 0;
    if (!PREVIEW_FLUSH_KEYS[kc]) return false;
    if (trackedPreviewVideos.length === 0 && (onWatchPage(w) || !previewsEnabled())) return false;
    flushActiveInlinePreview(d, w);
    return false;
  };

  if (typeof d.addEventListener === "function") {
    d.addEventListener("focusout", onFocusOutHandler, true);
    d.addEventListener("focusin", onFocusInHandler, true);
  }
  if (typeof registerKeyHandler === "function" && typeof window !== "undefined" && w === window) {
    unregisterPreviewKeys = registerKeyHandler({
      id: "videoPreviews:flush",
      priority: KEY_PRIORITIES && typeof KEY_PRIORITIES.PASSIVE === "number" ? KEY_PRIORITIES.PASSIVE : 90,
      events: ["keydown"],
      allowInTextInput: false,
      allowUntrusted: true,
      handler: onPreviewKeyDownHandler,
    });
  } else if (typeof d.addEventListener === "function") {
    d.addEventListener("keydown", onPreviewKeyDownHandler, true);
  }
  if (typeof subscribeRoute === "function" && typeof window !== "undefined" && w === window) {
    unsubscribeRoute = subscribeRoute(onRouteHandler);
  } else if (typeof w.addEventListener === "function") {
    w.addEventListener("popstate", onRouteHandler, false);
  }
  return true;
}

export function destroyPreviewTeardown() {
  if (!teardownInitialized) return;
  teardownInitialized = false;
  uninstallPreviewNetworkTracker();
  if (typeof unregisterPreviewKeys === "function") {
    try { unregisterPreviewKeys(); } catch (eKey) {}
    unregisterPreviewKeys = null;
  }
  if (teardownDoc && typeof teardownDoc.removeEventListener === "function") {
    if (onFocusOutHandler) teardownDoc.removeEventListener("focusout", onFocusOutHandler, true);
    if (onFocusInHandler) teardownDoc.removeEventListener("focusin", onFocusInHandler, true);
    if (onPreviewKeyDownHandler) teardownDoc.removeEventListener("keydown", onPreviewKeyDownHandler, true);
  }
  if (typeof unsubscribeRoute === "function") {
    try { unsubscribeRoute(); } catch (eRoute) {}
    unsubscribeRoute = null;
  }
  if (teardownWin && typeof teardownWin.removeEventListener === "function") {
    if (onRouteHandler) {
      teardownWin.removeEventListener("popstate", onRouteHandler, false);
    }
  }
  onFocusOutHandler = null;
  onFocusInHandler = null;
  onRouteHandler = null;
  onPreviewKeyDownHandler = null;
  lastFocusedTile = null;
  trackedPreviewVideos = [];
  teardownDoc = null;
  teardownWin = null;
}

export function resetPreviewTeardownForTests() {
  destroyPreviewTeardown();
  totalPrevsTornDown = 0;
}
