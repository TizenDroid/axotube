// Custom UI for video player
import { t } from "../translations/t.js";
import { extractAssignedFunctions } from "../utils/ASTParser.js";
import { configRead, configChangeEmitter } from "../config.js";
import { ButtonRenderer } from "./ytUI.js";
import { isSpeedControlAllowed } from "./speedUI.js";
import { getLoopButtonLabel } from "../chunks/watchLazy.js";
import { scheduleTimeout } from "../shared/scheduler.js";

const FEATURED_ACTION = "TRANSPORT_CONTROLS_BUTTON_TYPE_FEATURED_ACTION";
const CONTAINER_MARKER = "YtlrPlayerActionsContainer";
// fn -> bit flags (1: has FEATURED_ACTION, 2: has CONTAINER_MARKER). A function's
// source never changes, so each one is stringified once across scans and retries.
const fnFlagCache = new WeakMap();
let customUIInitialized = false;
let containerRef = null;
let retryTimer = null;
let attempts = 0;
const MAX_ATTEMPTS = 10;

function safeRead(node, key) {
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

function findPlayer() {
  return document.querySelector(".html5-video-player") || document.querySelector("ytlr-player");
}

function makeRef(host, key, fn, isMap) {
  if (!host || key === undefined || typeof fn !== "function") return null;
  return {
    host,
    key,
    fn,
    write(replacement) {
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

function deepFindContainer(maxNodes, strict) {
  var marker = CONTAINER_MARKER;
  var visited = 0;
  var seen = typeof WeakSet === "function" ? new WeakSet() : null;

  function matches(fn) {
    if (visited > maxNodes || typeof fn !== "function") return false;
    visited += 1;
    var flags = fnFlagCache.get(fn);
    if (flags === undefined) {
      flags = 0;
      try {
        var src = fn.toString();
        if (src.indexOf(FEATURED_ACTION) !== -1) flags |= 1;
        if (src.indexOf(marker) !== -1) flags |= 2;
      } catch (e) {}
      fnFlagCache.set(fn, flags);
    }
    return (flags & 1) !== 0 && (!strict || (flags & 2) !== 0);
  }

  var stack = [{ node: window._yttv, depth: 0, owner: null, ownerKey: undefined, ownerIsMap: false }];
  while (stack.length > 0 && visited <= maxNodes) {
    var frame = stack.pop();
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
      if (matches(node)) {
        var ref = makeRef(frame.owner, frame.ownerKey, node, frame.ownerIsMap);
        if (ref) return ref;
      }
      var proto = node.prototype;
      if (proto && typeof proto === "object") {
        stack.push({ node: proto, depth: depth + 1, owner: null, ownerKey: undefined, ownerIsMap: false });
      }
      continue;
    }

    if (typeof Map === "function" && node instanceof Map) {
      var entries = safeIterator(node, "entries");
      if (entries) {
        var step;
        while (!(step = entries.next()).done) {
          if (visited > maxNodes) return null;
          stack.push({ node: step.value[1], depth: depth + 1, owner: node, ownerKey: step.value[0], ownerIsMap: true });
        }
      }
      continue;
    }

    if (typeof Set === "function" && node instanceof Set) {
      var values = safeIterator(node, "values");
      if (values) {
        var vStep;
        while (!(vStep = values.next()).done) {
          if (visited > maxNodes) return null;
          stack.push({ node: vStep.value, depth: depth + 1, owner: null, ownerKey: undefined, ownerIsMap: false });
        }
      }
      continue;
    }

    var keys = Object.keys(node);
    for (var i = keys.length - 1; i >= 0; i--) {
      var k = keys[i];
      if (k === marker) continue;
      var read = safeRead(node, k);
      if (!read.ok || !read.value) continue;
      stack.push({ node: read.value, depth: depth + 1, owner: node, ownerKey: k, ownerIsMap: false });
    }
    var markerRead = safeRead(node, marker);
    if (markerRead.ok && markerRead.value !== undefined) {
      stack.push({ node: markerRead.value, depth: depth + 1, owner: node, ownerKey: marker, ownerIsMap: false });
    }
  }
  return null;
}

function getContainerClass() {
  if (containerRef && typeof containerRef.fn === "function") return containerRef;
  containerRef = deepFindContainer(20000, true) || deepFindContainer(20000, false);
  return containerRef;
}

function applyPatches() {
  if (customUIInitialized || !configRead("enablePatchingVideoPlayer")) return false;
  if (!window._yttv || !findPlayer()) return false;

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
        const pipCommand = {
          type: "TRANSPORT_CONTROLS_BUTTON_TYPE_PIP",
          button: {
            buttonRenderer: ButtonRenderer(
              false,
              configRead("enableSwapMPWithPIP")
                ? t("player.pictureInPicture")
                : t("player.miniPlayer"),
              "CLEAR_COOKIES",
              {
                customAction: {
                  action: configRead("enableSwapMPWithPIP") ? "ENTER_PIP" : "ENTER_MP",
                },
              },
            ),
          },
        };

        const settingActionGroup = functions
          .find((func) => func.rhs.includes("TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS"))
          ?.left?.split(".")[1];

        if (settingActionGroup) {
          const origSettingActionGroup = inst[settingActionGroup];
          if (typeof origSettingActionGroup === "function") {
            inst[settingActionGroup] = function () {
              const res = origSettingActionGroup.apply(this, arguments);
              if (!Array.isArray(res)) return res;
              if (
                configRead("enableMPButton") &&
                !res.find((item) => item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_PIP")
              ) {
                const settingsIdx = res.findIndex(
                  (item) => item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS",
                );
                if (settingsIdx !== -1) res.splice(settingsIdx, 0, pipCommand);
              }
              if (
                configRead("enableLoopButton") !== false &&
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
                        "REPEAT",
                        {
                          customAction: { action: "AXO_CYCLE_LOOP" },
                        },
                      ),
                    },
                  });
                }
              }
              if (
                configRead("enableChaptersButton") !== false &&
                configRead("enableChapterStrip") !== false &&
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
                configRead("enableCinemaZoomButton") !== false &&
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

        if (engagementActionButton && configRead("enableSpeedControlsButton")) {
          const origEngagementActionButton = inst[engagementActionButton];
          if (typeof origEngagementActionButton === "function") {
            inst[engagementActionButton] = function () {
              const res = origEngagementActionButton.apply(this, arguments);
              if (
                (typeof isSpeedControlAllowed !== "function" || isSpeedControlAllowed()) &&
                Array.isArray(res) &&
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
              return res;
            };
          }
        }

        if (!configRead("enableSuperThanksButton") && engagementActionButton) {
          const currentEngagementActionButton = inst[engagementActionButton];
          if (typeof currentEngagementActionButton === "function") {
            inst[engagementActionButton] = function () {
              const res = currentEngagementActionButton.apply(this, arguments);
              if (!Array.isArray(res)) return res;
              return res.filter(
                (item) =>
                  item.type !== "TRANSPORT_CONTROLS_BUTTON_TYPE_SUPER_THANKS" &&
                  item.type !== "TRANSPORT_CONTROLS_BUTTON_TYPE_SHOPPING",
              );
            };
          }
        }

        if (configRead("enablePreviousNextButtons") && previousButtonName && nextButtonName) {
          inst[previousButtonName] = function () {
            return ButtonRenderer(false, t("player.previous"), "SKIP_PREVIOUS", {
              signalAction: { signal: "PLAYER_PLAY_PREVIOUS" },
            });
          };
          inst[nextButtonName] = function () {
            return ButtonRenderer(false, t("player.next"), "SKIP_NEXT", {
              signalAction: { signal: "PLAYER_PLAY_NEXT" },
            });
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

export function initCustomUI() {
  if (customUIBooted) return;
  customUIBooted = true;
  if (typeof document !== "undefined" && (document.readyState === "complete" || document.readyState === "interactive")) {
    startPatching();
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    customUIDomListener = startPatching;
    window.addEventListener("DOMContentLoaded", customUIDomListener);
  }
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    customUIConfigListener = (event) => {
      if (event.detail?.key === "enablePatchingVideoPlayer" && event.detail.value) {
        containerRef = null;
        schedulePatchRetry(true);
      }
    };
    configChangeEmitter.addEventListener("configChange", customUIConfigListener);
  }
}

export function destroyCustomUI() {
  customUIBooted = false;
  if (retryTimer) {
    if (typeof retryTimer === "function") retryTimer();
    else clearTimeout(retryTimer);
    retryTimer = null;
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
