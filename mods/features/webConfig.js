import { getServiceUrl } from "../core/runtimeState.js";
import { nativeHost } from "../shared/nativeHost.js";
import { isWebOS } from "../shared/webos.js";
// Web config sync + phone control bridge.
import { t } from "../translations/t.js";
import {
  configRead,
  configWrite,
  configSnapshot,
  nativeJSONStringify,
  configChangeEmitter,
} from "../config.js";
import { hasNativeResolver, dispatchNativeCommandWhenReady } from "../shared/nativeCommand.js";
import { showToast } from "../ui/ytUI.js";
import { fetchWithTimeout } from "../shared/fetch.js";
import { setPairingInfo, pairingInfoAge } from "../shared/pairingInfo.js";
import { getCurrentTime, getDuration, seekTo } from "../shared/player/controller.js";
import {
  playLocalMediaOverlay,
  controlLocalMediaOverlay,
  isLocalMediaOverlayActive,
} from "./localMediaOverlay.js";

import { handleDevAccessStatus } from "./devAccess.js";
import { listSubscriptionChannels } from "../chunks/settingsLazy.js";
import { listSidebarEntries } from "./sidebarLayout.js";
import { getSleepTimerState, setSleepTimer } from "../chunks/audioModeLazy.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { isNavBusy, getNavBusyRemainingMs } from "../shared/keyDispatcher.js";
import { debugLog } from "../shared/debugLog.js";
const WEB_CONFIG_URL = "http://127.0.0.1:8090";
const POLL_INTERVAL_MS = 5000;
const IDLE_STEP_MS = 2500;
const IDLE_MAX_POLL_INTERVAL_MS = 15000;
// How often the pairing code is re-read while the service answers. It changes only
// when the service restarts, but the phone address can change with the network.
const PAIRING_REFRESH_MS = 60000;
const MAX_POLL_INTERVAL_MS = 300000;
const MAX_CONSECUTIVE_FAILURES = 5;

let appliedRevision = -1;
let configSyncing = false;
let commandPolling = false;
let nowPlayingPushing = false;
let serverConfig = null;
const dirtyKeys = new Set();
let applyingServerConfig = false;
let lastNowPlayingIdentity = "";
let lastNowPlayingPushAt = 0;
// Progress changes every second, so it is posted at most this often, not on every poll.
const NOW_PLAYING_PROGRESS_INTERVAL_MS = 30000;
let pushTimer = null;
let serviceToastShown = false;
let pairingCodeShown = false;
let sharingChannels = false;
let sharingSidebar = false;
let lastExecutedCommandId = null;
let lastExecutedCommandNeedsReload = false;

let pollFailures = 0;
let idlePolls = 0;
let circuitOpen = false;
let onlineListener = null;
let userActivityListener = null;
let pollNowListener = null;

function serviceBaseUrl() {
  const url = getServiceUrl();
  if (typeof url === "string" && url.trim()) {
    return url.trim().replace(/\/+$/, "");
  }
  return WEB_CONFIG_URL;
}

// True when the AxoTube service answers from this page. Decided by what the
// environment provides, not by the user agent: the proxy marks every page it
// serves (APK and WGT alike); the native host and the Tizen web API cover the
// Tizen module. Youtube.com with Tampermonkey has none of these, so it stays off.
function serviceHost() {
  if (typeof window === "undefined") return false;
  return typeof getServiceUrl() === "string" || !!nativeHost() || typeof window.tizen !== "undefined" || isWebOS();
}

const hasResolver = hasNativeResolver;
const dispatchWhenReady = dispatchNativeCommandWhenReady;

// Reads the pairing code and phone addresses into the settings panel's store.
// Never throws: a missing service just leaves the store empty.
function fetchPairingInfo() {
  return fetchWithTimeout(`${serviceBaseUrl()}/api/pairing-code`)
    .then((res) => {
      if (!res.ok) throw new Error(`pairing code HTTP ${res.status}`);
      return res.json();
    })
    .then((data) => {
      setPairingInfo(data);
      return data;
    })
    .catch(() => {
      setPairingInfo(null);
      return null;
    });
}

