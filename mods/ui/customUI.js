// Custom UI for video player
import { t } from "../translations/t.js";
import { extractAssignedFunctions } from "../utils/ASTParser.js";
import { configRead, configChangeEmitter } from "../config.js";
import { ButtonRenderer } from "./ytUI.js";
import { isSpeedControlAllowed } from "./speedUI.js";
import { getLoopButtonLabel, hasChaptersForVideo } from "../chunks/watchLazy.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { onWatchEnter } from "../shared/playerLifecycle.js";
import { subscribeRoute } from "../shared/eventBus.js";

const FEATURED_ACTION = "TRANSPORT_CONTROLS_BUTTON_TYPE_FEATURED_ACTION";
const PLAYBACK_SETTINGS = "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS";
const CONTAINER_MARKER = "YtlrPlayerActionsContainer";
const DYNAMIC_BAR_CONFIG_KEYS = [
  "enablePatchingVideoPlayer",
  "enableSpeedControlsButton",
  "enableLoopButton",
  "enableChaptersButton",
  "enableCinemaZoomButton",
  "enablePreviousNextButtons",
  "enableMPButton",
  "enableSwapMPWithPIP",
  "enableSuperThanksButton",
];
// fn -> bit flags (1: FEATURED_ACTION, 2: PLAYBACK_SETTINGS, 4: CONTAINER_MARKER, 8: transport helpers).
// A function's source never changes, so each one is stringified once across scans and retries.
const fnFlagCache = new WeakMap();
let customUIInitialized = false;
let containerRef = null;
let patchedRef = null;
let origContainerFn = null;
let retryTimer = null;
let attempts = 0;
const MAX_ATTEMPTS = 10;

export function isPlayerBarPatched() {
  return !!(customUIInitialized && configRead("enablePatchingVideoPlayer"));
}

function findPropertyDescriptor(node, key) {
  var cur = node;
  var depth = 0;
  while (cur && depth < 16) {
    var desc = null;
    try {
      desc = Object.getOwnPropertyDescriptor(cur, key);
    } catch (e) {
      return null;
    }
    if (desc) return desc;
    try {
      cur = Object.getPrototypeOf(cur);
    } catch (e2) {
      return null;
    }
    depth += 1;
  }
  return null;
}

function safeRead(node, key) {
  if (!node || (typeof node !== "object" && typeof node !== "function")) {
    return { ok: false, value: undefined };
  }
  var desc = findPropertyDescriptor(node, key);
  if (desc && (typeof desc.get === "function" || typeof desc.set === "function")) {
    return { ok: false, value: undefined };
  }
  try {
    return { ok: true, value: node[key] };
  } catch (e) {
    return { ok: false, value: undefined };
  }
}

// Returns the Map/Set iterator, or null when the value only looks like one.
// A Proxy over a Map passes instanceof but throws on the native methods.
function safeIterator(node, method) {
  try {
    return node[method]();
  } catch (e) {
    return null;
  }
}

function makeRef(host, key, fn, isMap) {
  if (!host || key === undefined || typeof fn !== "function") return null;
  return {
    host: host,
    key: key,
    fn: fn,
    write: function (replacement) {
      try {
        if (isMap) {
          host.set(key, replacement);
          return host.get(key) === replacement;
        }
        host[key] = replacement;
        return host[key] === replacement;
      } catch (e) {
        return false;
      }
    },
  };
}

