/**
 * SponsorBlock progress-bar segment overlay renderer (v6 parity).
 *
 * Renders color-coded segment markers on YouTube TV's progress bar container
 * (Chrome 38-47 safe: explicit top/left/right/bottom, no CSS `inset`, `gap`,
 * `clamp()`, or `backdrop-filter`).
 * Supports chaptered progress bars, mute-only hatched/bordered segments,
 * and poi_highlight pin markers.
 * Integrates with PlayerController via bindSponsorBlockBar / destroySponsorBlockBar.
 */
import { PlayerController } from "../shared/playerLifecycle.js";
import { YT_SELECTORS, queryOne } from "../shared/ytSelectors.js";
import { observeDirectChildren } from "../shared/domBus.js";

export var OVERLAY_ID = "axotube-sponsorblock-bar-overlay";

export var SEGMENT_COLORS = {
  sponsor: "#00d400",
  intro: "#00ffff",
  outro: "#0202ed",
  interaction: "#cc00ff",
  selfpromo: "#ffff00",
  preview: "#008fd6",
  filler: "#7300ff",
  music_offtopic: "#ff9900",
  poi_highlight: "#ff1684",
  exclusive_access: "#008a5c",
  chapter: "#ffd700",
  hook: "#395699",
};

export var BAR_CONTAINER_SELECTORS =
  typeof YT_SELECTORS !== "undefined" && YT_SELECTORS && YT_SELECTORS.progressBar
    ? YT_SELECTORS.progressBar
    : [
        "ytlr-progress-bar",
        "ytlr-multi-markers-player-bar-renderer",
        ".ytp-progress-bar",
      ];

var barUnsubs = [];
var sbContainer = null;
var sbOverlayEl = null;
var sbHasRendered = false;
var sbObserver = null;
var sbIntentionalClear = false;
var lastSbTrackRoot = null;
var lastSbTrackEl = null;
var lastSbTrackHidden = false;

function disconnectSbObserver() {
  if (sbObserver) {
    try {
      sbObserver();
    } catch (e) {}
    sbObserver = null;
  }
  sbContainer = null;
}

function isOverlayOnlyMutation(mutations, overlayEl) {
  if (!mutations || !mutations.length || !overlayEl) return false;
  for (var i = 0; i < mutations.length; i++) {
    var m = mutations[i];
    if (!m) continue;
    var removed = m.removedNodes;
    var added = m.addedNodes;
    if (removed && removed.length) {
      for (var r = 0; r < removed.length; r++) {
        if (removed[r] === overlayEl) return false;
      }
    }
    if (added && added.length) {
      for (var a = 0; a < added.length; a++) {
        if (added[a] !== overlayEl) return false;
      }
    }
  }
  return true;
}

function observeSbContainer(container, doc) {
  if (!container) return;
  if (sbObserver && sbContainer === container) return;
  disconnectSbObserver();
  if (typeof observeDirectChildren !== "function") return;
  sbContainer = container;
  sbObserver = observeDirectChildren(container, function (mutations) {
    if (sbIntentionalClear || !sbContainer || sbContainer.isConnected === false || !sbOverlayEl) return;
    if (isOverlayOnlyMutation(mutations, sbOverlayEl)) return;
    for (var i = 0; i < mutations.length; i++) {
      var removed = mutations[i] && mutations[i].removedNodes;
      if (!removed || !removed.length) continue;
      for (var j = 0; j < removed.length; j++) {
        if (removed[j] === sbOverlayEl) {
          if (!sbOverlayEl.parentNode && sbContainer.isConnected !== false) {
            try {
              sbContainer.appendChild(sbOverlayEl);
            } catch (e) {}
          }
          return;
        }
      }
    }
  }, doc);
}

function getDoc(docOverride) {
  return docOverride || (typeof document !== "undefined" ? document : null);
}

