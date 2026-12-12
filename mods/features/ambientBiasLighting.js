// Ambient Bias-Lighting edge-color glow behind the video player.
// Samples the active <video> onto a tiny 16x9 offscreen <canvas> at ~4 FPS (250ms),
// computes left/right/top/bottom edge RGB averages, and renders a GPU-cheap radial-gradient
// glow layer (#axo-ambient-bias-light) with zero unsupported CSS (no inset, no backdrop-filter,
// no clamp(), no flex gap). Strictly ES5 / Chromium 47+ safe.

import { configRead, configChangeEmitter } from "../config.js";
import { subscribeVisibility } from "../shared/eventBus.js";
import { scheduleInterval } from "../shared/scheduler.js";

export var AMBIENT_ELEMENT_ID = "axo-ambient-bias-light";
export var AMBIENT_STYLE_ID = "axo-ambient-bias-light-style";
export var SAMPLE_WIDTH = 16;
export var SAMPLE_HEIGHT = 9;
export var SAMPLE_INTERVAL_MS = 250;
export var DEFAULT_INTENSITY = 0.45;
export var MIN_INTENSITY = 0.1;
export var MAX_INTENSITY = 1.0;

// Warm neutral fallback RGB used when canvas sampling throws SecurityError (DRM / tainted frame).
export var WARM_NEUTRAL_EDGE = { r: 64, g: 52, b: 44 };

var initialized = false;
var activeDeps = null;
var sampleTimer = null;
var cancelSampleTimer = null;
var sampleCanvas = null;
var sampleCtx = null;
var glowEl = null;
var styleEl = null;
var taintedVideoSrc = null;
var configListener = null;
var visibilityUnsub = null;
var lastEdges = null;
var enabledState = false;
var intensityState = DEFAULT_INTENSITY;

function safeConfigRead(readFn, key, fallback) {
  if (typeof readFn !== "function") return fallback;
  try {
    var val = readFn(key);
    return val === undefined ? fallback : val;
  } catch (e) {
    return fallback;
  }
}

export function normalizeIntensity(raw) {
  var num = Number(raw);
  if (!isFinite(num)) return DEFAULT_INTENSITY;
  if (num < MIN_INTENSITY) return MIN_INTENSITY;
  if (num > MAX_INTENSITY) return MAX_INTENSITY;
  return Math.round(num * 100) / 100;
}

function clampByte(v) {
  var n = Math.round(Number(v) || 0);
  if (n < 0) return 0;
  if (n > 255) return 255;
  return n;
}

/**
 * Computes average RGB colors for top, bottom, left, and right edges of an RGBA pixel buffer.
 */
export function computeEdgeColors(rgba, width, height) {
  var w = Math.max(1, Math.floor(Number(width) || SAMPLE_WIDTH));
  var h = Math.max(1, Math.floor(Number(height) || SAMPLE_HEIGHT));
  if (!rgba || rgba.length < w * h * 4) {
    return {
      top: { r: WARM_NEUTRAL_EDGE.r, g: WARM_NEUTRAL_EDGE.g, b: WARM_NEUTRAL_EDGE.b },
      bottom: { r: WARM_NEUTRAL_EDGE.r, g: WARM_NEUTRAL_EDGE.g, b: WARM_NEUTRAL_EDGE.b },
      left: { r: WARM_NEUTRAL_EDGE.r, g: WARM_NEUTRAL_EDGE.g, b: WARM_NEUTRAL_EDGE.b },
      right: { r: WARM_NEUTRAL_EDGE.r, g: WARM_NEUTRAL_EDGE.g, b: WARM_NEUTRAL_EDGE.b },
    };
  }

  var topR = 0, topG = 0, topB = 0, topN = 0;
  var botR = 0, botG = 0, botB = 0, botN = 0;
  var leftR = 0, leftG = 0, leftB = 0, leftN = 0;
  var rightR = 0, rightG = 0, rightB = 0, rightN = 0;

  var x, y, idx;
  var topRows = h >= 4 ? 2 : 1;
  var botStart = h >= 4 ? h - 2 : h - 1;
  var sideCols = w >= 4 ? 2 : 1;
  var rightStart = w >= 4 ? w - 2 : w - 1;

  for (y = 0; y < topRows; y++) {
    for (x = 0; x < w; x++) {
      idx = (y * w + x) * 4;
      topR += rgba[idx];
      topG += rgba[idx + 1];
      topB += rgba[idx + 2];
      topN++;
    }
  }

  for (y = botStart; y < h; y++) {
    for (x = 0; x < w; x++) {
      idx = (y * w + x) * 4;
      botR += rgba[idx];
      botG += rgba[idx + 1];
      botB += rgba[idx + 2];
      botN++;
    }
  }

  for (y = 0; y < h; y++) {
    for (x = 0; x < sideCols; x++) {
      idx = (y * w + x) * 4;
      leftR += rgba[idx];
      leftG += rgba[idx + 1];
      leftB += rgba[idx + 2];
      leftN++;
    }
    for (x = rightStart; x < w; x++) {
      idx = (y * w + x) * 4;
      rightR += rgba[idx];
      rightG += rgba[idx + 1];
      rightB += rgba[idx + 2];
      rightN++;
    }
  }

  return {
    top: {
      r: topN ? clampByte(topR / topN) : WARM_NEUTRAL_EDGE.r,
      g: topN ? clampByte(topG / topN) : WARM_NEUTRAL_EDGE.g,
      b: topN ? clampByte(topB / topN) : WARM_NEUTRAL_EDGE.b,
    },
    bottom: {
      r: botN ? clampByte(botR / botN) : WARM_NEUTRAL_EDGE.r,
      g: botN ? clampByte(botG / botN) : WARM_NEUTRAL_EDGE.g,
      b: botN ? clampByte(botB / botN) : WARM_NEUTRAL_EDGE.b,
    },
    left: {
      r: leftN ? clampByte(leftR / leftN) : WARM_NEUTRAL_EDGE.r,
      g: leftN ? clampByte(leftG / leftN) : WARM_NEUTRAL_EDGE.g,
      b: leftN ? clampByte(leftB / leftN) : WARM_NEUTRAL_EDGE.b,
    },
    right: {
      r: rightN ? clampByte(rightR / rightN) : WARM_NEUTRAL_EDGE.r,
      g: rightN ? clampByte(rightG / rightN) : WARM_NEUTRAL_EDGE.g,
      b: rightN ? clampByte(rightB / rightN) : WARM_NEUTRAL_EDGE.b,
    },
  };
}