function showPairingCode() {
  if (pairingCodeShown || !hasResolver()) return;
  fetchPairingInfo().then((data) => {
      if (!data || !data.code || pairingCodeShown) return;
      // The code itself is still read above: the settings panel shows it.
      if (configRead("showPairingToast") === false) return;
      pairingCodeShown = true;
      try {
        const url = Array.isArray(data.urls) && data.urls.length ? data.urls[0] : null;
        showToast(
          t("app.name"),
          url
            ? t("toasts.pairingWithUrl", { url, code: data.code })
            : t("toasts.pairingCodeOnly", { code: data.code }),
        );
      } catch (err) {}
  });
}

let pairingCodeTimer = null;

function showServiceToast() {
  if (serviceToastShown || !serviceHost() || !hasResolver()) return;
  try {
    serviceToastShown = true;
    if (typeof pairingCodeTimer === "function") pairingCodeTimer();
    pairingCodeTimer = scheduleTimeout(() => {
      pairingCodeTimer = null;
      showPairingCode();
    }, 1200);
  } catch (err) {}
}

function valuesEqual(a, b) {
  if (a === b) return true;
  try {
    return nativeJSONStringify(a) === nativeJSONStringify(b);
  } catch (err) {
    return false;
  }
}

function differsFromServer(snapshot) {
  if (!serverConfig) return false;
  const localKeys = Object.keys(snapshot);
  const remoteKeys = Object.keys(serverConfig);
  return (
    localKeys.length !== remoteKeys.length ||
    localKeys.some(
      (key) =>
        !Object.prototype.hasOwnProperty.call(serverConfig, key) ||
        !valuesEqual(snapshot[key], serverConfig[key]),
    )
  );
}

function pushIfChanged() {
  if (!serviceHost() || configSyncing || appliedRevision < 0 || !serverConfig || circuitOpen) return;
  if (dirtyKeys.size === 0) return;
  const snapshot = configSnapshot();
  if (!differsFromServer(snapshot)) {
    dirtyKeys.clear();
    return;
  }

  configSyncing = true;
  fetchWithTimeout(`${serviceBaseUrl()}/api/config/push`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: nativeJSONStringify({ revision: appliedRevision, config: snapshot }),
  })
    .then((res) => {
      if (res.status === 409) return { conflict: true };
      if (!res.ok) throw new Error(`config push HTTP ${res.status}`);
      return res.json();
    })
    .then((data) => {
      if (data && data.conflict) return "conflict";
      if (!data || !data.applied || !Number.isSafeInteger(data.revision)) {
        throw new Error("Config push was not acknowledged");
      }
      appliedRevision = data.revision;
      serverConfig = snapshot;
      const current = configSnapshot();
      dirtyKeys.forEach((key) => {
        if (valuesEqual(current[key], snapshot[key])) dirtyKeys.delete(key);
      });
      return "accepted";
    })
    .catch(() => "failed")
    .then((outcome) => {
      configSyncing = false;
      if (outcome === "conflict") pullAndApply();
      else if (outcome === "accepted" && differsFromServer(configSnapshot())) schedulePush();
    });
}

function schedulePush() {
  if (!serviceHost()) return;
  (typeof noteCompanionActivity === "function" && noteCompanionActivity());
  if (circuitOpen && webConfigActive) {
    resetWebConfigBackoff();
  }
  if (typeof pushTimer === "function") pushTimer();
  pushTimer = scheduleTimeout(pushIfChanged, 250);
}
let webConfigListener = null;
let webConfigPollTimer = null;
let webConfigActive = false;

