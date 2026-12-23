import { getProxyUrl } from "../core/runtimeState.js";
import { debugLogsOn } from "../shared/debugLog.js";
// Update popup. The standalone proxy (localhost:8081) compares the bundle in use
// with the latest published one (standalone/service/bundleUpdates.js). This
// module asks the proxy and shows the popup. Applying an update re-checks in the
// proxy and reloads the page, which picks up the new bundles. Outside the standalone app
// there is no proxy, the request fails, and nothing is shown.
import { t } from "../translations/t.js";
import { buttonItem, showModal, showToast, overlayPanelItemListRenderer } from "../ui/ytUI.js";
import { configRead } from "../config.js";
import { isWebOS } from "../shared/webos.js";

import { scheduleTimeout } from "../shared/scheduler.js";
const REMIND_LATER_S = 86400;
const BOOT_CHECK_DELAY_MS = 3000;
let serviceReadyToastShown = false;

function proxyUrl(path) {
  // The CDP launch path runs this page on youtube.com, so the launcher names the proxy.
  var proxyUrl = typeof getProxyUrl === "function" ? getProxyUrl() : null;
  if (typeof proxyUrl === "string" && proxyUrl) return proxyUrl + path;
  const origin = window.location && window.location.origin ? window.location.origin : "http://localhost:8081";
  return origin + path;
}

function showUpdatePopup(status) {
  const currentEpoch = Math.floor(Date.now() / 1000);
  showModal(
    {
      title: t("updater.modalTitle"),
      subtitle: t("updater.modalBodyNew", { latest: status.latest, current: status.current }),
    },
    overlayPanelItemListRenderer([
      buttonItem(
        {
          title: t("updater.updateNow"),
          subtitle: t("updater.updateNowSubtitle"),
        },
        { icon: "DOWN_ARROW" },
        [
          { customAction: { action: "AXO_UPDATE_APPLY", parameters: status.latest } },
          { signalAction: { signal: "POPUP_BACK" } },
        ],
      ),
      buttonItem(
        {
          title: t("updater.remindLater"),
          subtitle: t("updater.remindLaterSubtitle"),
        },
        { icon: "SEARCH_HISTORY" },
        [
          {
            customAction: {
              action: "UPDATE_REMIND_LATER",
              parameters: currentEpoch + REMIND_LATER_S,
            },
          },
          { signalAction: { signal: "POPUP_BACK" } },
        ],
      ),
    ]),
    "axo-update-modal",
    false,
  );
}

// Asks the proxy whether a newer bundle exists. Manual checks always report a
// result; the automatic check on load stays quiet unless an update is available.
function checkForUpdates(showNoUpdateToast) {
  if (showNoUpdateToast) {
    showToast(t("app.name"), t("toasts.checkingForUpdates"), null);
  }
  // POST runs a fresh CDN check. The old GET only returned the last cached result.
  fetch(proxyUrl("/axotube/update/check"), { method: "POST", cache: "no-store" })
    .then((response) => {
      if (!response.ok) throw new Error("update check HTTP " + response.status);
      return response.json();
    })
    .then((status) => {
      if (status.error && !showNoUpdateToast && status.service && status.service.state === "ready" && !serviceReadyToastShown) {
        serviceReadyToastShown = true;
        showToast(t("app.name"), t("toasts.serviceUpdateReady", { version: status.service.latest }), null);
      }
      // A failed check must not look like "up to date".
      if (status.error) throw new Error(status.error);
      if (status.available) {
        showUpdatePopup(status);
        return;
      }
      if (status.service && status.service.state === "ready") {
        if (showNoUpdateToast || !serviceReadyToastShown) {
          serviceReadyToastShown = true;
          showToast(t("app.name"), t("toasts.serviceUpdateReady", { version: status.service.latest }), null);
        }
        return;
      }
      if (status.service && status.service.state === "error" && showNoUpdateToast) {
        showToast(t("app.name"), t("toasts.serviceUpdateFailed"), null);
        return;
      }
      if (showNoUpdateToast) {
        showToast(t("app.name"), t("toasts.upToDate", { version: status.current }), null);
      }
    })
    .catch((error) => {
      if (debugLogsOn("service")) console.info("[AxoTube:updater] update check skipped:", error && error.message);
      if (showNoUpdateToast) {
        showToast(t("app.name"), t("toasts.updateCheckFailed"), null);
      }
    });
}

// Reloads so the new bundles load. While a video plays, the reload waits for a
// pause or the end of the video, so playback is not cut off.
function reloadWhenIdle() {
  const video = document.querySelector("video");
  if (!video || video.paused || video.ended) {
    window.location.reload();
    return;
  }
  showToast(t("app.name"), t("updater.reloadWhenPaused"), null);
  const reload = () => {
    video.removeEventListener("pause", reload);
    video.removeEventListener("ended", reload);
    window.location.reload();
  };
  video.addEventListener("pause", reload);
  video.addEventListener("ended", reload);
}

// Applies the newest bundle and reloads. The reload picks up the new bundles,
// so the running page never mixes old and new code.
function applyUpdate() {
  showToast(t("app.name"), t("updater.applying"), null);
  fetch(proxyUrl("/axotube/update/apply"), { method: "POST" })
    .then((response) => {
      if (!response.ok) throw new Error("apply HTTP " + response.status);
      return response.json();
    })
    .then((status) => {
      if (status.error) throw new Error(status.error);
      if (status.service && status.service.state === "ready") {
        serviceReadyToastShown = true;
        showToast(t("app.name"), t("toasts.serviceUpdateReady", { version: status.service.latest }), null);
      }
      reloadWhenIdle();
    })
    .catch((error) => {
      console.error("[AxoTube:updater] apply failed:", error && error.message);
      showToast(t("app.name"), t("toasts.updateApplyFailed"), null);
    });
}

let bootCheckTimer = null;

export function initUpdater() {
  if (bootCheckTimer) return;
  try {
    if (!isWebOS() && configRead("enableUpdater") && configRead("dontCheckUpdateUntil") <= Math.floor(Date.now() / 1000)) {
      bootCheckTimer = scheduleTimeout(() => {
        bootCheckTimer = null;
        checkForUpdates(false);
      }, BOOT_CHECK_DELAY_MS);
    }
  } catch (err) {
    console.error("[AxoTube:updater] init failed, continuing without it", err);
  }
}

export function destroyUpdater() {
  if (bootCheckTimer) {
    if (typeof bootCheckTimer === "function") bootCheckTimer();
    bootCheckTimer = null;
  }
}

export { applyUpdate };
export default checkForUpdates;
