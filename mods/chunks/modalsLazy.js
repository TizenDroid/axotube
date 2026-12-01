// Thin lazy proxy for Video Details Modal & Share QR Modal (chunks/modals.js).
// Keeps videoDetailsModal, shareQrModal, and qrcode-npm out of the main boot bundle.
import { loadChunk, getLoadedChunk } from "../core/chunkLoader.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";

export var VIDEO_DETAILS_MODAL_ID = "axotube_video_details_modal";
export var SHARE_QR_MODAL_ID = "axotube-share-qr-modal";

function onChunkError(tag, err) {
  if (typeof reportNonFatal === "function") {
    reportNonFatal(tag, err);
  }
  try {
    console.warn("[AxoTube:modals] Failed to load modals chunk:", err);
  } catch (e) {}
}

export function showVideoDetailsModal(details, deps) {
  var loaded = getLoadedChunk("modals");
  if (loaded && typeof loaded.showVideoDetailsModal === "function") {
    return loaded.showVideoDetailsModal(details, deps);
  }
  return loadChunk("modals").then(
    function (mod) {
      if (mod && typeof mod.showVideoDetailsModal === "function") {
        return mod.showVideoDetailsModal(details, deps);
      }
    },
    function (err) {
      onChunkError("chunks:modals:videoDetails", err);
    },
  );
}

export function dismissVideoDetailsModal() {
  var loaded = getLoadedChunk("modals");
  if (loaded && typeof loaded.dismissVideoDetailsModal === "function") {
    loaded.dismissVideoDetailsModal();
  }
}

export function openShareQrModal(videoIdOrOpts, opts) {
  var loaded = getLoadedChunk("modals");
  if (loaded && typeof loaded.openShareQrModal === "function") {
    return loaded.openShareQrModal(videoIdOrOpts, opts);
  }
  return loadChunk("modals").then(
    function (mod) {
      if (mod && typeof mod.openShareQrModal === "function") {
        return mod.openShareQrModal(videoIdOrOpts, opts);
      }
    },
    function (err) {
      onChunkError("chunks:modals:shareQr", err);
    },
  );
}

export function dismissShareQrModal(docOverride) {
  var loaded = getLoadedChunk("modals");
  if (loaded && typeof loaded.dismissShareQrModal === "function") {
    loaded.dismissShareQrModal(docOverride);
  }
}

export function destroyShareQrModal() {
  var loaded = getLoadedChunk("modals");
  if (loaded && typeof loaded.destroyShareQrModal === "function") {
    loaded.destroyShareQrModal();
  }
}
