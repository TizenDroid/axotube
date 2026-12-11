import { setPreferredVideoQualityHandler } from "../core/runtimeState.js";
import { configRead, configChangeEmitter } from "../config.js";
import { getCurrentPlayer, watchPlayer, watchVideoId, onWatchEnter, onWatchLeave } from "../shared/playerLifecycle.js";
import {
  getAvailableQualityData,
  getMaxPlaybackQuality,
  qualityLevelToLabel,
  setQualityRange,
  getPlayerStateObject,
  getVideoId,
} from "../shared/player/controller.js";

import { subscribeRoute } from "../shared/eventBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";
const EVENTS = { YT_STATE_CHANGE: "onStateChange", CONFIG_CHANGE: "configChange" };
const CONFIG_KEYS = { QUALITY: "preferredVideoQuality", PREVIEW_CAP: "previewMaxQuality" };
// A preview on a browse page is capped here. The watch page keeps the preferred quality.
function onWatchRoute() {
  return /#\/watch/.test(location.hash || "");
}
function previewCap() {
  const cap = configRead(CONFIG_KEYS.PREVIEW_CAP);
  return cap === "480p" || cap === "720p" ? cap : null;
}
function isPlaybackActiveState(state) {
  return !!(state && (state.isPlaying || state.isBuffering || state.isOrWillBePlaying));
}
const MAX_APPLY_RETRIES = 10;
const APPLY_RETRY_DELAY_MS = 500;

class PreferredQualityHandler {
  #player = null;
  #applyRetryTimer = null;
  #applyRetryAttempts = 0;
  #lastVideoId = null;
  #hasAppliedQuality = false;
  // The video and range last sent to the player. A repeat would restart the stream.
  #appliedRange = null;
  #unsubscribers = [];
  #configListener = null;