function rgbaCss(color, alpha) {
  var c = color || WARM_NEUTRAL_EDGE;
  return "rgba(" + clampByte(c.r) + "," + clampByte(c.g) + "," + clampByte(c.b) + "," + alpha + ")";
}

/**
 * Builds a multi-edge radial-gradient CSS background string (Chromium 47+ safe).
 */
export function buildAmbientGlowBackground(edges, intensity) {
  var e = edges || {
    top: WARM_NEUTRAL_EDGE,
    bottom: WARM_NEUTRAL_EDGE,
    left: WARM_NEUTRAL_EDGE,
    right: WARM_NEUTRAL_EDGE,
  };
  var strength = normalizeIntensity(intensity);
  var edgeAlpha = Math.round(strength * 0.85 * 1000) / 1000;
  return [
    "radial-gradient(ellipse 80% 35% at 50% 0%, " + rgbaCss(e.top, edgeAlpha) + " 0%, rgba(0,0,0,0) 72%)",
    "radial-gradient(ellipse 80% 35% at 50% 100%, " + rgbaCss(e.bottom, edgeAlpha) + " 0%, rgba(0,0,0,0) 72%)",
    "radial-gradient(ellipse 35% 80% at 0% 50%, " + rgbaCss(e.left, edgeAlpha) + " 0%, rgba(0,0,0,0) 72%)",
    "radial-gradient(ellipse 35% 80% at 100% 50%, " + rgbaCss(e.right, edgeAlpha) + " 0%, rgba(0,0,0,0) 72%)",
  ].join(", ");
}

export function buildAmbientStylesheet() {
  return (
    "#" + AMBIENT_ELEMENT_ID + "{" +
    "position:fixed;" +
    "top:0;left:0;right:0;bottom:0;" +
    "pointer-events:none;" +
    "z-index:0;" +
    "opacity:0;" +
    "transition:opacity 0.45s ease;" +
    "background-repeat:no-repeat;" +
    "}"
  );
}

function getWarmFallbackEdges() {
  return {
    top: { r: WARM_NEUTRAL_EDGE.r, g: WARM_NEUTRAL_EDGE.g, b: WARM_NEUTRAL_EDGE.b },
    bottom: { r: WARM_NEUTRAL_EDGE.r, g: WARM_NEUTRAL_EDGE.g, b: WARM_NEUTRAL_EDGE.b },
    left: { r: WARM_NEUTRAL_EDGE.r, g: WARM_NEUTRAL_EDGE.g, b: WARM_NEUTRAL_EDGE.b },
    right: { r: WARM_NEUTRAL_EDGE.r, g: WARM_NEUTRAL_EDGE.g, b: WARM_NEUTRAL_EDGE.b },
  };
}

