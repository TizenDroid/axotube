// Thin lazy proxy for Video Details Modal & Share QR Modal (chunks/modals.js).
// Keeps videoDetailsModal, shareQrModal, and qrcode-npm out of the main boot bundle.
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";

export var VIDEO_DETAILS_MODAL_ID = "axotube_video_details_modal";
export var SHARE_QR_MODAL_ID = "axotube-share-qr-modal";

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
      handleChunkError("chunks:modals:videoDetails", err, { notifyUser: true });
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
      handleChunkError("chunks:modals:shareQr", err, { notifyUser: true });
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
