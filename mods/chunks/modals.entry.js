// On-demand chunk entry: Video Details & Share QR Modals (chunks/modals.js).
import {
  VIDEO_DETAILS_MODAL_ID,
  showVideoDetailsModal,
  dismissVideoDetailsModal,
  buildVideoDetailsPayload,
  formatRydSummary,
  formatSponsorBlockSummary,
} from "../features/videoDetailsModal.js";
import {
  SHARE_QR_MODAL_ID,
  openShareQrModal,
  dismissShareQrModal,
  destroyShareQrModal,
  isShareQrModalOpen,
  buildCleanShareUrl,
  buildServiceQrEndpoint,
} from "../features/shareQrModal.js";

(function () {
  var win = typeof window !== "undefined" ? window : null;
  if (!win) return;
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["modals"] = {
    VIDEO_DETAILS_MODAL_ID: VIDEO_DETAILS_MODAL_ID,
    showVideoDetailsModal: showVideoDetailsModal,
    dismissVideoDetailsModal: dismissVideoDetailsModal,
    buildVideoDetailsPayload: buildVideoDetailsPayload,
    formatRydSummary: formatRydSummary,
    formatSponsorBlockSummary: formatSponsorBlockSummary,
    SHARE_QR_MODAL_ID: SHARE_QR_MODAL_ID,
    openShareQrModal: openShareQrModal,
    dismissShareQrModal: dismissShareQrModal,
    destroyShareQrModal: destroyShareQrModal,
    isShareQrModalOpen: isShareQrModalOpen,
    buildCleanShareUrl: buildCleanShareUrl,
    buildServiceQrEndpoint: buildServiceQrEndpoint,
  };
})();
