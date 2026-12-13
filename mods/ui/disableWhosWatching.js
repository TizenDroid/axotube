import { configChangeEmitter, configRead } from "../config.js";
import { extractLaunchParams, hasLaunchTarget } from "../shared/webos.js";
import { scheduleInterval, scheduleTimeout } from "../shared/scheduler.js";

const RECURRING_ACTIONS_KEY = "yt.leanback.default::recurring_actions";
const WHO_IS_WATCHING_KEYS = [
  "startup-screen-account-selector-with-guest",
  "whos_watching_fullscreen_zero_accounts",
  "startup-screen-signed-out-welcome-back",
];

let interval = null;
let recurringRetryTimer = null;
let recurringRetryCount = 0;
const RECURRING_RETRY_MAX = 2;
const RECURRING_RETRY_MS = 2000;

function clearPermanentInterval() {
  if (typeof interval === "function") {
    try {
      interval();
    } catch (e) {}
    interval = null;
  }
}

function clearRecurringRetry() {
  if (typeof recurringRetryTimer === "function") {
    try {
      recurringRetryTimer();
    } catch (e) {}
    recurringRetryTimer = null;
  }
}

let configListener = null;
let relaunchListener = null;
let initialized = false;

function readRecurringActionsStore() {
  if (typeof localStorage === "undefined" || !localStorage) return null;
  const raw = localStorage[RECURRING_ACTIONS_KEY];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed;
  } catch (e) {}
  return null;
}

function ensureRecurringActionsContainer(parsed) {
  const root = parsed && typeof parsed === "object" ? parsed : {};
  if (!root.data || typeof root.data !== "object") root.data = {};
  if (!root.data.data || typeof root.data.data !== "object") root.data.data = {};
  return root;
}

export function disableWhosWatching(value, isRetry) {
  if (!value) clearPermanentInterval();
  if (!isRetry) {
    clearRecurringRetry();
    recurringRetryCount = 0;
  }

  if (typeof localStorage === "undefined" || !localStorage) return;

  const existing = readRecurringActionsStore();
  if (!existing && value) return;

  const LeanbackRecurringActions = ensureRecurringActionsContainer(existing);
  const shouldPermanentlyEnable = configRead("permanentlyEnableWhoIsWatchingMenu");
  const data = LeanbackRecurringActions.data.data;

  function writeActions(timestamp, createMissing) {
    for (let i = 0; i < WHO_IS_WATCHING_KEYS.length; i++) {
      const k = WHO_IS_WATCHING_KEYS[i];
      if (!data[k] || typeof data[k] !== "object") {
        if (!createMissing) continue;
        data[k] = { timesFired: 1, dailiesBitSet: 0 };
      }
      data[k].lastFired = timestamp;
    }
    try {
      localStorage[RECURRING_ACTIONS_KEY] = JSON.stringify(LeanbackRecurringActions);
    } catch (e) {}
  }

  if (!value) {
    clearPermanentInterval();
    const future = new Date();
    future.setDate(future.getDate() + 7);
    writeActions(future.getTime(), true);
    if (recurringRetryCount < RECURRING_RETRY_MAX && typeof scheduleTimeout === "function") {
      recurringRetryCount += 1;
      recurringRetryTimer = scheduleTimeout(() => {
        recurringRetryTimer = null;
        if (!configRead("enableWhoIsWatchingMenu")) {
          disableWhosWatching(false, true);
        }
      }, RECURRING_RETRY_MS);
    }
    return;
  }

  const startupAccountSelector = data["startup-screen-account-selector-with-guest"];
  const now = Date.now();
  const lastFired = startupAccountSelector && startupAccountSelector.lastFired;
  if (
    lastFired &&
    now - lastFired > 0 &&
    now - lastFired < 2 * 60 * 60 * 1000 &&
    !shouldPermanentlyEnable
  ) {
    return;
  }

  clearPermanentInterval();
  if (shouldPermanentlyEnable) {
    const setPermanentActions = () => {
      const stale = new Date();
      stale.setDate(stale.getDate() - 7);
      writeActions(stale.getTime(), false);
    };
    setPermanentActions();
    interval = typeof scheduleInterval === "function" ? scheduleInterval(60 * 1000, setPermanentActions) : null;
  } else {
    writeActions(Date.now(), false);
  }
}

// -- Auto-select active/first profile on cast / deep-link launch --