  constructor() {
    // The route decides the cap. When it changes between browse and watch the quality is applied
    // again, so a preview cap never stays on a watch video. Other hash changes (the watch page
    // updates its hash several times) change nothing.
    let routeIsWatch = onWatchRoute();
    const onRouteTransition = () => {
      const nowWatch = onWatchRoute();
      if (nowWatch === routeIsWatch) return;
      routeIsWatch = nowWatch;
      this.#resetApplyState();
      this.#handleStateChange();
    };
    if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
      this.#trackUnsub(onWatchEnter(onRouteTransition));
      this.#trackUnsub(onWatchLeave(onRouteTransition));
    } else if (typeof subscribeRoute === "function") {
      this.#trackUnsub(subscribeRoute(onRouteTransition));
    }
    this.#setupConfigListener();
    this.#trackUnsub(watchPlayer((player) => this.#attachPlayer(player)));
    // A player node may be reused for another video without an onStateChange.
    this.#trackUnsub(
      watchVideoId((id) => {
        if (id === this.#lastVideoId) return;
        this.#lastVideoId = id;
        this.#resetApplyState();
        this.#handleStateChange();
      }),
    );
  }

  #trackUnsub(fn) {
    if (typeof fn === "function") this.#unsubscribers.push(fn);
  }

  #clearApplyRetry() {
    if (this.#applyRetryTimer) {
      if (typeof this.#applyRetryTimer === "function") this.#applyRetryTimer();
      this.#applyRetryTimer = null;
    }
  }

  #setRange(quality) {
    const videoId = this.#currentVideoId();
    const key = videoId + "|" + quality;
    if (this.#appliedRange === key) return true;
    const ok = setQualityRange(quality, quality, { player: this.#player });
    if (ok) {
      this.#appliedRange = key;
    }
    return ok;
  }

  #currentVideoId() {
    return getVideoId({ player: this.#player }) || "";
  }

  #resetApplyState() {
    this.#clearApplyRetry();
    this.#applyRetryAttempts = 0;
    this.#hasAppliedQuality = false;
    this.#appliedRange = null;
  }

  #attachPlayer(playerElement) {
    // watchPlayer reports the next player, so there is no polling here.
    if (!playerElement) {
      if (this.#player) {
        try {
          this.#player.removeEventListener(EVENTS.YT_STATE_CHANGE, this.#handleStateChange);
        } catch (e) {}
      }
      this.#player = null;
      this.#lastVideoId = null;
      this.#resetApplyState();
      return;
    }
    if (playerElement === this.#player) return;

    if (this.#player) {
      try {
        this.#player.removeEventListener(EVENTS.YT_STATE_CHANGE, this.#handleStateChange);
      } catch (e) {}
    }
    this.#player = playerElement;
    this.#lastVideoId = null;
    this.#resetApplyState();
    try {
      this.#player.addEventListener(EVENTS.YT_STATE_CHANGE, this.#handleStateChange);
    } catch (e) {
      console.warn("[AxoTube:preferredVideoQuality] Could not attach state change listener:", e);
    }
    this.#handleStateChange();
  }

  #setupConfigListener() {
    if (!configChangeEmitter || typeof configChangeEmitter.addEventListener !== "function") return;
    this.#configListener = (ev) => {
      const key = ev && ev.detail ? ev.detail.key : null;
      if (key === CONFIG_KEYS.QUALITY || key === CONFIG_KEYS.PREVIEW_CAP) {
        this.#resetApplyState();
        this.#hasAppliedQuality = this.#applyQuality();
        if (!this.#hasAppliedQuality) this.#scheduleApplyRetry();
      }
    };
    configChangeEmitter.addEventListener(EVENTS.CONFIG_CHANGE, this.#configListener);
  }

  #scheduleApplyRetry() {
    if (
      this.#applyRetryTimer ||
      this.#hasAppliedQuality ||
      this.#applyRetryAttempts >= MAX_APPLY_RETRIES
    )
      return;

    this.#applyRetryAttempts += 1;
    this.#applyRetryTimer = scheduleTimeout(() => {
      this.#applyRetryTimer = null;
      try {
        const state = getPlayerStateObject({ player: this.#player });
        if (!isPlaybackActiveState(state) || this.#player !== getCurrentPlayer()) return;
        this.#hasAppliedQuality = this.#applyQuality();
        if (!this.#hasAppliedQuality) this.#scheduleApplyRetry();
      } catch (e) {
        console.warn("[AxoTube:preferredVideoQuality] Retry failed:", e);
      }
    }, APPLY_RETRY_DELAY_MS);
  }

  #handleStateChange = () => {
    try {
      const state = getPlayerStateObject({ player: this.#player });
      const videoData = this.#player?.getVideoData?.();
      const videoId = videoData?.video_id;
      if (videoId !== this.#lastVideoId) {
        this.#lastVideoId = videoId;
        this.#resetApplyState();
      }
      const isShorts = Object.values(this.#player?.getVideoStats?.() || {}).find(
        (a) => a && a === "shortspage",
      );
      if (isPlaybackActiveState(state) && !this.#hasAppliedQuality && !isShorts) {
        this.#hasAppliedQuality = this.#applyQuality();
        if (!this.#hasAppliedQuality) this.#scheduleApplyRetry();
      }
    } catch (e) {
      console.warn("[AxoTube:preferredVideoQuality] State change handler failed:", e);
    }
  };

  #applyQuality() {
    if (
      !this.#player ||
      (typeof this.#player.setPlaybackQualityRange !== "function" &&
        typeof this.#player.setPlaybackQuality !== "function")
    ) {
      return false;
    }
    const preferredQuality = configRead(CONFIG_KEYS.QUALITY);
    const cap = onWatchRoute() ? null : previewCap();
    try {
      if (cap) {
        // A preview never plays above the cap. A lower preference is kept as it is.
        const capValue = parseInt(cap, 10);
        const prefValue = parseInt(preferredQuality, 10) || 0;
        const target = prefValue && prefValue < capValue ? preferredQuality : cap;
        const quality = this.#determineQuality(target);
        if (!quality) return false;
        return this.#setRange(quality);
      }
      if (!preferredQuality || preferredQuality === "auto") {
        return this.#setRange("auto");
      }
      const quality = this.#determineQuality(preferredQuality);
      if (!quality) return false;
      return this.#setRange(quality);
    } catch (e) {
      console.warn("[AxoTube:preferredVideoQuality] Failed to apply quality:", e);
      return false;
    }
  }

  #determineQuality(preference) {
    try {
      const availableQualities = getAvailableQualityData({ player: this.#player });
      if (!Array.isArray(availableQualities) || availableQualities.length === 0) return null;
      const getQualityValue = (label) => parseInt(label, 10) || 0;
      const targetValue = getQualityValue(preference);
      const exact = availableQualities.find((q) => getQualityValue(q.qualityLabel) === targetValue);
      if (exact) return exact.quality;

      // Prefer the closest quality at or below the requested resolution. If none
      // exists, use the closest available value above it.
      const sorted = availableQualities.slice().sort((a, b) => {
        const aVal = getQualityValue(a.qualityLabel);
        const bVal = getQualityValue(b.qualityLabel);
        const aAbove = aVal > targetValue ? 1 : 0;
        const bAbove = bVal > targetValue ? 1 : 0;
        if (aAbove !== bAbove) return aAbove - bAbove;
        return Math.abs(aVal - targetValue) - Math.abs(bVal - targetValue);
      });
      return sorted[0]?.quality || null;
    } catch (e) {
      console.warn("[AxoTube:preferredVideoQuality] Quality determination failed:", e);
      return null;
    }
  }

  destroy() {
    this.#clearApplyRetry();
    if (this.#player) {
      try {
        this.#player.removeEventListener(EVENTS.YT_STATE_CHANGE, this.#handleStateChange);
      } catch (e) {}
      this.#player = null;
    }
    if (
      this.#configListener &&
      configChangeEmitter &&
      typeof configChangeEmitter.removeEventListener === "function"
    ) {
      try {
        configChangeEmitter.removeEventListener(EVENTS.CONFIG_CHANGE, this.#configListener);
      } catch (e) {}
      this.#configListener = null;
    }
    for (let i = 0; i < this.#unsubscribers.length; i++) {
      try {
        this.#unsubscribers[i]();
      } catch (e) {}
    }
    this.#unsubscribers = [];
    this.#lastVideoId = null;
    this.#appliedRange = null;
    this.#hasAppliedQuality = false;
  }
}

let qualityHandlerInstance = null;

export function initPreferredVideoQuality() {
  if (qualityHandlerInstance) return qualityHandlerInstance;
  try {
    qualityHandlerInstance = new PreferredQualityHandler();
    setPreferredVideoQualityHandler(qualityHandlerInstance);
  } catch (e) {
    console.error(
      "[AxoTube:preferredVideoQuality] PreferredQualityHandler initialization failed:",
      e,
    );
  }
  return qualityHandlerInstance;
}

export function destroyPreferredVideoQuality() {
  if (qualityHandlerInstance && typeof qualityHandlerInstance.destroy === "function") {
    try {
      qualityHandlerInstance.destroy();
    } catch (e) {}
  }
  qualityHandlerInstance = null;
  setPreferredVideoQualityHandler(null);
}

var HIGH_RES_PREFERENCES = { "1080p": 1080, "1440p": 1440, "2160p": 2160 };

function parseQualityHeight(labelOrLevel) {
  if (typeof labelOrLevel !== "string" || !labelOrLevel) return 0;
  var label = typeof qualityLevelToLabel === "function" ? qualityLevelToLabel(labelOrLevel) : labelOrLevel;
  var parsed = parseInt(label || labelOrLevel, 10);
  return isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function normalizeQualityLabel(labelOrLevel) {
  if (typeof labelOrLevel !== "string" || !labelOrLevel) return null;
  var label = typeof qualityLevelToLabel === "function" ? qualityLevelToLabel(labelOrLevel) : labelOrLevel;
  var px = parseInt(label || labelOrLevel, 10);
  if (isFinite(px) && px > 0) return String(px) + "p";
  return label || null;
}

export function getResolutionClampInfo(opts) {
  var o = opts || {};
  var preferred =
    o.preferred !== undefined
      ? o.preferred
      : typeof configRead === "function"
        ? configRead(CONFIG_KEYS.QUALITY)
        : null;
  var preferredStr = typeof preferred === "string" && preferred ? preferred : "auto";
  var experimentalResolutionEnabled =
    typeof o.experimentalResolutionEnabled === "boolean"
      ? o.experimentalResolutionEnabled
      : typeof configRead === "function"
        ? !!configRead("enableExperimentalResolution")
        : false;
  var viewportHeight =
    typeof o.viewportHeight === "number" && isFinite(o.viewportHeight)
      ? o.viewportHeight
      : typeof window !== "undefined" && window && typeof window.innerHeight === "number" && isFinite(window.innerHeight)
        ? window.innerHeight
        : null;
  var player =
    o.player !== undefined
      ? o.player
      : typeof getCurrentPlayer === "function"
        ? getCurrentPlayer()
        : null;

  var actualMaxPx = 0;
  var actualMaxLabel = null;

  var maxPlayback =
    typeof getMaxPlaybackQuality === "function" ? getMaxPlaybackQuality({ player: player }) : null;
  if (maxPlayback && maxPlayback !== "auto") {
    var mpPx = parseQualityHeight(maxPlayback);
    if (mpPx > 0) {
      actualMaxPx = mpPx;
      actualMaxLabel = normalizeQualityLabel(maxPlayback);
    }
  }

  if (actualMaxPx === 0 && typeof getAvailableQualityData === "function") {
    var available = getAvailableQualityData({ player: player });
    if (Array.isArray(available) && available.length > 0) {
      for (var i = 0; i < available.length; i++) {
        var entry = available[i];
        if (!entry) continue;
        var candidate = entry.qualityLabel || entry.quality;
        var px = parseQualityHeight(candidate);
        if (px > actualMaxPx) {
          actualMaxPx = px;
          actualMaxLabel = normalizeQualityLabel(candidate);
        }
      }
    }
  }

  var preferredPx = Object.prototype.hasOwnProperty.call(HIGH_RES_PREFERENCES, preferredStr)
    ? HIGH_RES_PREFERENCES[preferredStr]
    : 0;
  var clamped = !!(
    preferredPx >= 1080 &&
    !experimentalResolutionEnabled &&
    actualMaxPx > 0 &&
    actualMaxPx < preferredPx
  );

  return {
    clamped: clamped,
    preferred: preferredStr,
    actualMax: actualMaxLabel,
    viewportHeight: viewportHeight,
    experimentalResolutionEnabled: experimentalResolutionEnabled,
    hint: clamped
      ? "Clamped to " + actualMaxLabel + " - enable Unlock 1440p / 4K in Experimental"
      : null,
  };
}
