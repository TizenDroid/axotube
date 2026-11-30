// Hide watched videos.
// Registered on the single-pass responsePipeline visitor for tileRenderer nodes.
import { configRead } from "../config.js";
import { registerNodeVisitor, REMOVE_NODE } from "../shared/responsePipeline.js";

function parseHashParams(hash) {
  const params = {};
  const q = hash.indexOf("?");
  if (q === -1) return params;
  const query = hash.slice(q + 1).split("&");
  for (let i = 0; i < query.length; i++) {
    if (!query[i]) continue;
    const eq = query[i].indexOf("=");
    const rawKey = eq === -1 ? query[i] : query[i].slice(0, eq);
    const rawValue = eq === -1 ? "" : query[i].slice(eq + 1);
    try {
      params[decodeURIComponent(rawKey)] = decodeURIComponent(rawValue);
    } catch (e) {
      params[rawKey] = rawValue;
    }
  }
  return params;
}

function getHideContext() {
  if (!configRead("enableHideWatchedVideos")) return null;
  const pages = configRead("hideWatchedVideosPages");
  if (!pages || !pages.length) return null;
  const threshold = configRead("hideWatchedVideosThreshold");
  const rawHash = typeof location !== "undefined" && location && location.hash ? location.hash : "";
  const hash = rawHash.substring(1);
  const params = parseHashParams(hash);
  const browseId = params.browseId || params.browse_id || "";
  const pageName =
    hash === "/"
      ? "home"
      : hash.indexOf("/search") === 0
        ? "search"
        : browseId.replace("FE", "").replace("topics_", "");
  if (pages.indexOf(pageName) === -1) return null;
  return { threshold: threshold };
}

export function shouldHideTileRenderer(tileRenderer, threshold) {
  if (!tileRenderer || typeof tileRenderer !== "object") return false;
  const overlays = tileRenderer.header?.tileHeaderRenderer?.thumbnailOverlays;
  if (!Array.isArray(overlays)) return false;
  let progressBar = null;
  for (let i = 0; i < overlays.length; i++) {
    if (overlays[i] && overlays[i].thumbnailOverlayResumePlaybackRenderer) {
      progressBar = overlays[i].thumbnailOverlayResumePlaybackRenderer;
      break;
    }
  }
  if (!progressBar) return false;
  const percentWatched = progressBar.percentDurationWatched || 0;
  return percentWatched > threshold;
}

export function hideVideo(items) {
  const ctx = getHideContext();
  if (!ctx) return items;

  return items.filter((item) => {
    if (!item || !item.tileRenderer) return true;
    return !shouldHideTileRenderer(item.tileRenderer, ctx.threshold);
  });
}

if (typeof registerNodeVisitor === "function") {
  registerNodeVisitor(
    "tileRenderer",
    function hideWatchedVideosVisitor(tileRenderer) {
      const ctx = getHideContext();
      if (!ctx) return;
      if (shouldHideTileRenderer(tileRenderer, ctx.threshold)) {
        return REMOVE_NODE;
      }
    },
    { name: "hideWatchedVideos", priority: 15 },
  );
}
