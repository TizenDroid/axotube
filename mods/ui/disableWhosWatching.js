import { configChangeEmitter, configRead } from "../config.js";
import { extractLaunchParams, hasLaunchTarget } from "../shared/webos.js";
import { scheduleInterval, scheduleTimeout } from "../shared/scheduler.js";

let interval = null;

function clearPermanentInterval() {
  if (typeof interval === "function") {
    try {
      interval();
    } catch (e) {}
    interval = null;
  }
}

let configListener = null;
let relaunchListener = null;
let initialized = false;

function disableWhosWatching(value) {
  if (!value) clearPermanentInterval();

  const raw = localStorage["yt.leanback.default::recurring_actions"];
  if (!raw) return;
  let LeanbackRecurringActions;
  try {
    LeanbackRecurringActions = JSON.parse(raw);
  } catch (e) {
    return;
  }

  const shouldPermanentlyEnable = configRead("permanentlyEnableWhoIsWatchingMenu");
  const data = LeanbackRecurringActions.data && LeanbackRecurringActions.data.data;
  if (!data) return;
  const startupAccountSelector = data["startup-screen-account-selector-with-guest"];
  const whosWatchingZeroAccounts = data.whos_watching_fullscreen_zero_accounts;
  const signedOutWelcomeBack = data["startup-screen-signed-out-welcome-back"];

  function writeActions(timestamp) {
    if (startupAccountSelector) startupAccountSelector.lastFired = timestamp;
    if (whosWatchingZeroAccounts) whosWatchingZeroAccounts.lastFired = timestamp;
    if (signedOutWelcomeBack) signedOutWelcomeBack.lastFired = timestamp;
    localStorage["yt.leanback.default::recurring_actions"] =
      JSON.stringify(LeanbackRecurringActions);
  }

  if (!value) {
    clearPermanentInterval();
    const future = new Date();
    future.setDate(future.getDate() + 7);
    writeActions(future.getTime());
    return;
  }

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
      writeActions(stale.getTime());
    };
    setPermanentActions();
    interval = typeof scheduleInterval === "function" ? scheduleInterval(60 * 1000, setPermanentActions) : null;
  } else {
    writeActions(Date.now());
  }
}

// ── Auto-select active/first profile on cast / deep-link launch ──────────────

const LAUNCH_PARAM_RE = /(?:^|[?&#])(?:v|list|pairingCode|launch)=[^&#]+/i;
const ACCOUNT_SELECTOR_QUERY =
  'ytlr-account-selector, .ytlr-account-selector, [class*="account-selector"]';
const PROFILE_TILE_QUERY =
  'ytlr-account-selector [role="button"], ytlr-account-selector ytlr-tile-renderer, ' +
  '.ytlr-account-selector [role="button"], [class*="account-selector"] [role="button"]';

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
  return LAUNCH_PARAM_RE.test(search) || LAUNCH_PARAM_RE.test(hash);
}

export function isAccountSelectorVisible(docOverride) {
  const doc = docOverride || (typeof document !== "undefined" ? document : null);
  if (!doc) return false;
  if (doc.body && doc.body.classList && doc.body.classList.contains("ytlr-account-selector")) {
    return true;
  }
  if (typeof doc.querySelector === "function" && doc.querySelector(ACCOUNT_SELECTOR_QUERY)) {
    return true;
  }
  return false;
}

function dispatchEnterKey(target) {
  if (!target || typeof target.dispatchEvent !== "function") return false;
  try {
    let evt = null;
    if (typeof KeyboardEvent === "function") {
      try {
        evt = new KeyboardEvent("keydown", {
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
      evt.initEvent("keydown", true, true);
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
      target.dispatchEvent(evt);
      return true;
    }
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

  if (typeof doc.querySelector === "function") {
    const firstTile = doc.querySelector(PROFILE_TILE_QUERY);
    if (firstTile && typeof firstTile.click === "function") {
      firstTile.click();
      return true;
    }
  }
  const target = doc.activeElement || doc.body || w;
  return dispatchEnterKey(target);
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
  armAutoSelectOnLaunch();
}

export function destroyDisableWhosWatching() {
  initialized = false;
  clearPermanentInterval();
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