function pullAndApply() {
  if (!serviceHost() || configSyncing) return;
  configSyncing = true;
  fetchWithTimeout(`${serviceBaseUrl()}/api/config`)
    .then((res) => {
      if (!res.ok) throw new Error(`config pull HTTP ${res.status}`);
      return res.json();
    })
    .then((data) => {
      if (
        !data ||
        !Number.isSafeInteger(data.revision) ||
        data.revision < 0 ||
        !data.config ||
        typeof data.config !== "object" ||
        Array.isArray(data.config)
      )
        return;
      showServiceToast();
      pollFailures = 0;
      circuitOpen = false;
      const revisionChanged = appliedRevision !== -1 && data.revision !== appliedRevision;
      let configChanged = false;
      const changedKeys = [];
      const remote = data.config;
      // On a stale push, preserve only keys edited locally. Everything else
      // comes from the latest server snapshot before a new full push is sent.
      applyingServerConfig = true;
      let appliedSuccessfully = true;
      try {
        Object.keys(remote).forEach((key) => {
          if (dirtyKeys.has(key) || typeof remote[key] === "undefined") return;
          try {
            if (!valuesEqual(configRead(key), remote[key])) {
              configChanged = true;
              if (!configWrite(key, remote[key])) {
                appliedSuccessfully = false;
              } else {
                changedKeys.push(key);
              }
            }
          } catch (err) {
            appliedSuccessfully = false;
          }
        });
      } finally {
        applyingServerConfig = false;
      }
      // Names only: a value can be private.
      if (changedKeys.length) debugLog("service", "settings changed from the phone page:", changedKeys.join(", "));
      const current = configSnapshot();
      Object.keys(current).forEach((key) => {
        if (!Object.prototype.hasOwnProperty.call(remote, key)) dirtyKeys.add(key);
        else if (valuesEqual(current[key], remote[key])) dirtyKeys.delete(key);
      });
      serverConfig = remote;
      if (appliedSuccessfully) appliedRevision = data.revision;
      if (revisionChanged || configChanged) (typeof noteCompanionActivity === "function" && noteCompanionActivity());
    })
    .catch(() => {
      // Service unreachable: the poll loop backs off and opens the circuit breaker
      // after MAX_CONSECUTIVE_FAILURES so it stops spamming ERR_CONNECTION_REFUSED.
      pollFailures += 1;
      if (pollFailures >= MAX_CONSECUTIVE_FAILURES) {
        circuitOpen = true;
        if (typeof webConfigPollTimer === "function") {
          webConfigPollTimer();
          webConfigPollTimer = null;
        }
      }
    })
    .then(() => {
      configSyncing = false;
      if (pollFailures === 0 && !circuitOpen) {
        pushIfChanged();
      }
    });
}

function isFcastControlAction(action) {
  return (
    action === "fcastPause" ||
    action === "fcastResume" ||
    action === "fcastStop" ||
    action === "fcastSeek" ||
    action === "fcastSetVolume" ||
    action === "fcastSetSpeed"
  );
}

function clampRange(value, min, max) {
  const n = Number(value);
  if (!isFinite(n)) return NaN;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function applyFcastControlAction(action, command) {
  if (isLocalMediaOverlayActive()) {
    return controlLocalMediaOverlay(action, command);
  }
  const video = nowPlayingVideo();
  if (action === "fcastPause") {
    if (video && typeof video.pause === "function") video.pause();
    return true;
  }
  if (action === "fcastResume") {
    if (video && typeof video.play === "function") {
      const res = video.play();
      if (res && typeof res.catch === "function") res.catch(() => {});
    }
    return true;
  }
  if (action === "fcastStop") {
    if (video && typeof video.pause === "function") video.pause();
    if (typeof location !== "undefined" && /#\/watch/.test(location.hash || "")) {
      if (typeof window !== "undefined" && window.history && window.history.length > 1) {
        try {
          window.history.back();
          return true;
        } catch (err) {}
      }
      try {
        location.hash = "#/";
      } catch (err) {}
    }
    return true;
  }
  if (action === "fcastSeek") {
    const target = Number(command && command.time);
    if (!isFinite(target) || target < 0) return false;
    if (!seekTo(target, { video }) && video) {
      video.currentTime = target;
    }
    return true;
  }
  if (action === "fcastSetVolume") {
    const vol = clampRange(command && command.volume, 0, 1);
    if (video && isFinite(vol)) {
      video.volume = vol;
      return true;
    }
    return false;
  }
  if (action === "fcastSetSpeed") {
    const speed = clampRange(command && command.speed, 0.25, 4.0);
    if (video && isFinite(speed)) {
      video.playbackRate = speed;
      return true;
    }
    return false;
  }
  return false;
}

function buildCommand(command) {
  if (!command || typeof command !== "object") return null;
  if (command.action === "play" && command.videoId) {
    const watch = { videoId: command.videoId };
    if (command.playlistId) watch.playlistId = command.playlistId;
    const rawStart = command.startTimeSeconds !== undefined ? command.startTimeSeconds : (command.time !== undefined ? command.time : command.t);
    if (rawStart !== undefined && rawStart !== null && rawStart !== "") {
      const startSec = Math.floor(Number(rawStart));
      if (isFinite(startSec) && startSec > 0) watch.startTimeSeconds = startSec;
    }
    return { watchEndpoint: watch };
  }
  if (command.action === "search" && command.query)
    return { searchEndpoint: { query: command.query } };
  if (command.action === "browse" && command.browseId)
    return { browseEndpoint: { browseId: command.browseId } };
  return null;
}

function ackCommand(id) {
  if (!id) return Promise.resolve(false);
  return fetchWithTimeout(`${serviceBaseUrl()}/api/command/ack`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: nativeJSONStringify({ id }),
  })
    .then((res) => {
      if (!res.ok) throw new Error(`command ACK HTTP ${res.status}`);
      return true;
    })
    .catch(() => false);
}