function isVisualTrackCandidate(el, parentRect) {
  if (!el || typeof el.getBoundingClientRect !== "function") return false;
  var tag = el.tagName ? String(el.tagName).toUpperCase() : "";
  if (tag !== "DIV" && tag !== "YTLR-MULTI-MARKERS-PLAYER-BAR-RENDERER") return false;
  if (typeof el.querySelector === "function" && el.querySelector("span")) return false;
  try {
    var r = el.getBoundingClientRect();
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
  var doc = getDoc(docOverride);
  if (!doc) return null;
  var root = null;
  if (typeof queryOne === "function") {
    root = queryOne("progressBar", doc);
  } else if (typeof doc.querySelector === "function") {
    for (var i = 0; i < BAR_CONTAINER_SELECTORS.length; i++) {
      var el = doc.querySelector(BAR_CONTAINER_SELECTORS[i]);
      if (el) {
        root = el;
        break;
      }
    }
  }
  if (!root) return null;

  // On 2026 Leanback, ytlr-progress-bar is a tall (~65px) wrapper containing both
  // timestamps and a thin (4-12px) visual track child div (e.g. div.dySudf.MheVmd)
  // or ytlr-multi-markers-player-bar-renderer for chaptered videos. Mount inside
  // the track so SponsorBlock segments never leak vertically onto timestamps or buttons.
  var rootTag = root.tagName ? String(root.tagName).toUpperCase() : "";
  if (rootTag === "YTLR-PROGRESS-BAR" && root.children && root.children.length) {
    if (
      !docOverride &&
      lastSbTrackRoot === root &&
      lastSbTrackEl &&
      lastSbTrackEl !== root &&
      lastSbTrackEl.isConnected !== false &&
      (!lastSbTrackEl.parentNode || (typeof root.contains === "function" ? root.contains(lastSbTrackEl) : true))
    ) {
      return lastSbTrackEl;
    }
    var parentRect = null;
    if (typeof root.getBoundingClientRect === "function") {
      try {
        parentRect = root.getBoundingClientRect();
      } catch (e) {}
    }
    var isHidden = !!(parentRect && parentRect.height === 0 && parentRect.width === 0);
    var resolved = null;
    if (typeof root.querySelector === "function") {
      try {
        var leanbackTrack = root.querySelector("div.dySudf.MheVmd");
        if (leanbackTrack && isVisualTrackCandidate(leanbackTrack, parentRect)) {
          resolved = leanbackTrack;
        }
      } catch (e) {}
      if (!resolved) {
        try {
          var markers = root.querySelector("ytlr-multi-markers-player-bar-renderer");
          if (markers && isVisualTrackCandidate(markers, parentRect)) {
            resolved = markers;
          }
        } catch (e) {}
      }
    }
    if (!resolved) {
      for (var c = 0; c < root.children.length; c++) {
        var child = root.children[c];
        if (isVisualTrackCandidate(child, parentRect)) {
          resolved = child;
          break;
        }
        if (child && child.children && child.children.length) {
          for (var g = 0; g < child.children.length; g++) {
            var grandChild = child.children[g];
            if (isVisualTrackCandidate(grandChild, parentRect)) {
              resolved = grandChild;
              break;
            }
          }
          if (resolved) break;
        }
      }
    }
    if (resolved) {
      if (!docOverride) {
        lastSbTrackRoot = root;
        lastSbTrackEl = resolved;
        lastSbTrackHidden = isHidden;
      }
      return resolved;
    }
    if (!docOverride && isHidden) {
      lastSbTrackRoot = null;
      lastSbTrackEl = null;
      lastSbTrackHidden = false;
    }
  }
  return root;
}

// Detects horizontal inset bounds of chapter pieces inside a chaptered progress bar
// so segments align precisely to the chapter track span.
function computeChapterTrackInsets(container, doc) {
  if (!container || typeof container.getBoundingClientRect !== "function") return null;
  var cRect;
  try {
    cRect = container.getBoundingClientRect();
  } catch (e) {
    return null;
  }
  if (!cRect || !(cRect.width > 0)) return null;

  var pieces = null;
  if (typeof container.querySelectorAll === "function") {
    try {
      pieces = container.querySelectorAll('[idomkey^="chapter-"]');
      if (!pieces || pieces.length === 0) {
        pieces = container.querySelectorAll("ytlr-multi-markers-player-bar-renderer > div > div");
      }
    } catch (e) {}
  }
  if ((!pieces || pieces.length === 0) && doc && typeof doc.querySelectorAll === "function") {
    try {
      pieces = doc.querySelectorAll("ytlr-multi-markers-player-bar-renderer > div > div");
    } catch (e) {}
  }
  if (!pieces || pieces.length === 0) return null;

  var minLeft = Infinity;
  var maxRight = -Infinity;
  var validCount = 0;
  for (var i = 0; i < pieces.length; i++) {
    var p = pieces[i];
    if (!p || typeof p.getBoundingClientRect !== "function") continue;
    try {
      var r = p.getBoundingClientRect();
      if (!r || !(r.width > 0)) continue;
      if (r.left < minLeft) minLeft = r.left;
      if (r.right > maxRight) maxRight = r.right;
      validCount++;
    } catch (e) {}
  }
  if (validCount === 0 || !isFinite(minLeft) || !isFinite(maxRight) || maxRight <= minLeft) {
    return null;
  }
  var leftOffset = Math.max(0, minLeft - cRect.left);
  var rightOffset = Math.max(0, cRect.right - maxRight);
  return {
    leftPx: leftOffset,
    rightPx: rightOffset,
  };
}

export function getChapterPieces(container, doc) {
  var bar = null;
  if (container && typeof container.querySelector === "function") {
    try {
      bar = container.querySelector('ytlr-multi-markers-player-bar-renderer div[idomkey="progress-bar"], div[idomkey="slider"]');
    } catch (e) {}
  }
  if (!bar && doc && typeof doc.querySelector === "function") {
    try {
      bar = doc.querySelector('ytlr-multi-markers-player-bar-renderer div[idomkey="progress-bar"], div[idomkey="slider"]');
    } catch (e) {}
  }
  var root = bar || container;
  var pieces = null;
  if (root && typeof root.querySelectorAll === "function") {
    try {
      pieces = root.querySelectorAll('[idomkey^="chapter-"]');
    } catch (e) {}
  }
  if ((!pieces || pieces.length === 0) && container && container !== root && typeof container.querySelectorAll === "function") {
    try {
      pieces = container.querySelectorAll('[idomkey^="chapter-"]');
    } catch (e) {}
  }
  if ((!pieces || pieces.length === 0) && doc && typeof doc.querySelectorAll === "function") {
    try {
      pieces = doc.querySelectorAll('ytlr-multi-markers-player-bar-renderer [idomkey^="chapter-"]');
    } catch (e) {}
  }
  var list = [];
  if (pieces && pieces.length) {
    for (var i = 0; i < pieces.length; i++) {
      if (pieces[i]) list.push(pieces[i]);
    }
  }
  return { bar: bar || container, pieces: list };
}

function readComputedRadii(el, doc) {
  var radii = {
    borderTopLeftRadius: "",
    borderTopRightRadius: "",
    borderBottomRightRadius: "",
    borderBottomLeftRadius: "",
  };
  if (!el) return radii;
  var win = doc && doc.defaultView ? doc.defaultView : (typeof window !== "undefined" ? window : null);
  var cs = null;
  if (win && typeof win.getComputedStyle === "function") {
    try {
      cs = win.getComputedStyle(el);
    } catch (e) {}
  }
  if (cs) {
    radii.borderTopLeftRadius = cs.borderTopLeftRadius || cs["border-top-left-radius"] || "";
    radii.borderTopRightRadius = cs.borderTopRightRadius || cs["border-top-right-radius"] || "";
    radii.borderBottomRightRadius = cs.borderBottomRightRadius || cs["border-bottom-right-radius"] || "";
    radii.borderBottomLeftRadius = cs.borderBottomLeftRadius || cs["border-bottom-left-radius"] || "";
  } else if (el.style) {
    radii.borderTopLeftRadius = el.style.borderTopLeftRadius || "";
    radii.borderTopRightRadius = el.style.borderTopRightRadius || "";
    radii.borderBottomRightRadius = el.style.borderBottomRightRadius || "";
    radii.borderBottomLeftRadius = el.style.borderBottomLeftRadius || "";
  }
  return radii;
}

export function computeChapterRanges(bar, pieces, duration, doc) {
  if (!Array.isArray(pieces) || pieces.length === 0 || !(duration > 0)) return [];
  var barRect = null;
  if (bar && typeof bar.getBoundingClientRect === "function") {
    try {
      barRect = bar.getBoundingClientRect();
    } catch (e) {}
  }
  var barLeft = barRect && isFinite(barRect.left) ? barRect.left : 0;
  var barWidth = barRect && barRect.width > 0 ? barRect.width : 0;
  var ranges = [];

  for (var i = 0; i < pieces.length; i++) {
    var el = pieces[i];
    if (!el) continue;
    var chStart = null;
    var chEnd = null;
    var ch = el.__instance && el.__instance.props && el.__instance.props.chapter;
    if (ch) {
      if (typeof ch.start === "number" && isFinite(ch.start)) chStart = ch.start;
      else if (typeof ch.startTimeSec === "number" && isFinite(ch.startTimeSec)) chStart = ch.startTimeSec;
      if (typeof ch.end === "number" && isFinite(ch.end)) chEnd = ch.end;
      else if (typeof ch.endTimeSec === "number" && isFinite(ch.endTimeSec)) chEnd = ch.endTimeSec;
    }

    var elRect = null;
    if (typeof el.getBoundingClientRect === "function") {
      try {
        elRect = el.getBoundingClientRect();
      } catch (e) {}
    }

    if (chStart === null || chEnd === null || !(chEnd > chStart)) continue;

    var leftPct = null;
    var widthPct = null;
    if (elRect && barWidth > 0 && elRect.width > 0) {
      leftPct = Math.max(0, Math.min(100, ((elRect.left - barLeft) / barWidth) * 100));
      widthPct = Math.max(0, Math.min(100 - leftPct, (elRect.width / barWidth) * 100));
    } else {
      leftPct = Math.max(0, Math.min(100, (chStart / duration) * 100));
      widthPct = Math.max(0, Math.min(100 - leftPct, ((chEnd - chStart) / duration) * 100));
    }

    ranges.push({
      element: el,
      start: chStart,
      end: chEnd,
      leftPct: leftPct,
      widthPct: widthPct,
      radii: readComputedRadii(el, doc),
    });
  }
  return ranges;
}

export function clipSegmentToChapters(segStart, segEnd, chapterRanges) {
  var clips = [];
  if (!Array.isArray(chapterRanges) || chapterRanges.length === 0) return clips;
  for (var i = 0; i < chapterRanges.length; i++) {
    var ch = chapterRanges[i];
    var chDur = ch.end - ch.start;
    if (!(chDur > 0)) continue;
    var overlapStart = Math.max(segStart, ch.start);
    var overlapEnd = Math.min(segEnd, ch.end);
    if (overlapEnd <= overlapStart) continue;
    var relStart = (overlapStart - ch.start) / chDur;
    var relWidth = (overlapEnd - overlapStart) / chDur;
    clips.push({
      chapter: ch,
      leftPct: ch.leftPct + relStart * ch.widthPct,
      widthPct: relWidth * ch.widthPct,
      radii: ch.radii,
    });
  }
  return clips;
}

export function clearSponsorBlockOverlay(docOverride) {
  sbIntentionalClear = true;
  disconnectSbObserver();
  lastSbTrackRoot = null;
  lastSbTrackEl = null;
  lastSbTrackHidden = false;
  var prevOverlay = sbOverlayEl;
  sbOverlayEl = null;
  if (!sbHasRendered && !prevOverlay && docOverride === undefined) {
    sbIntentionalClear = false;
    return;
  }
  sbHasRendered = false;
  var doc = getDoc(docOverride);
  if (prevOverlay && prevOverlay.parentNode && docOverride === undefined) {
    prevOverlay.parentNode.removeChild(prevOverlay);
    sbIntentionalClear = false;
    return;
  }
  if (!doc || typeof doc.getElementById !== "function") {
    sbIntentionalClear = false;
    return;
  }
  var existing = doc.getElementById(OVERLAY_ID);
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }
  sbIntentionalClear = false;
}