// Single-pass BFS over window._yttv so direct own properties (such as minified
// 2026 Leanback window._yttv.fW) are inspected at depth 1 before descending into
// nested objects or prototypes. Matches functions referencing PLAYBACK_SETTINGS
// + transport/engagement helpers (or FEATURED_ACTION / legacy CONTAINER_MARKER).
function deepFindContainer(maxNodes) {
  var marker = CONTAINER_MARKER;
  var visited = 0;
  var seen = typeof WeakSet === "function" ? new WeakSet() : null;
  var fallbackRef = null;

  function classify(fn) {
    if (visited > maxNodes || typeof fn !== "function") return 0;
    visited += 1;
    var flags = fnFlagCache.get(fn);
    if (flags === undefined) {
      flags = 0;
      try {
        var src = fn.toString();
        if (src.indexOf(FEATURED_ACTION) !== -1) flags |= 1;
        if (src.indexOf(PLAYBACK_SETTINGS) !== -1) flags |= 2;
        if (src.indexOf(marker) !== -1) flags |= 4;
        if (
          src.indexOf("skipNextButton") !== -1 ||
          src.indexOf("skipPreviousButton") !== -1 ||
          src.indexOf("engagementActions") !== -1
        ) {
          flags |= 8;
        }
      } catch (e) {}
      fnFlagCache.set(fn, flags);
    }
    return flags;
  }

  var queue = [{ node: window._yttv, depth: 0, owner: null, ownerKey: undefined, ownerIsMap: false }];
  var head = 0;
  while (head < queue.length && visited <= maxNodes) {
    var frame = queue[head++];
    var node = frame.node;
    var depth = frame.depth;
    if (!node || depth > 8) continue;
    var tNode = typeof node;
    if (tNode !== "object" && tNode !== "function") continue;
    if (seen) {
      if (seen.has(node)) continue;
      seen.add(node);
    }

    if (tNode === "function") {
      var flags = classify(node);
      var isStrongMatch =
        ((flags & 2) !== 0 && ((flags & 1) !== 0 || (flags & 4) !== 0 || (flags & 8) !== 0)) ||
        ((flags & 1) !== 0 && (flags & 4) !== 0);
      var isFallbackMatch = (flags & 2) !== 0 || (flags & 1) !== 0;
      if (isStrongMatch || isFallbackMatch) {
        var ref = makeRef(frame.owner, frame.ownerKey, node, frame.ownerIsMap);
        if (ref) {
          if (isStrongMatch) return ref;
          if (!fallbackRef) fallbackRef = ref;
        }
      }
      var protoRead = safeRead(node, "prototype");
      var proto = protoRead.ok ? protoRead.value : null;
      if (proto && typeof proto === "object") {
        queue.push({ node: proto, depth: depth + 1, owner: null, ownerKey: undefined, ownerIsMap: false });
      }
      continue;
    }

    if (typeof Map === "function" && node instanceof Map) {
      var entries = safeIterator(node, "entries");
      if (entries) {
        var step;
        while (!(step = entries.next()).done) {
          if (visited > maxNodes) return fallbackRef;
          queue.push({ node: step.value[1], depth: depth + 1, owner: node, ownerKey: step.value[0], ownerIsMap: true });
        }
      }
      continue;
    }

    if (typeof Set === "function" && node instanceof Set) {
      var values = safeIterator(node, "values");
      if (values) {
        var vStep;
        while (!(vStep = values.next()).done) {
          if (visited > maxNodes) return fallbackRef;
          queue.push({ node: vStep.value, depth: depth + 1, owner: null, ownerKey: undefined, ownerIsMap: false });
        }
      }
      continue;
    }

    var markerRead = safeRead(node, marker);
    if (markerRead.ok && markerRead.value !== undefined) {
      queue.push({ node: markerRead.value, depth: depth + 1, owner: node, ownerKey: marker, ownerIsMap: false });
    }
    var keys = Object.keys(node);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === marker) continue;
      var read = safeRead(node, k);
      if (!read.ok || !read.value) continue;
      queue.push({ node: read.value, depth: depth + 1, owner: node, ownerKey: k, ownerIsMap: false });
    }
  }
  return fallbackRef;
}

function getContainerClass() {
  if (containerRef && typeof containerRef.fn === "function") return containerRef;
  containerRef = deepFindContainer(20000);
  return containerRef;
}