function resolveDeps(overrides) {
  var d = overrides || {};
  return {
    window: d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null,
    document: d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null,
    configRead: typeof d.configRead === "function" ? d.configRead : configRead,
    configChangeEmitter: d.configChangeEmitter !== undefined ? d.configChangeEmitter : configChangeEmitter,
    customTimers: typeof d.setInterval === "function",
    setInterval: typeof d.setInterval === "function" ? d.setInterval : setInterval,
    clearInterval: typeof d.clearInterval === "function" ? d.clearInterval : clearInterval,
    getVideo: typeof d.getVideo === "function" ? d.getVideo : null,
  };
}

function findActiveVideo(deps) {
  if (deps && typeof deps.getVideo === "function") {
    try {
      return deps.getVideo();
    } catch (e) {
      return null;
    }
  }
  var doc = deps && deps.document;
  if (!doc || typeof doc.querySelector !== "function") return null;
  try {
    return doc.querySelector("video");
  } catch (e) {
    return null;
  }
}

function ensureDomMounted(deps) {
  var doc = deps && deps.document;
  if (!doc || typeof doc.createElement !== "function") return false;

  if (!styleEl) {
    var existingStyle = typeof doc.getElementById === "function" ? doc.getElementById(AMBIENT_STYLE_ID) : null;
    if (existingStyle) {
      styleEl = existingStyle;
    } else {
      styleEl = doc.createElement("style");
      styleEl.id = AMBIENT_STYLE_ID;
      styleEl.textContent = buildAmbientStylesheet();
      var styleParent = doc.head || doc.documentElement || doc.body;
      if (styleParent && typeof styleParent.appendChild === "function") {
        styleParent.appendChild(styleEl);
      }
    }
  }

  if (!glowEl) {
    var existingGlow = typeof doc.getElementById === "function" ? doc.getElementById(AMBIENT_ELEMENT_ID) : null;
    if (existingGlow) {
      glowEl = existingGlow;
    } else {
      glowEl = doc.createElement("div");
      glowEl.id = AMBIENT_ELEMENT_ID;
      if (typeof glowEl.setAttribute === "function") {
        glowEl.setAttribute("aria-hidden", "true");
      }
      var parent = doc.body || doc.documentElement;
      if (parent && typeof parent.insertBefore === "function" && parent.firstChild) {
        parent.insertBefore(glowEl, parent.firstChild);
      } else if (parent && typeof parent.appendChild === "function") {
        parent.appendChild(glowEl);
      }
    }
  }

  if (!sampleCanvas) {
    sampleCanvas = doc.createElement("canvas");
    sampleCanvas.width = SAMPLE_WIDTH;
    sampleCanvas.height = SAMPLE_HEIGHT;
    try {
      sampleCtx =
        typeof sampleCanvas.getContext === "function"
          ? sampleCanvas.getContext("2d", { willReadFrequently: true }) || sampleCanvas.getContext("2d")
          : null;
    } catch (e) {
      sampleCtx = null;
    }
  }

  return !!glowEl;
}

function removeDomElements() {
  if (glowEl && glowEl.parentNode && typeof glowEl.parentNode.removeChild === "function") {
    try {
      glowEl.parentNode.removeChild(glowEl);
    } catch (e) {}
  }
  if (styleEl && styleEl.parentNode && typeof styleEl.parentNode.removeChild === "function") {
    try {
      styleEl.parentNode.removeChild(styleEl);
    } catch (e) {}
  }
  glowEl = null;
  styleEl = null;
  sampleCanvas = null;
  sampleCtx = null;
  lastEdges = null;
  taintedVideoSrc = null;
}

function applyEdgesToDom(edges, visible) {
  if (!glowEl || !glowEl.style) return;
  if (!visible || !enabledState) {
    glowEl.style.opacity = "0";
    return;
  }
  lastEdges = edges;
  glowEl.style.backgroundImage = buildAmbientGlowBackground(edges, intensityState);
  glowEl.style.opacity = String(intensityState);
}

/**
 * Samples a single frame from the active <video> and updates the ambient glow layer.
 * Returns { sampled: boolean, fallback: boolean, paused: boolean, edges: object|null }.
 */
