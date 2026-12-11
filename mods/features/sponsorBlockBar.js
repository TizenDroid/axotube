/**
 * SponsorBlock progress-bar segment overlay renderer.
 *
 * Renders color-coded segment markers on YouTube TV's progress bar container
 * (Chrome 38-47 safe: explicit top/left/right/bottom, no CSS `inset` or flex gap).
 * Cleans up cleanly when disabled, unloaded, or when segments/duration are empty.
 * Integrates with PlayerController via bindSponsorBlockBar / destroySponsorBlockBar.
 */
import { PlayerController } from "../shared/playerLifecycle.js";
import { YT_SELECTORS, queryOne } from "../shared/ytSelectors.js";

export const OVERLAY_ID = "axotube-sponsorblock-bar-overlay";

export const SEGMENT_COLORS = {
  sponsor: "#00d400",
  intro: "#00ffff",
  outro: "#0202ed",
  interaction: "#cc00ff",
  selfpromo: "#ffff00",
  preview: "#008fd6",
  music_offtopic: "#ff9900",
  filler: "#7300FF",
  poi_highlight: "#9b044c",
};

export const BAR_CONTAINER_SELECTORS =
  typeof YT_SELECTORS !== "undefined" && YT_SELECTORS && YT_SELECTORS.progressBar
    ? YT_SELECTORS.progressBar
    : [
        "ytlr-progress-bar",
        "ytlr-multi-markers-player-bar-renderer",
        ".ytp-progress-bar",
      ];

let barUnsubs = [];

function getDoc(docOverride) {
  return docOverride || (typeof document !== "undefined" ? document : null);
}

function isVisualTrackCandidate(el, parentRect) {
  if (!el || typeof el.getBoundingClientRect !== "function") return false;
  const tag = el.tagName ? String(el.tagName).toUpperCase() : "";
  if (tag !== "DIV" && tag !== "YTLR-MULTI-MARKERS-PLAYER-BAR-RENDERER") return false;
  if (typeof el.querySelector === "function" && el.querySelector("span")) return false;
  try {
    const r = el.getBoundingClientRect();
    // When controls are hidden, both parent and track have 0x0 rects; still pick the non-span div track.
    if (parentRect && parentRect.height === 0 && r.height === 0) {
      return true;
    }
    if (!r || !(r.height > 0 && r.height <= 24)) return false;
    if (parentRect && parentRect.width > 0 && r.width < parentRect.width * 0.5) return false;
    return r.width > 0;
  } catch (e) {
    return false;
  }
}

export function findProgressBarContainer(docOverride) {
  const doc = getDoc(docOverride);
  if (!doc) return null;
  let root = null;
  if (typeof queryOne === "function") {
    root = queryOne("progressBar", doc);
  } else if (typeof doc.querySelector === "function") {
    for (let i = 0; i < BAR_CONTAINER_SELECTORS.length; i++) {
      const el = doc.querySelector(BAR_CONTAINER_SELECTORS[i]);
      if (el) {
        root = el;
        break;
      }
    }
  }
  if (!root) return null;

  // On 2026 Leanback, ytlr-progress-bar is a tall (~65px) wrapper containing both
  // timestamps and a thin (4-12px) visual track child div. Mount inside the track
  // so SponsorBlock segments never leak vertically onto timestamps or buttons.
  const rootTag = root.tagName ? String(root.tagName).toUpperCase() : "";
  if (rootTag === "YTLR-PROGRESS-BAR" && root.children && root.children.length) {
    let parentRect = null;
    if (typeof root.getBoundingClientRect === "function") {
      try {
        parentRect = root.getBoundingClientRect();
      } catch (e) {}
    }
    if (typeof root.querySelector === "function") {
      try {
        const markers = root.querySelector("ytlr-multi-markers-player-bar-renderer");
        if (markers && isVisualTrackCandidate(markers, parentRect)) {
          return markers;
        }
      } catch (e) {}
    }
    for (let c = 0; c < root.children.length; c++) {
      const child = root.children[c];
      if (isVisualTrackCandidate(child, parentRect)) {
        return child;
      }
    }
  }
  return root;
}

export function clearSponsorBlockOverlay(docOverride) {
  const doc = getDoc(docOverride);
  if (!doc || typeof doc.getElementById !== "function") return;
  const existing = doc.getElementById(OVERLAY_ID);
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }
}

/**
 * Renders color-coded SponsorBlock segment overlays onto YouTube TV's progress
 * bar container. Returns the overlay element, or null if cleared/unavailable.
 */