function buildPipOrMpCommand() {
  var swapPip = !!configRead("enableSwapMPWithPIP");
  return {
    type: "TRANSPORT_CONTROLS_BUTTON_TYPE_PIP",
    button: {
      buttonRenderer: ButtonRenderer(
        false,
        swapPip ? t("player.pictureInPicture") : t("player.miniPlayer"),
        "CLEAR_COOKIES",
        {
          customAction: {
            action: swapPip ? "ENTER_PIP" : "ENTER_MP",
          },
        },
      ),
    },
  };
}

function cancelRetryTimer() {
  if (retryTimer) {
    if (typeof retryTimer === "function") retryTimer();
    else clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function restoreOriginalContainer() {
  cancelRetryTimer();
  if (patchedRef && typeof origContainerFn === "function") {
    try {
      patchedRef.write(origContainerFn);
    } catch (e) {}
  }
  patchedRef = null;
  origContainerFn = null;
  containerRef = null;
  customUIInitialized = false;
}

function applyPatches() {
  if (customUIInitialized || !configRead("enablePatchingVideoPlayer")) return false;
  if (!window._yttv) return false;

  const ref = getContainerClass();
  if (!ref || typeof ref.write !== "function") return false;

  try {
    const origMethod = ref.fn;
    // The original's source never changes, so its class check and assignment
    // analysis run once (on first construction), not for every instance.
    let origSource = null;
    let origIsClass = false;
    let assignedFunctions = null;

    function YtlrPlayerActionsContainer() {
      const args = Array.prototype.slice.call(arguments);
      if (origSource === null) {
        origSource = origMethod.toString();
        origIsClass = /^class\s/.test(origSource);
      }
      const isClass = origIsClass;

      function constructAsNew(ctor, argsList) {
        if (typeof Reflect !== "undefined" && typeof Reflect.construct === "function") {
          return Reflect.construct(ctor, argsList, YtlrPlayerActionsContainer);
        }
        return new origMethod(...argsList);
      }

      if (!(this instanceof YtlrPlayerActionsContainer)) {
        if (isClass) return constructAsNew(origMethod, args);
        return origMethod.apply(this, args);
      }

      let inst;
      if (isClass) inst = constructAsNew(origMethod, args);
      else {
        origMethod.apply(this, args);
        inst = this;
      }

      try {
        const functions =
          assignedFunctions || (assignedFunctions = extractAssignedFunctions(origSource));

        const settingActionGroup = functions
          .find((func) => func.rhs.includes("TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS"))
          ?.left?.split(".")[1];

        if (settingActionGroup) {
          const origSettingActionGroup = inst[settingActionGroup];
          if (typeof origSettingActionGroup === "function") {
            inst[settingActionGroup] = function () {
              const raw = origSettingActionGroup.apply(this, arguments);
              if (!configRead("enablePatchingVideoPlayer") || !Array.isArray(raw)) return raw;
              const res = raw.slice();
              if (
                configRead("enableMPButton") &&
                !res.find((item) => item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_PIP")
              ) {
                const settingsIdx = res.findIndex(
                  (item) => item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS",
                );
                if (settingsIdx !== -1) res.splice(settingsIdx, 0, buildPipOrMpCommand());
              }
              if (
                configRead("enableLoopButton") === true &&
                !res.find((item) => item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_LOOP")
              ) {
                const settingsIdx = res.findIndex(
                  (item) => item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS",
                );
                if (settingsIdx !== -1) {
                  res.splice(settingsIdx, 0, {
                    type: "TRANSPORT_CONTROLS_BUTTON_TYPE_LOOP",
                    button: {
                      buttonRenderer: ButtonRenderer(
                        false,
                        getLoopButtonLabel(t),
                        "REFRESH",
                        {
                          customAction: { action: "AXO_CYCLE_LOOP" },
                        },
                      ),
                    },
                  });
                }
              }
              if (
                configRead("enableChaptersButton") === true &&
                configRead("enableChapterStrip") !== false &&
                (typeof hasChaptersForVideo !== "function" || hasChaptersForVideo()) &&
                !res.find((item) => item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_CHAPTERS")
              ) {
                const settingsIdx = res.findIndex(
                  (item) => item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS",
                );
                if (settingsIdx !== -1) {
                  res.splice(settingsIdx, 0, {
                    type: "TRANSPORT_CONTROLS_BUTTON_TYPE_CHAPTERS",
                    button: {
                      buttonRenderer: ButtonRenderer(
                        false,
                        t("player.chapters") || "Chapters",
                        "PLAYLISTS",
                        {
                          customAction: { action: "AXO_OPEN_CHAPTER_STRIP" },
                        },
                      ),
                    },
                  });
                }
              }
              if (
                configRead("enableCinemaZoomButton") === true &&
                !res.find((item) => item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_CINEMA_ZOOM")
              ) {
                const settingsIdx = res.findIndex(
                  (item) => item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS",
                );
                if (settingsIdx !== -1) {
                  res.splice(settingsIdx, 0, {
                    type: "TRANSPORT_CONTROLS_BUTTON_TYPE_CINEMA_ZOOM",
                    button: {
                      buttonRenderer: ButtonRenderer(
                        false,
                        t("player.cinemaZoom") || "Cinema Zoom",
                        "SCREEN_SWITCH",
                        {
                          customAction: { action: "AXO_CYCLE_CINEMA_ZOOM" },
                        },
                      ),
                    },
                  });
                }
              }
              return res;
            };
          }
        }

        const previousButtonName = functions
          .find((func) => {
            if (!func.rhs.includes("skipNextButton")) return false;
            return func.rhs.indexOf("skipPreviousButton") > func.rhs.indexOf("skipNextButton");
          })
          ?.left?.split(".")[1];

        const nextButtonName = functions
          .find((func) => {
            if (!func.rhs.includes("skipPreviousButton")) return false;
            return func.rhs.indexOf("skipNextButton") > func.rhs.indexOf("skipPreviousButton");
          })
          ?.left?.split(".")[1];

        const engagementActionButton = functions
          .find((func) => func.rhs.includes("props.data.engagementActions"))
          ?.left?.split(".")[1];

        if (engagementActionButton) {
          const origEngagementActionButton = inst[engagementActionButton];
          if (typeof origEngagementActionButton === "function") {
            inst[engagementActionButton] = function () {
              const raw = origEngagementActionButton.apply(this, arguments);
              if (!configRead("enablePatchingVideoPlayer") || !Array.isArray(raw)) return raw;
              let res = raw.slice();
              if (
                configRead("enableSpeedControlsButton") &&
                (typeof isSpeedControlAllowed !== "function" || isSpeedControlAllowed()) &&
                !res.find((item) => item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_SPEED")
              ) {
                res.push({
                  type: "TRANSPORT_CONTROLS_BUTTON_TYPE_SPEED",
                  button: {
                    buttonRenderer: ButtonRenderer(
                      false,
                      t("player.speedControls"),
                      "SLOW_MOTION_VIDEO",
                      {
                        customAction: { action: "AXO_SPEED_SETTINGS_SHOW" },
                      },
                    ),
                  },
                });
              }
              if (!configRead("enableSuperThanksButton")) {
                res = res.filter(
                  (item) =>
                    item.type !== "TRANSPORT_CONTROLS_BUTTON_TYPE_SUPER_THANKS" &&
                    item.type !== "TRANSPORT_CONTROLS_BUTTON_TYPE_SHOPPING",
                );
              }
              return res;
            };
          }
        }

        if (previousButtonName && nextButtonName) {
          const origPreviousButton = inst[previousButtonName];
          const origNextButton = inst[nextButtonName];
          inst[previousButtonName] = function () {
            if (configRead("enablePatchingVideoPlayer") && configRead("enablePreviousNextButtons")) {
              return ButtonRenderer(false, t("player.previous"), "SKIP_PREVIOUS", {
                signalAction: { signal: "PLAYER_PLAY_PREVIOUS" },
              });
            }
            return typeof origPreviousButton === "function"
              ? origPreviousButton.apply(this, arguments)
              : undefined;
          };
          inst[nextButtonName] = function () {
            if (configRead("enablePatchingVideoPlayer") && configRead("enablePreviousNextButtons")) {
              return ButtonRenderer(false, t("player.next"), "SKIP_NEXT", {
                signalAction: { signal: "PLAYER_PLAY_NEXT" },
              });
            }
            return typeof origNextButton === "function"
              ? origNextButton.apply(this, arguments)
              : undefined;
          };
        }
      } catch (e) {
        console.warn("[AxoTube:customUI] Custom UI patching failed:", e);
      }

      return inst;
    }

    YtlrPlayerActionsContainer.prototype = origMethod.prototype;
    if (!ref.write(YtlrPlayerActionsContainer)) {
      containerRef = null;
      return false;
    }
    patchedRef = ref;
    origContainerFn = origMethod;
    ref.fn = YtlrPlayerActionsContainer;
    customUIInitialized = true;
    return true;
  } catch (e) {
    console.error("[AxoTube:customUI] Custom UI apply failed:", e);
    containerRef = null;
    return false;
  }
}

function schedulePatchRetry(reset) {
  if (customUIInitialized || !configRead("enablePatchingVideoPlayer")) return;
  if (reset) attempts = 0;
  if (retryTimer) return;
  var runRetry = function () {
    retryTimer = null;
    attempts += 1;
    if (applyPatches()) return;
    if (attempts < MAX_ATTEMPTS) schedulePatchRetry(false);
  };
  retryTimer = typeof scheduleTimeout === "function" ? scheduleTimeout(runRetry, 500) : setTimeout(runRetry, 500);
}

function startPatching() {
  if (applyPatches()) return;
  schedulePatchRetry(true);
}

let customUIBooted = false;
let customUIDomListener = null;
let customUIConfigListener = null;
let customUIRouteUnsub = null;

function retryOnWatchRoute() {
  if (customUIInitialized || !configRead("enablePatchingVideoPlayer")) return;
  var hash = typeof location !== "undefined" && location ? String(location.hash || "") : "";
  if (/#\/watch/i.test(hash)) {
    startPatching();
  }
}

export function initCustomUI() {
  if (customUIBooted) return;
  customUIBooted = true;
  if (typeof document !== "undefined" && (document.readyState === "complete" || document.readyState === "interactive")) {
    startPatching();
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    customUIDomListener = startPatching;
    window.addEventListener("DOMContentLoaded", customUIDomListener);
  }
  if (typeof onWatchEnter === "function") {
    customUIRouteUnsub = onWatchEnter(function () {
      if (!customUIInitialized) startPatching();
    });
  } else if (typeof subscribeRoute === "function") {
    customUIRouteUnsub = subscribeRoute(retryOnWatchRoute);
  }
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    customUIConfigListener = function (event) {
      var key = event && event.detail ? event.detail.key : null;
      if (!key || DYNAMIC_BAR_CONFIG_KEYS.indexOf(key) === -1) return;
      if (key === "enablePatchingVideoPlayer") {
        if (event.detail.value) {
          containerRef = null;
          startPatching();
        } else {
          restoreOriginalContainer();
        }
        return;
      }
      if (configRead("enablePatchingVideoPlayer") && !customUIInitialized) {
        containerRef = null;
        schedulePatchRetry(true);
      }
    };
    configChangeEmitter.addEventListener("configChange", customUIConfigListener);
  }
}

export function destroyCustomUI() {
  customUIBooted = false;
  restoreOriginalContainer();
  if (typeof customUIRouteUnsub === "function") {
    try {
      customUIRouteUnsub();
    } catch (e) {}
    customUIRouteUnsub = null;
  }
  if (customUIDomListener && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("DOMContentLoaded", customUIDomListener);
    customUIDomListener = null;
  }
  if (customUIConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", customUIConfigListener);
    customUIConfigListener = null;
  }
}
