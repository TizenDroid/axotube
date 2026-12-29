// Custom UI for video player
import { t } from "../translations/t.js";
import { extractAssignedFunctions } from "../utils/ASTParser.js";
import { configRead, configChangeEmitter } from "../config.js";
import { ButtonRenderer } from "./ytUI.js";
import { isSpeedControlAllowed } from "./speedUI.js";
import { getLoopButtonLabel, hasChaptersForVideo } from "../chunks/watchLazy.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { onWatchEnter, onWatchLeave } from "../shared/playerLifecycle.js";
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
  "hideAskAiButton",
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

function safeReadOwn(node, key) {
  if (!node || (typeof node !== "object" && typeof node !== "function")) {
    return { ok: false, value: undefined };
  }
  if (!Object.prototype.hasOwnProperty.call(node, key)) {
    return { ok: false, value: undefined };
  }
  var desc = null;
  try {
    desc = Object.getOwnPropertyDescriptor(node, key);
  } catch (e) {
    return { ok: false, value: undefined };
  }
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
        if (src.length >= 80) {
          if (src.indexOf(PLAYBACK_SETTINGS) !== -1) flags |= 2;
          if (src.indexOf(FEATURED_ACTION) !== -1) flags |= 1;
          if ((flags & 3) !== 0 && src.indexOf(marker) !== -1) flags |= 4;
          if (
            (flags & 2) !== 0 &&
            (flags & 5) === 0 &&
            (src.indexOf("skipNextButton") !== -1 ||
              src.indexOf("skipPreviousButton") !== -1 ||
              src.indexOf("engagementActions") !== -1 ||
              src.indexOf("leftActions") !== -1 ||
              src.indexOf("centerActions") !== -1 ||
              src.indexOf("rightActions") !== -1 ||
              src.indexOf("leadingActions") !== -1 ||
              src.indexOf("trailingActions") !== -1 ||
              src.indexOf("secondaryActions") !== -1 ||
              src.indexOf("transportControls") !== -1)
          ) {
            flags |= 8;
          }
        }
      } catch (e) {}
      fnFlagCache.set(fn, flags);
    }
    return flags;
  }

  var queue = [{ node: window._yttv, depth: 0, owner: null, ownerKey: undefined, ownerIsMap: false }];
  var head = 0;
  var winRef = typeof window !== "undefined" ? window : null;
  var docRef = typeof document !== "undefined" ? document : null;
  var objProto = Object.prototype;
  var fnProto = Function.prototype;
  var arrProto = Array.prototype;
  while (head < queue.length && visited <= maxNodes) {
    var frame = queue[head++];
    var node = frame.node;
    var depth = frame.depth;
    if (!node || depth > 8) continue;
    var tNode = typeof node;
    if (tNode !== "object" && tNode !== "function") continue;
    if (node === winRef || node === docRef || node === objProto || node === fnProto || node === arrProto) continue;
    if (tNode === "object" && (node.nodeType || node instanceof Date || node instanceof RegExp || node instanceof Error)) continue;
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
      var protoRead = safeReadOwn(node, "prototype");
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

    var markerRead = safeReadOwn(node, marker);
    if (markerRead.ok && markerRead.value !== undefined) {
      queue.push({ node: markerRead.value, depth: depth + 1, owner: node, ownerKey: marker, ownerIsMap: false });
    }
    var keys = Object.keys(node);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === marker) continue;
      var read = safeReadOwn(node, k);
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

