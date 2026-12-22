// Constants and CSS stylesheet for Desktop Live Chat overlay (ES5 / Chromium 47+ safe).

export var MAX_LIVE_CHAT_MESSAGES = 50;
export var MAX_BATCH_MESSAGES = MAX_LIVE_CHAT_MESSAGES;
export var LIVE_CHAT_OVERLAY_ID = "axotube-live-chat-panel";
export var LIVE_CHAT_TOGGLE_ID = "axotube-live-chat-toggle";
export var LIVE_CHAT_STYLE_ID = "axotube-live-chat-style";

export var BANNER_ID = "axotube-live-chat-banner";
export var STATUS_ID = "axotube-live-chat-status";
export var MESSAGES_ID = "axotube-live-chat-messages";
export var SWITCH_BTN_ID = "axotube-live-chat-switch";
export var TITLE_ID = "axotube-live-chat-title";
export var CLOSE_BTN_ID = "axotube-live-chat-close";
export var RETRY_BTN_ID = "axotube-live-chat-retry";

export var WEB_CLIENT_NAME = "WEB";
export var WEB_CLIENT_VERSION = "2.20261217.11.00";
export var REQUEST_TIMEOUT_MS = 10000;
export var MIN_POLL_MS = 2000;
export var MAX_POLL_MS = 10000;
export var DEFAULT_POLL_MS = 5000;
export var MAX_CONSECUTIVE_ERRORS = 5;
export var CONTROLS_CHECK_INTERVAL_MS = 1500;
export var NEAR_BOTTOM_PX = 80;

export var KEY_C = 67;
export var KEY_ESC = 27;
export var KEY_ENTER = 13;
export var KEY_LEFT = 37;
export var KEY_UP = 38;
export var KEY_RIGHT = 39;
export var KEY_DOWN = 40;
export var KEY_PAGE_UP = 33;
export var KEY_PAGE_DOWN = 34;
export var KEY_BLUE = 406;
export var KEY_CH_UP = 427;
export var KEY_CH_DOWN = 428;
export var KEY_WEBOS_BACK = 461;
export var KEY_TIZEN_BACK = 10009;

