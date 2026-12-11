import { getSafeMode, setBootMetrics } from "./runtimeState.js";
// Staged Feature Registry & Lifecycle manager (Chromium 38-47 ES5 safe).
//
// Execution stages in strict order:
//   1. "pre-boot" — UA spoofing, platform init, low-memory, resolution/codec hooks
//   2. "boot"     — core UI, adblock, theme, settings, cast, clock
//   3. "player"   — SponsorBlock, RYD, autoSubtitles, pauseOnBlur, playback hooks
//   4. "idle"     — non-critical features deferred via requestIdleCallback / setTimeout(150)

var STAGES = ["pre-boot", "boot", "player", "idle"];
var IDLE_FALLBACK_MS = 150;
// Critical recovery modules kept active when Safe Mode is tripped.
var SAFE_MODE_ESSENTIAL_IDS = [
  "settings",
  "webConfig",
  "standaloneDiagnostics",
  "updater",
  "platform",
  "initActivePlatform",
  "bootLoader"
];

var features = [];
var featureIndex = {};
var metrics = [];
var metricsById = {};
var activeState = {};
var configListenerBound = false;
var boundEmitter = null;
var boundListener = null;
var lastContext = null;
var bootGeneration = 0;

function nowMs() {
  if (typeof performance !== "undefined" && performance && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function roundMs(val) {
  return Math.round(val * 100) / 100;
}

function isValidStage(stage) {
  for (var i = 0; i < STAGES.length; i++) {
    if (STAGES[i] === stage) return true;
  }
  return false;
}

export function isSafeModeEssential(feature) {
  if (!feature) return false;
  if (feature.safeModeEssential === true) return true;
  return SAFE_MODE_ESSENTIAL_IDS.indexOf(feature.id) !== -1;
}

function isSafeModeEnabled(ctx) {
  if (ctx && typeof ctx.safeMode === "boolean") {
    return ctx.safeMode;
  }
  try {
    if (typeof getSafeMode === "function" && getSafeMode()) {
      return true;
    }
  } catch (e) {
    /* noop */
  }
  return false;
}

function publishMetrics() {
  if (typeof setBootMetrics === "function") {
    setBootMetrics(getFeatureMetrics());
  }
}

function recordMetric(id, stage, status, durationMs, error) {
  var entry = {
    id: id,
    stage: stage,
    status: status,
    durationMs: roundMs(durationMs || 0),
    error: error || null
  };
  if (Object.prototype.hasOwnProperty.call(metricsById, id)) {
    var idx = metricsById[id];
    metrics[idx] = entry;
  } else {
    metricsById[id] = metrics.length;
    metrics.push(entry);
  }
  publishMetrics();
  return entry;
}

function checkCapability(feature, ctx) {
  if (!feature.requiresCapability) return true;
  var caps = ctx && ctx.capabilities;
  if (!caps) return true;
  if (Array.isArray(feature.requiresCapability)) {
    for (var i = 0; i < feature.requiresCapability.length; i++) {
      if (caps[feature.requiresCapability[i]] === false) return false;
    }
    return true;
  }
  return caps[feature.requiresCapability] !== false;
}

function evaluateEnabled(feature, ctx) {
  if (isSafeModeEnabled(ctx) && !isSafeModeEssential(feature)) {
    return false;
  }
  if (!checkCapability(feature, ctx)) return false;
  if (typeof feature.enabledWhen === "function") {
    try {
      return !!feature.enabledWhen(ctx);
    } catch (err) {
      return false;
    }
  }
  if (typeof feature.enabledWhen === "string") {
    var reader = ctx && typeof ctx.configRead === "function" ? ctx.configRead : null;
    return reader ? !!reader(feature.enabledWhen) : true;
  }
  return true;
}

function runFeatureInit(feature, ctx) {
  if (!evaluateEnabled(feature, ctx)) {
    activeState[feature.id] = false;
    recordMetric(feature.id, feature.stage, "skipped", 0, null);
    return;
  }
  if (activeState[feature.id]) {
    return;
  }
  var start = nowMs();
  try {
    if (typeof feature.init === "function") {
      feature.init(ctx);
    }
    activeState[feature.id] = true;
    recordMetric(feature.id, feature.stage, "ok", nowMs() - start, null);
  } catch (err) {
    activeState[feature.id] = false;
    var msg = err && err.message ? String(err.message) : String(err);
    recordMetric(feature.id, feature.stage, "error", nowMs() - start, msg);
    if (typeof console !== "undefined" && console && typeof console.warn === "function") {
      console.warn("[AxoTube:registry] Feature failed to boot:", feature.id, err);
    }
  }
}

function runFeatureDestroy(feature, ctx) {
  if (!activeState[feature.id]) return false;
  activeState[feature.id] = false;
  if (typeof feature.destroy === "function") {
    try {
      feature.destroy(ctx);
    } catch (err) {
      if (typeof console !== "undefined" && console && typeof console.warn === "function") {
        console.warn("[AxoTube:registry] Feature destroy failed:", feature.id, err);
      }
    }
  }
  recordMetric(feature.id, feature.stage, "skipped", 0, null);
  return true;
}

function scheduleIdle(fn, ctx) {
  var ric =
    (ctx && typeof ctx.requestIdleCallback === "function" && ctx.requestIdleCallback) ||
    (typeof window !== "undefined" && window && typeof window.requestIdleCallback === "function"
      ? window.requestIdleCallback.bind(window)
      : null);
  if (ric) {
    ric(fn, { timeout: IDLE_FALLBACK_MS * 4 });
    return;
  }
  var st = (ctx && typeof ctx.setTimeout === "function" && ctx.setTimeout) || setTimeout;
  st(fn, IDLE_FALLBACK_MS);
}

function detachConfigListener() {
  if (configListenerBound && boundEmitter && boundListener && typeof boundEmitter.removeEventListener === "function") {
    boundEmitter.removeEventListener("configChange", boundListener);
  }
  configListenerBound = false;
  boundEmitter = null;
  boundListener = null;
}

function getMetricStatus(id) {
  if (!Object.prototype.hasOwnProperty.call(metricsById, id)) return null;
  var entry = metrics[metricsById[id]];
  return entry ? entry.status : null;
}

function handleConfigChange(ctx) {
  for (var i = 0; i < features.length; i++) {
    var f = features[i];
    if (!f.enabledWhen) continue;
    var shouldBeActive = evaluateEnabled(f, ctx);
    var isActive = !!activeState[f.id];
    if (isActive && !shouldBeActive) {
      runFeatureDestroy(f, ctx);
    } else if (!isActive && shouldBeActive) {
      var status = getMetricStatus(f.id);
      if (status !== "error") {
        runFeatureInit(f, ctx);
      }
    } else if (!isActive && !shouldBeActive && getMetricStatus(f.id) === "error") {
      recordMetric(f.id, f.stage, "skipped", 0, null);
    }
  }
}

export function registerFeature(def) {
  if (!def || typeof def.id !== "string" || !def.id) {
    throw new Error("Feature registration requires a non-empty id");
  }
  var stage = def.stage || "boot";
  if (!isValidStage(stage)) {
    throw new Error("Invalid feature stage: " + stage);
  }
  var normalized = {
    id: def.id,
    stage: stage,
    requiresCapability: def.requiresCapability || null,
    enabledWhen: def.enabledWhen || null,
    safeModeEssential: def.safeModeEssential === true,
    init: typeof def.init === "function" ? def.init : function () {},
    destroy: typeof def.destroy === "function" ? def.destroy : null
  };
  if (Object.prototype.hasOwnProperty.call(featureIndex, normalized.id)) {
    features[featureIndex[normalized.id]] = normalized;
  } else {
    featureIndex[normalized.id] = features.length;
    features.push(normalized);
  }
  return normalized;
}

export function bootFeatures(ctx) {
  var bootCtx = ctx || {};
  lastContext = bootCtx;
  bootGeneration += 1;
  var currentGen = bootGeneration;
  detachConfigListener();

  var syncStages = ["pre-boot", "boot", "player"];
  for (var s = 0; s < syncStages.length; s++) {
    var stageName = syncStages[s];
    for (var i = 0; i < features.length; i++) {
      if (features[i].stage === stageName) {
        runFeatureInit(features[i], bootCtx);
      }
    }
  }

  var idleFeatures = [];
  for (var j = 0; j < features.length; j++) {
    if (features[j].stage === "idle") {
      idleFeatures.push(features[j]);
      recordMetric(features[j].id, "idle", "deferred", 0, null);
    }
  }

  if (idleFeatures.length > 0) {
    scheduleIdle(function () {
      if (currentGen !== bootGeneration) return;
      for (var k = 0; k < idleFeatures.length; k++) {
        runFeatureInit(idleFeatures[k], bootCtx);
      }
    }, bootCtx);
  }

  var emitter = bootCtx.configChangeEmitter;
  if (emitter && typeof emitter.addEventListener === "function") {
    boundEmitter = emitter;
    boundListener = function () {
      handleConfigChange(bootCtx);
    };
    emitter.addEventListener("configChange", boundListener);
    configListenerBound = true;
  }

  return getFeatureMetrics();
}

export function destroyFeature(id) {
  if (!Object.prototype.hasOwnProperty.call(featureIndex, id)) return false;
  return runFeatureDestroy(features[featureIndex[id]], lastContext || {});
}

export function getFeatureMetrics() {
  var out = [];
  for (var i = 0; i < metrics.length; i++) {
    var m = metrics[i];
    out.push({
      id: m.id,
      stage: m.stage,
      status: m.status,
      durationMs: m.durationMs,
      error: m.error
    });
  }
  return out;
}

export function getFeatureBootSummary() {
  var list = getFeatureMetrics();
  var summary = {
    total: list.length,
    ok: 0,
    skipped: 0,
    error: 0,
    deferred: 0,
    totalDurationMs: 0,
    errors: [],
    features: list
  };
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (summary[item.status] !== undefined) summary[item.status] += 1;
    summary.totalDurationMs += item.durationMs || 0;
    if (item.status === "error") {
      summary.errors.push({ id: item.id, stage: item.stage, error: item.error });
    }
  }
  summary.totalDurationMs = roundMs(summary.totalDurationMs);
  return summary;
}

export function resetFeatureRegistry() {
  bootGeneration += 1;
  detachConfigListener();
  features = [];
  featureIndex = {};
  metrics = [];
  metricsById = {};
  activeState = {};
  lastContext = null;
  publishMetrics();
}

export { STAGES, SAFE_MODE_ESSENTIAL_IDS };