function buildPipOrMpCommand(swapPip, label) {
  return {
    type: "TRANSPORT_CONTROLS_BUTTON_TYPE_PIP",
    button: {
      buttonRenderer: ButtonRenderer(
        false,
        label,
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

function isValidNativeButtonRenderer(obj) {
  if (!obj || typeof obj !== "object") return false;
  return !!(
    obj.icon ||
    obj.buttonRenderer ||
    obj.navigationEndpoint ||
    obj.serviceEndpoint ||
    obj.command ||
    obj.trackingParams ||
    obj.accessibilityData ||
    obj.accessibility ||
    typeof obj.isDisabled === "boolean" ||
    obj.text ||
    obj.title ||
    obj.style ||
    obj.buttonViewModel ||
    obj.onTap ||
    obj.rendererContext
  );
}

function shallowArrayEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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

        const settingActionGroup = (
          functions.find((func) => func.rhs.includes("TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS")) ||
          functions.find(
            (func) =>
              func.rhs.includes("rightActions") ||
              func.rhs.includes("trailingActions") ||
              func.rhs.includes("secondaryActions") ||
              func.rhs.includes("overflowActions"),
          )
        )?.left?.split(".")[1];

        const engagementActionButton = (
          functions.find((func) => func.rhs.includes("props.data.engagementActions")) ||
          functions.find(
            (func) =>
              func.left?.split(".")[1] !== settingActionGroup &&
              (func.rhs.includes("engagementActions") ||
                func.rhs.includes("leftActions") ||
                func.rhs.includes("leadingActions") ||
                func.rhs.includes("primaryActions")),
          )
        )?.left?.split(".")[1];

        function insertBeforeSettingsOrPush(list, entry) {
          const settingsIdx = list.findIndex(
            (item) => item && item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS",
          );
          if (settingsIdx !== -1) list.splice(settingsIdx, 0, entry);
          else list.push(entry);
        }

        // Per-instance memoized button entry builders so Kabuki's Incremental DOM
        // reconciliation always sees stable === object references across renders.
        let cachedSpeedEntry = null;
        let cachedSpeedLabel = null;
        function buildSpeedButtonEntry() {
          const label = t("player.speedControls");
          if (!cachedSpeedEntry || cachedSpeedLabel !== label) {
            cachedSpeedLabel = label;
            cachedSpeedEntry = {
              type: "TRANSPORT_CONTROLS_BUTTON_TYPE_SPEED",
              button: {
                buttonRenderer: ButtonRenderer(
                  false,
                  label,
                  "SLOW_MOTION_VIDEO",
                  {
                    customAction: { action: "AXO_SPEED_SETTINGS_SHOW" },
                  },
                ),
              },
            };
          }
          return cachedSpeedEntry;
        }

        let cachedPipEntry = null;
        let cachedPipKey = null;
        function getMemoizedPipOrMpEntry() {
          const swapPip = !!configRead("enableSwapMPWithPIP");
          const label = swapPip ? t("player.pictureInPicture") : t("player.miniPlayer");
          const key = (swapPip ? "1:" : "0:") + String(label || "");
          if (!cachedPipEntry || cachedPipKey !== key) {
            cachedPipKey = key;
            cachedPipEntry = buildPipOrMpCommand(swapPip, label);
          }
          return cachedPipEntry;
        }

        let cachedLoopEntry = null;
        let cachedLoopLabel = null;
        function getMemoizedLoopEntry() {
          const label = getLoopButtonLabel(t);
          if (!cachedLoopEntry || cachedLoopLabel !== label) {
            cachedLoopLabel = label;
            cachedLoopEntry = {
              type: "TRANSPORT_CONTROLS_BUTTON_TYPE_LOOP",
              button: {
                buttonRenderer: ButtonRenderer(
                  false,
                  label,
                  "SWAP_HORIZ",
                  {
                    customAction: { action: "AXO_CYCLE_LOOP" },
                  },
                ),
              },
            };
          }
          return cachedLoopEntry;
        }

        let cachedChaptersEntry = null;
        let cachedChaptersLabel = null;
        function getMemoizedChaptersEntry() {
          const label = t("player.chapters") || "Chapters";
          if (!cachedChaptersEntry || cachedChaptersLabel !== label) {
            cachedChaptersLabel = label;
            cachedChaptersEntry = {
              type: "TRANSPORT_CONTROLS_BUTTON_TYPE_CHAPTERS",
              button: {
                buttonRenderer: ButtonRenderer(
                  false,
                  label,
                  "PLAYLISTS",
                  {
                    customAction: { action: "AXO_OPEN_CHAPTER_STRIP" },
                  },
                ),
              },
            };
          }
          return cachedChaptersEntry;
        }

        let cachedCinemaZoomEntry = null;
        let cachedCinemaZoomLabel = null;
        function getMemoizedCinemaZoomEntry() {
          const label = t("player.cinemaZoom") || "Cinema Zoom";
          if (!cachedCinemaZoomEntry || cachedCinemaZoomLabel !== label) {
            cachedCinemaZoomLabel = label;
            cachedCinemaZoomEntry = {
              type: "TRANSPORT_CONTROLS_BUTTON_TYPE_CINEMA_ZOOM",
              button: {
                buttonRenderer: ButtonRenderer(
                  false,
                  label,
                  "SCREEN_SWITCH",
                  {
                    customAction: { action: "AXO_CYCLE_CINEMA_ZOOM" },
                  },
                ),
              },
            };
          }
          return cachedCinemaZoomEntry;
        }

        if (settingActionGroup) {
          const origSettingActionGroup = inst[settingActionGroup];
          if (typeof origSettingActionGroup === "function") {
            let lastSettingResult = null;
            const settingCacheByRaw = typeof WeakMap === "function" ? new WeakMap() : null;
            inst[settingActionGroup] = function () {
              const raw = origSettingActionGroup.apply(this, arguments);
              if (!configRead("enablePatchingVideoPlayer") || !Array.isArray(raw)) return raw;
              const res = raw.slice();
              if (
                configRead("enableMPButton") &&
                !res.find((item) => item && item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_PIP")
              ) {
                insertBeforeSettingsOrPush(res, getMemoizedPipOrMpEntry());
              }
              if (
                configRead("enableLoopButton") === true &&
                !res.find((item) => item && item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_LOOP")
              ) {
                insertBeforeSettingsOrPush(res, getMemoizedLoopEntry());
              }
              if (
                configRead("enableChaptersButton") === true &&
                configRead("enableChapterStrip") !== false &&
                (typeof hasChaptersForVideo !== "function" || hasChaptersForVideo()) &&
                !res.find((item) => item && item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_CHAPTERS")
              ) {
                insertBeforeSettingsOrPush(res, getMemoizedChaptersEntry());
              }
              if (
                configRead("enableCinemaZoomButton") === true &&
                !res.find((item) => item && item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_CINEMA_ZOOM")
              ) {
                insertBeforeSettingsOrPush(res, getMemoizedCinemaZoomEntry());
              }
              // 2026 3-section bar fallback: if engagement group is absent, place Speed here.
              if (
                !engagementActionButton &&
                configRead("enableSpeedControlsButton") &&
                (typeof isSpeedControlAllowed !== "function" || isSpeedControlAllowed()) &&
                !res.find((item) => item && item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_SPEED")
              ) {
                insertBeforeSettingsOrPush(res, buildSpeedButtonEntry());
              }
              if (res.length === raw.length && shallowArrayEqual(raw, res)) {
                return raw;
              }
              if (settingCacheByRaw) {
                const cachedByRaw = settingCacheByRaw.get(raw);
                if (cachedByRaw && shallowArrayEqual(cachedByRaw, res)) {
                  lastSettingResult = cachedByRaw;
                  return cachedByRaw;
                }
              }
              if (lastSettingResult && shallowArrayEqual(lastSettingResult, res)) {
                if (settingCacheByRaw) settingCacheByRaw.set(raw, lastSettingResult);
                return lastSettingResult;
              }
              lastSettingResult = res;
              if (settingCacheByRaw) settingCacheByRaw.set(raw, res);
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

        if (engagementActionButton) {
          const origEngagementActionButton = inst[engagementActionButton];
          if (typeof origEngagementActionButton === "function") {
            let lastEngagementResult = null;
            const engagementCacheByRaw = typeof WeakMap === "function" ? new WeakMap() : null;
            inst[engagementActionButton] = function () {
              const raw = origEngagementActionButton.apply(this, arguments);
              if (!configRead("enablePatchingVideoPlayer") || !Array.isArray(raw)) return raw;
              let res = raw.slice();
              if (
                configRead("enableSpeedControlsButton") &&
                (typeof isSpeedControlAllowed !== "function" || isSpeedControlAllowed()) &&
                !res.find((item) => item && item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_SPEED")
              ) {
                res.push(buildSpeedButtonEntry());
              }
              if (!configRead("enableSuperThanksButton")) {
                res = res.filter(
                  (item) =>
                    item &&
                    item.type !== "TRANSPORT_CONTROLS_BUTTON_TYPE_SUPER_THANKS" &&
                    item.type !== "TRANSPORT_CONTROLS_BUTTON_TYPE_SHOPPING",
                );
              }
              if (configRead("hideAskAiButton") !== false) {
                res = res.filter(
                  (item) =>
                    item &&
                    item.type !== "TRANSPORT_CONTROLS_BUTTON_TYPE_ASK" &&
                    item.type !== "TRANSPORT_CONTROLS_BUTTON_TYPE_YOUCHAT_BUTTON",
                );
              }
              if (res.length === raw.length && shallowArrayEqual(raw, res)) {
                return raw;
              }
              if (engagementCacheByRaw) {
                const cachedByRaw = engagementCacheByRaw.get(raw);
                if (cachedByRaw && shallowArrayEqual(cachedByRaw, res)) {
                  lastEngagementResult = cachedByRaw;
                  return cachedByRaw;
                }
              }
              if (lastEngagementResult && shallowArrayEqual(lastEngagementResult, res)) {
                if (engagementCacheByRaw) engagementCacheByRaw.set(raw, lastEngagementResult);
                return lastEngagementResult;
              }
              lastEngagementResult = res;
              if (engagementCacheByRaw) engagementCacheByRaw.set(raw, res);
              return res;
            };
          }
        }

        if (previousButtonName && nextButtonName) {
          const origPreviousButton = inst[previousButtonName];
          const origNextButton = inst[nextButtonName];
          let cachedPrevBtn = null;
          let cachedPrevLabel = null;
          let cachedNextBtn = null;
          let cachedNextLabel = null;

          inst[previousButtonName] = function () {
            const nativePrev =
              typeof origPreviousButton === "function"
                ? origPreviousButton.apply(this, arguments)
                : undefined;
            if (configRead("enablePatchingVideoPlayer") && configRead("enablePreviousNextButtons")) {
              if (isValidNativeButtonRenderer(nativePrev)) {
                return nativePrev;
              }
              const label = t("player.previous");
              if (!cachedPrevBtn || cachedPrevLabel !== label) {
                cachedPrevLabel = label;
                cachedPrevBtn = ButtonRenderer(false, label, "SKIP_PREVIOUS", {
                  signalAction: { signal: "PLAYER_PLAY_PREVIOUS" },
                });
              }
              return cachedPrevBtn;
            }
            return nativePrev;
          };

          inst[nextButtonName] = function () {
            const nativeNext =
              typeof origNextButton === "function"
                ? origNextButton.apply(this, arguments)
                : undefined;
            if (configRead("enablePatchingVideoPlayer") && configRead("enablePreviousNextButtons")) {
              if (isValidNativeButtonRenderer(nativeNext)) {
                return nativeNext;
              }
              const label = t("player.next");
              if (!cachedNextBtn || cachedNextLabel !== label) {
                cachedNextLabel = label;
                cachedNextBtn = ButtonRenderer(false, label, "SKIP_NEXT", {
                  signalAction: { signal: "PLAYER_PLAY_NEXT" },
                });
              }
              return cachedNextBtn;
            }
            return nativeNext;
          };
        }
      } catch (e) {
        console.warn("[AxoTube:customUI] Custom UI patching failed:", e);
      }

      return inst;
    }

    YtlrPlayerActionsContainer.prototype = origMethod.prototype;
    if (typeof Object.setPrototypeOf === "function") {
      try {
        Object.setPrototypeOf(YtlrPlayerActionsContainer, origMethod);
      } catch (eProto) {}
    }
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

function isOnWatchRoute() {
  var hash = typeof location !== "undefined" && location ? String(location.hash || "") : "";
  return /#\/watch/i.test(hash);
}

function schedulePatchRetry(reset) {
  if (customUIInitialized || !configRead("enablePatchingVideoPlayer")) return;
  if (reset) attempts = 0;
  if (retryTimer) return;
  var runRetry = function () {
    retryTimer = null;
    if (!isOnWatchRoute()) return;
    attempts += 1;
    if (applyPatches()) return;
    if (attempts < MAX_ATTEMPTS) schedulePatchRetry(false);
  };
  var delayMs = Math.min(250 * Math.pow(2, Math.min(attempts, 3)), 2000);
  retryTimer = typeof scheduleTimeout === "function" ? scheduleTimeout(runRetry, delayMs) : setTimeout(runRetry, delayMs);
}

function startPatching() {
  if (applyPatches()) return;
  schedulePatchRetry(true);
}

let customUIBooted = false;
let customUIDomListener = null;
let customUIConfigListener = null;
let customUIRouteUnsub = null;
let customUILeaveUnsub = null;
let deferPatchTimer = null;
let deferVideoEl = null;
let deferVideoHandler = null;
let cachedContainerRef = null;
let cachedYttvRoot = null;
var WATCH_DEFER_MS = 800;

function cancelDeferredWatchPatch() {
  if (deferPatchTimer) {
    if (typeof deferPatchTimer === "function") deferPatchTimer();
    else clearTimeout(deferPatchTimer);
    deferPatchTimer = null;
  }
  if (deferVideoEl && deferVideoHandler && typeof deferVideoEl.removeEventListener === "function") {
    try {
      deferVideoEl.removeEventListener("loadeddata", deferVideoHandler);
      deferVideoEl.removeEventListener("canplay", deferVideoHandler);
    } catch (e) {}
  }
  deferVideoEl = null;
  deferVideoHandler = null;
}

function scheduleDeferredWatchPatch() {
  if (customUIInitialized || !configRead("enablePatchingVideoPlayer")) return;
  if (!isOnWatchRoute()) return;
  // Repeat video or already-cached constructor: reuse cached ref with 0ms _yttv scan.
  if (cachedContainerRef && typeof window !== "undefined" && window._yttv === cachedYttvRoot) {
    containerRef = cachedContainerRef;
    startPatching();
    return;
  }
  if (deferPatchTimer) return;
  var run = function () {
    cancelDeferredWatchPatch();
    if (customUIInitialized || !configRead("enablePatchingVideoPlayer") || !isOnWatchRoute()) return;
    startPatching();
    if (containerRef && typeof window !== "undefined") {
      cachedContainerRef = containerRef;
      cachedYttvRoot = window._yttv;
    }
  };
  var video = null;
  try {
    if (typeof document !== "undefined" && typeof document.getElementsByTagName === "function") {
      var vids = document.getElementsByTagName("video");
      if (vids && vids.length) video = vids[0];
    }
  } catch (e) {}
  if (video && typeof video.readyState === "number" && video.readyState >= 2) {
    // Video already playable: run on a short idle turn instead of blocking the watch-enter frame.
    deferPatchTimer = typeof scheduleTimeout === "function" ? scheduleTimeout(run, 16) : setTimeout(run, 16);
    return;
  }
  if (video && typeof video.addEventListener === "function") {
    deferVideoEl = video;
    deferVideoHandler = run;
    try {
      video.addEventListener("loadeddata", run);
      video.addEventListener("canplay", run);
    } catch (e2) {}
  }
  deferPatchTimer =
    typeof scheduleTimeout === "function" ? scheduleTimeout(run, WATCH_DEFER_MS) : setTimeout(run, WATCH_DEFER_MS);
}

function retryOnWatchRoute() {
  if (customUIInitialized || !configRead("enablePatchingVideoPlayer")) return;
  if (isOnWatchRoute()) {
    scheduleDeferredWatchPatch();
  } else {
    cancelDeferredWatchPatch();
  }
}

export function initCustomUI() {
  if (customUIBooted) return;
  customUIBooted = true;
  if (isOnWatchRoute() && configRead("enablePatchingVideoPlayer")) {
    scheduleDeferredWatchPatch();
  }
  if (
    !customUIInitialized &&
    typeof document !== "undefined" &&
    document.readyState === "loading" &&
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
  ) {
    customUIDomListener = function () {
      if (isOnWatchRoute() && configRead("enablePatchingVideoPlayer")) {
        scheduleDeferredWatchPatch();
      }
    };
    window.addEventListener("DOMContentLoaded", customUIDomListener);
  }
  if (typeof onWatchEnter === "function") {
    customUIRouteUnsub = onWatchEnter(function () {
      if (!customUIInitialized && configRead("enablePatchingVideoPlayer")) {
        scheduleDeferredWatchPatch();
      }
    });
  } else if (typeof subscribeRoute === "function") {
    customUIRouteUnsub = subscribeRoute(retryOnWatchRoute);
  }
  if (typeof onWatchLeave === "function") {
    customUILeaveUnsub = onWatchLeave(function () {
      cancelDeferredWatchPatch();
      cancelRetryTimer();
    });
  }
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    customUIConfigListener = function (event) {
      var key = event && event.detail ? event.detail.key : null;
      if (!key || DYNAMIC_BAR_CONFIG_KEYS.indexOf(key) === -1) return;
      if (key === "enablePatchingVideoPlayer") {
        if (event.detail.value) {
          containerRef = cachedContainerRef && typeof window !== "undefined" && window._yttv === cachedYttvRoot ? cachedContainerRef : null;
          if (isOnWatchRoute()) scheduleDeferredWatchPatch();
        } else {
          cancelDeferredWatchPatch();
          restoreOriginalContainer();
        }
        return;
      }
      if (configRead("enablePatchingVideoPlayer") && !customUIInitialized && isOnWatchRoute()) {
        containerRef = null;
        scheduleDeferredWatchPatch();
      }
    };
    configChangeEmitter.addEventListener("configChange", customUIConfigListener);
  }
}

export function destroyCustomUI() {
  customUIBooted = false;
  cancelDeferredWatchPatch();
  restoreOriginalContainer();
  if (typeof customUIRouteUnsub === "function") {
    try {
      customUIRouteUnsub();
    } catch (e) {}
    customUIRouteUnsub = null;
  }
  if (typeof customUILeaveUnsub === "function") {
    try {
      customUILeaveUnsub();
    } catch (e2) {}
    customUILeaveUnsub = null;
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