export function renderSponsorBlockOverlay(segments, duration, docOverride) {
  const doc = getDoc(docOverride);
  if (
    !doc ||
    !Array.isArray(segments) ||
    segments.length === 0 ||
    typeof duration !== "number" ||
    !isFinite(duration) ||
    duration <= 0
  ) {
    clearSponsorBlockOverlay(doc);
    return null;
  }

  const container = findProgressBarContainer(doc);
  if (!container || typeof doc.createElement !== "function") {
    return null;
  }

  let overlay = typeof doc.getElementById === "function" ? doc.getElementById(OVERLAY_ID) : null;
  if (overlay && overlay.parentNode !== container) {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
  }

  var hasChapters = false;
  if (typeof doc.querySelector === "function") {
    try {
      hasChapters = !!doc.querySelector("ytlr-multi-markers-player-bar-renderer");
    } catch (e) {}
  }

  if (!overlay) {
    overlay = doc.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.className = "axotube-sb-overlay";
    overlay.style.position = "absolute";
    overlay.style.right = "0";
    overlay.style.bottom = "0";
    overlay.style.left = "0";
    overlay.style.pointerEvents = "none";
    overlay.style.zIndex = "3";
    overlay.style.overflow = "hidden";
    overlay.style.borderRadius = "inherit";
    if (container.style && (!container.style.position || container.style.position === "static")) {
      container.style.position = "relative";
    }
    container.appendChild(overlay);
  }

  // Never replace, wipe, or obscure native chapter markers/labels.
  // When chapter segments are present inside the progress bar container,
  // align the SponsorBlock bar cleanly along the bottom strip beneath chapter ticks.
  overlay.style.pointerEvents = "none";
  overlay.style.zIndex = "3";
  if (hasChapters) {
    overlay.style.top = "auto";
    overlay.style.height = "40%";
    if (typeof overlay.setAttribute === "function") {
      overlay.setAttribute("data-has-chapters", "true");
    }
  } else {
    overlay.style.top = "0";
    overlay.style.height = "";
    if (typeof overlay.removeAttribute === "function") {
      overlay.removeAttribute("data-has-chapters");
    }
  }

  // Clear previous markers cleanly.
  while (overlay.firstChild) {
    overlay.removeChild(overlay.firstChild);
  }

  // Draw shorter segments on top of longer ones.
  const sorted = segments.slice().sort((a, b) => {
    const aLen = (a.end || 0) - (a.start || 0);
    const bLen = (b.end || 0) - (b.start || 0);
    return bLen - aLen;
  });

  let rendered = 0;
  for (let i = 0; i < sorted.length; i++) {
    const seg = sorted[i];
    if (!seg || typeof seg.category !== "string") continue;
    const start = typeof seg.start === "number" ? seg.start : seg.segment && seg.segment[0];
    const end = typeof seg.end === "number" ? seg.end : seg.segment && seg.segment[1];
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !isFinite(start) ||
      !isFinite(end)
    ) {
      continue;
    }
    if (start < 0 || end < start) continue;

    const isHighlight = seg.category === "poi_highlight";
    const clampedStart = Math.max(0, Math.min(duration, start));
    const clampedEnd = Math.max(clampedStart, Math.min(duration, end));
    const leftPct = Math.max(0, Math.min(100, (clampedStart / duration) * 100));
    const widthPct = Math.max(0, Math.min(100 - leftPct, ((clampedEnd - clampedStart) / duration) * 100));
    if (!isHighlight && widthPct <= 0) continue;

    const mark = doc.createElement("div");
    mark.className = isHighlight ? "axotube-sb-segment axotube-sb-highlight" : "axotube-sb-segment";
    if (typeof mark.setAttribute === "function") {
      mark.setAttribute("data-category", seg.category);
    }
    mark.style.position = "absolute";
    mark.style.top = "0";
    mark.style.bottom = "0";
    mark.style.left = leftPct + "%";
    mark.style.width = isHighlight ? "3px" : widthPct + "%";
    if (isHighlight) mark.style.minWidth = "3px";
    mark.style.backgroundColor = SEGMENT_COLORS[seg.category] || "#00d400";
    mark.style.opacity = isHighlight ? "0.95" : "0.75";
    mark.style.pointerEvents = "none";
    overlay.appendChild(mark);
    rendered++;
  }

  if (rendered === 0) {
    clearSponsorBlockOverlay(doc);
    return null;
  }

  return overlay;
}

/**
 * Subscribes SponsorBlock bar rendering to PlayerController lifecycle events.
 * Clears on videoChange/ended and re-renders when duration becomes available.
 */
export function bindSponsorBlockBar(getSegmentsFn, docOverride, controllerOverride) {
  destroySponsorBlockBar(docOverride);
  const ctrl =
    controllerOverride ||
    (typeof PlayerController !== "undefined" && PlayerController ? PlayerController : null);
  if (!ctrl || typeof ctrl.on !== "function") return destroySponsorBlockBar;

  const rerender = function (evt) {
    const segs = typeof getSegmentsFn === "function" ? getSegmentsFn(evt) : null;
    const dur =
      evt && typeof evt.duration === "number" && isFinite(evt.duration) && evt.duration > 0
        ? evt.duration
        : ctrl.getState && ctrl.getState().duration;
    if (segs && segs.length && dur > 0) {
      renderSponsorBlockOverlay(segs, dur, docOverride);
    }
  };

  barUnsubs.push(
    ctrl.on("videoChange", function () {
      clearSponsorBlockOverlay(docOverride);
    }),
  );
  barUnsubs.push(
    ctrl.on("ended", function () {
      clearSponsorBlockOverlay(docOverride);
    }),
  );
  barUnsubs.push(ctrl.on("timeTick", rerender));

  return function unbind() {
    destroySponsorBlockBar(docOverride);
  };
}

export function destroySponsorBlockBar(docOverride) {
  for (let i = 0; i < barUnsubs.length; i++) {
    try {
      barUnsubs[i]();
    } catch (e) {}
  }
  barUnsubs = [];
  clearSponsorBlockOverlay(docOverride);
}

export const destroy = destroySponsorBlockBar;
