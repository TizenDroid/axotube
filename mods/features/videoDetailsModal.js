// Long-press "Video Details" native modal.
//
// Displays full un-truncated video title (including Original vs. DeArrow title
// when DeArrow replaced it), channel name & duration/metadata, Return YouTube
// Dislike likes/dislikes & approval ratio, and SponsorBlock segment summary.
// Reads cached RYD & SponsorBlock data immediately (0ms if prefetched) and
// refreshes the open modal asynchronously if either is still loading.
import { t } from "../translations/t.js";
import {
  showModal,
  OverlayPanelHeaderRenderer,
  overlayPanelItemListRenderer,
  buttonItem,
} from "../ui/ytUI.js";
import { isTextInputActive } from "../shared/ytSelectors.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { tryDispatchNativeCommand } from "../shared/nativeCommand.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { deArrowTitleFor, getDeArrowData, getOriginalTile } from "./deArrow.js";
import {
  formatDislikeCount,
  getCachedVoteData,
  fetchVoteData,
} from "./returnDislike.js";
import {
  getCachedSponsorBlockSegments,
  fetchSponsorBlockSegments,
} from "./sponsorblock.js";

import { subscribeRoute } from "../shared/eventBus.js";
export const VIDEO_DETAILS_MODAL_ID = "axotube_video_details_modal";

const BACK_KEY_CODES = [27, 8, 461, 10009];
let activeModalSeq = 0;
let isModalOpen = false;
let detachDismissListeners = null;
let pendingBackKeyCode = 0;
let pendingBackCleanupTimer = null;

function isBackKeyEvent(event) {
  if (!event) return false;
  if (BACK_KEY_CODES.indexOf(event.keyCode) !== -1) return true;
  const k = event.key;
  return k === "Escape" || k === "GoBack" || k === "XF86Back" || k === "BrowserBack";
}

function clearPendingBackTimer() {
  if (typeof pendingBackCleanupTimer === "function") {
    try {
      pendingBackCleanupTimer();
    } catch (e) {}
  }
  pendingBackCleanupTimer = null;
}

function clearDismissListeners() {
  clearPendingBackTimer();
  pendingBackKeyCode = 0;
  if (typeof detachDismissListeners === "function") {
    try {
      detachDismissListeners();
    } catch (e) {}
    detachDismissListeners = null;
  }
}

/**
 * Marks the Video Details modal as dismissed so any still-in-flight async RYD or
 * SponsorBlock updates will NOT re-open the closed modal.
 */
export function dismissVideoDetailsModal() {
  activeModalSeq += 1;
  isModalOpen = false;
  clearDismissListeners();
}

function attachDismissListeners(seq, winOverride, dispatchFn) {
  clearDismissListeners();
  const win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!win || typeof win.addEventListener !== "function") return;
  const doc = win.document || (typeof document !== "undefined" ? document : null);
  const onKeyEvent = function (event) {
    if (!event) return false;
    if (event.type === "keyup") {
      if (pendingBackKeyCode) {
        const upCode = event.keyCode || event.which || 0;
        if (upCode === pendingBackKeyCode || isBackKeyEvent(event)) {
          if (typeof event.preventDefault === "function") event.preventDefault();
          if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          if (typeof event.stopPropagation === "function") event.stopPropagation();
          clearDismissListeners();
          return { handled: true };
        }
      }
      return false;
    }
    if (!isModalOpen || seq !== activeModalSeq) {
      if (!pendingBackKeyCode) clearDismissListeners();
      return false;
    }
    if (event.isTrusted === false) return false;
    if (typeof isTextInputActive === "function" && isTextInputActive(event, doc)) return false;
    if (isBackKeyEvent(event)) {
      let dispatched = false;
      try {
        if (typeof dispatchFn === "function") {
          dispatched = dispatchFn({ signalAction: { signal: "POPUP_BACK" } }) !== false;
        } else if (typeof tryDispatchNativeCommand === "function") {
          const res = tryDispatchNativeCommand({ signalAction: { signal: "POPUP_BACK" } });
          dispatched = !!(res && res.dispatched);
        }
      } catch (e) {
        dispatched = false;
      }

      if (dispatched) {
        // Native overlay was dismissed via POPUP_BACK: swallow keydown and trailing keyup cleanly.
        if (typeof event.preventDefault === "function") event.preventDefault();
        if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
        if (typeof event.stopPropagation === "function") event.stopPropagation();
        activeModalSeq += 1;
        isModalOpen = false;
        pendingBackKeyCode = event.keyCode || event.which || 27;
        clearPendingBackTimer();
        if (typeof scheduleTimeout === "function") {
          pendingBackCleanupTimer = scheduleTimeout(function () {
            clearDismissListeners();
          }, 500);
        }
        return { handled: true };
      }

      // No native resolver available: mark closed and let Back propagate to YouTube's overlay.
      dismissVideoDetailsModal();
      return false;
    }
    return false;
  };
  const onHashChange = function () {
    if (!isModalOpen || seq !== activeModalSeq) {
      clearDismissListeners();
      return;
    }
    dismissVideoDetailsModal();
  };

  let unregisterKeys = null;
  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "videoDetailsModal",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.MODAL : 10,
      events: ["keydown", "keyup"],
      window: win,
      document: doc,
      handler: onKeyEvent,
    });
  } else {
    win.addEventListener("keydown", onKeyEvent, true);
    win.addEventListener("keyup", onKeyEvent, true);
  }
  var unsubHash = typeof subscribeRoute === "function" ? subscribeRoute(onHashChange, { window: win }) : null;

  detachDismissListeners = function () {
    if (typeof unregisterKeys === "function") {
      try {
        unregisterKeys();
      } catch (e) {}
      unregisterKeys = null;
    } else if (typeof win.removeEventListener === "function") {
      win.removeEventListener("keydown", onKeyEvent, true);
      win.removeEventListener("keyup", onKeyEvent, true);
    }
    if (typeof unsubHash === "function") {
      try {
        unsubHash();
      } catch (e) {}
    }
  };
}