/**
 * Renders color-coded SponsorBlock segment overlays onto YouTube TV's progress
 * bar container. Returns the overlay element, or null if cleared/unavailable.
 */
function buildSponsorBlockSignature(duration, segments, hasChapters, doc) {
  var hash = "";
  try {
    if (doc && doc.location && doc.location.hash) hash = String(doc.location.hash);
  } catch (e) {}
  var parts = [hash, String(Math.round(duration * 100)), hasChapters ? "1" : "0"];
  for (var i = 0; i < segments.length; i++) {
    var seg = segments[i];
    if (!seg || typeof seg.category !== "string") continue;
    var s = typeof seg.start === "number" ? seg.start : seg.segment ? seg.segment[0] : 0;
    var e = typeof seg.end === "number" ? seg.end : seg.segment ? seg.segment[1] : 0;
    var m = seg.mode || seg.actionType || "";
    parts.push(seg.category + ":" + m + ":" + Math.round(s * 100) + "-" + Math.round(e * 100));
  }
  return parts.join("|");
}

export function renderSponsorBlockOverlay(segments, duration, docOverride) {
  var doc = getDoc(docOverride);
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

  var container = findProgressBarContainer(doc);
  if (!container || typeof doc.createElement !== "function") {
    return null;
  }

  var overlay = typeof doc.getElementById === "function" ? doc.getElementById(OVERLAY_ID) : null;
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

  var sig = buildSponsorBlockSignature(duration, segments, hasChapters, doc);
  if (
    overlay &&
    overlay.parentNode === container &&
    overlay.children &&
    overlay.children.length > 0 &&
    typeof overlay.getAttribute === "function" &&
    overlay.getAttribute("data-axo-sb-sig") === sig
  ) {
    sbHasRendered = true;
    sbOverlayEl = overlay;
    observeSbContainer(container, doc);
    return overlay;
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
    overlay.style.opacity = "1";
    overlay.style.overflow = "hidden";
    overlay.style.borderRadius = "inherit";
    var computedPos = "";
    try {
      var sbView = doc && doc.defaultView ? doc.defaultView : (typeof window !== "undefined" ? window : null);
      if (sbView && typeof sbView.getComputedStyle === "function") {
        var sbCs = sbView.getComputedStyle(container);
        if (sbCs && sbCs.position) computedPos = String(sbCs.position);
      }
    } catch (e) {}
    if (
      container.style &&
      (!computedPos || computedPos === "static") &&
      (!container.style.position || container.style.position === "static")
    ) {
      container.style.position = "relative";
    }
    container.appendChild(overlay);
    sbHasRendered = true;
    sbOverlayEl = overlay;
  }
  if (typeof overlay.setAttribute === "function") {
    overlay.setAttribute("data-axo-sb-sig", sig);
  }

  // Never replace, wipe, or obscure native chapter markers/labels.
  // When chapter segments are present inside the progress bar container,
  // align the SponsorBlock bar cleanly along the bottom strip beneath chapter ticks.
  overlay.style.pointerEvents = "none";
  overlay.style.zIndex = "3";
  if (hasChapters) {
    overlay.style.top = "auto";
    overlay.style.height = "40%";
    var trackInsets = computeChapterTrackInsets(container, doc);
    overlay.style.left = trackInsets ? trackInsets.leftPx + "px" : "0";
    overlay.style.right = trackInsets ? trackInsets.rightPx + "px" : "0";
    if (typeof overlay.setAttribute === "function") {
      overlay.setAttribute("data-has-chapters", "true");
    }
  } else {
    overlay.style.top = "0";
    overlay.style.height = "";
    overlay.style.left = "0";
    overlay.style.right = "0";
    if (typeof overlay.removeAttribute === "function") {
      overlay.removeAttribute("data-has-chapters");
    }
  }

  // Clear previous markers cleanly.
  while (overlay.firstChild) {
    overlay.removeChild(overlay.firstChild);
  }

  // Draw shorter segments on top of longer ones.
  var sorted = segments.slice().sort(function (a, b) {
    var aStart = typeof a.start === "number" ? a.start : a.segment ? a.segment[0] : 0;
    var aEnd = typeof a.end === "number" ? a.end : a.segment ? a.segment[1] : 0;
    var bStart = typeof b.start === "number" ? b.start : b.segment ? b.segment[0] : 0;
    var bEnd = typeof b.end === "number" ? b.end : b.segment ? b.segment[1] : 0;
    return bEnd - bStart - (aEnd - aStart);
  });

  var chapterInfo = hasChapters ? getChapterPieces(container, doc) : { bar: container, pieces: [] };
  var chapterRanges = chapterInfo.pieces.length > 0
    ? computeChapterRanges(chapterInfo.bar, chapterInfo.pieces, duration, doc)
    : [];

  var rendered = 0;
  function appendSegmentMark(seg, leftPct, widthPct, isHighlight, isMute, radii) {
    var mark = doc.createElement("div");
    var cls = "axotube-sb-segment";
    if (isHighlight) cls += " axotube-sb-highlight";
    if (isMute) cls += " axotube-sb-mute";
    mark.className = cls;
    if (typeof mark.setAttribute === "function") {
      mark.setAttribute("data-category", seg.category);
      if (isHighlight) mark.setAttribute("data-marker", "pin");
      if (isMute) mark.setAttribute("data-mode", "mute");
      else if (seg.mode) mark.setAttribute("data-mode", String(seg.mode));
    }
    mark.style.position = "absolute";
    mark.style.top = "0";
    mark.style.bottom = "0";
    mark.style.left = leftPct + "%";
    mark.style.width = isHighlight ? "3px" : widthPct + "%";
    if (isHighlight) {
      mark.style.minWidth = "3px";
      mark.style.borderRadius = "2px";
      mark.style.boxShadow = "0 0 4px rgba(255, 22, 132, 0.85)";
      mark.style.zIndex = "4";
    } else if (radii) {
      if (radii.borderTopLeftRadius) mark.style.borderTopLeftRadius = radii.borderTopLeftRadius;
      if (radii.borderTopRightRadius) mark.style.borderTopRightRadius = radii.borderTopRightRadius;
      if (radii.borderBottomRightRadius) mark.style.borderBottomRightRadius = radii.borderBottomRightRadius;
      if (radii.borderBottomLeftRadius) mark.style.borderBottomLeftRadius = radii.borderBottomLeftRadius;
    }
    mark.style.backgroundColor = SEGMENT_COLORS[seg.category] || "#00d400";
    if (isMute) {
      mark.style.backgroundImage =
        "repeating-linear-gradient(45deg, transparent, transparent 3px, rgba(0, 0, 0, 0.45) 3px, rgba(0, 0, 0, 0.45) 6px)";
      mark.style.borderTop = "1px solid rgba(255, 255, 255, 0.75)";
      mark.style.borderBottom = "1px solid rgba(255, 255, 255, 0.75)";
      mark.style.boxSizing = "border-box";
    }
    mark.style.opacity = isMute ? "0.95" : "1";
    mark.style.pointerEvents = "none";
    overlay.appendChild(mark);
    rendered++;
  }

  for (var i = 0; i < sorted.length; i++) {
    var seg = sorted[i];
    if (!seg || typeof seg.category !== "string") continue;
    var start = typeof seg.start === "number" ? seg.start : seg.segment && seg.segment[0];
    var end = typeof seg.end === "number" ? seg.end : seg.segment && seg.segment[1];
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !isFinite(start) ||
      !isFinite(end)
    ) {
      continue;
    }
    if (start < 0 || end < start) continue;

    var isHighlight = seg.category === "poi_highlight";
    var isMute = !isHighlight && (seg.mode === "mute" || seg.actionType === "mute");
    var clampedStart = Math.max(0, Math.min(duration, start));
    var clampedEnd = Math.max(clampedStart, Math.min(duration, end));

    if (!isHighlight && chapterRanges.length > 0) {
      var clips = clipSegmentToChapters(clampedStart, clampedEnd, chapterRanges);
      if (clips.length > 0) {
        for (var k = 0; k < clips.length; k++) {
          var clip = clips[k];
          if (clip.widthPct <= 0) continue;
          appendSegmentMark(seg, clip.leftPct, clip.widthPct, false, isMute, clip.radii);
        }
        continue;
      }
    }

    var leftPct = Math.max(0, Math.min(100, (clampedStart / duration) * 100));
    var widthPct = Math.max(0, Math.min(100 - leftPct, ((clampedEnd - clampedStart) / duration) * 100));
    if (!isHighlight && widthPct <= 0) continue;

    appendSegmentMark(seg, leftPct, widthPct, isHighlight, isMute, null);
  }

  if (rendered === 0) {
    clearSponsorBlockOverlay(doc);
    return null;
  }

  sbHasRendered = true;
  sbOverlayEl = overlay;
  observeSbContainer(container, doc);
  return overlay;
}

/**
 * Subscribes SponsorBlock bar rendering to PlayerController lifecycle events.
 * Clears on videoChange/ended and re-renders when duration becomes available.
 */
export function bindSponsorBlockBar(getSegmentsFn, docOverride, controllerOverride) {
  destroySponsorBlockBar(docOverride);
  var ctrl =
    controllerOverride ||
    (typeof PlayerController !== "undefined" && PlayerController ? PlayerController : null);
  if (!ctrl || typeof ctrl.on !== "function") return destroySponsorBlockBar;

  var rerender = function (evt) {
    var segs = typeof getSegmentsFn === "function" ? getSegmentsFn(evt) : null;
    var dur =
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
  for (var i = 0; i < barUnsubs.length; i++) {
    try {
      barUnsubs[i]();
    } catch (e) {}
  }
  barUnsubs = [];
  clearSponsorBlockOverlay(docOverride);
}

export var destroy = destroySponsorBlockBar;