function acknowledgeExecutedCommand(id) {
  return ackCommand(id).then((acked) => {
    if (!acked || lastExecutedCommandId !== id) return acked;
    const shouldReload = lastExecutedCommandNeedsReload;
    lastExecutedCommandId = null;
    lastExecutedCommandNeedsReload = false;
    if (shouldReload) {
      try {
        window.location.reload();
      } catch (err) {}
    }
    return true;
  });
}

// The phone page offers the subscribed channels to pick from. Without an answer the
// service keeps asking for a minute, so a failure here is simply tried again.
function shareSubscriptionChannels() {
  if (sharingChannels) return;
  sharingChannels = true;
  listSubscriptionChannels()
    .then((channels) => {
      if (!channels) return;
      return fetchWithTimeout(`${serviceBaseUrl()}/api/subscription-channels`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: nativeJSONStringify({ channels }),
      });
    })
    .catch((err) => debugLog("filters", "could not send the channel list to the phone page:", String((err && err.message) || err)))
    .then(() => {
      sharingChannels = false;
    });
}

// The same for the sidebar entries. Until YouTube has loaded the sidebar there is nothing to send.
function shareSidebarEntries() {
  const entries = listSidebarEntries();
  if (sharingSidebar || !entries.length) return;
  sharingSidebar = true;
  fetchWithTimeout(`${serviceBaseUrl()}/api/sidebar-entries`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: nativeJSONStringify({ entries }),
  })
    .catch((err) => debugLog("navigation", "could not send the sidebar to the phone page:", String((err && err.message) || err)))
    .then(() => {
      sharingSidebar = false;
    });
}