function formatApprovalRatio(likes, dislikes) {
  if (typeof likes !== "number" || typeof dislikes !== "number") return null;
  if (!isFinite(likes) || !isFinite(dislikes)) return null;
  const total = likes + dislikes;
  if (!(total > 0)) return null;
  return ((likes / total) * 100).toFixed(1) + "%";
}

export function formatRydSummary(voteData, loading) {
  if (loading) return t("videoDetails.ratingsLoading") || "Loading ratings...";
  if (!voteData || typeof voteData.dislikes !== "number") {
    return t("videoDetails.ratingsUnavailable") || "Unavailable";
  }
  const parts = [];
  if (typeof voteData.likes === "number" && isFinite(voteData.likes)) {
    parts.push(formatDislikeCount(voteData.likes) + " likes");
  }
  parts.push(formatDislikeCount(voteData.dislikes) + " dislikes");
  const ratio = formatApprovalRatio(voteData.likes, voteData.dislikes);
  if (ratio) {
    return parts.join(" · ") + " (" + ratio + " approval)";
  }
  return parts.join(" · ");
}

export function formatSponsorBlockSummary(segments, loading) {
  if (loading) return t("videoDetails.sponsorBlockLoading") || "Loading segments...";
  if (!Array.isArray(segments) || segments.length === 0) {
    return t("videoDetails.sponsorBlockNone") || "No segments reported";
  }
  const categories = [];
  for (let i = 0; i < segments.length; i++) {
    const cat = segments[i] && segments[i].category;
    if (!cat) continue;
    const label = t(`sponsorblock.segments.${cat}`) || cat;
    if (categories.indexOf(label) === -1) categories.push(label);
  }
  const countLabel = segments.length === 1 ? "1 segment" : segments.length + " segments";
  return categories.length > 0 ? countLabel + ": " + categories.join(", ") : countLabel;
}

/**
 * Builds the structured header and detail items for the Video Details modal.
 */
