// On-demand chunk entry: Desktop Live Chat overlay (chunks/live-chat.js).
import {
  MAX_LIVE_CHAT_MESSAGES,
  LIVE_CHAT_OVERLAY_ID,
  LIVE_CHAT_TOGGLE_ID,
  LIVE_CHAT_STYLE_ID,
  argbIntToCssRgba,
  extractLiveChatContinuation,
  parseLiveChatAction,
  extractLiveChatSwitchTokens,
  initDesktopLiveChat,
  destroyDesktopLiveChat,
  toggleLiveChat,
  openLiveChat,
  closeLiveChat,
  isLiveChatOpen,
} from "../features/liveChat.js";

(function () {
  var win = typeof window !== "undefined" ? window : null;
  if (!win) return;
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["live-chat"] = {
    MAX_LIVE_CHAT_MESSAGES: MAX_LIVE_CHAT_MESSAGES,
    LIVE_CHAT_OVERLAY_ID: LIVE_CHAT_OVERLAY_ID,
    LIVE_CHAT_TOGGLE_ID: LIVE_CHAT_TOGGLE_ID,
    LIVE_CHAT_STYLE_ID: LIVE_CHAT_STYLE_ID,
    argbIntToCssRgba: argbIntToCssRgba,
    extractLiveChatContinuation: extractLiveChatContinuation,
    parseLiveChatAction: parseLiveChatAction,
    extractLiveChatSwitchTokens: extractLiveChatSwitchTokens,
    initDesktopLiveChat: initDesktopLiveChat,
    destroyDesktopLiveChat: destroyDesktopLiveChat,
    toggleLiveChat: toggleLiveChat,
    openLiveChat: openLiveChat,
    closeLiveChat: closeLiveChat,
    isLiveChatOpen: isLiveChatOpen,
  };
})();