function shareSleepTimer() {
  const state = getSleepTimerState();
  return fetchWithTimeout(`${serviceBaseUrl()}/api/sleep-timer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: nativeJSONStringify({ mode: state.mode, expiresAt: state.expiresAt }),
  }).catch((err) => debugLog("playback", "could not send the sleep timer to the phone page:", String((err && err.message) || err)));
}

function consumeCommand() {
  if (!serviceHost() || commandPolling || circuitOpen || pollFailures > 0) return;
  commandPolling = true;
  fetchWithTimeout(`${serviceBaseUrl()}/api/command`)
    .then((res) => {
      if (!res.ok) throw new Error(`command poll HTTP ${res.status}`);
      return res.json();
    })
    .then((data) => {
      handleDevAccessStatus(serviceBaseUrl(), data && data.devAccess);
      if (data && data.wantsChannels) shareSubscriptionChannels();
      if (data && data.wantsSidebar) shareSidebarEntries();
      if (data && data.wantsSleepTimer) shareSleepTimer();
      if (!data || !data.command || !data.id) return;
      noteCompanionActivity();
      const id = data.id;

      if (data.id === lastExecutedCommandId) {
        return acknowledgeExecutedCommand(id);
      }

      // Service messages (update check, startup). They never reload or navigate.
      if (data.command.action === "toast") {
        lastExecutedCommandId = id;
        lastExecutedCommandNeedsReload = false;
        try {
          showToast(t("app.name"), String(data.command.text || "").slice(0, 200));
        } catch (err) {}
        return acknowledgeExecutedCommand(id);
      }

      if (data.command.action === "reload") {
        lastExecutedCommandId = id;
        lastExecutedCommandNeedsReload = true;
        return acknowledgeExecutedCommand(id);
      }

      if (data.command.action === "sleepTimer") {
        lastExecutedCommandId = id;
        lastExecutedCommandNeedsReload = false;
        return setSleepTimer(data.command.mode)
          .then(() => acknowledgeExecutedCommand(id))
          .then(shareSleepTimer);
      }

      if (data.command.action === "fcastPlayMedia") {
        lastExecutedCommandId = id;
        lastExecutedCommandNeedsReload = false;
        try {
          playLocalMediaOverlay(data.command);
        } catch (err) {}
        return acknowledgeExecutedCommand(id);
      }

      if (isFcastControlAction(data.command.action)) {
        lastExecutedCommandId = id;
        lastExecutedCommandNeedsReload = false;
        try {
          applyFcastControlAction(data.command.action, data.command);
        } catch (err) {}
        return acknowledgeExecutedCommand(id);
      }

      const cmd = buildCommand(data.command);
      if (!cmd) return;
      if (isLocalMediaOverlayActive()) {
        try {
          controlLocalMediaOverlay("fcastStop", {});
        } catch (err) {}
      }
      return dispatchWhenReady(cmd).then((ok) => {
        if (!ok) return;
        lastExecutedCommandId = id;
        lastExecutedCommandNeedsReload = false;
        try {
          showToast(t("app.name"), t("toasts.commandReceived"));
        } catch (err) {}
        return acknowledgeExecutedCommand(id);
      });
    })
    .catch(() => {})
    .then(() => {
      commandPolling = false;
    });
}

// The playing video, from the player. A preview in a browse tile is also a <video>, and it
// is not what the viewer is watching, so this only looks on the watch page.
function nowPlayingVideo() {
  if (!/#\/watch/.test(location.hash || "")) return null;
  const player = document.querySelector(".html5-video-player");
  return (player && player.querySelector("video")) || document.querySelector("video");
}

function pushNowPlaying() {
  if (!serviceHost() || nowPlayingPushing || circuitOpen || pollFailures > 0) return;
  let info = null;
  try {
    const video = nowPlayingVideo();
    if (video && video.currentSrc) {
      const match = location.hash.match(/[?&]v=([^&]+)/);
      const titleEl =
        document.querySelector("ytlr-player-header-title") ||
        document.querySelector("ytlr-video-title-tray");
      info = {
        videoId: match ? match[1] : null,
        title: (titleEl && titleEl.textContent) || document.title,
        state: video.paused ? "paused" : "playing",
        progress: Math.floor(getCurrentTime({ video: video })),
        duration: getDuration({ video: video }),
      };
    }
  } catch (err) {
    return;
  }

  const identity = info ? [info.videoId, info.title, info.state].join("|") : "none";
  const now = Date.now();
  if (identity === lastNowPlayingIdentity && now - lastNowPlayingPushAt < NOW_PLAYING_PROGRESS_INTERVAL_MS) {
    return;
  }
  lastNowPlayingIdentity = identity;
  lastNowPlayingPushAt = now;
  const serialized = info ? nativeJSONStringify(info) : "none";
  nowPlayingPushing = true;
  fetchWithTimeout(`${serviceBaseUrl()}/api/nowplaying`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: serialized === "none" ? "{}" : serialized,
  })
    .then((res) => {
      if (!res.ok) throw new Error(`now playing HTTP ${res.status}`);
    })
    .catch(() => {
      lastNowPlayingIdentity = "";
      lastNowPlayingPushAt = 0;
    })
    .then(() => {
      nowPlayingPushing = false;
    });
}

// Poll every POLL_INTERVAL_MS when active, gently backing off up to
// IDLE_MAX_POLL_INTERVAL_MS (15s) when completely idle. Each failed pull
// doubles the wait (capped at 5 minutes) and opens a circuit breaker after
// MAX_CONSECUTIVE_FAILURES so an unreachable local service stops spamming.
function nextPollDelayMs() {
  if (pollFailures === 0) {
    return Math.min(POLL_INTERVAL_MS + idlePolls * IDLE_STEP_MS, IDLE_MAX_POLL_INTERVAL_MS);
  }
  const backoff = POLL_INTERVAL_MS * Math.pow(2, Math.min(pollFailures, 6));
  return Math.min(backoff, MAX_POLL_INTERVAL_MS);
}

export function noteCompanionActivity() {
  const wasIdle = idlePolls > 0;
  idlePolls = 0;
  if (wasIdle && webConfigActive && !circuitOpen && pollFailures === 0 && webConfigPollTimer) {
    if (typeof webConfigPollTimer === "function") webConfigPollTimer();
    webConfigPollTimer = scheduleTimeout(pollOnce, POLL_INTERVAL_MS);
  }
}

export function getWebConfigPollState() {
  return {
    pollFailures,
    idlePolls,
    circuitOpen,
    nextDelayMs: nextPollDelayMs(),
    baseUrl: serviceBaseUrl(),
  };
}

export function resetWebConfigBackoff() {
  pollFailures = 0;
  idlePolls = 0;
  circuitOpen = false;
  if (webConfigActive && !webConfigPollTimer) {
    webConfigPollTimer = scheduleTimeout(pollOnce, POLL_INTERVAL_MS);
  }
}

function pollOnce() {
  webConfigPollTimer = null;
  if (circuitOpen) return;
  if (typeof isNavBusy === "function" && isNavBusy()) {
    const rem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 250;
    webConfigPollTimer = scheduleTimeout(pollOnce, Math.max(120, rem + 60));
    return;
  }
  pullAndApply();
  // While the service is unreachable (pollFailures > 0), only probe /api/config
  // instead of firing 4 parallel failing requests every poll cycle.
  if (pollFailures === 0) {
    consumeCommand();
    pushNowPlaying();
    if (serviceHost() && pairingInfoAge() > PAIRING_REFRESH_MS) fetchPairingInfo();
    const maxIdleSteps = Math.ceil((IDLE_MAX_POLL_INTERVAL_MS - POLL_INTERVAL_MS) / IDLE_STEP_MS);
    if (idlePolls < maxIdleSteps) idlePolls += 1;
  }
  if (webConfigActive && !circuitOpen) {
    webConfigPollTimer = scheduleTimeout(pollOnce, nextPollDelayMs());
  }
}

export function initWebConfig() {
  if (webConfigActive) return;
  webConfigActive = true;
  pollFailures = 0;
  idlePolls = 0;
  circuitOpen = false;
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    webConfigListener = (event) => {
      if (applyingServerConfig) return;
      if (event && event.detail && typeof event.detail.key === "string") dirtyKeys.add(event.detail.key);
      schedulePush();
    };
    configChangeEmitter.addEventListener("configChange", webConfigListener);
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    onlineListener = () => {
      noteCompanionActivity();
      if (circuitOpen) {
        resetWebConfigBackoff();
      }
    };
    // Sent by the service through the debugger (service/devAccess.js).
    pollNowListener = () => {
      if (typeof webConfigPollTimer === "function") webConfigPollTimer();
      pollOnce();
    };
    window.addEventListener("axotube-poll-now", pollNowListener);
    window.addEventListener("online", onlineListener);
  }
  webConfigPollTimer = scheduleTimeout(pollOnce, 5000);
}

export function destroyWebConfig() {
  webConfigActive = false;
  pollFailures = 0;
  idlePolls = 0;
  circuitOpen = false;
  if (typeof pairingCodeTimer === "function") {
    pairingCodeTimer();
    pairingCodeTimer = null;
  }
  if (webConfigPollTimer) {
    if (typeof webConfigPollTimer === "function") webConfigPollTimer();
    webConfigPollTimer = null;
  }
  handleDevAccessStatus(null, null);
  if (pushTimer) {
    if (typeof pushTimer === "function") pushTimer();
    pushTimer = null;
  }
  if (webConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", webConfigListener);
    webConfigListener = null;
  }
  if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    if (pollNowListener) {
      window.removeEventListener("axotube-poll-now", pollNowListener);
      pollNowListener = null;
    }
    if (onlineListener) {
      window.removeEventListener("online", onlineListener);
      onlineListener = null;
    }
    if (userActivityListener) {
      window.removeEventListener("keydown", userActivityListener, true);
      userActivityListener = null;
    }
  }
}