export function buildVideoDetailsPayload(details, state) {
  const info = details || {};
  const st = state || {};
  const videoId = info.videoId || "";
  const origTile = st.originalTile !== undefined ? st.originalTile : getOriginalTile(videoId);
  const deArrowData = st.deArrowData !== undefined ? st.deArrowData : getDeArrowData(videoId);

  const originalTitle = (origTile && origTile.title) || info.title || "";
  const deArrowTitle = deArrowData ? deArrowTitleFor(deArrowData) : null;
  const hasDeArrowReplacement = !!(deArrowTitle && originalTitle && deArrowTitle !== originalTitle);
  const displayTitle = info.title || deArrowTitle || originalTitle || t("videoDetails.title") || "Video Details";

  const metaParts = [];
  if (info.channel) metaParts.push(info.channel);
  if (info.duration) metaParts.push(info.duration);
  if (info.metadata) metaParts.push(info.metadata);
  const headerSubtitle = metaParts.join(" · ");

  const thumbnails = Array.isArray(info.thumbnails) && info.thumbnails.length > 0 ? info.thumbnails : null;
  const header = thumbnails
    ? OverlayPanelHeaderRenderer(displayTitle, headerSubtitle, thumbnails)
    : { title: displayTitle, subtitle: headerSubtitle };

  const noop = [{ signalAction: { signal: "NOOP" } }];
  const items = [];

  if (hasDeArrowReplacement) {
    items.push(
      buttonItem(
        { title: t("videoDetails.deArrowTitle") || "DeArrow title", subtitle: deArrowTitle },
        null,
        noop,
      ),
    );
    items.push(
      buttonItem(
        { title: t("videoDetails.originalTitle") || "Original title", subtitle: originalTitle },
        null,
        noop,
      ),
    );
  } else if (displayTitle) {
    items.push(
      buttonItem(
        { title: t("videoDetails.title") || "Title", subtitle: displayTitle },
        null,
        noop,
      ),
    );
  }

  if (info.channel || info.duration || info.metadata) {
    const channelLabel = t("videoDetails.channel") || "Channel";
    const metaValue = metaParts.join(" · ");
    items.push(buttonItem({ title: channelLabel, subtitle: metaValue }, null, noop));
  }

  items.push(
    buttonItem(
      {
        title: t("videoDetails.ratings") || "Ratings (RYD)",
        subtitle: formatRydSummary(st.voteData, !!st.rydLoading),
      },
      null,
      noop,
    ),
  );

  items.push(
    buttonItem(
      {
        title: t("videoDetails.sponsorBlock") || "SponsorBlock",
        subtitle: formatSponsorBlockSummary(st.segments, !!st.sbLoading),
      },
      null,
      noop,
    ),
  );

  items.push(
    buttonItem(
      { title: t("videoDetails.close") || "Close" },
      { icon: "CLOSE" },
      [{ signalAction: { signal: "POPUP_BACK" } }],
    ),
  );

  return {
    header,
    content: overlayPanelItemListRenderer(items, items.length - 1),
    items,
  };
}

export function showVideoDetailsModal(details, deps) {
  if (!details || !details.videoId) return;
  const d = deps || {};
  const openModal = typeof d.showModal === "function" ? d.showModal : showModal;
  const getCachedRyd = typeof d.getCachedVoteData === "function" ? d.getCachedVoteData : getCachedVoteData;
  const loadRyd = typeof d.fetchVoteData === "function" ? d.fetchVoteData : fetchVoteData;
  const getCachedSb =
    typeof d.getCachedSponsorBlockSegments === "function"
      ? d.getCachedSponsorBlockSegments
      : getCachedSponsorBlockSegments;
  const loadSb =
    typeof d.fetchSponsorBlockSegments === "function"
      ? d.fetchSponsorBlockSegments
      : fetchSponsorBlockSegments;

  const seq = ++activeModalSeq;
  isModalOpen = true;
  attachDismissListeners(seq, d.window, d.dispatchNativeCommand);

  const videoId = details.videoId;
  const cachedVote = getCachedRyd(videoId);
  const cachedSb = getCachedSb(videoId);

  const state = {
    voteData: cachedVote !== undefined ? cachedVote : null,
    rydLoading: cachedVote === undefined,
    segments: cachedSb !== null ? cachedSb : null,
    sbLoading: cachedSb === null,
    originalTile: d.originalTile,
    deArrowData: d.deArrowData,
  };

  function render(isUpdate) {
    if (!isModalOpen || seq !== activeModalSeq) return;
    const payload = buildVideoDetailsPayload(details, state);
    openModal(payload.header, payload.content, VIDEO_DETAILS_MODAL_ID, isUpdate);
  }

  render(false);

  if (state.rydLoading) {
    loadRyd(videoId, { ignoreConfig: true }).then(
      (voteData) => {
        if (!isModalOpen || seq !== activeModalSeq) return;
        state.voteData = voteData;
        state.rydLoading = false;
        render(true);
      },
      () => {
        if (!isModalOpen || seq !== activeModalSeq) return;
        state.rydLoading = false;
        render(true);
      },
    );
  }

  if (state.sbLoading) {
    loadSb(videoId).then(
      (segments) => {
        if (!isModalOpen || seq !== activeModalSeq) return;
        state.segments = segments;
        state.sbLoading = false;
        render(true);
      },
      () => {
        if (!isModalOpen || seq !== activeModalSeq) return;
        state.sbLoading = false;
        render(true);
      },
    );
  }
}