const LAUNCH_PARAM_RE = /(?:^|[?&#])(?:v|list|pairingCode|launch)=[^&#]+/i;
const ACCOUNT_SELECTOR_QUERY =
  'ytlr-carousel-account, ytlr-account-selector, .ytlr-account-selector, [class*="account-selector"], ' +
  "ytlr-welcome, ytlr-welcome-immersive-value-prop";
const PROFILE_TILE_QUERY =
  "ytlr-carousel-account ytlr-tile-renderer, ytlr-carousel-account, " +
  'ytlr-account-selector [role="button"], ytlr-account-selector ytlr-tile-renderer, ' +
  '.ytlr-account-selector [role="button"], [class*="account-selector"] [role="button"], ' +
  'ytlr-welcome [role="button"], ytlr-welcome ytlr-tile-renderer, ' +
  'ytlr-welcome-immersive-value-prop [role="button"]';

export const AUTO_SELECT_MAX_ATTEMPTS = 8;
export const AUTO_SELECT_RETRY_MS = 500;

let autoSelectTimer = null;
let autoSelectAttempts = 0;
let autoSelectDone = false;

function stopAutoSelect() {
  if (autoSelectTimer !== null) {
    if (typeof autoSelectTimer === "function") autoSelectTimer();
    autoSelectTimer = null;
  }
}

/**
 * Returns true when the app was launched with a video, playlist, cast pairing,
 * deep-link, or webOS relaunch target.
 */
export function hasDeepLinkOrCastTarget(locOverride, winOverride, relaunchDetail) {
  if (relaunchDetail && hasLaunchTarget(relaunchDetail)) return true;

  const w = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (w && hasLaunchTarget(extractLaunchParams(w))) return true;

  const loc =
    locOverride !== undefined
      ? locOverride
      : typeof location !== "undefined"
        ? location
        : w && w.location
          ? w.location
          : null;
  if (!loc) return false;
  const search = typeof loc.search === "string" ? loc.search : "";
  const hash = typeof loc.hash === "string" ? loc.hash : "";
  if (LAUNCH_PARAM_RE.test(search) || LAUNCH_PARAM_RE.test(hash)) return true;
  if (locOverride === undefined && w) {
    const initSearch = typeof w.__axotubeInitialLaunchSearch === "string" ? w.__axotubeInitialLaunchSearch : "";
    const initHash = typeof w.__axotubeInitialLaunchHash === "string" ? w.__axotubeInitialLaunchHash : "";
    if (LAUNCH_PARAM_RE.test(initSearch) || LAUNCH_PARAM_RE.test(initHash)) return true;
  }
  return false;
}

export function isAccountSelectorVisible(docOverride) {
  const doc = docOverride || (typeof document !== "undefined" ? document : null);
  if (!doc) return false;
  if (doc.body && doc.body.classList) {
    if (
      doc.body.classList.contains("WEB_PAGE_TYPE_ACCOUNT_SELECTOR") ||
      doc.body.classList.contains("WEB_PAGE_TYPE_WELCOME")
    ) {
      return true;
    }
  }
  if (typeof doc.querySelector === "function" && doc.querySelector(ACCOUNT_SELECTOR_QUERY)) {
    return true;
  }
  return false;
}

function createEnterEvent(type) {
  let evt = null;
  if (typeof KeyboardEvent === "function") {
    try {
      evt = new KeyboardEvent(type, {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      });
    } catch (e) {
      evt = null;
    }
  }
  if (!evt && typeof document !== "undefined" && typeof document.createEvent === "function") {
    evt = document.createEvent("Event");
    evt.initEvent(type, true, true);
  }
  if (evt) {
    // Chrome 38-47 ignores keyCode/which in KeyboardEventInit; define them explicitly.
    if (evt.keyCode !== 13) {
      try {
        Object.defineProperty(evt, "keyCode", { get: () => 13 });
      } catch (e) {}
    }
    if (evt.which !== 13) {
      try {
        Object.defineProperty(evt, "which", { get: () => 13 });
      } catch (e) {}
    }
  }
  return evt;
}

function dispatchEnterKey(target) {
  if (!target || typeof target.dispatchEvent !== "function") return false;
  try {
    const downEvt = createEnterEvent("keydown");
    const upEvt = createEnterEvent("keyup");
    if (downEvt) target.dispatchEvent(downEvt);
    if (upEvt) target.dispatchEvent(upEvt);
    return !!(downEvt || upEvt);
  } catch (e) {}
  return false;
}

/**
 * Selects the active/first profile when the account selector is visible.
 * Returns true if a selection action was triggered.
 */
export function selectFirstProfile(docOverride, winOverride) {
  const doc = docOverride || (typeof document !== "undefined" ? document : null);
  const w = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!doc || !isAccountSelectorVisible(doc)) return false;

  let firstTile = null;
  let clicked = false;
  if (typeof doc.querySelector === "function") {
    firstTile = doc.querySelector(PROFILE_TILE_QUERY);
    if (firstTile && typeof firstTile.click === "function") {
      firstTile.click();
      clicked = true;
    }
  }
  const target = doc.activeElement || firstTile || doc.body || w;
  const pressed = dispatchEnterKey(target);
  return clicked || pressed;
}

/**
 * Runs a single bounded check and schedules up to AUTO_SELECT_MAX_ATTEMPTS retries.
 * Stops immediately once a profile is selected or the attempt cap is reached.
 */
export function armAutoSelectOnLaunch(opts) {
  const o = opts || {};
  const doc = o.doc;
  const win = o.win;
  const loc = o.loc;
  const relaunchDetail = o.relaunchDetail;

  if (o.reset) {
    autoSelectDone = false;
    autoSelectAttempts = 0;
  }

  stopAutoSelect();
  if (autoSelectDone || autoSelectAttempts >= AUTO_SELECT_MAX_ATTEMPTS) return false;
  if (!configRead("enableAutoSelectProfileOnLaunch")) return false;
  if (!hasDeepLinkOrCastTarget(loc, win, relaunchDetail)) return false;

  function step() {
    autoSelectTimer = null;
    if (autoSelectDone || !configRead("enableAutoSelectProfileOnLaunch")) return;
    autoSelectAttempts += 1;
    if (selectFirstProfile(doc, win)) {
      autoSelectDone = true;
      return;
    }
    if (autoSelectAttempts < AUTO_SELECT_MAX_ATTEMPTS) {
      autoSelectTimer = scheduleTimeout(step, AUTO_SELECT_RETRY_MS);
    }
  }

  step();
  return true;
}

export function initDisableWhosWatching() {
  if (initialized) return;
  initialized = true;
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configListener = (event) => {
      const { key, value } = event.detail;
      if (key === "enableWhoIsWatchingMenu") {
        disableWhosWatching(value);
      } else if (key === "permanentlyEnableWhoIsWatchingMenu") {
        disableWhosWatching(configRead("enableWhoIsWatchingMenu"));
      } else if (key === "enableAutoSelectProfileOnLaunch") {
        if (value) armAutoSelectOnLaunch();
        else stopAutoSelect();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    relaunchListener = (evt) => {
      let detail = evt && evt.detail;
      if (typeof detail === "string") {
        try {
          detail = JSON.parse(detail);
        } catch (e) {
          detail = null;
        }
      }
      if (hasLaunchTarget(detail)) {
        armAutoSelectOnLaunch({ reset: true, relaunchDetail: detail });
      }
    };
    document.addEventListener("webOSRelaunch", relaunchListener, true);
  }
  disableWhosWatching(configRead("enableWhoIsWatchingMenu"));
  if (!armAutoSelectOnLaunch()) {
    // When Profile Picker is explicitly disabled, YouTube TV can still force
    // WEB_PAGE_TYPE_ACCOUNT_SELECTOR on direct video URLs (#/watch?v=...).
    // Dismiss it cleanly with bounded Enter retries so playback starts directly.
    if (
      configRead("enableWhoIsWatchingMenu") === false &&
      configRead("permanentlyEnableWhoIsWatchingMenu") !== true &&
      hasDeepLinkOrCastTarget()
    ) {
      let dismissAttempts = 0;
      function dismissStep() {
        autoSelectTimer = null;
        if (configRead("enableWhoIsWatchingMenu") === true) return;
        dismissAttempts += 1;
        if (selectFirstProfile()) {
          autoSelectDone = true;
          return;
        }
        if (dismissAttempts < AUTO_SELECT_MAX_ATTEMPTS && typeof scheduleTimeout === "function") {
          autoSelectTimer = scheduleTimeout(dismissStep, AUTO_SELECT_RETRY_MS);
        }
      }
      dismissStep();
    }
  }
}

export function destroyDisableWhosWatching() {
  initialized = false;
  clearPermanentInterval();
  clearRecurringRetry();
  stopAutoSelect();
  if (configListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
  if (relaunchListener && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
    document.removeEventListener("webOSRelaunch", relaunchListener, true);
    relaunchListener = null;
  }
}