export var LIVE_CHAT_CSS = [
  "body.app-quality-root.axo-live-chat-open ytlr-player-container,",
  "body.axo-live-chat-open ytlr-player-container{",
  "-webkit-transform:scale(0.6)!important;",
  "transform:scale(0.6)!important;",
  "-webkit-transform-origin:32px 28px!important;",
  "transform-origin:32px 28px!important;",
  "}",
  "#" + LIVE_CHAT_TOGGLE_ID + "{",
  "position:fixed;",
  "right:48px;",
  "bottom:216px;",
  "z-index:2147483000;",
  "display:none;",
  "-webkit-align-items:center;",
  "align-items:center;",
  "height:38px;",
  "padding:0 16px;",
  "border-radius:9999px;",
  "border:none;",
  "background-color:#272727;",
  "color:#f1f1f1;",
  "font-family:\"YouTube Sans\",Roboto,Arial,sans-serif;",
  "font-size:14px;",
  "font-weight:500;",
  "line-height:38px;",
  "cursor:pointer;",
  "pointer-events:auto;",
  "outline:none;",
  "}",
  "#" + LIVE_CHAT_TOGGLE_ID + ".axo-lc-visible{display:-webkit-inline-flex;display:inline-flex;}",
  ".axo-lc-live-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background-color:#ff0000;margin-right:8px;-webkit-flex-shrink:0;flex-shrink:0;}",
  "#" + LIVE_CHAT_TOGGLE_ID + ":hover,#" + LIVE_CHAT_TOGGLE_ID + ":focus,#" + LIVE_CHAT_TOGGLE_ID + ".axo-lc-focus{",
  "background-color:#f1f1f1;",
  "color:#0f0f0f;",
  "outline:none;",
  "}",
  "#" + LIVE_CHAT_OVERLAY_ID + "{",
  "position:fixed;",
  "top:24px;",
  "right:24px;",
  "bottom:24px;",
  "width:35%;",
  "min-width:340px;",
  "max-width:440px;",
  "z-index:2147483001;",
  "display:none;",
  "-webkit-flex-direction:column;",
  "flex-direction:column;",
  "border-radius:20px;",
  "background-color:#141414;",
  "color:#f1f1f1;",
  "font-family:\"YouTube Sans\",Roboto,Arial,sans-serif;",
  "font-size:15px;",
  "line-height:21px;",
  "overflow:hidden;",
  "pointer-events:auto;",
  "contain:layout style;",
  "}",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-open{display:-webkit-flex;display:flex;}",
  ".axo-lc-header{",
  "display:-webkit-flex;display:flex;",
  "-webkit-align-items:center;align-items:center;",
  "-webkit-justify-content:space-between;justify-content:space-between;",
  "padding:20px 20px 14px 20px;",
  "background-color:transparent;",
  "-webkit-flex-shrink:0;flex-shrink:0;",
  "}",
  ".axo-lc-title-wrap{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;min-width:0;}",
  "#" + TITLE_ID + "{font-size:24px;font-weight:700;color:#f1f1f1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-0.2px;}",
  ".axo-lc-controls{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;-webkit-flex-shrink:0;flex-shrink:0;}",
  ".axo-lc-btn{",
  "border:none;",
  "background-color:#272727;",
  "color:#f1f1f1;",
  "border-radius:9999px;",
  "height:34px;",
  "padding:0 14px;",
  "font-family:\"YouTube Sans\",Roboto,Arial,sans-serif;",
  "font-size:13px;",
  "font-weight:500;",
  "line-height:34px;",
  "cursor:pointer;",
  "outline:none;",
  "margin-left:8px;",
  "}",
  ".axo-lc-btn:hover,.axo-lc-btn:focus,.axo-lc-btn.axo-lc-focus{background-color:#f1f1f1;color:#0f0f0f;outline:none;}",
  "#" + CLOSE_BTN_ID + "{width:34px;padding:0;font-size:19px;font-weight:500;text-align:center;}",
  "#" + BANNER_ID + "{",
  "display:none;",
  "margin:0 16px 10px 16px;",
  "padding:10px 14px;",
  "border-radius:12px;",
  "background-color:rgba(255,255,255,0.08);",
  "-webkit-flex-shrink:0;flex-shrink:0;",
  "}",
  "#" + BANNER_ID + ".axo-lc-has-banner{display:block;}",
  ".axo-lc-banner-hdr{font-size:11px;font-weight:700;color:#aaaaaa;text-transform:uppercase;margin-bottom:4px;letter-spacing:0.4px;}",
  "#" + STATUS_ID + "{",
  "display:none;",
  "margin:0 16px 8px 16px;",
  "padding:8px 12px;",
  "border-radius:10px;",
  "background-color:rgba(255,255,255,0.05);",
  "font-size:13px;",
  "color:#aaaaaa;",
  "-webkit-flex-shrink:0;flex-shrink:0;",
  "}",
  "#" + STATUS_ID + ".axo-lc-has-status{display:block;}",
  "#" + MESSAGES_ID + "{",
  "-webkit-flex:1;flex:1;",
  "overflow-y:auto;",
  "overflow-x:hidden;",
  "scrollbar-width:none;",
  "-ms-overflow-style:none;",
  "padding:4px 16px 16px 16px;",
  "contain:layout style;",
  "}",
  "#" + MESSAGES_ID + "::-webkit-scrollbar{display:none;width:0;height:0;}",
  "#" + LIVE_CHAT_OVERLAY_ID + " ytlr-live-chat-text-message-renderer,",
  "#" + LIVE_CHAT_OVERLAY_ID + " .axo-lc-item{",
  "display:-webkit-flex;display:flex;",
  "-webkit-align-items:flex-start;align-items:flex-start;",
  "padding:10px 12px;",
  "margin-bottom:8px;",
  "border-radius:12px;",
  "background-color:rgba(255,255,255,0.06);",
  "word-wrap:break-word;",
  "word-break:break-word;",
  "}",
  "#" + LIVE_CHAT_OVERLAY_ID + " ytlr-live-chat-paid-message-renderer,",
  "#" + LIVE_CHAT_OVERLAY_ID + " ytlr-live-chat-paid-sticker-renderer{",
  "display:block;",
  "margin-bottom:8px;",
  "border-radius:12px;",
  "overflow:hidden;",
  "background-color:rgba(21,101,192,0.9);",
  "color:#fff;",
  "}",
  ".axo-lc-sc-header{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;padding:10px 12px;}",
  ".axo-lc-sc-meta{display:-webkit-flex;display:flex;-webkit-flex-direction:column;flex-direction:column;min-width:0;}",
  ".axo-lc-sc-amount{font-size:13px;font-weight:700;}",
  ".axo-lc-sc-body{padding:6px 12px 10px 12px;font-size:14px;line-height:20px;}",
  ".axo-lc-sticker-img{display:block;max-width:64px;max-height:64px;margin:4px auto 8px auto;}",
  ".axo-lc-membership{display:block;padding:10px 12px;margin-bottom:8px;border-radius:12px;background-color:rgba(15,157,88,0.22);}",
  ".axo-lc-gift{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;padding:10px 12px;margin-bottom:8px;border-radius:12px;background-color:rgba(255,193,7,0.14);}",
  ".axo-lc-gift-img{width:28px;height:28px;margin-left:8px;-webkit-flex-shrink:0;flex-shrink:0;object-fit:contain;}",
  ".axo-lc-engagement{display:block;padding:10px 12px;margin-bottom:8px;border-radius:12px;background-color:rgba(255,255,255,0.05);color:#aaaaaa;font-size:13px;}",
  ".axo-lc-avatar{width:24px;height:24px;border-radius:50%;margin-right:10px;margin-top:1px;-webkit-flex-shrink:0;flex-shrink:0;background-color:#272727;object-fit:cover;}",
  ".axo-lc-avatar-fallback{display:inline-block;width:24px;height:24px;line-height:24px;text-align:center;border-radius:50%;margin-right:10px;margin-top:1px;-webkit-flex-shrink:0;flex-shrink:0;background-color:#3ea6ff;color:#0f0f0f;font-size:12px;font-weight:700;text-transform:uppercase;}",
  ".axo-lc-content{min-width:0;-webkit-flex:1;flex:1;font-size:14px;line-height:20px;}",
  ".axo-lc-author{display:inline-block;font-size:13px;font-weight:600;color:rgba(255,255,255,0.62);margin-right:6px;}",
  ".axo-lc-author-owner{color:#ffd600;}",
  ".axo-lc-author-mod{color:#5e84f1;}",
  ".axo-lc-badge{display:inline-block;width:14px;height:14px;vertical-align:middle;margin-right:4px;}",
  ".axo-lc-badge-text{display:inline-block;font-size:10px;font-weight:700;padding:1px 4px;border-radius:4px;margin-right:4px;background-color:rgba(255,255,255,0.16);color:#fff;vertical-align:middle;}",
  ".axo-lc-rank{display:inline-block;font-size:10px;font-weight:700;padding:1px 6px;border-radius:9999px;margin-right:5px;vertical-align:middle;background-color:rgba(255,255,255,0.18);color:#fff;}",
  ".axo-lc-msg{display:block;color:#f1f1f1;margin-top:2px;}",
  ".axo-lc-emoji{width:18px;height:18px;vertical-align:middle;margin:0 1px;object-fit:contain;}",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-compact ytlr-live-chat-text-message-renderer,",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-compact .axo-lc-item{padding:6px 10px;margin-bottom:5px;font-size:13px;line-height:18px;}",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-compact .axo-lc-avatar,#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-compact .axo-lc-avatar-fallback{width:20px;height:20px;line-height:20px;margin-right:8px;font-size:11px;}",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-compact .axo-lc-content{font-size:13px;line-height:18px;}",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-hide-sc ytlr-live-chat-paid-message-renderer,",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-hide-sc ytlr-live-chat-paid-sticker-renderer{display:none!important;}",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-hide-polls ytlr-live-chat-poll-renderer,",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-hide-polls .axo-lc-poll{display:none!important;}",
  ".axo-lc-retry-btn{margin-left:8px;height:30px;line-height:30px;padding:0 12px;border-radius:9999px;border:none;background-color:#272727;color:#f1f1f1;font-size:12px;font-weight:500;cursor:pointer;}",
  ".axo-lc-retry-btn:hover,.axo-lc-retry-btn:focus{background-color:#f1f1f1;color:#0f0f0f;outline:none;}",
].join("\n");