export function sampleAmbientFrame(depsOverride) {
  var deps = depsOverride || activeDeps;
  if (!deps || !enabledState) {
    applyEdgesToDom(lastEdges, false);
    return { sampled: false, fallback: false, paused: true, edges: null };
  }

  var doc = deps.document;
  if (doc && doc.hidden) {
    return { sampled: false, fallback: false, paused: true, edges: lastEdges };
  }

  var video = findActiveVideo(deps);
  if (!video || video.paused || video.ended || (typeof video.readyState === "number" && video.readyState < 2)) {
    applyEdgesToDom(lastEdges, false);
    return { sampled: false, fallback: false, paused: true, edges: lastEdges };
  }

  if (!ensureDomMounted(deps)) {
    return { sampled: false, fallback: false, paused: false, edges: null };
  }

  var videoSrc = String(video.currentSrc || video.src || "");
  if (taintedVideoSrc !== null && taintedVideoSrc === videoSrc) {
    var cachedWarm = getWarmFallbackEdges();
    applyEdgesToDom(cachedWarm, true);
    return { sampled: false, fallback: true, paused: false, edges: cachedWarm };
  }

  if (!sampleCtx || typeof sampleCtx.drawImage !== "function" || typeof sampleCtx.getImageData !== "function") {
    var fallbackEdges = getWarmFallbackEdges();
    applyEdgesToDom(fallbackEdges, true);
    return { sampled: false, fallback: true, paused: false, edges: fallbackEdges };
  }

  try {
    sampleCtx.drawImage(video, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    var imgData = sampleCtx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    var edges = computeEdgeColors(imgData && imgData.data, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    taintedVideoSrc = null;
    applyEdgesToDom(edges, true);
    return { sampled: true, fallback: false, paused: false, edges: edges };
  } catch (err) {
    // Cross-origin or DRM-protected video triggers SecurityError on getImageData.
    taintedVideoSrc = videoSrc;
    var warmEdges = getWarmFallbackEdges();
    applyEdgesToDom(warmEdges, true);
    return { sampled: false, fallback: true, paused: false, edges: warmEdges };
  }
}

function stopSamplingLoop() {
  if (typeof cancelSampleTimer === "function") {
    try {
      cancelSampleTimer();
    } catch (e) {}
    cancelSampleTimer = null;
  }
  if (sampleTimer !== null && activeDeps && typeof activeDeps.clearInterval === "function") {
    try {
      activeDeps.clearInterval(sampleTimer);
    } catch (e) {}
  }
  sampleTimer = null;
}

function startSamplingLoop() {
  stopSamplingLoop();
  if (!enabledState || !activeDeps) return;
  ensureDomMounted(activeDeps);
  var tick = function () {
    sampleAmbientFrame(activeDeps);
  };
  if (activeDeps.customTimers && typeof activeDeps.setInterval === "function") {
    sampleTimer = activeDeps.setInterval(tick, SAMPLE_INTERVAL_MS);
  } else if (typeof scheduleInterval === "function") {
    cancelSampleTimer = scheduleInterval(tick, SAMPLE_INTERVAL_MS);
  } else if (typeof activeDeps.setInterval === "function") {
    sampleTimer = activeDeps.setInterval(tick, SAMPLE_INTERVAL_MS);
  }
}

export function initAmbientBiasLighting(deps) {
  if (initialized) return false;
  activeDeps = resolveDeps(deps);
  initialized = true;

  enabledState = !!safeConfigRead(activeDeps.configRead, "enableAmbientBiasLighting", false);
  intensityState = normalizeIntensity(
    safeConfigRead(activeDeps.configRead, "ambientBiasIntensity", DEFAULT_INTENSITY)
  );

  if (enabledState) {
    startSamplingLoop();
  }

  var emitter = activeDeps.configChangeEmitter;
  if (emitter && typeof emitter.addEventListener === "function") {
    configListener = function (evt) {
      if (!evt || !evt.detail) return;
      if (evt.detail.key === "enableAmbientBiasLighting") {
        enabledState = !!evt.detail.value;
        if (enabledState) {
          startSamplingLoop();
          sampleAmbientFrame(activeDeps);
        } else {
          stopSamplingLoop();
          removeDomElements();
        }
      } else if (evt.detail.key === "ambientBiasIntensity") {
        intensityState = normalizeIntensity(evt.detail.value);
        if (enabledState && lastEdges) {
          applyEdgesToDom(lastEdges, true);
        }
      }
    };
    emitter.addEventListener("configChange", configListener);
  }

  var doc = activeDeps.document;
  if (doc && typeof subscribeVisibility === "function") {
    visibilityUnsub = subscribeVisibility(
      function () {
        if (doc.hidden) {
          applyEdgesToDom(lastEdges, false);
        } else if (enabledState) {
          sampleAmbientFrame(activeDeps);
        }
      },
      { document: doc, window: activeDeps.window }
    );
  }

  return true;
}

export function destroyAmbientBiasLighting() {
  if (!initialized) return false;
  stopSamplingLoop();

  if (
    configListener &&
    activeDeps &&
    activeDeps.configChangeEmitter &&
    typeof activeDeps.configChangeEmitter.removeEventListener === "function"
  ) {
    try {
      activeDeps.configChangeEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }

  if (typeof visibilityUnsub === "function") {
    try {
      visibilityUnsub();
    } catch (e) {}
  }

  removeDomElements();
  configListener = null;
  visibilityUnsub = null;
  activeDeps = null;
  enabledState = false;
  intensityState = DEFAULT_INTENSITY;
  initialized = false;
  return true;
}

export var init = initAmbientBiasLighting;
export var destroy = destroyAmbientBiasLighting;
